// The fact table. A fact is a single number or flag with its provenance:
// which ledger call produced it, and the JSON path inside that response.
import { formatValue } from './format.js';

export class FactTable {
  constructor() {
    this.byKey = new Map();
  }
  /**
   * @param {string} key stable machine key, e.g. "liquidity_usd"
   * @param {object} f { label, value, fmt, call (ledger id or array), path, derivation }
   */
  set(key, f) {
    if (f.value === undefined || f.value === null || (typeof f.value === 'number' && !Number.isFinite(f.value))) return null;
    const existing = this.byKey.get(key);
    const id = existing?.id ?? `F${this.byKey.size + 1}`;
    const calls = Array.isArray(f.call) ? f.call : [f.call].filter(Boolean);
    const fact = { id, key, label: f.label, value: f.value, fmt: f.fmt ?? 'text', calls, path: f.path ?? null, derivation: f.derivation ?? null };
    fact.display = formatValue(fact);
    this.byKey.set(key, fact);
    return fact;
  }
  get(key) {
    return this.byKey.get(key);
  }
  val(key) {
    return this.byKey.get(key)?.value;
  }
  has(key) {
    return this.byKey.has(key);
  }
  list() {
    return [...this.byKey.values()];
  }
  toJSON() {
    return this.list();
  }
}

export const num = (x) => {
  if (x === null || x === undefined || x === '') return undefined;
  const n = Number(x);
  return Number.isFinite(n) ? n : undefined;
};
