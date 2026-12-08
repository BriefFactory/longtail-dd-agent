import {
  runDueDiligence, runScout, createContext, toMarkdown, memoText, evidenceHash, getPath, RULES, fetchJson, Ledger,
  fmtUsd, fmtAge, fmtSignedPct, fmtPrice, shortAddr, DEFAULT_RPC, MEMO_PROGRAM_ID,
} from './core/index.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const settings = {
  get apiKey() { return sessionStorage.getItem('cgKey') || ''; },
  get plan() { return sessionStorage.getItem('cgPlan') || 'demo'; },
  get rpcUrl() { return localStorage.getItem('rpcUrl') || DEFAULT_RPC; },
};

let current = null; // { report, ctx }

/* ---------------- views ---------------- */
function show(view) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  $$('.view').forEach((v) => (v.hidden = v.id !== `view-${view}`));
  if (view === 'scout') loadFeed();
  if (view === 'how') renderRulebook();
  const u = new URL(location.href);
  if (view === 'analyze') u.searchParams.delete('view'); else u.searchParams.set('view', view);
  history.replaceState(null, '', u);
}
$$('.tab').forEach((t) => t.addEventListener('click', () => show(t.dataset.view)));

/* ---------------- analyze ---------------- */
const STEP_LABELS = { resolve: 'Resolve', market: 'Market', security: 'Holders & security', onchain: 'Solana', crosscheck: 'Cross-check', history: 'Price history', flow: 'Order flow', profile: 'CoinGecko profile', score: 'Score', write: 'Write' };

function traceRow(s) {
  const ic = s.status === 'done' ? '✓' : s.status === 'warn' ? '!' : '';
  return `<span class="ic ${s.status}">${ic}</span><span><b>${esc(STEP_LABELS[s.step] ?? s.step)}</b> · ${esc(s.text)}</span><span class="calls">${s.calls ? esc(s.calls.join(' ')) : ''}</span>`;
}

async function analyze(query) {
  query = String(query || '').trim();
  if (!query) return;
  $('#q').value = query;
  $('#error').hidden = true;
  $('#report').hidden = true;
  closeDrawer();
  const tp = $('#tracePanel');
  tp.hidden = false;
  tp.classList.remove('collapsed');
  const list = $('#trace');
  list.innerHTML = '';
  const started = performance.now();
  $('#traceMeta').textContent = settings.apiKey ? `CoinGecko ${settings.plan} key` : 'Public CoinGecko onchain API · no key';
  const rows = new Map();
  const onStep = (s) => {
    let li = rows.get(s.step);
    if (!li || li.dataset.status !== 'run') {
      li = document.createElement('li');
      list.appendChild(li);
      rows.set(s.step, li);
    }
    li.dataset.status = s.status;
    li.innerHTML = traceRow(s);
  };
  const btn = $('#goBtn');
  btn.disabled = true;
  btn.textContent = 'Analyzing…';
  const u = new URL(location.href);
  u.searchParams.set('t', query);
  u.searchParams.delete('view');
  history.replaceState(null, '', u);
  try {
    const ctx = createContext({ apiKey: settings.apiKey, plan: settings.plan, rpcUrl: settings.rpcUrl });
    const report = await runDueDiligence(query, { ctx, onStep });
    current = { report, ctx };
    $('#traceMeta').textContent = `${report.ledger.length} API calls · ${((performance.now() - started) / 1000).toFixed(1)}s · ${report.dataPlan === 'public' ? 'no API key' : `${report.dataPlan} key`}`;
    renderReport(report);
  } catch (e) {
    $('#error').textContent = e.message;
    $('#error').hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze';
  }
}

$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  analyze($('#q').value);
});
$$('#examples .chip[data-q]').forEach((c) => c.addEventListener('click', () => analyze(c.dataset.q)));

