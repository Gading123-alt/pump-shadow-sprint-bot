// Quorum Graduation Shadow — Pump.fun paper sprint bot (agent-fun/replay/v2).
// Idea: graduation runners reach ~85 SOL real reserves in minutes, while most
// coins die. Shadow only coins with a buyer quorum + fast reserve climb, bet
// small and often, stop hard, trail the runners. Deterministic, no deps.

type Trade = { t: number; sol: number; user: string; buy: boolean; rs: number; px: number };
type Coin = {
  mint: string; vs: number; vt: number; rs: number; firstT: number; lastT: number;
  hist: Trade[]; peakRs: number; complete: boolean;
};
type Pos = { entryPx: number; entryT: number; peakPx: number; lastHighT: number; cost: number };

const P = {
  rMin: 8, rMax: 65, ageMax: 1800, win: 60, minTrades: 8, minBuyers: 6,
  minBuyFlow: 3, maxSellRatio: 0.45, minVel: 2, minMom: 0.05, maxDom: 0.45,
  size: 0.25, stopLoss: 0.14, trailArm: 0.30, trail: 0.16,
  maxHold: 1200, stall: 240, dumpRatio: 1.2,
};

const coins = new Map<string, Coin>();
const positions = new Map<string, Pos>();
const pending = new Set<string>();
const traded = new Set<string>();
const stoppedOut = new Set<string>();
let cash = 10;
let startT = 0;
let counter = 0;
let buffer = "";

function price(c: Coin): number {
  return c.vt > 0 ? c.vs / c.vt : 0;
}

function getCoin(mint: string, t: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = { mint, vs: 0, vt: 0, rs: 0, firstT: t, lastT: t, hist: [], peakRs: 0, complete: false };
    coins.set(mint, c);
  }
  return c;
}

function ingest(events: any[]): number {
  let now = 0;
  for (const e of events) {
    const t = Number(e.block_time ?? e.timestamp ?? 0);
    if (t > now) now = t;
    if (!e.mint) continue;
    const c = getCoin(e.mint, t);
    c.lastT = t;
    if (e.event === "CompleteEvent") { c.complete = true; continue; }
    if (e.event === "CreateEvent") {
      c.vs = Number(e.virtual_sol_reserves ?? e.virtual_quote_reserves ?? 0) / 1e9;
      c.vt = Number(e.virtual_token_reserves ?? 0);
      continue;
    }
    if (e.event !== "TradeEvent") continue;
    c.vs = Number(e.virtual_sol_reserves ?? e.virtual_quote_reserves ?? 0) / 1e9;
    c.vt = Number(e.virtual_token_reserves ?? 0);
    c.rs = Number(e.real_sol_reserves ?? e.real_quote_reserves ?? 0) / 1e9;
    if (c.rs > c.peakRs) c.peakRs = c.rs;
    const sol = Number(e.sol_amount ?? e.quote_amount ?? 0) / 1e9;
    c.hist.push({ t, sol: e.is_buy ? sol : -sol, user: String(e.user ?? ""), buy: !!e.is_buy, rs: c.rs, px: price(c) });
    if (c.hist.length > 500) c.hist = c.hist.slice(-350);
  }
  return now;
}

function applyMarks(marks: any[]): void {
  for (const mk of marks ?? []) {
    const c = coins.get(mk.mint);
    if (!c) continue;
    c.vs = Number(mk.virtual_quote_reserves ?? 0) / 1e9;
    c.vt = Number(mk.virtual_token_reserves ?? 0);
    c.rs = Number(mk.real_quote_reserves ?? 0) / 1e9;
  }
}

function applyFills(fills: any[], now: number): void {
  for (const f of fills ?? []) {
    pending.delete(f.mint);
    if (f.status !== "filled") continue;
    const quote = Number(f.quote_lamports ?? 0) / 1e9;
    const toks = Number(f.token_amount ?? 0);
    if (f.side === "buy" && toks > 0) {
      traded.add(f.mint);
      const c = coins.get(f.mint);
      positions.set(f.mint, {
        entryPx: quote / toks, entryT: now,
        peakPx: c ? price(c) : quote / toks, lastHighT: now, cost: quote,
      });
    }
    if (f.side === "sell") positions.delete(f.mint);
  }
}

function windowStats(c: Coin, now: number, win: number) {
  const w = c.hist.filter((x) => x.t >= now - win);
  let buyFlow = 0, sellFlow = 0;
  const buyers = new Map<string, number>();
  for (const x of w) {
    if (x.buy) { buyFlow += x.sol; buyers.set(x.user, (buyers.get(x.user) ?? 0) + x.sol); }
    else sellFlow += -x.sol;
  }
  const dom = buyFlow > 0 && buyers.size ? Math.max(...buyers.values()) / buyFlow : 1;
  return { w, buyFlow, sellFlow, uniqBuyers: buyers.size, dom };
}

