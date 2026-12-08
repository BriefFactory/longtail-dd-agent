// Tiny .env loader (no dependency) and option builder shared by CLI tools.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnv(file = resolve(process.cwd(), '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export function agentOptions({ useLlm = true } = {}) {
  const e = process.env;
  const llm = useLlm && e.LLM_BASE_URL && e.LLM_MODEL ? { baseUrl: e.LLM_BASE_URL, model: e.LLM_MODEL, apiKey: e.LLM_API_KEY || '' } : undefined;
  return {
    apiKey: e.COINGECKO_API_KEY || '',
    plan: e.COINGECKO_API_PLAN || (e.COINGECKO_API_KEY ? 'demo' : undefined),
    // Node is not subject to browser CORS, so the official public endpoint works for every method.
    rpcUrl: e.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    llm,
  };
}
