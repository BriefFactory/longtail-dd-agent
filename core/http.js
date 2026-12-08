// HTTP layer with a provenance ledger. Every network call the agent makes is
// recorded here, and every fact in a report points back to one of these entries.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Ledger {
  constructor() {
    this.calls = [];
    this._responses = new Map();
  }
  add(entry, response) {
    const id = `C${this.calls.length + 1}`;
    const rec = { id, ...entry };
    this.calls.push(rec);
    if (response !== undefined) this._responses.set(id, response);
    return rec;
  }
  get(id) {
    return this.calls.find((c) => c.id === id);
  }
  response(id) {
    return this._responses.get(id);
  }
  toJSON() {
    return this.calls;
  }
}

// Per-host pacing plus retry on 429/5xx. GeckoTerminal's public API allows
// about 30 calls per minute, so the agent stays polite by default.
const lastCallAt = new Map();
const MIN_GAP_MS = { 'api.geckoterminal.com': 350, 'api.coingecko.com': 1200 };

/** Change the minimum gap between calls to a host (batch jobs use ~2.1s for GeckoTerminal's 30/min). */
export function setPacing(host, ms) {
  MIN_GAP_MS[host] = ms;
}

async function pace(host) {
  const gap = MIN_GAP_MS[host] ?? 150;
  const last = lastCallAt.get(host) ?? 0;
  const wait = last + gap - Date.now();
  lastCallAt.set(host, Math.max(Date.now(), last + gap));
  if (wait > 0) await sleep(wait);
}

const cache = new Map();
const CACHE_TTL_MS = 60_000;

/**
 * Fetch JSON and record it in the ledger.
 * @param {Ledger} ledger
 * @param {object} req { url, displayUrl, method, body, headers, source, label, docs }
 */
export async function fetchJson(ledger, req, { fetchImpl = globalThis.fetch, retries = 3, useCache = true } = {}) {
  const { url, method = 'GET', body, headers = {}, source, label, docs } = req;
  const displayUrl = req.displayUrl ?? url;
  const cacheKey = `${method} ${url} ${body ? JSON.stringify(body) : ''}`;
  const started = Date.now();
  const at = new Date().toISOString();

  if (useCache && cache.has(cacheKey)) {
    const hit = cache.get(cacheKey);
    if (Date.now() - hit.t < CACHE_TTL_MS) {
      const rec = ledger.add({ source, label, method, url: displayUrl, body, docs, status: 200, ms: 0, at: hit.at, cached: true }, hit.json);
      return { json: hit.json, call: rec };
    }
  }

  const host = new URL(url).host;
  let attempt = 0;
  let lastErr;
  while (attempt <= retries) {
    await pace(host);
    try {
      const res = await fetchImpl(url, {
        method,
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers?.get?.('retry-after'));
        // 429s on the public tier clear within the rate window, so back off harder for them.
        const base = res.status === 429 ? 4000 : 1500;
        const backoff = Number.isFinite(ra) && ra > 0 ? ra * 1000 : base * 2 ** attempt;
        lastErr = new Error(`HTTP ${res.status} from ${host}`);
        attempt += 1;
        if (attempt <= retries) await sleep(Math.min(backoff, 30_000));
        continue;
      }
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text.slice(0, 500) };
      }
      const rec = ledger.add(
        { source, label, method, url: displayUrl, body, docs, status: res.status, ms: Date.now() - started, at, bytes: text.length },
        json,
      );
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${host}`);
        err.status = res.status;
        err.call = rec;
        err.json = json;
        throw err;
      }
      if (useCache) cache.set(cacheKey, { t: Date.now(), json, at });
      return { json, call: rec };
    } catch (e) {
      if (e.call) throw e;
      lastErr = e;
      attempt += 1;
      if (attempt <= retries) await sleep(800 * attempt);
    }
  }
  const rec = ledger.add({ source, label, method, url: displayUrl, body, docs, status: 0, ms: Date.now() - started, at, error: String(lastErr?.message ?? lastErr) });
  const err = new Error(`${label ?? url}: ${lastErr?.message ?? 'request failed'}`);
  err.call = rec;
  throw err;
}

export function clearCache() {
  cache.clear();
}

/** Read a dotted/bracket JSON path such as data.attributes.holders.count or included[0].id */
export function getPath(obj, path) {
  if (!path) return obj;
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}
