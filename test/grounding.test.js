import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundingProblem, writeBrief } from '../core/index.js';

const report = {
  score: 62,
  verdict: 'Elevated risk',
  token: { name: 'Test', symbol: 'TST', mint: 'x' },
  flags: [],
  facts: [
    { id: 'F1', key: 'liquidity_usd', label: 'Liquidity', display: '$42.0K', value: 42000 },
    { id: 'F2', key: 'top10_pct', label: 'Top 10', display: '61.0%', value: 61 },
  ],
};

test('accepts text that cites numbers only through placeholders', () => {
  assert.equal(groundingProblem([{ title: 'Bottom line', text: 'Scores 62/100. Liquidity is {liquidity_usd} and the top 10 hold {top10_pct} over 24h.' }], report), null);
});

test('rejects a number the model wrote itself', () => {
  assert.match(groundingProblem([{ title: 'Market', text: 'Liquidity is about $40K.' }], report), /ungrounded number/);
});

test('rejects unknown fact keys', () => {
  assert.match(groundingProblem([{ title: 'Market', text: 'Volume is {volume_7d}.' }], report), /unknown fact/);
});

const fakeLlm = (content) => ({ baseUrl: 'http://llm.local/v1', model: 'test-model', fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content } }] })) });

test('an ungrounded LLM draft falls back to the deterministic writer', async () => {
  const b = await writeBrief(report, { llm: fakeLlm(JSON.stringify({ sections: [{ title: 'Bottom line', text: 'It will 10x soon.' }] })) });
  assert.equal(b.writer, 'deterministic');
  assert.match(b.rejected, /ungrounded number "10/);
});

test('a grounded LLM draft is accepted', async () => {
  const b = await writeBrief(report, { llm: fakeLlm(JSON.stringify({ sections: [{ title: 'Bottom line', text: 'Thin book: {liquidity_usd}, with the top 10 holding {top10_pct}.' }] })) });
  assert.equal(b.writer, 'llm');
});

test('an unreachable LLM falls back cleanly', async () => {
  const b = await writeBrief(report, { llm: { baseUrl: 'http://llm.local/v1', model: 'm', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } } });
  assert.equal(b.writer, 'deterministic');
});
