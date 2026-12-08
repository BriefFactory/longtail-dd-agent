#!/usr/bin/env node
// Minimal MCP server over stdio (no SDK dependency). Lets any MCP client
// (Claude Code, Cursor, Codex, Solana Agent Kit bridges) call the agent as a tool.
//   claude mcp add longtail-dd -- node /path/to/cli/mcp.js
import { createInterface } from 'node:readline';
import { loadEnv, agentOptions } from './env.js';
import { runDueDiligence, runScout, runWalletScan, toMarkdown } from '../core/index.js';

loadEnv();
const opts = agentOptions();

const TOOLS = [
  {
    name: 'token_due_diligence',
    description: 'Cited risk and opportunity brief for a Solana token. Every figure carries a [F#] citation to the exact CoinGecko API call or Solana RPC read behind it.',
    inputSchema: { type: 'object', properties: { token: { type: 'string', description: 'Solana mint address or symbol (e.g. JUP)' } }, required: ['token'] },
  },
  {
    name: 'scout_new_launches',
    description: 'Screen Solana tokens launched this week that are trending on CoinGecko; returns which pass the rulebook and why the rest were dropped.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'How many tokens to screen (default 8)' } } },
  },
  {
    name: 'wallet_risk_scan',
    description: 'Score every token held by a Solana wallet, riskiest first.',
    inputSchema: { type: 'object', properties: { wallet: { type: 'string' } }, required: ['wallet'] },
  },
];

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function callTool(name, args) {
  if (name === 'token_due_diligence') {
    const r = await runDueDiligence(args.token, opts);
    return toMarkdown(r);
  }
  if (name === 'scout_new_launches') {
    const f = await runScout({ ...opts, limit: args.limit ?? 8 });
    return [`Launch scout ${f.generatedAt}: ${f.passed}/${f.screened} passed`, ...f.results.map((r) => `- ${r.pass ? 'PASS' : 'DROP'} ${r.token.symbol} (${r.token.mint}) score ${r.score}: ${r.reasons.map((x) => x.title).join('; ') || 'no blocking risks'}`)].join('\n');
  }
  if (name === 'wallet_risk_scan') {
    const w = await runWalletScan(args.wallet, opts);
    return [`Wallet ${w.wallet}`, ...w.holdings.map((h) => (h.error ? `- ${h.mint}: ${h.error}` : `- ${h.symbol} score ${h.score} (${h.verdict}): ${h.topRisks.join('; ') || 'no major risks'}`))].join('\n');
  }
  throw new Error(`Unknown tool ${name}`);
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'longtail-dd-agent', version: '1.0.0' } } });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      try {
        const text = await callTool(params.name, params.arguments ?? {});
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true } });
      }
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
});
