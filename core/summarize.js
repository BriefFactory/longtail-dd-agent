// Brief writers. The deterministic writer composes sentences only from facts
// that exist. The optional LLM writer must reference facts through {key}
// placeholders; a grounding check rejects any draft containing a number that
// did not come from the fact table, and the agent falls back to the
// deterministic writer.

const PLACEHOLDER = /\{([a-z0-9_]+)\}/g;

export function placeholders(text) {
  return [...String(text).matchAll(PLACEHOLDER)].map((m) => m[1]);
}

function factMap(report) {
  return new Map(report.facts.map((f) => [f.key, f]));
}

/** Return the template if every placeholder in it has a fact, else null. */
function S(fm, template) {
  return placeholders(template).every((k) => fm.has(k)) ? template : null;
}

const join = (...parts) => parts.filter(Boolean).join(' ');
// Lower-case the first letter only, so names like CoinGecko keep their capitals.
const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);

export function deterministicBrief(report) {
  const fm = factMap(report);
  const t = report.token;
  const risks = report.flags.filter((f) => f.kind === 'risk' && f.severity !== 'info');
  const opps = report.flags.filter((f) => f.kind === 'opportunity');
  const strengths = report.flags.filter((f) => f.kind === 'strength');
  const sections = [];

  const top = risks.slice(0, 3).map((f) => lc(f.title));
  sections.push({
    title: 'Bottom line',
    text: join(
      `${t.name}${t.symbol && t.symbol.toLowerCase() !== String(t.name).toLowerCase() ? ` (${t.symbol})` : ''} scores ${report.score}/100: ${report.verdict.toLowerCase()}.`,
      top.length ? `The main concerns: ${top.join('; ')}.` : 'No major red flags were found in the data checked.',
      strengths.length ? `In its favour: ${strengths.slice(0, 3).map((f) => lc(f.title)).join('; ')}.` : null,
    ),
  });

  sections.push({
    title: 'Market',
    text: join(
      S(fm, 'It trades at {price_usd} with {liquidity_usd} of liquidity across its pools and {volume_24h_usd} of volume in the last 24 hours.') ??
        S(fm, 'It trades at {price_usd} with {liquidity_usd} of liquidity.'),
      S(fm, 'Its fully diluted valuation is {fdv_usd}, so pool liquidity equals {liq_to_fdv_pct} of it.'),
      S(fm, 'The main pool holds {main_pool_share_pct} of tracked liquidity.'),
      S(fm, 'On CoinGecko it ranks #{cg_rank} by market cap and sits {ath_change_pct} from its all-time high of {ath_usd}.'),
    ),
  });

  const ext = ['t22_permanent_delegate', 't22_transfer_fee_bps', 't22_transfer_hook', 't22_pausable', 't22_default_state'].filter((k) => fm.has(k));
  sections.push({
    title: 'Who controls the token',
    text: join(
      S(fm, 'Read directly from the {token_program} mint account on Solana: mint authority is {mint_authority} and freeze authority is {freeze_authority}.'),
      ext.length ? `Token-2022 extensions present: ${ext.map((k) => `${fm.get(k).label.toLowerCase()} {${k}}`).join('; ')}.` : null,
      fm.has('source_mismatches')
        ? fm.get('source_mismatches').value === 0
          ? S(fm, 'CoinGecko’s security fields match the chain ({source_mismatches} mismatches).')
          : S(fm, 'Warning: {source_mismatches} field(s) disagree between CoinGecko and the chain.')
        : null,
      S(fm, 'CoinGecko’s honeypot check: {honeypot_cg}.'),
    ) || 'On-chain mint data could not be read for this token.',
  });

  sections.push({
    title: 'Holders',
    text:
      join(
        S(fm, '{holders_count} wallets hold it. The top 10 hold {top10_pct} of supply, wallets 11 to 20 another {top11_20_pct}, and everyone else {rest_pct}.') ??
          S(fm, 'The top 10 wallets hold {top10_pct} of supply.'),
        S(fm, 'The largest single holder has {top1_pct}.'),
        S(fm, 'The developer wallet holds {dev_holding_pct}.'),
      ) || 'Holder data was not available.',
  });

  sections.push({
    title: 'Trading activity',
    text: join(
      S(fm, 'The oldest pool is {trading_age_hours} old.'),
      S(fm, 'Price moved {change_24h_pct} in 24 hours and {window_change_pct} across the candle window, and is {drawdown_from_peak_pct} from that window’s peak.') ??
        S(fm, 'Price moved {change_24h_pct} in 24 hours.'),
      S(fm, 'In 24 hours the main pool had {buyers_24h} buyers and {sellers_24h} sellers.'),
      S(fm, 'The last {recent_trades} trades came from {recent_unique_wallets} wallets, with buys at {recent_buy_share_pct} of that volume.'),
    ),
  });

  sections.push({
    title: 'Opportunity',
    text: opps.length ? opps.map((f) => `${f.title}. ${f.text}`).join(' ') : 'No clear opportunity signal in the data: momentum, buyer share and discount checks did not fire.',
  });

  const changers = {
    mint_authority_active: 'the mint authority is revoked on-chain',
    freeze_authority_active: 'the freeze authority is revoked',
    thin_liquidity: 'liquidity deepens and is locked',
    holder_concentration: 'the largest wallets turn out to be pools or exchanges, or distribute',
    brand_new: 'the token survives its first week with liquidity intact',
    dev_holding: 'the developer wallet sells down or locks its tokens',
    churn: 'volume settles relative to liquidity',
    source_mismatch: 'CoinGecko and the chain agree again',
    t22_permanent_delegate: 'the permanent delegate is removed',
  };
  const ch = risks.map((f) => changers[f.id]).filter(Boolean).slice(0, 3);
  if (ch.length) sections.push({ title: 'What would change this view', text: `The score would improve if ${ch.join(', ')}.` });

  return { writer: 'deterministic', sections };
}

