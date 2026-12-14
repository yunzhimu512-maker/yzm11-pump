// main.ts — entrypoint for the Pump.fun 6H paper-trading bounty entry.
//
// Grader runs `node /bot/main.ts` (Node strips the types; no build, no install).
// The SDK shim is vendored at vendor/makefun-bot.ts (byte-identical copy of the kit's
// sdk/ts/makefun-bot.ts). The strategy lives in strategy.ts and is wired to runBot here.
//
// Deterministic by construction: no clock, no randomness, no network. Every decision is
// derived from the batch stream's event slots, so the two graded executions produce
// byte-for-byte identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// A one-line comment describing what this entrypoint does: it runs the conservative
// deterministic momentum strategy against the pump.fun replay harness.
await runBot(createStrategy(DEFAULT_PARAMS));

// Revision note: keep this file minimal; all trading logic is in strategy.ts.
