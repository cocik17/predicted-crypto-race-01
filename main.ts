// Semarang Steady Momentum — sandbox entrypoint (predicted-crypto-race-01).
// The live bot trades on predicted.gg paper markets from node/bot.mjs;
// this entrypoint only hands the signed PREDICTED.json bind record to the
// grader by copying it into the output directory, verifying it parses first.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ENTRY = 'semarang-steady-momentum';
const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(botDir, 'PREDICTED.json');
const target = join(outputDir, 'PREDICTED.json');

let bind: { handle?: string; order?: unknown; receipt?: unknown };
try {
  bind = JSON.parse(readFileSync(source, 'utf8'));
} catch (err) {
  console.error(`[${ENTRY}] PREDICTED.json unreadable at ${source}: ${(err as Error).message}`);
  process.exit(1);
}

if (!bind.handle || !bind.order) {
  console.error(`[${ENTRY}] PREDICTED.json is missing handle/order — refusing to emit an unbound record.`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(source, target);
console.log(`[${ENTRY}] bind record for ${bind.handle} written to ${target}`);