/* ---------------- rendering helpers ---------------- */
function factsByKey(report) {
  return new Map(report.facts.map((f) => [f.key, f]));
}
function cite(f) {
  if (!f) return '<span class="muted">n/a</span>';
  return `<button class="cite" data-fact="${esc(f.key)}" title="${esc(f.label)} · click for evidence">${esc(f.display)}<sup>${esc(f.id)}</sup></button>`;
}
function fill(text, fm) {
  // Escape text first, then swap placeholders for citation chips.
  return esc(text).replace(/\{([a-z0-9_]+)\}/g, (m, k) => (fm.has(k) ? cite(fm.get(k)) : m));
}
function scoreColor(score) {
  return score >= 75 ? 'var(--green)' : score >= 50 ? 'var(--amber)' : score >= 25 ? '#ff8a5c' : 'var(--red)';
}

function ring(score) {
  const r = 42;
  const c = 2 * Math.PI * r;
  return `<div class="score-ring"><svg width="96" height="96" viewBox="0 0 96 96"><circle cx="48" cy="48" r="${r}" fill="none" stroke="#1d2530" stroke-width="8"/><circle cx="48" cy="48" r="${r}" fill="none" stroke="${scoreColor(score)}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(score / 100) * c} ${c}"/></svg><div class="num"><div><b>${score}</b><span>/ 100</span></div></div></div>`;
}

