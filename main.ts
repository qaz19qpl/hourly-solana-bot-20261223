// Hourly Solana dip-and-beta bot for agent-fun/bars-replay/v1.
//
// Strategy, in one paragraph: keep a small always-on equal-weight "beta"
// sleeve across every symbol so a rising tape is never missed entirely, and
// put the rest of the book into a mean-reversion sleeve that buys the
// symbols which have fallen most over the last nine hourly bars (only when
// the fall is at least 1%, so fees are not spent chasing noise). Targets
// are recomputed every eight bars; between rebalances the bot does nothing.
// In a falling tape the dip sleeve sits mostly in cash and the small beta
// sleeve limits the damage versus buy-and-hold; in a rising tape the beta
// sleeve plus dip entries keep the bot invested. Everything is a pure
// function of the bars received, so two runs emit identical orders.
//
// Protocol (implemented here from the schema, no SDK): newline-delimited
// JSON on stdin/stdout. The harness sends one "hello", then "batch"
// messages (bars, fills, account), then "done". For every batch we answer
// exactly one {"type":"reply","seq":<same seq>,"orders":[...]} line.
// Buys are sized by notional_quote_units, sells by qty; orders decided on
// a batch fill at the next bar's open.

import { createInterface } from "node:readline";

// ---- tunables -------------------------------------------------------------
const BETA_SHARE = 0.12; // fraction of equity in the equal-weight sleeve
const DIP_LOOKBACK = 9; // bars over which a "dip" is measured
const DIP_MIN = 0.01; // minimum 9-bar fall to qualify as a dip
const DIP_SLOTS = 4; // most symbols the dip sleeve holds at once
const REBALANCE_EVERY = 8; // bars between target recomputations
const MAX_WEIGHT = 0.235; // stay safely under the 25% harness cap
const BAND_USD = 30; // ignore target changes smaller than this
const MAX_SLIPPAGE_BPS = 200;

// ---- state ----------------------------------------------------------------
type SymInfo = { priceScale: number; qtyScale: number };
const info = new Map<string, SymInfo>();
const closes = new Map<string, number[]>(); // close price in USDC, per symbol
let warmupBars = 0;
let batchesSeen = 0;
let lastDecisionBar = -1000;
let orderCounter = 0;

function priceOf(symbol: string, raw: string): number {
  const scale = info.get(symbol)?.priceScale ?? 6;
  return Number(raw) / 10 ** scale;
}

// Target weights (fractions of equity) from the closes seen so far.
function targetWeights(): Map<string, number> {
  const symbols = [...info.keys()];
  const weights = new Map<string, number>();
  const betaEach = (BETA_SHARE * 0.96) / Math.max(1, symbols.length);
  for (const s of symbols) weights.set(s, betaEach);

  // Rank symbols by how far they have fallen over the dip lookback.
  const dips: Array<{ symbol: string; fall: number }> = [];
  for (const s of symbols) {
    const series = closes.get(s) ?? [];
    if (series.length <= DIP_LOOKBACK) continue;
    const now = series[series.length - 1];
    const then = series[series.length - 1 - DIP_LOOKBACK];
    if (then > 0) dips.push({ symbol: s, fall: 1 - now / then });
  }
  dips.sort((a, b) => b.fall - a.fall || (a.symbol < b.symbol ? -1 : 1));
  const chosen = dips.filter((d) => d.fall >= DIP_MIN).slice(0, DIP_SLOTS);
  if (chosen.length > 0) {
    const each = ((1 - BETA_SHARE) * 0.96) / chosen.length;
    for (const d of chosen) {
      weights.set(d.symbol, Math.min(MAX_WEIGHT, (weights.get(d.symbol) ?? 0) + each));
    }
  }
  return weights;
}

