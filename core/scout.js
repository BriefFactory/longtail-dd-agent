// New-pool scout: the autonomous mode. Screens the newest Solana pools on
// CoinGecko against the same rulebook, keeps the few that pass, and explains
// every drop. A GitHub Actions schedule runs this every hour and publishes the
// result to the live site.
import { createContext } from './agent.js';
import { FactTable, num } from './facts.js';
import { evaluate } from './rules.js';

const QUOTES = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const strip = (id) => String(id ?? '').replace(/^solana_/, '');

export async function runScout(opts = {}) {
  const trace = opts.onStep ?? (() => {});
  const ctx = opts.ctx ?? createContext(opts);
  const now = opts.now ?? Date.now();
  const limit = opts.limit ?? 8;
  trace({ step: 'scan', status: 'run', text: 'Fetching the newest Solana pools from CoinGecko…' });
  // Sources: trending pools (1h and 6h) plus the newest pools. Only tokens
  // whose pool launched within maxAgeHours and holds real liquidity are screened.
  const sources = opts.sources ?? [
    () => ctx.cg.trendingPools('1h'),
    () => ctx.cg.trendingPools('6h'),
    () => ctx.cg.newPools(1),
  ];
  const maxAgeHours = opts.maxAgeHours ?? 168;
  const json = { data: [], included: [] };
  const pageCalls = [];
  for (const [i, src] of sources.entries()) {
    try {
      const r = await src();
      pageCalls.push(r.call);
      json.data.push(...(r.json.data ?? []).map((d, j) => ({ ...d, _call: r.call.id, _idx: j })));
      json.included.push(...(r.json.included ?? []));
    } catch (e) {
      if (i === sources.length - 1 && !pageCalls.length) throw e;
    }
  }
  const call = pageCalls[0];
  const included = new Map((json.included ?? []).map((x) => [x.id, x]));
  const minLiquidity = opts.minLiquidity ?? 5000;
  const seen = new Set();
  const candidates = [];
  for (const p of json.data ?? []) {
    const a = p.attributes ?? {};
    let base = strip(p.relationships?.base_token?.data?.id);
    if (QUOTES.has(base)) base = strip(p.relationships?.quote_token?.data?.id);
    if (!base || QUOTES.has(base) || seen.has(base)) continue;
    seen.add(base);
    if ((num(a.reserve_in_usd) ?? 0) < minLiquidity) continue;
    const ageH = a.pool_created_at ? (now - Date.parse(a.pool_created_at)) / 3_600_000 : Infinity;
    if (ageH > maxAgeHours) continue;
    candidates.push({ pool: p, attrs: a, mint: base, idx: p._idx, call: p._call });
  }
  candidates.sort((x, y) => (num(y.attrs.reserve_in_usd) ?? 0) - (num(x.attrs.reserve_in_usd) ?? 0));
  const picked = candidates.slice(0, limit);
  trace({ step: 'scan', status: 'done', text: `${json.data.length} trending and new pools; ${candidates.length} tokens launched within ${Math.round(maxAgeHours / 24)} days with at least $${minLiquidity.toLocaleString('en-US')} liquidity; screening the top ${picked.length}.`, calls: pageCalls.map((c) => c.id) });

  const results = [];
  for (const c of picked) {
    const facts = new FactTable();
    const a = c.attrs;
    const P = `data[${c.idx}].attributes`;
    const PC = c.call;
    const baseTok = included.get(c.pool.relationships?.base_token?.data?.id)?.attributes ?? {};
    facts.set('liquidity_usd', { label: 'Liquidity', value: num(a.reserve_in_usd), fmt: 'usd', call: PC, path: `${P}.reserve_in_usd` });
    facts.set('volume_24h_usd', { label: '24h volume', value: num(a.volume_usd?.h24), fmt: 'usd', call: PC, path: `${P}.volume_usd.h24` });
    facts.set('fdv_usd', { label: 'FDV', value: num(a.fdv_usd), fmt: 'usd', call: PC, path: `${P}.fdv_usd` });
    const age = a.pool_created_at ? (now - Date.parse(a.pool_created_at)) / 3_600_000 : undefined;
    facts.set('trading_age_hours', { label: 'Pool age', value: age, fmt: 'age', call: PC, path: `${P}.pool_created_at` });
    facts.set('buyers_24h', { label: '24h buyers', value: num(a.transactions?.h24?.buyers), fmt: 'int', call: PC, path: `${P}.transactions.h24.buyers` });
    facts.set('sellers_24h', { label: '24h sellers', value: num(a.transactions?.h24?.sellers), fmt: 'int', call: PC, path: `${P}.transactions.h24.sellers` });
    const liq = facts.val('liquidity_usd');
    const vol = facts.val('volume_24h_usd');
    if (liq && vol != null) facts.set('volume_to_liquidity', { label: '24h volume / liquidity', value: vol / liq, fmt: 'ratio', call: PC, derivation: 'volume / reserve' });
    if (liq != null && facts.val('fdv_usd')) facts.set('liq_to_fdv_pct', { label: 'Liquidity / FDV', value: (liq / facts.val('fdv_usd')) * 100, fmt: 'pct', call: PC });
    const token = { mint: c.mint, name: baseTok.name ?? a.name?.split(' / ')[0], symbol: baseTok.symbol ?? a.name?.split(' / ')[0], dex: strip(c.pool.relationships?.dex?.data?.id), pool: a.address, image: baseTok.image_url && !String(baseTok.image_url).includes('missing') ? baseTok.image_url : null };
    const calls = [PC];
    try {
      const r = await ctx.cg.tokenInfo(c.mint);
      const i = r.json.data?.attributes ?? {};
      calls.push(r.call.id);
      facts.set('holders_count', { label: 'Holders', value: num(i.holders?.count), fmt: 'int', call: r.call.id, path: 'data.attributes.holders.count' });
      facts.set('top10_pct', { label: 'Top 10 holders', value: num(i.holders?.distribution_percentage?.top_10), fmt: 'pct', call: r.call.id, path: 'data.attributes.holders.distribution_percentage.top_10' });
      facts.set('dev_holding_pct', { label: 'Developer holding', value: num(i.developer_holding_percentage), fmt: 'pct', call: r.call.id, path: 'data.attributes.developer_holding_percentage' });
      if (i.is_honeypot) facts.set('honeypot_cg', { label: 'Honeypot check', value: i.is_honeypot, call: r.call.id, path: 'data.attributes.is_honeypot' });
      const socials = [(i.websites ?? []).length ? 'website' : null, i.twitter_handle ? 'X' : null, i.telegram_handle ? 'Telegram' : null].filter(Boolean);
      facts.set('socials', { label: 'Links', value: socials.length ? socials.join(', ') : 'none', call: r.call.id });
      if (!token.image && i.image_url && !String(i.image_url).includes('missing')) token.image = i.image_url;
    } catch {
      /* info can lag for pools minutes old */
    }
    try {
      const m = await ctx.rpc.mint(c.mint);
      calls.push(m.call.id);
      if (m.isMint) {
        facts.set('token_program', { label: 'Program', value: m.program, call: m.call.id });
        facts.set('mint_authority', { label: 'Mint authority', value: m.mintAuthority ?? 'revoked', fmt: 'authority', call: m.call.id, path: 'result.value.data.parsed.info.mintAuthority' });
        facts.set('freeze_authority', { label: 'Freeze authority', value: m.freezeAuthority ?? 'revoked', fmt: 'authority', call: m.call.id, path: 'result.value.data.parsed.info.freezeAuthority' });
        for (const e of m.extensions) {
          if (e.extension === 'permanentDelegate' && e.state?.delegate) facts.set('t22_permanent_delegate', { label: 'Permanent delegate', value: e.state.delegate, fmt: 'authority', call: m.call.id });
          if (e.extension === 'transferHook') facts.set('t22_transfer_hook', { label: 'Transfer hook', value: e.state?.programId ?? 'none set', fmt: 'authority', call: m.call.id });
          if (e.extension === 'transferFeeConfig') facts.set('t22_transfer_fee_bps', { label: 'Transfer fee bps', value: num(e.state?.newerTransferFee?.transferFeeBasisPoints) ?? 0, fmt: 'int', call: m.call.id });
        }
      }
    } catch {
      /* keep going without chain data */
    }
    const ev = evaluate(facts, { token });
    // Every pool here is new, so youth alone is not a reason to drop it.
    const blockers = ev.flags.filter((f) => f.kind === 'risk' && f.id !== 'brand_new' && (f.severity === 'critical' || f.severity === 'high'));
    // Passing needs both on-chain authorities and CoinGecko holder data; missing data is never a pass.
    const pass = blockers.length === 0 && facts.has('mint_authority') && facts.has('top10_pct');
    results.push({ token, pass, score: ev.score, verdict: ev.verdict, reasons: (pass ? ev.flags.filter((f) => f.kind !== 'risk') : blockers.length ? blockers : [{ id: 'insufficient_data', title: 'Not enough data yet to clear it', text: 'Holder or on-chain data was unavailable on this run.', severity: 'medium' }]).map((f) => ({ id: f.id, title: f.title, text: f.text, severity: f.severity })), facts: facts.list(), calls });
    trace({ step: 'screen', status: pass ? 'done' : 'warn', text: `${token.symbol}: ${pass ? 'passed' : `dropped (${blockers.map((b) => b.title.toLowerCase()).join('; ') || 'no on-chain data'})`}`, calls });
  }
  results.sort((x, y) => Number(y.pass) - Number(x.pass) || y.score - x.score);
  return { version: 1, generatedAt: new Date(now).toISOString(), poolsSeen: json.data.length, minLiquidity, maxAgeHours, screened: results.length, passed: results.filter((r) => r.pass).length, results, ledger: ctx.ledger.calls, dataPlan: ctx.cg.plan };
}

