// Number formatting shared by the web UI, CLI and memo writer.

export function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `$${(v / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  return fmtPrice(v);
}

export function fmtPrice(v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  if (v === 0) return '$0';
  if (Math.abs(v) >= 1) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
  // keep 4 significant digits for long-tail prices like 0.000001891
  return `$${Number(v.toPrecision(4)).toFixed(Math.min(20, Math.max(2, -Math.floor(Math.log10(Math.abs(v))) + 3)))}`;
}

export const fmtPct = (v, digits = 1) => (v == null || !Number.isFinite(v) ? 'n/a' : `${v.toFixed(digits)}%`);
export const fmtSignedPct = (v, digits = 1) => (v == null || !Number.isFinite(v) ? 'n/a' : `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`);
export const fmtInt = (v) => (v == null || !Number.isFinite(v) ? 'n/a' : Math.round(v).toLocaleString('en-US'));
export const fmtRatio = (v) => (v == null || !Number.isFinite(v) ? 'n/a' : `${v >= 10 ? v.toFixed(0) : v.toFixed(2)}x`);

export function fmtAge(hours) {
  if (hours == null || !Number.isFinite(hours)) return 'n/a';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} minutes`;
  if (hours < 48) return `${hours.toFixed(1)} hours`;
  const d = hours / 24;
  if (d < 60) return `${Math.round(d)} days`;
  if (d < 730) return `${(d / 30.44).toFixed(1)} months`;
  return `${(d / 365.25).toFixed(1)} years`;
}

export function shortAddr(a) {
  return a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

export function formatValue(fact) {
  const v = fact.value;
  switch (fact.fmt) {
    case 'usd':
      return fmtUsd(v);
    case 'price':
      return fmtPrice(v);
    case 'pct':
      return fmtPct(v);
    case 'spct':
      return fmtSignedPct(v);
    case 'int':
      return fmtInt(v);
    case 'ratio':
      return fmtRatio(v);
    case 'age':
      return fmtAge(v);
    case 'bool':
      return v ? 'yes' : 'no';
    case 'authority':
      return v === 'revoked' || v === 'none set' ? v : shortAddr(v);
    case 'addr':
      return v ? shortAddr(v) : 'none (revoked)';
    default:
      return v == null ? 'n/a' : String(v);
  }
}