type Order =
  | { side: "buy"; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: "sell"; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

// Turn target weights into orders against the account snapshot in a batch.
function ordersFor(batch: any): Order[] {
  const equityMicro = Number(batch.account?.equity_quote_units ?? 0);
  const cashMicro = Number(batch.account?.cash_quote_units ?? 0);
  if (!(equityMicro > 0)) return [];
  const targets = targetWeights();

  const held = new Map<string, { qtyRaw: number; valueMicro: number }>();
  for (const p of batch.account?.positions ?? []) {
    const series = closes.get(p.symbol) ?? [];
    const last = series[series.length - 1] ?? 0;
    const qtyScale = info.get(p.symbol)?.qtyScale ?? 6;
    const qty = Number(p.qty) / 10 ** qtyScale;
    held.set(p.symbol, { qtyRaw: Number(p.qty), valueMicro: qty * last * 1e6 });
  }

  const sells: Order[] = [];
  const buys: Array<{ symbol: string; micro: number }> = [];
  let sellProceeds = 0;
  for (const symbol of [...info.keys()].sort()) {
    const targetMicro = (targets.get(symbol) ?? 0) * equityMicro;
    const cur = held.get(symbol) ?? { qtyRaw: 0, valueMicro: 0 };
    const diff = targetMicro - cur.valueMicro;
    if (Math.abs(diff) < BAND_USD * 1e6) continue;
    if (diff < 0 && cur.qtyRaw > 0 && cur.valueMicro > 0) {
      // Sell the fraction of the position that removes the excess value;
      // a zero target sells the whole position exactly.
      const frac = targetMicro <= 0 ? 1 : Math.min(1, -diff / cur.valueMicro);
      const qtyRaw = Math.floor(cur.qtyRaw * frac);
      if (qtyRaw > 0) {
        sells.push({
          side: "sell",
          client_id: `s${orderCounter++}-${symbol}`,
          symbol,
          qty: String(qtyRaw),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        sellProceeds += -diff;
      }
    } else if (diff > 0) {
      buys.push({ symbol, micro: diff });
    }
  }

  // Buys must be payable from cash plus (most of) the sell proceeds that
  // fill in the same next bar; scale them down proportionally if not.
  const budget = cashMicro + sellProceeds * 0.9;
  const wanted = buys.reduce((a, b) => a + b.micro, 0);
  const scale = wanted > budget && wanted > 0 ? budget / wanted : 1;
  const buyOrders: Order[] = [];
  for (const b of buys) {
    const micro = Math.floor(b.micro * scale);
    if (micro < 1_000_000) continue; // harness minimum notional is $1
    buyOrders.push({
      side: "buy",
      client_id: `b${orderCounter++}-${b.symbol}`,
      symbol: b.symbol,
      notional_quote_units: String(micro),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
  }
  return [...sells, ...buyOrders].slice(0, 16);
}

function handleBatch(batch: any): Order[] {
  batchesSeen += 1;
  for (const bar of batch.bars ?? []) {
    if (!closes.has(bar.symbol)) closes.set(bar.symbol, []);
    closes.get(bar.symbol)!.push(priceOf(bar.symbol, bar.c));
  }
  if (batchesSeen <= warmupBars) return [];
  const history = Math.max(0, ...[...closes.values()].map((v) => v.length));
  // The first tradable batch establishes the beta sleeve. After that,
  // recompute targets every REBALANCE_EVERY bars, but only once a full
  // dip lookback is visible (warmup bars count toward that history).
  if (lastDecisionBar < 0) {
    lastDecisionBar = batchesSeen;
    return ordersFor(batch);
  }
  if (batchesSeen - lastDecisionBar < REBALANCE_EVERY) return [];
  if (history <= DIP_LOOKBACK) return [];
  lastDecisionBar = batchesSeen;
  return ordersFor(batch);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg: any;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.type === "hello") {
    for (const s of msg.symbols ?? []) {
      info.set(s.symbol, { priceScale: s.price_scale, qtyScale: s.qty_scale });
      if (!closes.has(s.symbol)) closes.set(s.symbol, []);
    }
    warmupBars = Number(msg.warmup_bars ?? 0) || 0;
  } else if (msg.type === "batch") {
    const orders = handleBatch(msg);
    process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
  } else if (msg.type === "done") {
    rl.close();
  }
});