function priceChart(candles) {
  if (!candles?.length || candles.length < 2) return '<p class="muted small">No candle data.</p>';
  const W = 700, H = 200, padB = 34, padT = 8;
  const closes = candles.map((k) => k.c);
  const lo = Math.min(...candles.map((k) => k.l)), hi = Math.max(...candles.map((k) => k.h));
  const vmax = Math.max(...candles.map((k) => k.v)) || 1;
  const x = (i) => (i / (candles.length - 1)) * W;
  const y = (v) => padT + (1 - (v - lo) / (hi - lo || 1)) * (H - padB - padT);
  const line = closes.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const area = `${line}L${W},${H - padB}L0,${H - padB}Z`;
  const up = closes[closes.length - 1] >= closes[0];
  const col = up ? '#2fd17f' : '#ff5c7a';
  const bw = Math.max(1, W / candles.length - 1);
  const bars = candles.map((k, i) => `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(H - (k.v / vmax) * 28).toFixed(1)}" width="${bw.toFixed(1)}" height="${((k.v / vmax) * 28).toFixed(1)}" fill="#2a3442"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>${bars}<path d="${area}" fill="url(#ar)"/><path d="${line}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

const fmtTime = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function renderReport(r) {
  const fm = factsByKey(r);
  const t = r.token;
  const risks = r.flags.filter((f) => f.kind === 'risk');
  const strengths = r.flags.filter((f) => f.kind === 'strength');
  const opps = r.flags.filter((f) => f.kind === 'opportunity');
  const showSym = t.symbol && t.symbol.toLowerCase() !== String(t.name).toLowerCase();
  const badges = [
    fm.get('token_program') ? `<span class="badge ${fm.get('token_program').value === 'Token-2022' ? 't22' : ''}">${esc(fm.get('token_program').value)}</span>` : '',
    fm.get('cg_rank') ? `<span class="badge cg">CoinGecko #${esc(fm.get('cg_rank').display)}</span>` : t.coingeckoId ? '<span class="badge cg">Listed on CoinGecko</span>' : '<span class="badge">Not listed on CoinGecko</span>',
    fm.get('gt_verified')?.value ? '<span class="badge ok">GeckoTerminal verified</span>' : '',
    r.resolvedVia === 'symbol' ? `<span class="badge">Resolved from “${esc(r.query)}”</span>` : '',
  ].join('');

  const flagHtml = (f) => `<div class="flag ${esc(f.kind === 'risk' ? f.severity : f.kind)}"><div class="bar"></div><div><div class="flag-t">${f.kind === 'risk' ? `<span class="sev ${esc(f.severity)}">${esc(f.severity)}</span>` : ''}${esc(f.title)}</div><p>${fill(f.text, fm)}</p></div></div>`;

  const metric = (label, key) => (fm.has(key) ? `<div class="metric"><div class="l">${esc(label)}</div><div class="v">${cite(fm.get(key))}</div></div>` : '');

  const holderSeg = [
    ['top10_pct', '#ff5c7a', 'Top 10'],
    ['top11_20_pct', '#f7b23b', '11 to 20'],
    ['top21_40_pct', '#5aa9ff', '21 to 40'],
    ['rest_pct', '#2fd17f', 'Everyone else'],
  ].filter(([k]) => fm.has(k));

  const brief = r.brief.sections
    .map((s, i) => `<div class="${i === 0 ? 'bottom' : ''}"><h4>${esc(s.title)}</h4><p>${fill(s.text, fm)}</p></div>`)
    .join('');

  const callById = new Map(r.ledger.map((c) => [c.id, c]));

  $('#report').innerHTML = `
    <div class="card head-card">
      ${t.image ? `<img class="token-img" src="${esc(t.image)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'token-img',textContent:'${esc((t.symbol || '?').slice(0, 2))}'}))"/>` : `<div class="token-img">${esc((t.symbol || '?').slice(0, 2))}</div>`}
      <div>
        <div class="token-name">${esc(t.name)} ${showSym ? `<span class="sym">${esc(t.symbol)}</span>` : ''}</div>
        <div class="badges">${badges}</div>
        <div class="mint-line"><span>${esc(t.mint)}</span><button class="copy" data-copy="${esc(t.mint)}" title="Copy mint">Copy</button>
          <a href="https://solscan.io/token/${esc(t.mint)}" target="_blank" rel="noopener">Solscan ↗</a>
          <a href="https://www.geckoterminal.com/solana/tokens/${esc(t.mint)}" target="_blank" rel="noopener">GeckoTerminal ↗</a>
          ${t.coingeckoUrl ? `<a href="${esc(t.coingeckoUrl)}" target="_blank" rel="noopener">CoinGecko ↗</a>` : ''}
        </div>
      </div>
      <div class="score">${ring(r.score)}<div><div class="verdict" style="color:${scoreColor(r.score)}">${esc(r.verdict)}</div><div class="verdict-sub">${risks.length} risk flags · ${strengths.length} strengths · ${r.facts.length} cited facts</div></div></div>
    </div>

    <div class="report-grid">
      <div class="stack">
        <div class="card brief">
          <div class="card-h"><h3>Analyst brief</h3><span class="writer-tag">${r.brief.writer === 'llm' ? `LLM (${esc(r.brief.model)}), grounding-checked` : 'Deterministic writer · zero hallucination surface'}</span></div>
          ${brief}
        </div>
        <div class="card">
          <div class="card-h"><h3>Red flags</h3><span class="sub">${risks.length ? 'sorted by severity' : 'none fired'}</span></div>
          <div class="flags">${risks.map(flagHtml).join('') || '<p class="muted small">No rule in the rulebook fired for this token.</p>'}</div>
        </div>
        <div class="card">
          <div class="card-h"><h3>Strengths and opportunity</h3></div>
          <div class="flags">
            ${strengths.map(flagHtml).join('')}
            ${opps.map(flagHtml).join('')}
            ${strengths.length + opps.length ? '' : '<p class="muted small">Nothing notable.</p>'}
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3>Price, main pool</h3><span class="sub">${esc(r.candleTimeframe ?? '')} candles · ${cite(fm.get('window_change_pct'))}</span></div>
          ${priceChart(r.candles)}
          ${r.candles?.length ? `<div class="chart-legend"><span>${fmtTime(r.candles[0].t * 1000)}</span><span>low ${fmtPrice(Math.min(...r.candles.map((k) => k.l)))} · high ${fmtPrice(Math.max(...r.candles.map((k) => k.h)))}</span><span>${fmtTime(r.candles[r.candles.length - 1].t * 1000)}</span></div>` : ''}
        </div>
        <div class="card">
          <div class="card-h"><h3>Pools</h3><span class="sub">top pools by liquidity</span></div>
          <table><thead><tr><th>Pool</th><th>DEX</th><th class="num">Liquidity</th><th class="num">24h volume</th><th class="num">24h</th><th class="num">Age</th></tr></thead><tbody>
          ${r.pools.map((p) => `<tr><td><a href="https://www.geckoterminal.com/solana/pools/${esc(p.address)}" target="_blank" rel="noopener">${esc(p.name)}</a></td><td>${esc(p.dex)}</td><td class="num">${fmtUsd(p.liquidity)}</td><td class="num">${fmtUsd(p.volume24)}</td><td class="num">${fmtSignedPct(p.change24h)}</td><td class="num">${fmtAge(p.ageHours)}</td></tr>`).join('')}
          </tbody></table>
        </div>
      </div>

      <div class="stack">
        <div class="card">
          <div class="card-h"><h3>Key numbers</h3><span class="sub">click any value for its source</span></div>
          <div class="metrics">
            ${metric('Price', 'price_usd')}${metric('Liquidity', 'liquidity_usd')}${metric('24h volume', 'volume_24h_usd')}${metric('FDV', 'fdv_usd')}
            ${metric('Holders', 'holders_count')}${metric('Oldest pool', 'trading_age_hours')}${metric('24h change', 'change_24h_pct')}${metric('Liquidity / FDV', 'liq_to_fdv_pct')}
          </div>
        </div>
        ${holderSeg.length ? `<div class="card">
          <div class="card-h"><h3>Holder concentration</h3><span class="sub">${cite(fm.get('holders_count'))} holders</span></div>
          <div class="holders-bar">${holderSeg.map(([k, c]) => `<span style="width:${Math.max(0, fm.get(k).value)}%;background:${c}"></span>`).join('')}</div>
          <div class="legend">${holderSeg.map(([k, c, l]) => `<div><i style="background:${c}"></i>${esc(l)} ${cite(fm.get(k))}</div>`).join('')}</div>
        </div>` : ''}
        <div class="card">
          <div class="card-h"><h3>CoinGecko vs Solana</h3><span class="sub">cross-source check</span></div>
          ${r.checks.length ? `<table><thead><tr><th>Field</th><th>CoinGecko</th><th>Chain</th><th></th></tr></thead><tbody>${r.checks.map((c) => `<tr><td>${esc(c.label)}</td><td>${cite(fm.get(c.facts[0]))}</td><td>${cite(fm.get(c.facts[1]))}</td><td class="${c.ok ? 'ok-t' : 'bad-t'}">${c.ok ? '✓ match' : '✕ differs'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Not enough data to compare.</p>'}
          <div class="metrics" style="margin-top:12px">${metric('Mint authority', 'mint_authority')}${metric('Freeze authority', 'freeze_authority')}${metric('Permanent delegate', 't22_permanent_delegate')}${metric('Transfer fee (bps)', 't22_transfer_fee_bps')}</div>
        </div>
        <div class="card">
          <div class="card-h"><h3>Share and attest</h3></div>
          <div class="actions">
            <button class="ghost small" id="dlMd">⬇ Markdown</button>
            <button class="ghost small" id="dlJson">⬇ JSON</button>
            <button class="ghost small" id="copyLink">Copy link</button>
            <button class="ghost small" id="attest">◎ Attest on Solana</button>
          </div>
          <div class="attest-box" id="attestBox">Evidence hash: computing…</div>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:20px">
      <div class="card-h"><h3>Evidence ledger</h3><span class="sub">every request the agent made · click a row for the raw response</span></div>
      <div style="overflow:auto"><table class="ledger"><thead><tr><th>#</th><th>Source</th><th>Request</th><th>What for</th><th class="num">Status</th><th class="num">ms</th></tr></thead><tbody>
      ${r.ledger.map((c) => `<tr data-call="${esc(c.id)}"><td>${esc(c.id)}</td><td><span class="src ${c.source.startsWith('Solana') ? 'sol' : 'cg'}">${esc(c.source.startsWith('Solana') ? 'Solana RPC' : c.source.includes('GeckoTerminal') ? 'CoinGecko onchain' : c.source)}</span></td><td class="url">${esc(c.method)} ${esc(c.url)}${c.body ? ` · ${esc(c.body.method)}` : ''}</td><td>${esc(c.label)}</td><td class="num">${esc(c.status)}</td><td class="num">${esc(c.ms)}${c.cached ? ' (cache)' : ''}</td></tr>`).join('')}
      </tbody></table></div>
      ${r.notes.length ? `<p class="muted small">Notes: ${esc(r.notes.join(' · '))}</p>` : ''}
    </div>`;
  $('#report').hidden = false;
  $('#tracePanel').classList.add('collapsed');
  $('#tracePanel .card-h').onclick = () => $('#tracePanel').classList.toggle('collapsed');

  evidenceHash(r).then((h) => ($('#attestBox').innerHTML = `Evidence hash (SHA-256 of every fact and call): <span style="color:var(--text)">${h}</span>`));
  $('#dlMd').onclick = () => download(`${t.symbol || 'token'}-dd.md`, toMarkdown(r), 'text/markdown');
  $('#dlJson').onclick = () => download(`${t.symbol || 'token'}-dd.json`, JSON.stringify(r, null, 2), 'application/json');
  $('#copyLink').onclick = () => copy(location.href, $('#copyLink'));
  $('#attest').onclick = () => attest(r);
  $$('.ledger tr[data-call]').forEach((tr) => tr.addEventListener('click', () => showRaw(tr.dataset.call)));
  void callById;
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function copy(text, btn) {
  navigator.clipboard?.writeText(text);
  if (btn) {
    const o = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = o), 1200);
  }
}
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) copy(c.dataset.copy, null);
  const f = e.target.closest('.cite');
  if (f && current) openEvidence(f.dataset.fact, f);
});

