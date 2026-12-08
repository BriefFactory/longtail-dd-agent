import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, RULES } from '../core/index.js';
import { FactTable } from '../core/facts.js';

function table(values) {
  const t = new FactTable();
  for (const [k, v] of Object.entries(values)) t.set(k, { label: k, value: v, call: 'C1', fmt: typeof v === 'number' ? 'int' : 'text' });
  return t;
}

test('a classic rug profile scores as extreme risk', () => {
  const ev = evaluate(table({ mint_authority: 'AuthAuthAuthAuthAuthAuthAuthAuthAuthAuth', freeze_authority: 'revoked', liquidity_usd: 4200, trading_age_hours: 3, top10_pct: 78, dev_holding_pct: 22, holders_count: 140, socials: 'none' }));
  const ids = ev.flags.map((f) => f.id);
  for (const id of ['mint_authority_active', 'thin_liquidity', 'brand_new', 'holder_concentration', 'dev_holding', 'few_holders', 'no_links']) assert.ok(ids.includes(id), id);
  assert.equal(ev.verdict, 'Extreme risk');
  assert.ok(ev.score < 25);
});

test('a seasoned, deep, renounced token scores as lower risk', () => {
  const ev = evaluate(table({ mint_authority: 'revoked', freeze_authority: 'revoked', liquidity_usd: 5_000_000, main_pool_share_pct: 40, trading_age_hours: 24 * 400, top10_pct: 18, holders_count: 250_000, cg_rank: 120, source_mismatches: 0 }));
  assert.equal(ev.verdict, 'Lower risk');
  assert.ok(ev.flags.some((f) => f.id === 'authorities_revoked'));
  assert.ok(!ev.flags.some((f) => f.kind === 'risk'));
});

test('rules only fire when all of their facts exist', () => {
  const ev = evaluate(table({}));
  assert.equal(ev.flags.length, 0);
  assert.equal(ev.coverage, 0);
});

test('every rule references facts and has a unique id', () => {
  const ids = new Set();
  for (const r of RULES) {
    assert.ok(!ids.has(r.id), `duplicate ${r.id}`);
    ids.add(r.id);
    assert.ok(r.facts.length > 0);
    for (const m of r.text.matchAll(/\{([a-z0-9_]+)\}/g)) assert.ok(r.facts.includes(m[1]), `${r.id} uses {${m[1]}} without declaring it`);
  }
});

test('issuer-backed assets downgrade authority flags to context', () => {
  const ev = evaluate(table({ mint_authority: 'IssuerIssuerIssuerIssuerIssuerIssuer1111' }), { token: { categories: ['Stablecoins'] } });
  assert.equal(ev.flags.find((f) => f.id === 'mint_authority_active').severity, 'info');
});