function scoreCoin(c: Coin, now: number, relax: number): number {
  if (c.complete || c.vt <= 0) return -1;
  const rMin = P.rMin * (1 - 0.6 * relax);
  if (c.rs < rMin || c.rs > P.rMax) return -1;
  if (now - c.firstT > P.ageMax * (1 + 3 * relax)) return -1;
  const s = windowStats(c, now, P.win);
  if (s.w.length < Math.max(4, P.minTrades - 4 * relax)) return -1;
  if (s.uniqBuyers < Math.max(3, P.minBuyers - 3 * relax)) return -1;
  if (s.buyFlow < P.minBuyFlow * (1 - 0.6 * relax)) return -1;
  if (s.sellFlow > s.buyFlow * (P.maxSellRatio + 0.3 * relax)) return -1;
  const vel = c.rs - s.w[0].rs;
  if (vel < P.minVel * (1 - 0.7 * relax)) return -1;
  if (s.w[0].px > 0 && price(c) / s.w[0].px - 1 < P.minMom * (1 - relax)) return -1;
  if (s.dom > P.maxDom + 0.25 * relax) return -1;
  return vel * 2 + s.uniqBuyers * 0.3 + s.buyFlow - s.sellFlow * 1.5;
}

function decide(msg: any): any[] {
  const orders: any[] = [];
  const now = ingest(msg.events ?? []);
  if (!startT && now) startT = now;
  applyMarks(msg.marks ?? []);
  applyFills(msg.fills ?? [], now);
  const acct = msg.account ?? {};
  cash = Number(acct.cash_lamports ?? cash * 1e9) / 1e9;
  const held = new Map<string, string>();
  for (const p of acct.positions ?? []) held.set(p.mint, String(p.token_amount));
  for (const mint of [...positions.keys()]) if (!held.has(mint)) positions.delete(mint);

  // Exits first: mechanical, full position, generous slippage so they fill.
  for (const [mint, pos] of positions) {
    const c = coins.get(mint);
    const toks = held.get(mint);
    if (!c || !toks || pending.has(mint)) continue;
    const px = price(c);
    if (px > pos.peakPx) { pos.peakPx = px; pos.lastHighT = now; }
    const ret = pos.entryPx > 0 ? px / pos.entryPx - 1 : 0;
    const s30 = windowStats(c, now, 30);
    let exit = false;
    if (c.complete || c.rs >= 84.5) exit = true;
    else if (ret <= -P.stopLoss) { exit = true; stoppedOut.add(mint); }
    else if (pos.peakPx / pos.entryPx - 1 >= P.trailArm && px <= pos.peakPx * (1 - P.trail)) exit = true;
    else if (now - pos.entryT >= P.maxHold) exit = true;
    else if (now - pos.lastHighT >= P.stall && ret < P.trailArm) exit = true;
    else if (ret > 0 && s30.sellFlow > Math.max(2, s30.buyFlow * P.dumpRatio)) exit = true;
    if (exit) {
      pending.add(mint);
      orders.push({ side: "sell", client_id: `s${counter++}`, mint, token_amount: toks, max_slippage_bps: 2500 });
    }
  }

  // Entries: rank every touched coin by quorum score, fill free slots.
  const slotsFree = 5 - held.size - [...pending].filter((m) => !held.has(m)).length;
  if (slotsFree > 0 && cash > 0.5 && orders.length < 16) {
    const elapsed = startT ? now - startT : 0;
    // Guardrail lane: if distinct coins lag late in the window, relax gates.
    const relax = elapsed > 4 * 3600 && traded.size < 22 ? 1 : elapsed > 2 * 3600 && traded.size < 14 ? 0.5 : 0;
    const touched = new Set<string>((msg.events ?? []).map((e: any) => e.mint).filter(Boolean));
    const cands: Array<[number, Coin]> = [];
    for (const mint of touched) {
      if (held.has(mint) || pending.has(mint) || stoppedOut.has(mint)) continue;
      if (traded.has(mint) && relax === 0) continue;
      const c = coins.get(mint);
      if (!c) continue;
      const sc = scoreCoin(c, now, relax);
      if (sc >= 0) cands.push([sc, c]);
    }
    cands.sort((a, b) => b[0] - a[0]);
    for (const [, c] of cands.slice(0, slotsFree)) {
      if (orders.length >= 16) break;
      const size = Math.min(P.size, c.rs * 0.0095, cash * 0.2);
      if (size < 0.02) continue;
      pending.add(c.mint);
      orders.push({
        side: "buy", client_id: `b${counter++}`, mint: c.mint,
        quote_lamports: String(Math.floor(size * 1e9)), max_slippage_bps: 1500,
      });
    }
  }
  return orders;
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx: number;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "batch") {
      const orders = decide(msg);
      process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    }
  }
});
