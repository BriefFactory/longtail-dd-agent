import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDueDiligence, getPath, toMarkdown, evidenceHash } from '../core/index.js';
import { placeholders } from '../core/summarize.js';
import { loadFixture, replayFetch, RPC } from './helpers.js';

const bonkFx = loadFixture('bonk');
const run = (fx, opts = {}) => runDueDiligence(fx.query, { fetchImpl: replayFetch(fx, opts.patch), rpcUrl: RPC, now: fx.recordedAt, ...opts });

test('resolves a symbol to the real mint, not a clone with spoofed pool reserves', async () => {
  const r = await run(bonkFx);
  assert.equal(r.token.mint, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
  assert.equal(r.resolvedVia, 'symbol');
});

test('every placeholder in the brief and flags resolves to a fact', async () => {
  const r = await run(bonkFx);
  const keys = new Set(r.facts.map((f) => f.key));
  for (const text of [...r.brief.sections.map((s) => s.text), ...r.flags.map((f) => f.text)]) {
    for (const k of placeholders(text)) assert.ok(keys.has(k), `missing fact ${k}`);
  }
});

test('every fact points at a real ledger call, and simple JSON paths reproduce the value', async () => {
  const r = await run(bonkFx);
  const ids = new Set(r.ledger.map((c) => c.id));
  let checked = 0;
  for (const f of r.facts) {
    assert.ok(f.calls.length > 0, `${f.key} has no call`);
    for (const c of f.calls) assert.ok(ids.has(c), `${f.key} cites unknown call ${c}`);
    if (f.path && !/[*{}]/.test(f.path) && f.calls.length === 1 && !f.derivation && typeof f.value === 'number') {
      const raw = getPath(r.ledgerObj.response(f.calls[0]), f.path);
      assert.equal(Number(raw), f.value, `${f.key} does not match ${f.path}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 15, `only ${checked} facts verified by path`);
});

test('cross-checks CoinGecko security fields against the mint account', async () => {
  const r = await run(bonkFx);
  assert.ok(r.checks.length >= 2);
  assert.ok(r.checks.every((c) => c.ok));
  assert.equal(r.facts.find((f) => f.key === 'mint_authority').value, 'revoked');
});

test('flags a mismatch when the chain disagrees with CoinGecko', async () => {
  const r = await run(bonkFx, {
    patch: (key, body) => (key.includes('getAccountInfo') ? body.replace('"mintAuthority":null', '"mintAuthority":"Hack3rMintAuthority1111111111111111111111111"') : body),
  });
  const ids = r.flags.map((f) => f.id);
  assert.ok(ids.includes('mint_authority_active'));
  assert.ok(ids.includes('source_mismatch'));
  assert.ok(r.score <= 35, `score ${r.score} should be capped by a critical flag`);
});

test('Token-2022 extensions are read from chain', async () => {
  const fx = loadFixture('pyusd');
  const r = await run(fx);
  assert.equal(r.facts.find((f) => f.key === 'token_program').value, 'Token-2022');
  assert.ok(r.facts.some((f) => f.key === 't22_permanent_delegate'));
  assert.ok(r.flags.some((f) => f.id === 't22_permanent_delegate'));
  // issuer-backed stablecoin: mint authority is context, not a critical flag
  const mint = r.flags.find((f) => f.id === 'mint_authority_active');
  assert.equal(mint?.severity, 'info');
});

test('markdown export contains citations and a call ledger', async () => {
  const r = await run(bonkFx);
  const md = toMarkdown(r);
  assert.match(md, /\[F\d+\]/);
  assert.match(md, /## Call ledger/);
  assert.match(md, /api\.geckoterminal\.com\/api\/v2\/networks\/solana\/tokens/);
  assert.match(md, /Data provided by \[CoinGecko\]/);
});

test('evidence hash is deterministic for the same report', async () => {
  const r = await run(bonkFx);
  const a = await evidenceHash(r);
  const b = await evidenceHash(JSON.parse(JSON.stringify(r)));
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('API key never appears in the ledger', async () => {
  const seen = [];
  const r = await runDueDiligence('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', {
    apiKey: 'CG-SECRET-KEY-123',
    plan: 'pro',
    rpcUrl: RPC,
    fetchImpl: async (url, init) => {
      seen.push(init.headers);
      if (url.includes('solana.com')) return new Response(JSON.stringify({ result: { value: null } }));
      return new Response('{"data":{"attributes":{"name":"X","symbol":"X"}}}', { status: 200 });
    },
  });
  assert.ok(seen.some((h) => h['x-cg-pro-api-key'] === 'CG-SECRET-KEY-123'));
  assert.ok(!JSON.stringify(r).includes('CG-SECRET-KEY-123'));
});