export async function runWalletScan(wallet, opts = {}) {
  const ctx = opts.ctx ?? createContext(opts);
  const trace = opts.onStep ?? (() => {});
  trace({ step: 'wallet', status: 'run', text: `Reading token accounts held by ${wallet}…` });
  const holdings = (await ctx.rpc.tokenAccountsByOwner(wallet)).filter((h) => h.amount > 0);
  const byMint = new Map();
  for (const h of holdings) byMint.set(h.mint, (byMint.get(h.mint) ?? 0) + h.amount);
  trace({ step: 'wallet', status: 'done', text: `${byMint.size} tokens with a balance.` });
  const { runDueDiligence } = await import('./agent.js');
  const out = [];
  for (const [mint, amount] of [...byMint.entries()].slice(0, opts.limit ?? 15)) {
    try {
      const r = await runDueDiligence(mint, { ...opts, ctx, onStep: () => {} });
      const value = (r.facts.find((f) => f.key === 'price_usd')?.value ?? 0) * amount;
      out.push({ mint, symbol: r.token.symbol, amount, valueUsd: value, score: r.score, verdict: r.verdict, topRisks: r.flags.filter((f) => f.kind === 'risk').slice(0, 3).map((f) => f.title) });
      trace({ step: 'wallet', status: 'done', text: `${r.token.symbol}: ${r.score}/100` });
    } catch (e) {
      out.push({ mint, amount, error: e.message });
    }
  }
  out.sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
  return { wallet, generatedAt: new Date().toISOString(), holdings: out, ledger: ctx.ledger.calls };
}
