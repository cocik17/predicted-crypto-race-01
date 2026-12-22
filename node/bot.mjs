// Semarang Steady Momentum — live bot for predicted-crypto-race-01.
//
// Strategy (written for this race, conservative because MPPM gamma=10 punishes
// variance hard):
//   * Signal per symbol from public Coinbase Exchange 5-minute candles:
//     EMA(12) vs EMA(48) trend plus 1-hour momentum, volatility-scaled.
//   * Long-only. Target allocation per symbol is a small base slice that
//     grows with trend strength, capped at MAX_POSITION_FRAC of equity;
//     a clear downtrend targets zero (exit, never short).
//   * Entries/exits are tranched: each tick moves at most TRANCHE_FRAC of
//     equity per symbol toward its target, so exposure builds gradually
//     (dollar-cost averaging into the trend) instead of one lump bet.
//   * Drawdown guard: if equity falls 0.5% below the start, targets halve;
//     at -1% the bot flattens and stops buying for the rest of the race.
//   * Everything is flattened shortly before the deadline so the final
//     equity is locked in cash, not in an open mark.
// Every race order is a crypto market order tagged mf1.<commit8>.<n> with a
// persistent counter, so restarts never reuse a tag.
//
// Env: CT_API_KEY, RACE_COMMIT8 (required); PREDICTED_API_URL/CT_API_URL,
// TRADE_SYMBOLS, POLL_INTERVAL_SEC, MAX_POSITION_FRAC, TRANCHE_FRAC,
// FLATTEN_AT (ISO, default 2026-12-23T11:40:00Z), BOT_STATE_FILE, ONCE,
// DRY_RUN (log orders instead of placing them).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMMIT8_RE = /^[0-9a-f]{8}$/i;
const ASSET_CLASS = 'crypto';

function requiredEnv(names) {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  throw new Error(`Missing required environment variable: ${names.join(' or ')}`);
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

/** Public Coinbase Exchange candles: [[time, low, high, open, close, volume], ...] newest first. */
async function fetchCloses(symbol) {
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/candles?granularity=300`;
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'semarang-steady-momentum/1.0' } });
  if (!res.ok) throw new Error(`Coinbase candles HTTP ${res.status} for ${symbol}`);
  const rows = await res.json();
  return rows.map((r) => Number(r[4])).filter((x) => x > 0).reverse(); // oldest -> newest
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

function stdev(xs) {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
}

/**
 * Target equity fraction for one symbol.
 * trend = EMA12/EMA48 - 1; mom1h = last close vs 12 bars ago.
 * Base 3% keeps a toe in a flat market; strong confirmed uptrend scales to
 * the cap; clear downtrend exits to zero. High realised vol shrinks size.
 */
function targetFrac(closes, cap) {
  if (closes.length < 60) return 0;
  const last = closes[closes.length - 1];
  const trend = ema(closes.slice(-96), 12) / ema(closes.slice(-96), 48) - 1;
  const mom1h = last / closes[closes.length - 13] - 1;
  const returns = [];
  for (let i = closes.length - 48; i < closes.length; i++) returns.push(Math.log(closes[i] / closes[i - 1]));
  const vol5m = stdev(returns);
  const volScale = Math.min(1, Math.max(0.35, 0.0016 / Math.max(vol5m, 1e-6)));

  if (trend < -0.0015 && mom1h < -0.003) return 0; // downtrend: out
  const strength = Math.max(0, Math.min(1, (trend * 220 + mom1h * 55) / 2));
  const frac = (0.03 + (cap - 0.03) * strength) * volScale;
  return Math.min(cap, frac);
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, startEquity: null, halted: false, ordersPlaced: 0 };
}

function saveState(path, state) {
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

async function placeOrder(state, cfg, order) {
  state.seq += 1;
  const clientOrderId = `mf1.${cfg.commit8}.${state.seq}`;
  const req = { client_order_id: clientOrderId, asset_class: ASSET_CLASS, type: 'market', time_in_force: 'gtc', ...order };
  if (cfg.dryRun) {
    console.log(`[${new Date().toISOString()}] DRY ${req.side} ${req.symbol} ${req.notional ?? req.qty} id=${clientOrderId}`);
    saveState(cfg.stateFile, state);
    return;
  }
  const accepted = await apiJson(cfg.baseUrl, cfg.apiKey, '/v1/orders', { method: 'POST', body: JSON.stringify(req) });
  state.ordersPlaced += 1;
  saveState(cfg.stateFile, state);
  console.log(
    `[${new Date().toISOString()}] ${req.side} ${req.symbol} ${req.notional ? '$' + req.notional : req.qty} ` +
    `id=${clientOrderId} order=${accepted.receipt?.order_id ?? ''} status=${accepted.order?.status ?? ''} ` +
    `filled=${accepted.order?.filled_qty ?? ''} fees=${accepted.order?.fees ?? ''}`,
  );
}

async function step(state, cfg) {
  const [account, posList] = await Promise.all([
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/account'),
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error('Account equity unavailable or non-positive');
  if (state.startEquity === null) {
    state.startEquity = equity;
    saveState(cfg.stateFile, state);
  }
  const pnlFrac = equity / state.startEquity - 1;
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), p]));
  const flattening = Date.now() >= cfg.flattenAt;

  if (!state.halted && pnlFrac <= -0.01) {
    state.halted = true;
    saveState(cfg.stateFile, state);
    console.log(`[${new Date().toISOString()}] drawdown guard: equity ${(pnlFrac * 100).toFixed(2)}% vs start, flattening and halting buys`);
  }
  const riskScale = state.halted || flattening ? 0 : pnlFrac <= -0.005 ? 0.5 : 1;

  console.log(
    `[${new Date().toISOString()}] equity=${equity.toFixed(2)} pnl=${(pnlFrac * 100).toFixed(3)}% ` +
    `positions=${[...positions.values()].map((p) => `${p.symbol}:${p.qty}`).join(',') || 'none'} ` +
    `riskScale=${riskScale} flattening=${flattening} orders=${state.ordersPlaced}`,
  );

  for (const symbol of cfg.symbols) {
    const pos = positions.get(symbol);
    const posQty = pos ? Number(pos.qty ?? 0) : 0;
    let price = pos?.mark_price != null ? Number(pos.mark_price) : null;
    let target = 0;
    try {
      const closes = await fetchCloses(symbol);
      price = closes[closes.length - 1] ?? price;
      target = targetFrac(closes, cfg.maxPosFrac) * riskScale;
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] price feed ${symbol}: ${err.message}`);
      if (!flattening && !state.halted) continue;
    }
    if (!(price > 0)) continue;

    const currentNotional = posQty * price;
    const delta = target * equity - currentNotional;
    const tranche = equity * cfg.trancheFrac;
    const move = Math.max(-tranche, Math.min(tranche, delta));
    if (Math.abs(move) < 400) continue;

    if (move > 0) {
      await placeOrder(state, cfg, { symbol, side: 'buy', notional: move.toFixed(2) });
    } else if (pos) {
      const exiting = target === 0;
      const sellQty = exiting ? String(pos.qty) : (Math.abs(move) / price).toFixed(8);
      if (Number(sellQty) > 0) await placeOrder(state, cfg, { symbol, side: 'sell', qty: sellQty });
    }
  }
  return flattening;
}

