import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtUsd, fmtPrice, fmtAge, isMintAddress, runScout } from '../core/index.js';
import { loadFixture, replayFetch, RPC } from './helpers.js';

test('formatters', () => {
  assert.equal(fmtUsd(1_304_870), '$1.30M');
  assert.equal(fmtUsd(42_000), '$42.0K');
  assert.equal(fmtPrice(0.000001891125), '$0.000001891');
  assert.equal(fmtAge(3), '3.0 hours');
  assert.equal(fmtAge(24 * 800), '2.2 years');
});

test('mint address detection', () => {
  assert.ok(isMintAddress('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'));
  assert.ok(!isMintAddress('BONK'));
  assert.ok(!isMintAddress('0x629E96A8Be63b9deaE7396CDB6475eacCD3FC206'));
});

test('launch scout screens recorded pools and explains every decision', async () => {
  const fx = loadFixture('scout');
  const feed = await runScout({ fetchImpl: replayFetch(fx), rpcUrl: RPC, now: fx.recordedAt, limit: 5 });
  assert.ok(feed.screened > 0);
  for (const r of feed.results) {
    assert.ok(r.token.mint);
    assert.ok(r.pass || r.reasons.length > 0, 'a dropped token must say why');
    assert.ok(r.calls.length >= 2);
  }
});
