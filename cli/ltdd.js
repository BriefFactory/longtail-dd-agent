#!/usr/bin/env node
// Command-line front end.
//   ltdd <mint|symbol> [--md report.md] [--json report.json] [--no-llm]
//   ltdd scout [--limit 8] [--json feed.json]
//   ltdd wallet <address>
import { writeFileSync } from 'node:fs';
import { loadEnv, agentOptions } from './env.js';
import { runDueDiligence, runScout, runWalletScan, toMarkdown, fillText, evidenceHash, setPacing } from '../core/index.js';

loadEnv();
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : true;
};
const mdOut = flag('--md');
const jsonOut = flag('--json');
const noLlm = flag('--no-llm');
const limit = Number(flag('--limit') ?? 8);
const quiet = flag('--quiet');

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const color = { done: '\x1b[32m✓\x1b[0m', run: '\x1b[36m…\x1b[0m', warn: '\x1b[33m!\x1b[0m' };
const onStep = (s) => {
  if (quiet || s.status === 'run') return;
  process.stderr.write(`${color[s.status] ?? '·'} ${s.text}${s.calls ? dim(` [${s.calls.join(', ')}]`) : ''}\n`);
};

const opts = { ...agentOptions({ useLlm: !noLlm }), onStep };
const [cmd, arg] = args;

if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log('Usage:\n  ltdd <mint|symbol> [--md out.md] [--json out.json] [--no-llm]\n  ltdd scout [--limit 8] [--json feed.json]\n  ltdd wallet <address>');
  process.exit(0);
}

try {
  if (cmd === 'scout') {
    setPacing('api.geckoterminal.com', 2100);
    const feed = await runScout({ ...opts, limit });
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(feed, null, 2));
    console.log(bold(`\nNew-pool scout · ${feed.generatedAt} · ${feed.passed}/${feed.screened} passed\n`));
    for (const r of feed.results) {
      console.log(`${r.pass ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mDROP\x1b[0m'} ${bold(r.token.symbol ?? '?')} ${dim(r.token.mint)} score ${r.score}`);
      for (const x of r.reasons.slice(0, 3)) console.log(`     ${dim('-')} ${x.title}`);
    }
  } else if (cmd === 'wallet') {
    const res = await runWalletScan(arg, { ...opts, limit });
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(res, null, 2));
    console.log(bold(`\nWallet risk scan · ${arg}\n`));
    for (const h of res.holdings) console.log(h.error ? `  ?  ${h.mint} ${dim(h.error)}` : `${String(h.score).padStart(3)}  ${bold(h.symbol)} ${h.verdict} ${dim(h.topRisks.join('; '))}`);
  } else {
    const report = await runDueDiligence(args.join(' '), opts);
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    if (mdOut) writeFileSync(mdOut, toMarkdown(report));
    const t = report.token;
    console.log(`\n${bold(`${t.name} (${t.symbol})`)}  ${dim(t.mint)}`);
    console.log(`${bold(`Safety score ${report.score}/100`)} · ${report.verdict} · ${report.ledger.length} API calls · writer: ${report.brief.writer}\n`);
    for (const s of report.brief.sections) console.log(`${bold(s.title)}\n${fillText(s.text, report, 'ansi')}\n`);
    console.log(dim(`Evidence hash: ${await evidenceHash(report)}`));
    console.log(dim('Data provided by CoinGecko (onchain via GeckoTerminal) and Solana RPC. Not financial advice.'));
  }
} catch (e) {
  console.error(`\x1b[31mError:\x1b[0m ${e.message}`);
  process.exit(1);
}
