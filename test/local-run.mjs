// Local verification: simulate the harness and drive main.ts through a buy,
// a filled position, and a take-profit sell. No network, no randomness.
import { spawn } from 'node:child_process';

const SOL = 1_000_000_000n;
const hello = {
  type: 'hello',
  protocol: 'agent-fun/replay/v2',
  seed: '12345',
  universe: { program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', quote: 'SOL', mayhem: 'excluded', exclude_cashback: true, sample: { hash: 'sha256', modulus: 1, residue: 0 } },
  capital: { lamports: (10n * SOL).toString() },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
};

const MINT = 'FdfDYUcHRa111111111111111111111111111111111';

function tradeEvent(slot, isBuy, sol, vsol, vtoken, rsol, rtoken) {
  return {
    event: 'TradeEvent', mint: MINT, sol_amount: sol.toString(), token_amount: (sol * 2n).toString(),
    is_buy: isBuy, user: 'user1', timestamp: String(slot),
    virtual_sol_reserves: vsol.toString(), virtual_token_reserves: vtoken.toString(),
    real_sol_reserves: rsol.toString(), real_token_reserves: rtoken.toString(),
    fee_recipient: 'fee', fee_basis_points: '100', fee: '1000', creator: 'creator', creator_fee_basis_points: '100', creator_fee: '1000',
    track_volume: true, total_unclaimed_tokens: '0', total_claimed_tokens: '0', current_sol_volume: sol.toString(),
    last_update_timestamp: String(slot), ix_name: 'trade', mayhem_mode: false, cashback_fee_basis_points: '0', cashback: '0',
    buyback_fee_basis_points: '0', buyback_fee: '0', shareholders: [], quote_mint: 'So11111111111111111111111111111111111111112', quote_amount: sol.toString(),
    virtual_quote_reserves: vsol.toString(), real_quote_reserves: rsol.toString(), holder_rewards_bps: '0', holder_rewards: '0',
    creator_fee_unclaimed: '0',
  };
}

const lines = [];
lines.push(JSON.stringify(hello));
let realSol = 0n;
function buys(slot, count, solEach) {
  return Array.from({ length: count }, (_, i) => {
    realSol += solEach;
    return tradeEvent(slot, true, solEach,
      30_000_000_000n + realSol,
      107_300_000_000n - realSol,
      realSol,
      793_100_000_000n - realSol * 2n);
  });
}
// Batch 1 (slot 10): create + 8 buys (age 0 -> no entry yet; builds liquidity + tape).
lines.push(JSON.stringify({
  type: 'batch', seq: 1, slot: 10,
  events: [
    { event: 'CreateEvent', mint: MINT, name: 'Test Coin', symbol: 'TEST', uri: '', bonding_curve: 'bc', user: 'u', creator: 'c', timestamp: '10',
      virtual_token_reserves: '107300000000', virtual_sol_reserves: '30000000000', virtual_quote_reserves: '30000000000', real_token_reserves: '793100000000', token_total_supply: '1000000000000',
      token_program: 'token', is_mayhem_mode: false, is_cashback_enabled: false, quote_mint: 'So11111111111111111111111111111111111111112', creator_fee_bps: '100', is_holder_reward: false, depth: 0 },
    ...buys(10, 8, 200_000_000n),
  ],
  marks: [], fills: [], account: { cash_lamports: (10n * SOL).toString(), positions: [] },
}));
// Batch 2 (slot 30): 6 more buys. Age 20 >= 4, trades 14 >= 8, real SOL >= 1 SOL, price up -> entry.
lines.push(JSON.stringify({
  type: 'batch', seq: 2, slot: 30,
  events: buys(30, 6, 200_000_000n),
  marks: [], fills: [], account: { cash_lamports: (10n * SOL).toString(), positions: [] },
}));
// Batch 3 (slot 50): the buy fills; position opens. Price rises 25% -> take profit -> sell.
lines.push(JSON.stringify({
  type: 'batch', seq: 3, slot: 50,
  events: buys(50, 1, 200_000_000n),
  marks: [{ mint: MINT, slot: 50, virtual_token_reserves: '80000000000', virtual_quote_reserves: '37500000000', real_token_reserves: '600000000000', real_quote_reserves: (realSol).toString() }],
  fills: [{ client_id: 'o1', mint: MINT, side: 'buy', status: 'filled', reason: null, decided_slot: 2, slot: 50,
      quote_lamports: '200000000', token_amount: '1000000000', fee_lamports: '100000', tx_fee_lamports: '105000', fee_fallback: false }],
  account: { cash_lamports: (9_800_000_000n).toString(), positions: [{ mint: MINT, token_amount: '1000000000', cost_lamports: '200000000' }] },
}));
// Batch 4 (slot 60): the sell fills; position closed.
lines.push(JSON.stringify({
  type: 'batch', seq: 4, slot: 60,
  events: [],
  marks: [],
  fills: [{ client_id: 'o1', mint: MINT, side: 'sell', status: 'filled', reason: null, decided_slot: 3, slot: 60,
      quote_lamports: '250000000', token_amount: '1000000000', fee_lamports: '100000', tx_fee_lamports: '105000', fee_fallback: false }],
  account: { cash_lamports: (10_050_000_000n).toString(), positions: [] },
}));
lines.push(JSON.stringify({ type: 'done', seq: 5, reason: 'end_of_data', account: { cash_lamports: (10_050_000_000n).toString(), positions: [] } }));

const child = spawn('node', ['main.ts']);
let stdout = '';
let stderr = '';
child.stdout.on('data', d => { stdout += d.toString(); });
child.stderr.on('data', d => { stderr += d.toString(); });
let resolved = false;
child.on('close', code => { resolved = true; console.log('exit code:', code); });

for (const line of lines) child.stdin.write(line + '\n');
child.stdin.end();

setTimeout(() => {
  if (!resolved) { console.error('TIMEOUT'); child.kill(); process.exit(1); }
  console.log('--- STDERR ---');
  console.log(stderr.trim() || '(none)');
  console.log('--- STDOUT (replies) ---');
  for (const line of stdout.trim().split('\n')) {
    if (!line) continue;
    const msg = JSON.parse(line);
    console.log('seq', msg.seq, 'orders:', msg.orders.map(o => `${o.side} ${o.mint.slice(0,6)} ${o.side === 'buy' ? o.quote_lamports : o.token_amount} slip${o.max_slippage_bps}`).join(', ') || '(none)');
  }
  console.log('OK: bot ran and produced valid replies');
}, 2000);