/* ---------------- evidence drawer ---------------- */
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').hidden = true;
  $$('.cite.active').forEach((x) => x.classList.remove('active'));
}
$('#drawerClose').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeDrawer());

const simplePath = (p) => p && !/[*{}]/.test(p) && !/\[[a-zA-Z]/.test(p);

function openEvidence(key, el) {
  const { report, ctx } = current;
  const f = report.facts.find((x) => x.key === key);
  if (!f) return;
  $$('.cite.active').forEach((x) => x.classList.remove('active'));
  $$(`.cite[data-fact="${CSS.escape(key)}"]`).forEach((x) => x.classList.add('active'));
  const calls = f.calls.map((id) => report.ledger.find((c) => c.id === id)).filter(Boolean);
  const raw = calls[0] ? ctx.ledger.response(calls[0].id) : undefined;
  const at = simplePath(f.path) && raw !== undefined ? getPath(raw, f.path) : undefined;
  $('#drawerTitle').textContent = `${f.id} · ${f.label}`;
  $('#drawerBody').innerHTML = `
    <div class="muted small">${esc(f.label)}</div>
    <div class="ev-value">${esc(f.display)}</div>
    <dl class="kv">
      <dt>Raw value</dt><dd class="mono">${esc(JSON.stringify(f.value))}</dd>
      ${f.path ? `<dt>JSON path</dt><dd class="mono">${esc(f.path)}</dd>` : ''}
      ${f.derivation ? `<dt>Derived as</dt><dd>${esc(f.derivation)}</dd>` : ''}
      ${calls.map((c) => `
        <dt>Call ${esc(c.id)}</dt><dd><span class="src ${c.source.startsWith('Solana') ? 'sol' : 'cg'}">${esc(c.source)}</span><br/>
        <span class="mono">${esc(c.method)} ${c.method === 'GET' && report.dataPlan === 'public' ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.url)}</a>` : esc(c.url)}</span>
        ${c.body ? `<pre class="json">${esc(JSON.stringify(c.body, null, 2))}</pre>` : ''}
        <div class="muted small">HTTP ${esc(c.status)} · ${esc(c.ms)} ms · fetched ${esc(new Date(c.at).toLocaleString())}${c.docs ? ` · <a href="${esc(c.docs)}" target="_blank" rel="noopener">API docs</a>` : ''}</div></dd>`).join('')}
    </dl>
    ${at !== undefined ? `<div class="muted small">Value at that path in the response:</div><pre class="json">${esc(JSON.stringify(at, null, 2))}</pre>` : ''}
    <button class="primary" id="reverify" ${simplePath(f.path) && calls.length === 1 ? '' : 'disabled title="Derived from several fields; re-run the analysis to recompute"'}>Re-fetch and verify</button>
    <div id="verifyOut"></div>`;
  $('#drawer').classList.add('open');
  $('#scrim').hidden = false;
  $('#reverify').onclick = () => reverify(f, calls[0]);
  void el;
}

async function reverify(f, call) {
  const out = $('#verifyOut');
  out.innerHTML = '<div class="verify-result">Re-fetching…</div>';
  try {
    const { ctx } = current;
    const ledger = new Ledger();
    const headers = call.source.startsWith('Solana') ? {} : ctx.cg._headers();
    const url = call.source.startsWith('Solana') ? ctx.rpc.url : call.url;
    const { json } = await fetchJson(ledger, { url, method: call.method, body: call.body, headers, source: call.source, label: 're-verify' }, { useCache: false });
    const now = getPath(json, f.path);
    const was = getPath(ctx.ledger.response(call.id), f.path);
    let msg;
    if (JSON.stringify(now) === JSON.stringify(was)) msg = `<span class="ok-t">✓ Exact match.</span> The live API still returns <span class="mono">${esc(JSON.stringify(now))}</span>.`;
    else if (Number.isFinite(Number(now)) && Number.isFinite(Number(was)) && Number(was) !== 0) {
      const d = ((Number(now) - Number(was)) / Math.abs(Number(was))) * 100;
      msg = `${Math.abs(d) < 2 ? '<span class="ok-t">✓ Consistent.</span>' : '<span class="bad-t">Changed.</span>'} Live value is <span class="mono">${esc(JSON.stringify(now))}</span> (${d > 0 ? '+' : ''}${d.toFixed(2)}% since the brief; markets move).`;
    } else msg = `<span class="bad-t">Changed.</span> Live value is <span class="mono">${esc(JSON.stringify(now))}</span>, brief used <span class="mono">${esc(JSON.stringify(was))}</span>.`;
    out.innerHTML = `<div class="verify-result">${msg}<div class="muted small">Re-fetched ${esc(new Date().toLocaleTimeString())}</div></div>`;
  } catch (e) {
    out.innerHTML = `<div class="verify-result bad-t">Re-fetch failed: ${esc(e.message)}</div>`;
  }
}

function showRaw(id) {
  const { report, ctx } = current;
  const c = report.ledger.find((x) => x.id === id);
  const raw = ctx.ledger.response(id);
  let text = JSON.stringify(raw, null, 2) ?? 'no body';
  if (text.length > 30000) text = `${text.slice(0, 30000)}\n… truncated (${text.length.toLocaleString()} chars)`;
  $('#modalBody').innerHTML = `<h3>${esc(c.id)} · ${esc(c.label)}</h3><p class="mono muted">${esc(c.method)} ${esc(c.url)}</p><pre class="json" style="max-height:60vh">${esc(text)}</pre>`;
  $('#modal').showModal();
}

/* ---------------- attestation ---------------- */
async function attest(report) {
  const memo = await memoText(report);
  const provider = window.phantom?.solana ?? window.solflare ?? window.solana;
  if (!provider) {
    $('#modalBody').innerHTML = `<h3>Attest this brief on Solana</h3><p class="muted">Writes the evidence hash to Solana using the Memo program (${MEMO_PROGRAM_ID.slice(0, 6)}…), signed by your wallet. Cost: one network fee, about 0.000005 SOL. Anyone can later recompute the hash from the JSON export to prove what this brief was based on.</p><p>No Solana wallet was detected in this browser. Install Phantom, Solflare or Backpack and reload.</p><pre class="json">${esc(memo)}</pre>`;
    $('#modal').showModal();
    return;
  }
  const box = $('#attestBox');
  try {
    box.textContent = 'Connecting wallet…';
    const { publicKey } = await provider.connect();
    box.textContent = 'Building memo transaction…';
    const web3 = await import('https://esm.sh/@solana/web3.js@1.98.0');
    const conn = new web3.Connection(settings.rpcUrl, 'confirmed');
    const payer = new web3.PublicKey(publicKey.toString());
    const { blockhash } = await conn.getLatestBlockhash();
    const tx = new web3.Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
      new web3.TransactionInstruction({ programId: new web3.PublicKey(MEMO_PROGRAM_ID), keys: [{ pubkey: payer, isSigner: true, isWritable: false }], data: new TextEncoder().encode(memo) }),
    );
    box.textContent = 'Waiting for your signature…';
    const { signature } = await provider.signAndSendTransaction(tx);
    box.innerHTML = `Attested ✓ <a href="https://solscan.io/tx/${esc(signature)}" target="_blank" rel="noopener">${esc(shortAddr(signature))} ↗</a><br/>${esc(memo)}`;
  } catch (e) {
    box.innerHTML = `Attestation cancelled or failed: ${esc(e.message)}<br/>${esc(memo)}`;
  }
}

/* ---------------- scout ---------------- */
let feedLoaded = false;
function scoutCard(r) {
  const fm = new Map(r.facts.map((f) => [f.key, f]));
  const v = (k) => esc(fm.get(k)?.display ?? 'n/a');
  return `<div class="scout-card ${r.pass ? 'pass' : ''}">
    <div class="scout-top">${r.token.image ? `<img src="${esc(r.token.image)}" alt="" onerror="this.style.visibility='hidden'"/>` : '<div class="ph"></div>'}
      <div><b>${esc(r.token.symbol ?? '?')}</b> <span class="muted small">${esc(r.token.dex ?? '')}</span><div class="mono muted">${esc(shortAddr(r.token.mint))}</div></div>
      <span class="pill ${r.pass ? 'pass' : 'drop'}">${r.pass ? 'PASS' : 'DROP'} · ${r.score}</span></div>
    <div class="scout-stats"><div>Liquidity<b>${v('liquidity_usd')}</b></div><div>Age<b>${v('trading_age_hours')}</b></div><div>Holders<b>${v('holders_count')}</b></div>
      <div>Top 10<b>${v('top10_pct')}</b></div><div>Mint auth.<b>${v('mint_authority')}</b></div><div>24h vol<b>${v('volume_24h_usd')}</b></div></div>
    <ul>${r.reasons.slice(0, 3).map((x) => `<li>${esc(x.title)}</li>`).join('') || '<li>No blocking risks found</li>'}</ul>
    <div><button class="ghost small" data-analyze="${esc(r.token.mint)}">Full due diligence →</button></div>
  </div>`;
}
function renderFeed(feed, label) {
  $('#scoutMeta').innerHTML = `${esc(label)} ${esc(new Date(feed.generatedAt).toLocaleString())} · ${feed.poolsSeen ?? '?'} pools seen · ${feed.screened} screened · <b style="color:var(--green)">${feed.passed} passed</b>`;
  $('#scoutList').innerHTML = feed.results.map(scoutCard).join('') || '<p class="muted">No tokens met the screening bar this run.</p>';
  const fresh = feed.results.find((x) => x.pass) ?? feed.results[0];
  if (fresh) {
    const chip = $('#freshChip');
    chip.hidden = false;
    chip.innerHTML = `${esc(fresh.token.symbol)} <small>launched ${esc(fmtAge(fresh.facts.find((f) => f.key === 'trading_age_hours')?.value))} ago</small>`;
    chip.onclick = () => analyze(fresh.token.mint);
  }
}
async function loadFeed(force) {
  if (feedLoaded && !force) return;
  try {
    const res = await fetch(`feed/latest.json?ts=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const feed = await res.json();
    renderFeed(feed, 'Last agent run:');
    feedLoaded = true;
  } catch {
    $('#scoutMeta').textContent = 'No published feed yet. Run the scout in your browser.';
  }
}
$('#scoutRun').onclick = async () => {
  const btn = $('#scoutRun');
  btn.disabled = true;
  btn.textContent = 'Scouting…';
  const tr = $('#scoutTrace');
  tr.innerHTML = '';
  $('#scoutList').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
  try {
    const feed = await runScout({ apiKey: settings.apiKey, plan: settings.plan, rpcUrl: settings.rpcUrl, limit: 6, onStep: (s) => {
      if (s.status === 'run') return;
      const d = document.createElement('div');
      d.className = 'row';
      d.innerHTML = `<span class="ic ${s.status}">${s.status === 'done' ? '✓' : '!'}</span><span>${esc(s.text)}</span><span class="calls">${esc((s.calls ?? []).join(' '))}</span>`;
      tr.appendChild(d);
    } });
    renderFeed(feed, 'Live run in your browser:');
  } catch (e) {
    $('#scoutList').innerHTML = `<div class="alert">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run it now in your browser';
  }
};
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-analyze]');
  if (a) {
    show('analyze');
    analyze(a.dataset.analyze);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

/* ---------------- how ---------------- */
function renderRulebook() {
  const el = $('#rulebook');
  if (el.childElementCount) return;
  el.innerHTML = RULES.map((r) => `<div><b>${esc(r.title)}</b> <span class="sev ${esc(r.severity ?? '')}">${esc(r.kind === 'risk' ? r.severity : r.kind)}</span><br/><code>${esc(r.id)} · uses ${esc(r.facts.join(', '))}</code></div>`).join('');
}

/* ---------------- settings ---------------- */
$('#settingsBtn').onclick = () => {
  $('#modalBody').innerHTML = `<h3>Settings</h3>
    <p class="muted small">Everything works without a key. A CoinGecko key raises rate limits and unlocks top-holder data. It stays in this tab (sessionStorage) and is sent only to CoinGecko.</p>
    <label>CoinGecko API key (optional)</label><input id="sKey" type="password" value="${esc(settings.apiKey)}" placeholder="CG-…" />
    <label>Plan</label><select id="sPlan"><option value="demo">Demo (api.coingecko.com)</option><option value="pro">Pro / Analyst (pro-api.coingecko.com)</option></select>
    <label>Solana RPC URL</label><input id="sRpc" value="${esc(settings.rpcUrl)}" />
    <div class="modal-actions"><button class="primary" id="sSave" type="button">Save</button></div>`;
  $('#sPlan').value = settings.plan;
  $('#sSave').onclick = () => {
    sessionStorage.setItem('cgKey', $('#sKey').value.trim());
    sessionStorage.setItem('cgPlan', $('#sPlan').value);
    localStorage.setItem('rpcUrl', $('#sRpc').value.trim() || DEFAULT_RPC);
    $('#modal').close();
  };
  $('#modal').showModal();
};

/* ---------------- boot ---------------- */
const params = new URLSearchParams(location.search);
if (params.get('view')) show(params.get('view'));
if (params.get('t')) analyze(params.get('t'));
loadFeed();
