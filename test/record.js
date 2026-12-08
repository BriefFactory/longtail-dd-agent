#!/usr/bin/env node
// Records live API responses into a fixture so tests run offline and deterministically.
//   node test/record.js <name> <query>        (due diligence)
//   node test/record.js scout                 (launch scout)
import { writeFileSync } from 'node:fs';
import { runDueDiligence, runScout, clearCache } from '../core/index.js';

const [name, query] = process.argv.slice(2);
const tape = {};
const recordingFetch = async (url, init = {}) => {
  const res = await fetch(url, init);
  const text = await res.text();
  tape[`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`] = { status: res.status, body: text };
  return new Response(text, { status: res.status, headers: res.headers });
};
const now = Date.now();
const opts = { fetchImpl: recordingFetch, rpcUrl: 'https://api.mainnet-beta.solana.com', now };
if (name === 'scout') await runScout({ ...opts, limit: 5 });
else await runDueDiligence(query, opts);
writeFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), JSON.stringify({ recordedAt: now, query, tape }));
console.log(`recorded ${Object.keys(tape).length} responses → test/fixtures/${name}.json`);
