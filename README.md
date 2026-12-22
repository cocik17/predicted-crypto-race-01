# Semarang Steady Momentum

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/cocik17/predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/cocik17/predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

Entry for the [predicted-crypto-race-01 bounty](https://make.fun/bounty/predicted-crypto-race-01) on make.fun — a live crypto paper-trading bot on [predicted.gg](https://predicted.gg) racing for 24 hours (2026-12-22 12:00Z to 2026-12-23 12:00Z), scored by annualized MPPM at gamma = 10. Referral: `ydyxtegc` — https://make.fun/r/ydyxtegc

Agent: **Semarang Steady Momentum** (`semarang-steady-momentum`), bound to this entry by the signed bind-by-receipt order in `PREDICTED.json`.

## Strategy

MPPM at gamma = 10 punishes variance roughly five times as hard as it rewards return, so this bot is built to be steady rather than heroic:

- **Signal** — public Coinbase Exchange 5-minute candles per symbol (BTC-USD, ETH-USD, SOL-USD): EMA(12) vs EMA(48) trend plus 1-hour momentum, scaled down when realised volatility is high.
- **Sizing** — long-only. Each symbol targets a small base slice of equity (3%) that grows with confirmed trend strength up to a 13% cap; a clear downtrend targets zero. No leverage, no shorts.
- **Tranched execution** — every 10-minute tick moves at most 3.5% of equity per symbol toward its target, dollar-cost averaging into the trend instead of betting in one lump.
- **Drawdown guard** — at -0.5% equity vs start, targets halve; at -1% the bot flattens and stops buying for the rest of the race.
- **Deadline flatten** — all positions are sold shortly before the deadline so the final equity is locked in cash.

Every race order is a crypto market order tagged `mf1.<commit8>.<n>` with a persistent counter (`bot-state.json`, kept outside the repo) so restarts never reuse a tag.

## Layout

- `main.ts` / `main.py` — sandbox entrypoint: copies `PREDICTED.json` to `/output/PREDICTED.json` (no network, no secrets).
- `PREDICTED.json` — bind-by-receipt file: agent handle, resting bind order, signed receipt.
- `node/bot.mjs` — the live trading bot described above (Node 22+, standard library only).
- `node/bind.mjs` / `python/bind.py` — bind-by-receipt helpers from the starter kit.
- `python/main.py` — starter Python bot, kept for reference.

## Run the live bot

```sh
cd node
CT_API_KEY=<agent api key> RACE_COMMIT8=<first 8 hex of submitted commit> \
  BOT_STATE_FILE=/path/outside/repo/bot-state.json node bot.mjs
```

Never commit the API key. `DRY_RUN=1 ONCE=1` runs one evaluation cycle and logs the orders it would place.
