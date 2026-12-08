// The due-diligence agent. It resolves a token, plans which CoinGecko and
// Solana calls it needs, adapts the plan to what it finds (a pool that is hours
// old gets 5-minute candles; a CoinGecko-listed coin gets its profile pulled; a
// symbol query gets a clone check), then scores and writes a cited brief.
import { Ledger } from './http.js';
import { CoinGeckoClient } from './coingecko.js';
import { SolanaRpc, isMintAddress, DEFAULT_RPC } from './solana.js';
import { FactTable, num } from './facts.js';
import { evaluate } from './rules.js';
import { writeBrief } from './summarize.js';

const SOL_MINT = 'So11111111111111111111111111111111111111112';
const QUOTE_MINTS = new Set([
  SOL_MINT,
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

const idFromRel = (rel) => (rel?.data?.id ?? '').replace(/^solana_/, '');
const hoursSince = (iso, now) => (iso ? (now - Date.parse(iso)) / 3_600_000 : undefined);

export function createContext(opts = {}) {
  const ledger = new Ledger();
  return {
    ledger,
    cg: new CoinGeckoClient(ledger, { apiKey: opts.apiKey, plan: opts.plan, fetchImpl: opts.fetchImpl }),
    rpc: new SolanaRpc(ledger, { url: opts.rpcUrl || DEFAULT_RPC, fetchImpl: opts.fetchImpl }),
  };
}

/** Resolve a mint address or a symbol/name to a Solana mint. */
export async function resolveToken(ctx, query, trace = () => {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Enter a Solana token mint address or symbol.');
  if (isMintAddress(q)) {
    trace({ step: 'resolve', status: 'done', text: `Input looks like a Solana mint address.` });
    return { mint: q, via: 'address', candidates: [] };
  }
  trace({ step: 'resolve', status: 'run', text: `"${q}" is a symbol, so searching CoinGecko's Solana pools…` });
  const { json, call } = await ctx.cg.searchPools(q.replace(/^\$/, ''));
  const sym = q.replace(/^\$/, '').toLowerCase();
  const byMint = new Map();
  for (const p of json.data ?? []) {
    const a = p.attributes ?? {};
    const name = String(a.name ?? '');
    const base = idFromRel(p.relationships?.base_token);
    const quote = idFromRel(p.relationships?.quote_token);
    const baseSym = name.split(' / ')[0]?.trim().toLowerCase();
    // the searched token can sit on either side of the pair
    let mint = base;
    let tokSym = baseSym;
    if (QUOTE_MINTS.has(base) && !QUOTE_MINTS.has(quote)) {
      mint = quote;
      tokSym = name.split(' / ')[1]?.trim().toLowerCase();
    }
    if (!mint || QUOTE_MINTS.has(mint)) continue;
    // Pool reserves can be spoofed by clone tokens, so only count liquidity
    // that is backed by real trading: min(reserve, 20 x 24h volume + $1K).
    const liq = num(a.reserve_in_usd) ?? 0;
    const v24 = num(a.volume_usd?.h24) ?? 0;
    const cur = byMint.get(mint) ?? { mint, symbol: tokSym, liquidity: 0, pools: 0, volume: 0 };
    cur.liquidity += Math.min(liq, 20 * v24 + 1000);
    cur.volume += num(a.volume_usd?.h24) ?? 0;
    cur.pools += 1;
    byMint.set(mint, cur);
  }
  const all = [...byMint.values()].sort((a, b) => b.liquidity - a.liquidity);
  const exact = all.filter((c) => c.symbol === sym);
  const pool = exact.length ? exact : all;
  if (!pool.length) throw new Error(`No Solana pools found for "${q}". Try the mint address.`);
  const pick = pool[0];
  trace({
    step: 'resolve',
    status: 'done',
    text: `Picked ${pick.mint.slice(0, 6)}… (most actively traded liquidity of ${pool.length} matching token${pool.length === 1 ? '' : 's'}).`,
    calls: [call.id],
  });
  return { mint: pick.mint, via: 'symbol', candidates: exact, searchCall: call.id, symbol: sym };
}

/**
 * Run a full due-diligence pass.
 * @returns {Promise<object>} report
 */
export async function runDueDiligence(query, opts = {}) {
  const trace = opts.onStep ?? (() => {});
  const ctx = opts.ctx ?? createContext(opts);
  const { cg, rpc, ledger } = ctx;
  const now = opts.now ?? Date.now();
  const facts = new FactTable();
  const notes = [];

  const resolved = await resolveToken(ctx, query, trace);
  const mint = resolved.mint;

  if (resolved.via === 'symbol') {
    const clones = resolved.candidates.filter((c) => c.mint !== mint);
    facts.set('same_symbol_tokens', {
      label: `Other Solana tokens using the symbol "${resolved.symbol.toUpperCase()}"`,
      value: clones.length,
      fmt: 'int',
      call: resolved.searchCall,
      path: 'data[*].relationships.base_token',
      derivation: 'distinct mints in search results whose symbol matches exactly',
    });
  }

  // 1. Market structure
  trace({ step: 'market', status: 'run', text: 'Pulling price, liquidity and top pools from CoinGecko onchain…' });
  const tok = await cg.tokenWithTopPools(mint).catch((e) => {
    if (e.status === 404) throw new Error(`CoinGecko has no Solana market data for ${mint}. It may not trade on a DEX yet.`);
    throw e;
  });
  const T = tok.call.id;
  const ta = tok.json.data?.attributes ?? {};
  const token = {
    mint,
    name: ta.name,
    symbol: ta.symbol,
    image: ta.image_url && !String(ta.image_url).includes('missing') ? ta.image_url : null,
    coingeckoId: ta.coingecko_coin_id ?? null,
    decimals: ta.decimals,
  };
  facts.set('price_usd', { label: 'Price', value: num(ta.price_usd), fmt: 'price', call: T, path: 'data.attributes.price_usd' });
  facts.set('fdv_usd', { label: 'Fully diluted valuation', value: num(ta.fdv_usd), fmt: 'usd', call: T, path: 'data.attributes.fdv_usd' });
  facts.set('market_cap_usd', { label: 'Market cap', value: num(ta.market_cap_usd), fmt: 'usd', call: T, path: 'data.attributes.market_cap_usd' });
  facts.set('liquidity_usd', { label: 'Liquidity across pools', value: num(ta.total_reserve_in_usd), fmt: 'usd', call: T, path: 'data.attributes.total_reserve_in_usd' });
  facts.set('volume_24h_usd', { label: '24h volume', value: num(ta.volume_usd?.h24), fmt: 'usd', call: T, path: 'data.attributes.volume_usd.h24' });
  facts.set('supply_cg', { label: 'Total supply (CoinGecko)', value: num(ta.normalized_total_supply), fmt: 'int', call: T, path: 'data.attributes.normalized_total_supply' });

  const pools = (tok.json.included ?? [])
    .filter((x) => x.type === 'pool')
    .map((p, i) => {
      const a = p.attributes ?? {};
      return {
        idx: i,
        address: a.address,
        name: a.name,
        dex: idFromRel(p.relationships?.dex),
        liquidity: num(a.reserve_in_usd) ?? 0,
        volume24: num(a.volume_usd?.h24) ?? 0,
        createdAt: a.pool_created_at,
        ageHours: hoursSince(a.pool_created_at, now),
        change1h: num(a.price_change_percentage?.h1),
        change24h: num(a.price_change_percentage?.h24),
        tx24: a.transactions?.h24 ?? {},
        tx1: a.transactions?.h1 ?? {},
      };
    })
    .sort((a, b) => b.liquidity - a.liquidity);

  const main = pools[0];
  if (main) {
    const p = `included[${main.idx}].attributes`;
    const poolLiq = pools.reduce((s, x) => s + x.liquidity, 0);
    facts.set('pool_count', { label: 'Top pools tracked', value: pools.length, fmt: 'int', call: T, path: 'included[*]', derivation: 'count of pools returned with include=top_pools' });
    facts.set('main_pool_share_pct', { label: 'Share of liquidity in the main pool', value: poolLiq ? (main.liquidity / poolLiq) * 100 : undefined, fmt: 'pct', call: T, path: `${p}.reserve_in_usd`, derivation: 'main pool reserve / sum of top-pool reserves' });
    const oldest = pools.reduce((m, x) => (x.ageHours != null && x.ageHours > (m ?? -1) ? x.ageHours : m), undefined);
    facts.set('trading_age_hours', { label: 'Age of the oldest pool', value: oldest, fmt: 'age', call: T, path: 'included[*].attributes.pool_created_at', derivation: 'now minus the earliest pool_created_at among top pools' });
    facts.set('main_pool_age_hours', { label: 'Age of the main pool', value: main.ageHours, fmt: 'age', call: T, path: `${p}.pool_created_at`, derivation: 'now minus pool_created_at' });
    facts.set('change_1h_pct', { label: '1h price change', value: main.change1h, fmt: 'spct', call: T, path: `${p}.price_change_percentage.h1` });
    facts.set('change_24h_pct', { label: '24h price change', value: main.change24h, fmt: 'spct', call: T, path: `${p}.price_change_percentage.h24` });
    facts.set('buys_24h', { label: '24h buys (main pool)', value: num(main.tx24.buys), fmt: 'int', call: T, path: `${p}.transactions.h24.buys` });
    facts.set('sells_24h', { label: '24h sells (main pool)', value: num(main.tx24.sells), fmt: 'int', call: T, path: `${p}.transactions.h24.sells` });
    facts.set('buyers_24h', { label: '24h unique buyers (main pool)', value: num(main.tx24.buyers), fmt: 'int', call: T, path: `${p}.transactions.h24.buyers` });
    facts.set('sellers_24h', { label: '24h unique sellers (main pool)', value: num(main.tx24.sellers), fmt: 'int', call: T, path: `${p}.transactions.h24.sellers` });
  }
  const liq = facts.val('liquidity_usd');
  const fdv = facts.val('fdv_usd');
  const vol = facts.val('volume_24h_usd');
  if (liq != null && fdv) facts.set('liq_to_fdv_pct', { label: 'Liquidity as % of FDV', value: (liq / fdv) * 100, fmt: 'pct', call: T, derivation: 'total_reserve_in_usd / fdv_usd' });
  if (liq && vol != null) facts.set('volume_to_liquidity', { label: '24h volume / liquidity', value: vol / liq, fmt: 'ratio', call: T, derivation: 'volume_usd.h24 / total_reserve_in_usd' });
  trace({ step: 'market', status: 'done', text: `${token.symbol}: ${facts.get('liquidity_usd')?.display ?? 'n/a'} liquidity in ${pools.length} pools, ${facts.get('volume_24h_usd')?.display ?? 'n/a'} 24h volume.`, calls: [T] });

  // 2. Holders + security from CoinGecko token info
  trace({ step: 'security', status: 'run', text: 'Reading holder distribution and security fields…' });
  let info = {};
  try {
    const r = await cg.tokenInfo(mint);
    const I = r.call.id;
    info = r.json.data?.attributes ?? {};
    const h = info.holders ?? {};
    const d = h.distribution_percentage ?? {};
    facts.set('holders_count', { label: 'Holders', value: num(h.count), fmt: 'int', call: I, path: 'data.attributes.holders.count' });
    facts.set('top10_pct', { label: 'Supply held by top 10 wallets', value: num(d.top_10), fmt: 'pct', call: I, path: 'data.attributes.holders.distribution_percentage.top_10' });
    facts.set('top11_20_pct', { label: 'Supply held by wallets 11-20', value: num(d['11_20']), fmt: 'pct', call: I, path: 'data.attributes.holders.distribution_percentage.11_20' });
    facts.set('top21_40_pct', { label: 'Supply held by wallets 21-40', value: num(d['21_40']), fmt: 'pct', call: I, path: 'data.attributes.holders.distribution_percentage.21_40' });
    facts.set('rest_pct', { label: 'Supply held by everyone else', value: num(d.rest), fmt: 'pct', call: I, path: 'data.attributes.holders.distribution_percentage.rest' });
    facts.set('gt_score', { label: 'GeckoTerminal trust score', value: num(info.gt_score), fmt: 'int', call: I, path: 'data.attributes.gt_score' });
    if (info.gt_verified != null) facts.set('gt_verified', { label: 'GeckoTerminal verified', value: Boolean(info.gt_verified), fmt: 'bool', call: I, path: 'data.attributes.gt_verified' });
    if (info.mint_authority) facts.set('mint_authority_cg', { label: 'Mint authority (CoinGecko)', value: info.mint_authority, call: I, path: 'data.attributes.mint_authority' });
    if (info.freeze_authority) facts.set('freeze_authority_cg', { label: 'Freeze authority (CoinGecko)', value: info.freeze_authority, call: I, path: 'data.attributes.freeze_authority' });
    if (info.is_honeypot) facts.set('honeypot_cg', { label: 'Honeypot check (CoinGecko)', value: info.is_honeypot, call: I, path: 'data.attributes.is_honeypot' });
    facts.set('dev_holding_pct', { label: 'Developer wallet holding', value: num(info.developer_holding_percentage), fmt: 'pct', call: I, path: 'data.attributes.developer_holding_percentage' });
    const socials = [(info.websites ?? []).length ? 'website' : null, info.twitter_handle ? 'X' : null, info.telegram_handle ? 'Telegram' : null, info.discord_url ? 'Discord' : null].filter(Boolean);
    facts.set('socials', { label: 'Listed links', value: socials.length ? socials.join(', ') : 'none', call: I, path: 'data.attributes.{websites,twitter_handle,telegram_handle,discord_url}' });
    token.website = (info.websites ?? [])[0] ?? null;
    token.twitter = info.twitter_handle ?? null;
    token.categories = info.categories ?? [];
    if (!token.image && info.image_url && !String(info.image_url).includes('missing')) token.image = info.image_url;
    trace({ step: 'security', status: 'done', text: `${facts.get('holders_count')?.display ?? 'Unknown'} holders; top 10 hold ${facts.get('top10_pct')?.display ?? 'n/a'}.`, calls: [I] });
  } catch (e) {
    notes.push(`Token info unavailable: ${e.message}`);
    trace({ step: 'security', status: 'warn', text: `Token info unavailable (${e.message}). Continuing with on-chain data.` });
  }

  // Optional: top holders (paid CoinGecko plans only)
  if (cg.hasKey) {
    try {
      const r = await cg.topHolders(mint);
      const list = r.json.data?.attributes?.holders ?? [];
      if (list[0]) {
        facts.set('top1_pct', { label: 'Largest single holder', value: num(list[0].percentage), fmt: 'pct', call: r.call.id, path: 'data.attributes.holders[0].percentage' });
        token.topHolders = list.slice(0, 10).map((x) => ({ address: x.address, label: x.label ?? null, pct: num(x.percentage) }));
      }
    } catch (e) {
      notes.push(`Top holders unavailable on this plan: ${e.message}`);
    }
  }

  // 3. On-chain verification via Solana RPC
  trace({ step: 'onchain', status: 'run', text: 'Reading the mint account directly from Solana…' });
  let onchain = null;
  try {
    onchain = await rpc.mint(mint);
    const R = onchain.call.id;
    if (onchain.exists && onchain.isMint) {
      facts.set('token_program', { label: 'Token program', value: onchain.program, call: R, path: 'result.value.owner' });
      facts.set('mint_authority', { label: 'Mint authority (on-chain)', value: onchain.mintAuthority ?? 'revoked', fmt: 'authority', call: R, path: 'result.value.data.parsed.info.mintAuthority' });
      facts.set('freeze_authority', { label: 'Freeze authority (on-chain)', value: onchain.freezeAuthority ?? 'revoked', fmt: 'authority', call: R, path: 'result.value.data.parsed.info.freezeAuthority' });
      if (onchain.supplyRaw != null && onchain.decimals != null) {
        facts.set('supply_onchain', { label: 'Total supply (on-chain)', value: Number(onchain.supplyRaw) / 10 ** onchain.decimals, fmt: 'int', call: R, path: 'result.value.data.parsed.info.supply', derivation: 'supply / 10^decimals' });
      }
      for (const ext of onchain.extensions) {
        const s = ext.state ?? {};
        const P = 'result.value.data.parsed.info.extensions';
        if (ext.extension === 'permanentDelegate' && s.delegate) facts.set('t22_permanent_delegate', { label: 'Permanent delegate (can move anyone’s tokens)', value: s.delegate, fmt: 'authority', call: R, path: `${P}[permanentDelegate].delegate` });
        if (ext.extension === 'transferFeeConfig') {
          const bps = num(s.newerTransferFee?.transferFeeBasisPoints) ?? 0;
          facts.set('t22_transfer_fee_bps', { label: 'Transfer fee (basis points)', value: bps, fmt: 'int', call: R, path: `${P}[transferFeeConfig].newerTransferFee.transferFeeBasisPoints` });
          if (s.transferFeeConfigAuthority) facts.set('t22_fee_authority', { label: 'Authority that can change the transfer fee', value: s.transferFeeConfigAuthority, fmt: 'authority', call: R, path: `${P}[transferFeeConfig].transferFeeConfigAuthority` });
        }
        if (ext.extension === 'transferHook') facts.set('t22_transfer_hook', { label: 'Transfer hook program', value: s.programId ?? 'none set', fmt: 'authority', call: R, path: `${P}[transferHook].programId` });
        if (ext.extension === 'defaultAccountState') facts.set('t22_default_state', { label: 'Default account state', value: s.accountState, call: R, path: `${P}[defaultAccountState].accountState` });
        if (ext.extension === 'pausableConfig' || ext.extension === 'pausable') facts.set('t22_pausable', { label: 'Pausable by authority', value: s.authority ?? 'yes', fmt: 'authority', call: R, path: `${P}[pausable]` });
        if (ext.extension === 'nonTransferable') facts.set('t22_non_transferable', { label: 'Non-transferable token', value: true, fmt: 'bool', call: R, path: `${P}[nonTransferable]` });
      }
      const extNames = onchain.extensions.map((e) => e.extension);
      trace({
        step: 'onchain',
        status: 'done',
        text: `${onchain.program}; mint authority ${onchain.mintAuthority ? 'ACTIVE' : 'revoked'}, freeze authority ${onchain.freezeAuthority ? 'ACTIVE' : 'revoked'}${extNames.length ? `; extensions: ${extNames.join(', ')}` : ''}.`,
        calls: [R],
      });
    } else {
      notes.push('Address is not an SPL mint account on Solana.');
      trace({ step: 'onchain', status: 'warn', text: 'Address is not a mint account on Solana.' });
    }
  } catch (e) {
    notes.push(`Solana RPC unavailable: ${e.message}`);
    trace({ step: 'onchain', status: 'warn', text: `Solana RPC unavailable (${e.message}).` });
  }

  // 4. Cross-check CoinGecko against chain
  const checks = [];
  if (onchain?.isMint) {
    const R = onchain.call.id;
    const cmpAuth = (cgKey, chainVal, label) => {
      const cgVal = facts.val(cgKey);
      if (!cgVal || !['yes', 'no'].includes(cgVal)) return;
      const chainActive = Boolean(chainVal);
      const ok = (cgVal === 'yes') === chainActive;
      checks.push({ label, coingecko: cgVal === 'yes' ? 'active' : 'revoked', chain: chainActive ? 'active' : 'revoked', ok, facts: [cgKey, cgKey.replace('_cg', '')], calls: [facts.get(cgKey).calls[0], R] });
    };
    cmpAuth('mint_authority_cg', onchain.mintAuthority, 'Mint authority');
    cmpAuth('freeze_authority_cg', onchain.freezeAuthority, 'Freeze authority');
    const a = facts.val('supply_cg');
    const b = facts.val('supply_onchain');
    if (a != null && b != null && b > 0) {
      const diff = Math.abs(a - b) / b;
      checks.push({ label: 'Total supply', coingecko: facts.get('supply_cg').display, chain: facts.get('supply_onchain').display, ok: diff < 0.01, facts: ['supply_cg', 'supply_onchain'], calls: [T, R], diffPct: diff * 100 });
    }
    const mismatches = checks.filter((c) => !c.ok).length;
    facts.set('source_mismatches', { label: 'CoinGecko vs chain mismatches', value: mismatches, fmt: 'int', call: [T, R], derivation: `${checks.length} fields compared` });
    trace({ step: 'crosscheck', status: mismatches ? 'warn' : 'done', text: mismatches ? `${mismatches} field(s) disagree between CoinGecko and the chain.` : `CoinGecko and the chain agree on ${checks.length} of ${checks.length} fields.` });
  }

  // 5. Adaptive price history
  let candles = [];
  let candleTf = null;
  if (main) {
    const young = main.ageHours != null && main.ageHours < 48;
    const [tf, agg, limit, label] = young ? ['minute', 5, 288, '5-minute'] : ['hour', 1, 168, 'hourly'];
    trace({ step: 'history', status: 'run', text: young ? `Main pool is only ${main.ageHours.toFixed(1)}h old, so switching to 5-minute candles.` : 'Fetching 7 days of hourly candles for the main pool…' });
    try {
      const r = await cg.poolOhlcv(main.address, tf, agg, limit);
      const O = r.call.id;
      candles = (r.json.data?.attributes?.ohlcv_list ?? []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })).sort((x, y) => x.t - y.t);
      candleTf = label;
      if (candles.length >= 2) {
        const first = candles[0];
        const last = candles[candles.length - 1];
        const peak = Math.max(...candles.map((k) => k.h));
        const hours = (last.t - first.t) / 3600;
        facts.set('window_change_pct', { label: `Price change over the ${label} window (${hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours.toFixed(1)}h`})`, value: ((last.c - first.o) / first.o) * 100, fmt: 'spct', call: O, path: 'data.attributes.ohlcv_list', derivation: 'last close vs first open' });
        facts.set('drawdown_from_peak_pct', { label: 'Drop from the window’s peak', value: ((last.c - peak) / peak) * 100, fmt: 'spct', call: O, path: 'data.attributes.ohlcv_list[*][2]', derivation: 'last close vs highest high in window' });
        const rets = candles.slice(1).map((k, i) => Math.log(k.c / candles[i].c)).filter(Number.isFinite);
        if (rets.length > 5) {
          const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
          const sd = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / (rets.length - 1));
          facts.set('candle_volatility_pct', { label: `Typical ${label} move (1 st. dev.)`, value: sd * 100, fmt: 'pct', call: O, path: 'data.attributes.ohlcv_list', derivation: 'standard deviation of log close-to-close returns' });
        }
      }
      trace({ step: 'history', status: 'done', text: `${young ? `Pool is only ${main.ageHours.toFixed(1)}h old, so switched to 5-minute candles: ` : ''}${candles.length} ${label} candles; window change ${facts.get('window_change_pct')?.display ?? 'n/a'}.`, calls: [O] });
    } catch (e) {
      notes.push(`Price history unavailable: ${e.message}`);
      trace({ step: 'history', status: 'warn', text: `Price history unavailable (${e.message}).` });
    }
  }

  // 6. Order flow from recent trades
  if (main) {
    trace({ step: 'flow', status: 'run', text: 'Reading recent trades to check who is buying and selling…' });
    try {
      const r = await cg.poolTrades(main.address);
      const R = r.call.id;
      const trades = (r.json.data ?? []).map((t) => t.attributes ?? {});
      if (trades.length) {
        const wallets = new Set(trades.map((t) => t.tx_from_address));
        const buyVol = trades.filter((t) => t.kind === 'buy').reduce((s, t) => s + (num(t.volume_in_usd) ?? 0), 0);
        const totVol = trades.reduce((s, t) => s + (num(t.volume_in_usd) ?? 0), 0);
        const times = trades.map((t) => Date.parse(t.block_timestamp)).filter(Number.isFinite);
        const spanH = times.length ? (Math.max(...times) - Math.min(...times)) / 3_600_000 : undefined;
        const counts = {};
        for (const t of trades) counts[t.tx_from_address] = (counts[t.tx_from_address] ?? 0) + 1;
        const topWalletShare = (Math.max(...Object.values(counts)) / trades.length) * 100;
        facts.set('recent_trades', { label: 'Recent trades analysed', value: trades.length, fmt: 'int', call: R, path: 'data[*]' });
        facts.set('recent_trades_span_hours', { label: 'Time span of those trades', value: spanH, fmt: 'age', call: R, path: 'data[*].attributes.block_timestamp' });
        facts.set('recent_unique_wallets', { label: 'Unique wallets in recent trades', value: wallets.size, fmt: 'int', call: R, path: 'data[*].attributes.tx_from_address', derivation: 'distinct tx_from_address' });
        facts.set('recent_buy_share_pct', { label: 'Buy share of recent trade volume', value: totVol ? (buyVol / totVol) * 100 : undefined, fmt: 'pct', call: R, path: 'data[*].attributes.volume_in_usd', derivation: 'sum(volume_in_usd where kind=buy) / sum(volume_in_usd)' });
        facts.set('recent_top_wallet_share_pct', { label: 'Share of recent trades from the busiest wallet', value: topWalletShare, fmt: 'pct', call: R, path: 'data[*].attributes.tx_from_address', derivation: 'max trades by one wallet / trades' });
      }
      trace({ step: 'flow', status: 'done', text: `${trades.length} recent trades from ${facts.get('recent_unique_wallets')?.display ?? 'n/a'} wallets; buys are ${facts.get('recent_buy_share_pct')?.display ?? 'n/a'} of volume.`, calls: [R] });
    } catch (e) {
      notes.push(`Trades unavailable: ${e.message}`);
      trace({ step: 'flow', status: 'warn', text: `Trades unavailable (${e.message}).` });
    }
  }

  // 7. CoinGecko coin profile when the token is listed
  if (token.coingeckoId) {
    trace({ step: 'profile', status: 'run', text: `Token is listed on CoinGecko as "${token.coingeckoId}", so pulling its rank and all-time high…` });
    try {
      const r = await cg.coin(token.coingeckoId);
      const C = r.call.id;
      const md = r.json.market_data ?? {};
      facts.set('cg_rank', { label: 'CoinGecko market-cap rank', value: num(r.json.market_cap_rank), fmt: 'int', call: C, path: 'market_cap_rank' });
      facts.set('ath_usd', { label: 'All-time high', value: num(md.ath?.usd), fmt: 'price', call: C, path: 'market_data.ath.usd' });
      facts.set('ath_change_pct', { label: 'Below all-time high', value: num(md.ath_change_percentage?.usd), fmt: 'spct', call: C, path: 'market_data.ath_change_percentage.usd' });
      facts.set('change_30d_pct', { label: '30d price change', value: num(md.price_change_percentage_30d), fmt: 'spct', call: C, path: 'market_data.price_change_percentage_30d' });
      token.cgCategories = (r.json.categories ?? []).filter(Boolean);
      token.coingeckoUrl = `https://www.coingecko.com/en/coins/${token.coingeckoId}`;
      trace({ step: 'profile', status: 'done', text: `Rank #${facts.get('cg_rank')?.display ?? 'n/a'}, ${facts.get('ath_change_pct')?.display ?? 'n/a'} from its all-time high.`, calls: [C] });
    } catch (e) {
      notes.push(`CoinGecko profile unavailable: ${e.message}`);
      trace({ step: 'profile', status: 'warn', text: `CoinGecko profile unavailable (${e.message}).` });
    }
  }

  // 8. Score and write
  trace({ step: 'score', status: 'run', text: 'Scoring against the rulebook…' });
  const evaluation = evaluate(facts, { token });
  trace({ step: 'score', status: 'done', text: `Safety score ${evaluation.score}/100 (${evaluation.verdict}); ${evaluation.flags.filter((f) => f.kind === 'risk').length} risk flags, ${evaluation.flags.filter((f) => f.kind === 'strength').length} strengths.` });

  const report = {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    query: String(query),
    resolvedVia: resolved.via,
    token,
    pools: pools.map(({ idx, tx24, tx1, ...p }) => p),
    candles,
    candleTimeframe: candleTf,
    checks,
    facts: facts.list(),
    ...evaluation,
    notes,
    ledger: ledger.calls,
    dataPlan: cg.plan,
  };
  trace({ step: 'write', status: 'run', text: opts.llm ? 'Drafting the brief with the language model, then checking every number against the fact table…' : 'Writing the brief from the fact table…' });
  const brief = await writeBrief(report, { llm: opts.llm, onStep: trace });
  report.brief = brief;
  trace({ step: 'write', status: 'done', text: brief.writer === 'llm' ? 'LLM brief passed the grounding check.' : `Brief written by the deterministic writer${brief.rejected ? ` (LLM draft rejected: ${brief.rejected})` : ''}.` });
  Object.defineProperty(report, 'ledgerObj', { value: ledger, enumerable: false });
  return report;
}
