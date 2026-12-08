// The rulebook. Each rule reads facts by key and, if it fires, returns a flag
// that names the facts it relied on. Rules never invent numbers: the text uses
// {key} placeholders that the renderer fills from the fact table, with citations.

const SEVERITY_POINTS = { critical: -35, high: -18, medium: -8, low: -3, info: 0 };

const isActive = (v) => v != null && v !== 'revoked' && v !== 'none set';

function isIssuerToken(ctx) {
  const cats = [...(ctx.token?.categories ?? []), ...(ctx.token?.cgCategories ?? [])].map((c) => String(c).toLowerCase());
  return cats.some((c) => c.includes('stablecoin') || c.includes('tokenized') || c.includes('real world asset') || c.includes('liquid staking'));
}

/** Rule definitions. `when(f, ctx)` returns false or an object overriding defaults. */
export const RULES = [
  // ---- supply control
  {
    id: 'mint_authority_active',
    kind: 'risk',
    severity: 'critical',
    title: 'Mint authority is still active',
    text: 'The on-chain mint authority is {mint_authority}, so new tokens can be printed at any time and dilute holders.',
    facts: ['mint_authority'],
    when: (f, ctx) => isActive(f.val('mint_authority')) && (isIssuerToken(ctx) ? { severity: 'info', title: 'Issuer can mint (expected for this asset type)', text: 'The on-chain mint authority is {mint_authority}. That is normal for an issuer-backed asset, but it means supply is centrally controlled.' } : true),
  },
  {
    id: 'freeze_authority_active',
    kind: 'risk',
    severity: 'high',
    title: 'Freeze authority is active',
    text: 'The freeze authority {freeze_authority} can freeze any holder’s token account, which can block selling.',
    facts: ['freeze_authority'],
    when: (f, ctx) => isActive(f.val('freeze_authority')) && (isIssuerToken(ctx) ? { severity: 'info', title: 'Issuer can freeze accounts (expected for this asset type)' } : true),
  },
  {
    id: 't22_permanent_delegate',
    kind: 'risk',
    severity: 'critical',
    title: 'Permanent delegate can move or burn anyone’s tokens',
    text: 'This Token-2022 mint has a permanent delegate ({t22_permanent_delegate}) that can transfer or burn tokens from any wallet without permission.',
    facts: ['t22_permanent_delegate'],
    when: (f, ctx) => f.has('t22_permanent_delegate') && (isIssuerToken(ctx) ? { severity: 'medium' } : true),
  },
  {
    id: 't22_transfer_fee',
    kind: 'risk',
    severity: 'high',
    title: 'Transfers pay a built-in fee',
    text: 'Every transfer is taxed {t22_transfer_fee_bps} basis points by the token program.',
    facts: ['t22_transfer_fee_bps'],
    when: (f) => (f.val('t22_transfer_fee_bps') ?? 0) > 0,
  },
  {
    id: 't22_fee_authority',
    kind: 'risk',
    severity: 'medium',
    title: 'Someone can raise the transfer fee later',
    text: 'The fee is {t22_transfer_fee_bps} basis points today, but {t22_fee_authority} can change it.',
    facts: ['t22_transfer_fee_bps', 't22_fee_authority'],
    when: (f, ctx) => isActive(f.val('t22_fee_authority')) && !isIssuerToken(ctx),
  },
  {
    id: 't22_transfer_hook',
    kind: 'risk',
    severity: 'high',
    title: 'Transfers run custom code (transfer hook)',
    text: 'Each transfer calls program {t22_transfer_hook}, which can add conditions or block sells.',
    facts: ['t22_transfer_hook'],
    when: (f) => isActive(f.val('t22_transfer_hook')),
  },
  {
    id: 't22_frozen_default',
    kind: 'risk',
    severity: 'high',
    title: 'New token accounts start frozen',
    text: 'The default account state is {t22_default_state}, so holders need the issuer to unfreeze them.',
    facts: ['t22_default_state'],
    when: (f) => String(f.val('t22_default_state') ?? '').toLowerCase() === 'frozen',
  },
  {
    id: 't22_pausable',
    kind: 'risk',
    severity: 'high',
    title: 'Token can be paused',
    text: 'The pausable authority {t22_pausable} can halt all transfers.',
    facts: ['t22_pausable'],
    when: (f, ctx) => f.has('t22_pausable') && (isIssuerToken(ctx) ? { severity: 'info' } : true),
  },
  {
    id: 'honeypot',
    kind: 'risk',
    severity: 'critical',
    title: 'Flagged as a honeypot',
    text: 'CoinGecko’s honeypot check returned "{honeypot_cg}": buyers may not be able to sell.',
    facts: ['honeypot_cg'],
    when: (f) => f.val('honeypot_cg') === 'yes',
  },
  {
    id: 'source_mismatch',
    kind: 'risk',
    severity: 'high',
    title: 'CoinGecko and the chain disagree',
    text: '{source_mismatches} field(s) differ between CoinGecko’s token info and the live mint account. Trust the chain and recheck before acting.',
    facts: ['source_mismatches'],
    when: (f) => (f.val('source_mismatches') ?? 0) > 0,
  },
  // ---- liquidity
  {
    id: 'thin_liquidity',
    kind: 'risk',
    severity: 'high',
    title: 'Liquidity is very thin',
    text: 'Only {liquidity_usd} of liquidity backs the token, so a modest sell can move the price sharply.',
    facts: ['liquidity_usd'],
    when: (f) => {
      const v = f.val('liquidity_usd');
      if (v == null) return false;
      if (v < 10_000) return { severity: 'critical', title: 'Liquidity is nearly nonexistent' };
      if (v < 50_000) return true;
      if (v < 250_000) return { severity: 'medium', title: 'Liquidity is shallow' };
      return false;
    },
  },
  {
    id: 'liq_vs_fdv',
    kind: 'risk',
    severity: 'medium',
    title: 'Valuation is far larger than its liquidity',
    text: 'Liquidity is {liq_to_fdv_pct} of the {fdv_usd} valuation; most of that valuation could not be sold at the quoted price.',
    facts: ['liq_to_fdv_pct', 'fdv_usd'],
    when: (f) => (f.val('liq_to_fdv_pct') ?? 100) < 1 && (f.val('fdv_usd') ?? 0) > 1_000_000,
  },
  {
    id: 'single_pool',
    kind: 'risk',
    severity: 'low',
    title: 'Liquidity sits in one pool',
    text: '{main_pool_share_pct} of tracked liquidity is in a single pool; if it is pulled, trading stops.',
    facts: ['main_pool_share_pct'],
    when: (f) => (f.val('main_pool_share_pct') ?? 0) > 95 && (f.val('pool_count') ?? 0) >= 1,
  },
  // ---- holders
  {
    id: 'holder_concentration',
    kind: 'risk',
    severity: 'high',
    title: 'Supply is concentrated in a few wallets',
    text: 'The top 10 wallets hold {top10_pct} of supply (this can include pools and exchanges, so check who they are).',
    facts: ['top10_pct'],
    when: (f) => {
      const v = f.val('top10_pct');
      if (v == null) return false;
      if (v > 50) return true;
      if (v > 30) return { severity: 'medium', title: 'Top wallets hold a large share' };
      return false;
    },
  },
  {
    id: 'top_holder',
    kind: 'risk',
    severity: 'medium',
    title: 'One wallet holds a large share',
    text: 'The largest single holder has {top1_pct} of supply.',
    facts: ['top1_pct'],
    when: (f) => (f.val('top1_pct') ?? 0) > 10,
  },
  {
    id: 'dev_holding',
    kind: 'risk',
    severity: 'high',
    title: 'Developer still holds a large bag',
    text: 'The developer wallet holds {dev_holding_pct} of supply.',
    facts: ['dev_holding_pct'],
    when: (f) => {
      const v = f.val('dev_holding_pct') ?? 0;
      if (v > 10) return true;
      if (v > 3) return { severity: 'medium' };
      return false;
    },
  },
  {
    id: 'few_holders',
    kind: 'risk',
    severity: 'medium',
    title: 'Very few holders',
    text: 'Only {holders_count} wallets hold the token.',
    facts: ['holders_count'],
    when: (f) => (f.val('holders_count') ?? Infinity) < 500,
  },
  // ---- age and activity
  {
    id: 'brand_new',
    kind: 'risk',
    severity: 'high',
    title: 'Trading started only hours ago',
    text: 'The oldest pool is {trading_age_hours} old. Most rug pulls happen in the first days.',
    facts: ['trading_age_hours'],
    when: (f) => {
      const h = f.val('trading_age_hours');
      if (h == null) return false;
      if (h < 24) return true;
      if (h < 24 * 7) return { severity: 'medium', title: 'Trading started less than a week ago' };
      return false;
    },
  },
  {
    id: 'churn',
    kind: 'risk',
    severity: 'medium',
    title: 'Volume is unusually high for its liquidity',
    text: '24h volume is {volume_to_liquidity} its liquidity. Heavy churn on thin books can mean bots or wash trading.',
    facts: ['volume_to_liquidity'],
    when: (f) => (f.val('volume_to_liquidity') ?? 0) > 8,
  },
  {
    id: 'wallet_dominance',
    kind: 'risk',
    severity: 'medium',
    title: 'One wallet dominates recent trading',
    text: '{recent_top_wallet_share_pct} of the last {recent_trades} trades came from a single wallet.',
    facts: ['recent_top_wallet_share_pct', 'recent_trades'],
    when: (f) => (f.val('recent_top_wallet_share_pct') ?? 0) > 25 && (f.val('recent_trades') ?? 0) >= 20,
  },
  {
    id: 'sell_pressure',
    kind: 'risk',
    severity: 'medium',
    title: 'Sellers outnumber buyers',
    text: 'In the last 24h the main pool saw {sellers_24h} sellers against {buyers_24h} buyers.',
    facts: ['sellers_24h', 'buyers_24h'],
    when: (f) => (f.val('sellers_24h') ?? 0) > 1.5 * (f.val('buyers_24h') ?? Infinity) && (f.val('sellers_24h') ?? 0) >= 20,
  },
  {
    id: 'collapse',
    kind: 'risk',
    severity: 'medium',
    title: 'Price has collapsed from its recent peak',
    text: 'Price is {drawdown_from_peak_pct} from the peak of the recent window.',
    facts: ['drawdown_from_peak_pct'],
    when: (f) => (f.val('drawdown_from_peak_pct') ?? 0) < -50,
  },
  {
    id: 'clones',
    kind: 'risk',
    severity: 'medium',
    title: 'Other tokens share this ticker',
    text: '{same_symbol_tokens} other Solana tokens use the same symbol. Confirm the mint address before buying.',
    facts: ['same_symbol_tokens'],
    when: (f) => (f.val('same_symbol_tokens') ?? 0) >= 2,
  },
  {
    id: 'no_links',
    kind: 'risk',
    severity: 'low',
    title: 'No website or social links listed',
    text: 'CoinGecko lists no website or social accounts for this token ({socials}).',
    facts: ['socials'],
    when: (f) => f.val('socials') === 'none',
  },
  {
    id: 'low_trust_score',
    kind: 'risk',
    severity: 'medium',
    title: 'Low GeckoTerminal trust score',
    text: 'GeckoTerminal scores it {gt_score} out of 100.',
    facts: ['gt_score'],
    when: (f) => (f.val('gt_score') ?? 100) < 30,
  },
  // ---- strengths
  {
    id: 'authorities_revoked',
    kind: 'strength',
    title: 'Supply is locked',
    text: 'Mint authority is {mint_authority} and freeze authority is {freeze_authority} on-chain.',
    facts: ['mint_authority', 'freeze_authority'],
    when: (f) => f.val('mint_authority') === 'revoked' && f.val('freeze_authority') === 'revoked',
  },
  {
    id: 'deep_liquidity',
    kind: 'strength',
    title: 'Deep liquidity',
    text: '{liquidity_usd} of liquidity across its pools; the largest pool holds {main_pool_share_pct} of the top-pool total.',
    facts: ['liquidity_usd', 'main_pool_share_pct'],
    when: (f) => (f.val('liquidity_usd') ?? 0) >= 1_000_000,
  },
  {
    id: 'broad_holders',
    kind: 'strength',
    title: 'Broad holder base',
    text: '{holders_count} holders, with the top 10 holding {top10_pct}.',
    facts: ['holders_count', 'top10_pct'],
    when: (f) => (f.val('holders_count') ?? 0) >= 10_000,
  },
  {
    id: 'seasoned',
    kind: 'strength',
    title: 'Has survived a long time',
    text: 'Its oldest pool has been trading for {trading_age_hours}.',
    facts: ['trading_age_hours'],
    when: (f) => (f.val('trading_age_hours') ?? 0) >= 24 * 90,
  },
  {
    id: 'cg_listed',
    kind: 'strength',
    title: 'Listed on CoinGecko',
    text: 'It is ranked #{cg_rank} by market cap on CoinGecko.',
    facts: ['cg_rank'],
    when: (f) => f.has('cg_rank'),
  },
  {
    id: 'sources_agree',
    kind: 'strength',
    title: 'CoinGecko matches the chain',
    text: 'CoinGecko’s security fields agree with the live mint account ({source_mismatches} mismatches).',
    facts: ['source_mismatches'],
    when: (f) => f.val('source_mismatches') === 0,
  },
  // ---- opportunity signals (not scored)
  {
    id: 'buyer_dominance',
    kind: 'opportunity',
    title: 'Buyers are in control',
    text: 'Buys made up {recent_buy_share_pct} of recent volume, and {buyers_24h} wallets bought in the last 24h.',
    facts: ['recent_buy_share_pct', 'buyers_24h'],
    when: (f) => (f.val('recent_buy_share_pct') ?? 0) >= 60 && (f.val('buyers_24h') ?? 0) >= 50,
  },
  {
    id: 'momentum',
    kind: 'opportunity',
    title: 'Positive momentum',
    text: 'Price moved {change_24h_pct} in 24h and {window_change_pct} over the candle window.',
    facts: ['change_24h_pct', 'window_change_pct'],
    when: (f) => (f.val('change_24h_pct') ?? 0) > 10 && (f.val('window_change_pct') ?? 0) > 0,
  },
  {
    id: 'active_market',
    kind: 'opportunity',
    title: 'Actively traded',
    text: '{volume_24h_usd} traded in 24h, about {volume_to_liquidity} its liquidity.',
    facts: ['volume_24h_usd', 'volume_to_liquidity'],
    when: (f) => (f.val('volume_to_liquidity') ?? 0) >= 0.5 && (f.val('volume_to_liquidity') ?? 0) <= 8 && (f.val('volume_24h_usd') ?? 0) > 100_000,
  },
  {
    id: 'discount_to_ath',
    kind: 'opportunity',
    title: 'Far below its all-time high',
    text: 'It trades {ath_change_pct} versus its all-time high of {ath_usd}. Cheap is not the same as undervalued, but it is room to recover.',
    facts: ['ath_change_pct', 'ath_usd'],
    when: (f) => (f.val('ath_change_pct') ?? 0) < -70,
  },
];

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

