/* Core: helpers, session, navigation. Pages register themselves on window.P (see pages_ops.js, pages_mgmt.js). */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null || n === '' || isNaN(n) ? '' : Number(n).toLocaleString('en', { maximumFractionDigits: 0 }));
const fmt1 = (n) => (n == null || isNaN(n) ? '' : Number(n).toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const fmt2 = (n) => (n == null || isNaN(n) ? '' : Number(n).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (n) => (n == null || isNaN(n) ? '' : (n * 100).toFixed(0) + '%');
const signed = (n) => (n < 0 ? '-' : '') + fmt(Math.abs(n));
const tid = (id) => 'T' + String(id).padStart(5, '0');
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (m) => MONTH_NAMES[Number(m.slice(5)) - 1] + ' ' + m.slice(0, 4);

const S = { user: null, meta: null, month: null, charts: [] };
window.P = window.P || {};

async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body instanceof FormData) o.body = opts.body;
  else if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
  const r = await fetch('/api' + path, o);
  let data = null; try { data = await r.json(); } catch (e) { /* not json */ }
  if (r.status === 401 && path !== '/login') { S.user = null; renderLogin(); throw new Error('Please sign in'); }
  if (!r.ok) { const e = new Error((data && data.error) || 'Request failed'); e.data = data; throw e; }
  return data;
}
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, bad ? 5200 : 2800); }
function modal(title, body, foot) {
  const m = $('#modal');
  m.innerHTML = `<div class="m-head"><h3 class="grow">${title}</h3><button class="btn sm" data-close aria-label="Close">Close</button></div><div class="m-body">${body}</div>${foot ? `<div class="m-foot">${foot}</div>` : ''}`;
  if (!m.open) m.showModal();
  m.onclick = (e) => { if (e.target.closest('[data-close]') || e.target === m) m.close(); };
  return m;
}
const closeModal = () => { const m = $('#modal'); if (m.open) m.close(); };
function destroyCharts() { S.charts.forEach((c) => c.destroy()); S.charts = []; }

const NAV = {
  owner: ['dashboard', 'buses', 'people', 'money', 'recon', 'payroll', 'today', 'setup'],
  accountant: ['money', 'payroll', 'recon', 'students', 'fleet', 'rates', 'setup'],
  ops: ['today', 'fleet', 'money', 'students'],
};
const HIDDEN = { owner: ['students', 'incidents', 'suppliers', 'fleet', 'staff', 'rates'], accountant: ['incidents', 'staff'], ops: ['incidents', 'people', 'staff'] };
const NAV_LABEL = { dashboard: 'Summary', buses: 'Buses', people: 'Drivers & assistants', today: 'Daily log', fleet: 'Buses & routes', money: 'Money', recon: 'Bank check', payroll: 'Payroll', students: 'Students & fees', incidents: 'Fines & incidents', suppliers: 'Suppliers', setup: 'Setup', rates: 'Fee per school', staff: 'Staff register' };
const ROLE_LABEL = { owner: 'Owner', ops: 'Operations manager', accountant: 'Accountant' };
const navLabel = (k) => (k === 'money' && S.user.role === 'ops' ? 'My entries' : k === 'money' && S.user.role === 'owner' ? 'Approvals' + (S.approvalCount ? ` (${S.approvalCount})` : '') : k === 'students' && S.user.role === 'ops' ? 'Students' : NAV_LABEL[k]);
const goTo = (page, opts = {}) => { S.busPreset = opts.preset || ''; S.busSearch = opts.bus || ''; S.moneyTab = opts.tab || ''; location.hash = '#/' + page; if (route() === page) renderShell(); };

function monthOptions(sel) {
  const t = S.meta.today.slice(0, 7); const out = [];
  let [y, m] = t.split('-').map(Number);
  for (let i = 0; i < 12; i++) { const k = `${y}-${String(m).padStart(2, '0')}`; if (k < S.meta.first_month) break; out.push(k); m--; if (m === 0) { m = 12; y--; } }
  return out.map((x) => `<option value="${x}" ${x === sel ? 'selected' : ''}>${monthLabel(x)}${x === t ? ' (to date)' : ''}${S.meta.locked.includes(x) ? ' (locked)' : ''}</option>`).join('');
}
function monthPicker() { return `<select id="monthSel" aria-label="Month">${monthOptions(S.month)}</select>`; }
function bindMonth(reload) { const el = $('#monthSel'); if (el) el.onchange = () => { S.month = el.value; reload(); }; }

