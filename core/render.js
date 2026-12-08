// Plain-text and Markdown renderers (the web UI renders its own HTML).
import { placeholders } from './summarize.js';

export function fillText(text, report, style = 'markdown') {
  const fm = new Map(report.facts.map((f) => [f.key, f]));
  return String(text).replace(/\{([a-z0-9_]+)\}/g, (m, k) => {
    const f = fm.get(k);
    if (!f) return m;
    if (style === 'plain') return f.display;
    if (style === 'ansi') return `\x1b[1m${f.display}\x1b[0m\x1b[2m[${f.id}]\x1b[0m`;
    return `**${f.display}** [${f.id}]`;
  });
}

export function citedFactIds(report) {
  const ids = new Set();
  const all = [...report.brief.sections.map((s) => s.text), ...report.flags.map((f) => f.text)];
  for (const t of all) for (const k of placeholders(t)) ids.add(k);
  return report.facts.filter((f) => ids.has(f.key));
}

export function toMarkdown(report) {
  const t = report.token;
  const out = [];
  out.push(`# ${t.name} (${t.symbol}): due-diligence brief`);
  out.push('');
  out.push(`**Safety score: ${report.score}/100, ${report.verdict}** · mint \`${t.mint}\` · generated ${report.generatedAt}`);
  out.push('');
  for (const s of report.brief.sections) {
    out.push(`## ${s.title}`, '', fillText(s.text, report), '');
  }
  const risks = report.flags.filter((f) => f.kind === 'risk');
  if (risks.length) {
    out.push('## Red flags', '');
    for (const f of risks) out.push(`- **${f.severity.toUpperCase()} · ${f.title}.** ${fillText(f.text, report)}`);
    out.push('');
  }
  const good = report.flags.filter((f) => f.kind !== 'risk');
  if (good.length) {
    out.push('## Strengths and opportunity signals', '');
    for (const f of good) out.push(`- **${f.title}.** ${fillText(f.text, report)}`);
    out.push('');
  }
  if (report.checks?.length) {
    out.push('## CoinGecko vs chain', '', '| Field | CoinGecko | Solana | Match |', '|---|---|---|---|');
    for (const c of report.checks) out.push(`| ${c.label} | ${c.coingecko} | ${c.chain} | ${c.ok ? 'yes' : '**NO**'} |`);
    out.push('');
  }
  out.push('## Evidence', '', 'Every figure above links to the call and JSON path it came from.', '');
  const calls = new Map(report.ledger.map((c) => [c.id, c]));
  for (const f of report.facts) {
    const cs = f.calls.map((id) => calls.get(id)).filter(Boolean);
    const where = cs.map((c) => `${c.method} ${c.url}${c.body ? ` \`${c.body.method}\`` : ''}`).join(' + ');
    out.push(`- **[${f.id}] ${f.label}: ${f.display}** · ${where}${f.path ? ` → \`${f.path}\`` : ''}${f.derivation ? ` (${f.derivation})` : ''}`);
  }
  out.push('', '## Call ledger', '', '| # | Source | Request | Status | ms | Fetched (UTC) |', '|---|---|---|---|---|---|');
  for (const c of report.ledger) out.push(`| ${c.id} | ${c.source} | ${c.method} ${c.url}${c.body ? ` (${c.body.method})` : ''} | ${c.status} | ${c.ms} | ${c.at} |`);
  out.push('', '_Data provided by [CoinGecko](https://www.coingecko.com/en/api) (onchain data via GeckoTerminal) and Solana RPC. Not financial advice._');
  return out.join('\n');
}