export function evaluate(facts, ctx = {}) {
  const flags = [];
  for (const rule of RULES) {
    if (!rule.facts.every((k) => facts.has(k))) continue;
    let res;
    try {
      res = rule.when(facts, ctx);
    } catch {
      res = false;
    }
    if (!res) continue;
    const o = typeof res === 'object' ? res : {};
    const severity = o.severity ?? rule.severity ?? null;
    flags.push({
      id: rule.id,
      kind: rule.kind,
      severity,
      title: o.title ?? rule.title,
      text: o.text ?? rule.text,
      facts: rule.facts,
      points: rule.kind === 'risk' ? SEVERITY_POINTS[severity] ?? 0 : 0,
    });
  }
  flags.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));

  const coverage = ['liquidity_usd', 'holders_count', 'top10_pct', 'mint_authority', 'freeze_authority', 'trading_age_hours'].filter((k) => facts.has(k)).length / 6;
  let score = 100 + flags.reduce((s, f) => s + f.points, 0);
  const strengths = flags.filter((f) => f.kind === 'strength').length;
  score += Math.min(10, strengths * 2);
  if (flags.some((f) => f.kind === 'risk' && f.severity === 'critical')) score = Math.min(score, 35);
  score = Math.max(0, Math.min(100, Math.round(score)));

  const verdict = score >= 75 ? 'Lower risk' : score >= 50 ? 'Elevated risk' : score >= 25 ? 'High risk' : 'Extreme risk';
  return { score, verdict, coverage: Math.round(coverage * 100), flags };
}