const ALLOWED_DIGIT_TOKENS = /\b(24h|24 hours|7d|1h|30d|top[ -]10|top[ -]20|11 to 20|11-20|21-40|token-2022|spl-2022)\b/gi;

/** Grounding check for LLM drafts. Returns null when OK, else a reason string. */
export function groundingProblem(sections, report) {
  const keys = new Set(report.facts.map((f) => f.key));
  for (const s of sections) {
    if (typeof s?.text !== 'string' || typeof s?.title !== 'string') return 'malformed section';
    for (const k of placeholders(s.text)) if (!keys.has(k)) return `unknown fact {${k}}`;
    const stripped = s.text
      .replace(PLACEHOLDER, '')
      .replace(ALLOWED_DIGIT_TOKENS, '')
      .replace(new RegExp(`\\b${report.score}/100\\b`, 'g'), '');
    const m = stripped.match(/\d[\d.,%]*/);
    if (m) return `ungrounded number "${m[0]}" in "${s.title}"`;
    const t = s.title.replace(ALLOWED_DIGIT_TOKENS, '');
    if (/\d/.test(t)) return `number in title "${s.title}"`;
  }
  return null;
}

async function llmBrief(report, llm) {
  const lines = report.facts.map((f) => `{${f.key}} = ${f.display}   (${f.label})`).join('\n');
  const flags = report.flags.map((f) => `- [${f.kind}${f.severity ? `/${f.severity}` : ''}] ${f.title}`).join('\n');
  const system =
    'You are a crypto due-diligence analyst. Write a concise, neutral brief for a trader. ' +
    'HARD RULE: never write a digit yourself. Refer to every number only through a {fact_key} placeholder from the fact table; it will be replaced with the cited value. ' +
    `The only number you may write is the safety score "${report.score}/100". Do not invent facts. Not financial advice. ` +
    'Return JSON: {"sections":[{"title":"...","text":"..."}]} with 4 to 6 sections, starting with "Bottom line".';
  const user = `Token: ${report.token.name} (${report.token.symbol}), mint ${report.token.mint}\nSafety score: ${report.score}/100 (${report.verdict})\n\nFact table:\n${lines}\n\nFlags fired:\n${flags || '(none)'}`;
  const res = await (llm.fetchImpl ?? fetch)(`${llm.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(llm.apiKey ? { authorization: `Bearer ${llm.apiKey}` } : {}) },
    body: JSON.stringify({ model: llm.model, temperature: 0.2, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const j = await res.json();
  const content = j.choices?.[0]?.message?.content ?? '';
  const parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
  return parsed.sections;
}

export async function writeBrief(report, { llm, onStep = () => {} } = {}) {
  if (llm?.baseUrl && llm?.model) {
    try {
      const sections = await llmBrief(report, llm);
      const problem = groundingProblem(sections ?? [], report);
      if (!problem) return { writer: 'llm', model: llm.model, sections };
      onStep({ step: 'write', status: 'warn', text: `LLM draft rejected by grounding check: ${problem}. Falling back.` });
      return { ...deterministicBrief(report), rejected: problem };
    } catch (e) {
      onStep({ step: 'write', status: 'warn', text: `LLM unavailable (${e.message}). Falling back.` });
      return { ...deterministicBrief(report), rejected: e.message };
    }
  }
  return deterministicBrief(report);
}
