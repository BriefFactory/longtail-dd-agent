// Minimal Solana JSON-RPC client (no dependencies). Reads mint state directly
// from chain so CoinGecko's security fields can be cross-checked.
import { fetchJson } from './http.js';

export const DEFAULT_RPC = 'https://solana-rpc.publicnode.com';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMintAddress = (s) => BASE58.test(String(s || '').trim());

export class SolanaRpc {
  constructor(ledger, { url = DEFAULT_RPC, fetchImpl } = {}) {
    this.ledger = ledger;
    this.url = url;
    this.fetchImpl = fetchImpl;
  }

  async call(method, params, label) {
    const body = { jsonrpc: '2.0', id: 1, method, params };
    const shown = this.url.replace(/([?&](api[-_]?key|token)=)[^&]+/i, '$1***');
    const { json, call } = await fetchJson(
      this.ledger,
      { url: this.url, displayUrl: shown, method: 'POST', body, source: 'Solana RPC', label, docs: `https://solana.com/docs/rpc/http/${method.toLowerCase()}` },
      { fetchImpl: this.fetchImpl, useCache: method !== 'getLatestBlockhash' },
    );
    if (json.error) {
      const err = new Error(`${method}: ${json.error.message}`);
      err.call = call;
      throw err;
    }
    return { result: json.result, call, json };
  }

  /** Parsed mint account: authorities, supply, decimals, Token-2022 extensions. */
  async mint(mint) {
    const { result, call } = await this.call('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }], 'Mint account (authorities, supply, extensions)');
    const v = result?.value;
    if (!v) return { exists: false, call };
    const parsed = v.data?.parsed;
    const info = parsed?.info ?? {};
    return {
      exists: true,
      call,
      slot: result.context?.slot,
      owner: v.owner,
      program: v.owner === TOKEN_2022_PROGRAM ? 'Token-2022' : v.owner === TOKEN_PROGRAM ? 'SPL Token' : v.owner,
      isMint: parsed?.type === 'mint',
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null,
      supplyRaw: info.supply ?? null,
      decimals: info.decimals ?? null,
      extensions: info.extensions ?? [],
    };
  }

  async tokenAccountsByOwner(owner) {
    const out = [];
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const { result, call } = await this.call('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }], `Token accounts held by wallet (${programId === TOKEN_PROGRAM ? 'SPL' : 'Token-2022'})`);
      for (const a of result?.value ?? []) {
        const i = a.account?.data?.parsed?.info;
        if (!i) continue;
        out.push({ mint: i.mint, amount: Number(i.tokenAmount?.uiAmount ?? 0), call: call.id });
      }
    }
    return out;
  }
}