function chip(rating) {
  const m = { GREEN: ['good', '✓', 'Green'], YELLOW: ['warn', '!', 'Yellow'], RED: ['crit', '✕', 'Red'], IDLE: ['neutral', '–', 'Idle'], 'NO DATA': ['neutral', '?', 'No data'] }[rating] || ['neutral', '', rating];
  return `<span class="chip ${m[0]}"><span aria-hidden="true">${m[1]}</span>${m[2]}</span>`;
}
function statusChip(s) {
  const m = { pending: ['warn', '…', 'Pending'], verified: ['good', '✓', 'Approved'], rejected: ['crit', '✕', 'Rejected'], matched: ['good', '✓', 'Matched'], check: ['warn', '!', 'Check amount'], bank_only: ['crit', '✕', 'Bank only'], explained: ['info', 'i', 'Explained'], paid: ['good', '✓', 'Paid'], due: ['warn', '…', 'Due'] }[s] || ['neutral', '', s];
  return `<span class="chip ${m[0]}"><span aria-hidden="true">${m[1]}</span>${m[2]}</span>`;
}

function sortTable(rows, key, dir) { return [...rows].sort((a, b) => { const x = a[key], y = b[key]; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir; }); }

/* ---------- shell ---------- */
function route() { return (location.hash.replace('#/', '') || '').split('?')[0]; }
function renderShell() {
  const items = NAV[S.user.role];
  let r = route(); if (!items.includes(r) && !HIDDEN[S.user.role].includes(r)) { r = items[0]; location.hash = '#/' + r; }
  $('#app').innerHTML = `<header class="top"><div class="top-in"><div class="brand">Bus operations<small>Control & reconciliation</small></div>
    <nav class="nav" aria-label="Main">${items.map((k) => `<a href="#/${k}" class="${k === r || (k === 'buses' && r === 'suppliers') || (k === 'money' && r === 'incidents') || (k === 'fleet' && (r === 'people' || r === 'staff')) || (k === 'setup' && r === 'rates' && S.user.role === 'owner') ? 'on' : ''}">${navLabel(k)}</a>`).join('')}</nav>
    <div class="who">${S.user.name === ROLE_LABEL[S.user.role] ? '' : esc(S.user.name) + ' · '}${ROLE_LABEL[S.user.role]}<button class="btn sm" id="pw">Password</button><button class="btn sm" id="logout">Sign out</button></div></div></header><main id="main"></main>`;
  $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }); S.user = null; renderLogin(); };
  $('#pw').onclick = () => {
    const m = modal('Change password', `<div class="field"><label>Current password</label><input id="pc" type="password" autocomplete="current-password"></div><div class="field"><label>New password (at least 10 characters)</label><input id="pn" type="password" autocomplete="new-password"></div><div id="pe"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Change</button>');
    $('#go', m).onclick = async () => { try { await api('/password', { method: 'POST', body: { current: $('#pc', m).value, next: $('#pn', m).value } }); closeModal(); toast('Password changed'); } catch (e) { $('#pe', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } };
  };
  destroyCharts();
  const root = $('#main');
  root.innerHTML = '<p class="muted">Loading…</p>';
  Promise.resolve(P[r](root)).catch((e) => { root.innerHTML = `<div class="note bad">${esc(e.message)}</div>`; });
}
function renderLogin() {
  destroyCharts();
  $('#app').innerHTML = `<div class="login"><div class="card"><h1>Bus operations control</h1><p class="muted small" style="margin:0 0 16px">Sign in with your own account.</p>
    <form id="lf"><div class="field"><label for="u">Username</label><input id="u" autocomplete="username" required autofocus></div>
    <div class="field"><label for="p">Password</label><input id="p" type="password" autocomplete="current-password" required></div>
    <button class="btn primary" style="width:100%">Sign in</button><div class="err" id="lerr"></div></form></div></div>`;
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    try { S.user = await api('/login', { method: 'POST', body: { username: $('#u').value.trim(), password: $('#p').value } }); await boot(); } catch (er) { $('#lerr').textContent = er.message; }
  };
}
async function boot() {
  S.meta = await api('/meta');
  const t = S.meta.today; let [y, m] = t.split('-').map(Number); m--; if (m === 0) { m = 12; y--; }
  const prev = `${y}-${String(m).padStart(2, '0')}`;
  S.month = S.month || (S.user.role !== 'owner' || S.meta.first_month >= t.slice(0, 7) ? t.slice(0, 7) : prev); // staff work in the current month; the owner reviews the last full one // last full month, or this month when that is all there is
  if (S.user.role === 'owner') { try { const c = await api('/changes?status=pending'); const p = await api('/txns?status=pending&limit=1'); S.approvalCount = c.length + p.total; } catch (e) { S.approvalCount = 0; } }
  renderShell();
}
window.addEventListener('hashchange', () => { if (S.user) renderShell(); });
(async () => { try { S.user = await api('/me'); await boot(); } catch (e) { renderLogin(); } })();
