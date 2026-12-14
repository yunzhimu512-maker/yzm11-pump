// Conservative deterministic momentum strategy for the Pump.fun 6H paper sprint.
//
// Design (written by me, in my own words, from the kit's agent-fun/replay/v2 interface):
//
//  * A coin is tradable only once it has aged a few slots, carries real SOL liquidity,
//    and has produced enough trades to read a tape from. Brand-new / illiquid coins are
//    skipped outright.
//  * Entry needs momentum confirmation: price rising over the recent trade tape, net buy
//    volume flowing in, at least a few buy trades, and the newer half of the tape not
//    weaker than the older half. No averaging down, no pyramiding — one buy per position.
//  * Each position is one small buy (0.2 SOL target), capped by the 1%-of-real-reserve
//    rule and by free cash after transaction fees. Total exposure stays small so one bad
//    coin cannot wipe the book.
//  * Exits are strict and mechanical: a stop loss below cost, a take profit above cost,
//    a trailing stop armed once the position is up 15%, and a time exit for anything that
//    does not pay. Sells go out whole, never scaled.
//  * No randomness, no clock, no network: every decision is derived from event slots and
//    the batch stream, so the two graded executions match byte for byte.

import type { Bot, Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';
import { LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

export interface Params {
  // --- entry filters ---
  minAgeSlots: number;        // slots since first seen before a coin may be bought
  minTrades: number;          // trades seen on a coin before it may be bought
  minRealSolLamports: bigint; // real SOL reserve a coin must hold (liquidity floor)
  minPriceUpBps: number;      // price rise over the tape required to enter
  maxPriceUpBps: number;      // skip coins that already ran this far in the tape
  minBuyTrades: number;       // distinct buy trades required in the tape
  // --- sizing ---
  stakeLamports: bigint;      // target SOL per position
  minBuyLamports: bigint;     // smallest buy worth sending (round-trip floor)
  // --- exits ---
  stopLossBps: number;        // sell whole when value falls this far below cost
  takeProfitBps: number;      // sell whole when value rises this far above cost
  trailArmBps: number;        // arm the trailing stop once value reaches cost * (1+this)
  trailBps: number;           // trailing stop: sell when value drops this far from best
  maxHoldSlots: number;       // time exit for a losing position
  cooldownSlots: number;      // slots to wait after an exit before re-entering the same coin
  // --- slippage ---
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 4,
  minTrades: 8,
  minRealSolLamports: 1_000_000_000n, // 1 SOL of real liquidity
  minPriceUpBps: 20,     // 0.20% price rise
  maxPriceUpBps: 1000,   // 10.0% max rise inside the tape
  minBuyTrades: 2,
  stakeLamports: LAMPORTS_PER_SOL / 5n,   // 0.2 SOL per position
  minBuyLamports: LAMPORTS_PER_SOL / 100n, // 0.01 SOL round-trip floor
  stopLossBps: 1000,     // 10.0% below cost
  takeProfitBps: 2500,   // 25.0% above cost
  trailArmBps: 1500,     // 15.0% to arm the trail
  trailBps: 800,         // 8.0% trailing from best value
  maxHoldSlots: 300,
  cooldownSlots: 50,
  buySlippageBps: 500,
  sellSlippageBps: 10_000,
};

interface TapeItem {
  slot: number;
  q: bigint; // virtual quote (SOL) reserves at the trade
  t: bigint; // virtual token reserves at the trade
  sol: bigint; // trade SOL amount
  isBuy: boolean;
}

interface CoinBook {
  firstSeenSlot: number;
  tape: TapeItem[];
}

interface PositionBook {
  entrySlot: number;
  cost: bigint;
  tokens: bigint;
  bestValue: bigint;
  armed: boolean;
}

/** q1/t1 >= q2/t2 * (10000 + bps) / 10000, compared with bigints (no floats). */
function gteRatio(q1: bigint, t1: bigint, q2: bigint, t2: bigint, bps: number): boolean {
  if (t1 === 0n || t2 === 0n) return false;
  return q1 * t2 * 10000n >= q2 * t1 * BigInt(10000 + bps);
}

/** q1/t1 <= q2/t2 * (10000 + bps) / 10000, compared with bigints (no floats). */
function lteRatio(q1: bigint, t1: bigint, q2: bigint, t2: bigint, bps: number): boolean {
  if (t1 === 0n || t2 === 0n) return false;
  return q1 * t2 * 10000n <= q2 * t1 * BigInt(10000 + bps);
}

/** tokens * q/t >= cost * (10000 + bps) / 10000 (current value vs cost). */
function valueGteBps(tokens: bigint, q: bigint, t: bigint, cost: bigint, bps: number): boolean {
  if (t === 0n) return false;
  return tokens * q * 10000n >= cost * t * BigInt(10000 + bps);
}

/** tokens * q/t <= cost * (10000 - bps) / 10000. */
function valueLteBps(tokens: bigint, q: bigint, t: bigint, cost: bigint, bps: number): boolean {
  if (t === 0n) return false;
  return tokens * q * 10000n <= cost * t * BigInt(10000 - bps);
}

/** Momentum confirmation read off the coin's recent trade tape. */
function entrySignal(book: CoinBook, p: Params): boolean {
  const tape = book.tape;
  if (tape.length < p.minTrades) return false;
  const start = tape[0];
  const end = tape[tape.length - 1];
  // Price must be rising over the tape...
  if (!gteRatio(end.q, end.t, start.q, start.t, p.minPriceUpBps)) return false;
  // ...but not already extended so far that we are buying the top.
  if (!lteRatio(end.q, end.t, start.q, start.t, p.maxPriceUpBps)) return false;
  let buyVol = 0n;
  let sellVol = 0n;
  let buyTrades = 0;
  for (const item of tape) {
    if (item.isBuy) {
      buyVol += item.sol;
      buyTrades += 1;
    } else {
      sellVol += item.sol;
    }
  }
  if (buyTrades < p.minBuyTrades) return false;
  // Confirmed demand: net buy volume must be positive.
  if (buyVol <= sellVol) return false;
  // Momentum: the newer half of the tape must not be weaker than the older half.
  const half = Math.floor(tape.length / 2);
  let newBuys = 0;
  let oldBuys = 0;
  for (let i = 0; i < tape.length; i++) {
    if (!tape[i].isBuy) continue;
    if (i >= half) newBuys += 1;
    else oldBuys += 1;
  }
  return newBuys >= oldBuys;
}

export function createStrategy(p: Params): Bot {
  const books = new Map<string, CoinBook>();
  const positions = new Map<string, PositionBook>();
  const justExited = new Set<string>();
  const exitedAt = new Map<string, number>();

  return {
    onBatch(state, batch) {
      const orders: OrderInput[] = [];
      const { caps } = state.hello;
      const maxOrders = caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      justExited.clear();

      // 1) Update each coin's trade tape from this batch's trade events.
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        let book = books.get(e.mint);
        if (!book) {
          book = { firstSeenSlot: e.slot, tape: [] };
          books.set(e.mint, book);
        }
        const curve = state.curves.get(e.mint);
        if (!curve) continue;
        book.tape.push({
          slot: e.slot,
          q: curve.virtual_quote_reserves,
          t: curve.virtual_token_reserves,
          sol: BigInt(e.sol_amount),
          isBuy: e.is_buy,
        });
        if (book.tape.length > 120) book.tape.shift();
      }

      // 2) Reconcile tracked positions with the latest account (fills landed since last batch).
      for (const mint of state.positions.keys()) {
        if (!positions.has(mint)) {
          const pos = state.positions.get(mint)!;
          const curve = state.curves.get(mint);
          const q = curve ? curve.virtual_quote_reserves : 0n;
          const t = curve ? curve.virtual_token_reserves : 0n;
          const value =
            pos.token_amount > 0n && t > 0n ? (pos.token_amount * q) / t : pos.cost_lamports;
          positions.set(mint, {
            entrySlot: batch.slot,
            cost: pos.cost_lamports,
            tokens: pos.token_amount,
            bestValue: value,
            armed: valueGteBps(pos.token_amount, q, t, pos.cost_lamports, p.trailArmBps),
          });
        }
      }
      for (const mint of positions.keys()) {
        if (!state.positions.has(mint)) positions.delete(mint);
      }

      // 3) Exits first: stop loss, take profit, trailing stop, time exit.
      for (const [mint, pos] of positions) {
        if (orders.length >= maxOrders) break;
        const curve = state.curves.get(mint);
        if (!curve) continue;
        const q = curve.virtual_quote_reserves;
        const t = curve.virtual_token_reserves;
        const tokens = pos.tokens;
        const cost = pos.cost;
        const value = t > 0n ? (tokens * q) / t : cost;
        if (value > pos.bestValue) pos.bestValue = value;
        if (!pos.armed && valueGteBps(tokens, q, t, cost, p.trailArmBps)) pos.armed = true;
        let hit = false;
        if (valueLteBps(tokens, q, t, cost, p.stopLossBps)) hit = true;
        else if (valueGteBps(tokens, q, t, cost, p.takeProfitBps)) hit = true;
        else if (pos.armed && valueLteBps(tokens, q, t, pos.bestValue, p.trailBps)) hit = true;
        else if (
          batch.slot - pos.entrySlot >= p.maxHoldSlots &&
          valueLteBps(tokens, q, t, cost, 0)
        )
          hit = true;
        if (!hit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.tokens, max_slippage_bps: p.sellSlippageBps });
        positions.delete(mint);
        justExited.add(mint);
        exitedAt.set(mint, batch.slot);
      }

      // 4) Entries: one small buy per qualifying coin, never averaging down.
      let slotsLeft = caps.max_open_positions - state.committedPositionCount();
      let free = state.freeCashLamports();
      for (const [mint, curve] of state.curves) {
        if (orders.length >= maxOrders || slotsLeft <= 0) break;
        if (positions.has(mint) || justExited.has(mint)) continue;
        const lastExit = exitedAt.get(mint);
        if (lastExit !== undefined && batch.slot - lastExit < p.cooldownSlots) continue;
        let pending = false;
        for (const po of state.pending.values()) {
          if (po.order.side === 'buy' && po.order.mint === mint) {
            pending = true;
            break;
          }
        }
        if (pending) continue;
        if (curve.complete || curve.virtual_token_reserves === 0n) continue;
        if (curve.real_quote_reserves < p.minRealSolLamports) continue;
        const book = books.get(mint);
        const firstSeen = book ? book.firstSeenSlot : curve.reserves_slot;
        const age = batch.slot - firstSeen;
        if (curve.created_slot !== null && batch.slot - curve.created_slot < p.minAgeSlots) continue;
        if (age < p.minAgeSlots) continue;
        if (!book || !entrySignal(book, p)) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < p.minBuyLamports) continue;
        let amount = p.stakeLamports;
        if (cap < amount) amount = cap;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        slotsLeft -= 1;
      }

      return orders;
    },

    onDone(state) {
      // Diagnostics only: stdout is reserved for replies.
      const { cash_lamports, positions } = state.account;
      let positionValue = 0n;
      for (const pos of positions) positionValue += BigInt(pos.cost_lamports);
      console.error(
        `done cash=${cash_lamports} positions=${positions.length} positionCost=${positionValue}`,
      );
    },
  };
}