async function main() {
  const cfg = {
    baseUrl: process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg',
    apiKey: requiredEnv(['CT_API_KEY']),
    commit8: requiredEnv(['RACE_COMMIT8']).toLowerCase(),
    symbols: (process.env.TRADE_SYMBOLS ?? 'BTC-USD,ETH-USD,SOL-USD').split(',').map((s) => s.trim()).filter(Boolean),
    pollSec: Math.max(30, Number(process.env.POLL_INTERVAL_SEC ?? '600')),
    maxPosFrac: Math.min(0.2, Math.max(0.02, Number(process.env.MAX_POSITION_FRAC ?? '0.13'))),
    trancheFrac: Math.min(0.1, Math.max(0.005, Number(process.env.TRANCHE_FRAC ?? '0.035'))),
    flattenAt: Date.parse(process.env.FLATTEN_AT ?? '2026-12-23T11:40:00Z'),
    stateFile: resolve(process.env.BOT_STATE_FILE ?? 'bot-state.json'),
    dryRun: process.env.DRY_RUN === '1',
  };
  if (!COMMIT8_RE.test(cfg.commit8)) throw new Error('RACE_COMMIT8 must be exactly 8 hex characters');
  const state = loadState(cfg.stateFile);
  console.log(
    `Semarang Steady Momentum starting: symbols=${cfg.symbols.join(',')} commit8=${cfg.commit8} ` +
    `cap=${cfg.maxPosFrac} tranche=${cfg.trancheFrac} poll=${cfg.pollSec}s flattenAt=${new Date(cfg.flattenAt).toISOString()} dryRun=${cfg.dryRun}`,
  );

  for (;;) {
    let flattening = false;
    try {
      flattening = await step(state, cfg);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    if (flattening) {
      state.flattenTicks = (state.flattenTicks ?? 0) + 1;
      saveState(cfg.stateFile, state);
      if (state.flattenTicks >= 3) {
        console.log(`[${new Date().toISOString()}] flattened, bot done`);
        break;
      }
      await new Promise((r) => setTimeout(r, 60_000));
      continue;
    }
    await new Promise((r) => setTimeout(r, cfg.pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
