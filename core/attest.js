// Attestation: a SHA-256 fingerprint of the report's evidence, small enough to
// publish in a Solana Memo transaction so anyone can later prove which data a
// brief was based on and when.
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export function canonicalEvidence(report) {
  return {
    v: 1,
    mint: report.token.mint,
    generatedAt: report.generatedAt,
    score: report.score,
    verdict: report.verdict,
    flags: report.flags.map((f) => f.id),
    facts: report.facts.map((f) => [f.key, f.value]),
    calls: report.ledger.map((c) => [c.method, c.url, c.body?.method ?? null, c.at, c.status]),
  };
}

export async function evidenceHash(report) {
  const data = new TextEncoder().encode(JSON.stringify(canonicalEvidence(report)));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function memoText(report) {
  return `LongTailDD v1 ${report.token.mint} score=${report.score} sha256=${await evidenceHash(report)}`;
}
