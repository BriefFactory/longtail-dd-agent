import { readFileSync } from 'node:fs';
import { clearCache } from '../core/index.js';

export function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
}

/** fetch() replacement that replays a recorded tape; throws on unknown requests. */
export function replayFetch(fx, patch = (key, body) => body) {
  clearCache();
  return async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url} ${init.body ?? ''}`;
    const hit = fx.tape[key];
    if (!hit) throw new Error(`No recorded response for ${key}`);
    return new Response(patch(key, hit.body), { status: hit.status, headers: { 'content-type': 'application/json' } });
  };
}

export const RPC = 'https://api.mainnet-beta.solana.com';
