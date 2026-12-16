/* Owner / accountant screens: dashboard, buses, people, bank reconciliation, suppliers, setup. */
window.P = window.P || {};
const COL = { blue: '#257de0', orange: '#f47230', aqua: '#00b894', yellow: '#f2a600', grid: '#e6e9ee', ink: '#5c6470' };

function baseOpts(extra = {}) {
  return Object.assign({
    responsive: true, maintainAspectRatio: false, animation: false,
    plugins: { legend: { display: false }, tooltip: { padding: 10, boxPadding: 4 } },
    scales: { x: { grid: { color: COL.grid }, ticks: { color: COL.ink, font: { size: 11 } }, border: { display: false } }, y: { grid: { color: COL.grid }, ticks: { color: COL.ink, font: { size: 11 } }, border: { display: false } } },
  }, extra);
}
function chartCard(id, title, cap, tableHtml, tall) {
  return `<div class="card"><div class="row"><h3 class="grow">${title}</h3><button class="btn sm" data-tog="${id}" aria-pressed="false">Table</button></div><div class="cap">${cap}</div>
    <div class="chart-box ${tall ? 'tall' : ''}" id="box_${id}"><canvas id="cv_${id}" role="img" aria-label="${esc(title)}"></canvas></div>
    <div id="tb_${id}" class="tbl-wrap" style="display:none;max-height:300px">${tableHtml}</div></div>`;
}
function bindToggles(root) {
  $$('[data-tog]', root).forEach((b) => { b.onclick = () => { const id = b.dataset.tog; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); b.textContent = on ? 'Chart' : 'Table'; $('#box_' + id).style.display = on ? 'none' : ''; $('#tb_' + id).style.display = on ? '' : 'none'; }; });
}
const miniTable = (heads, rows) => `<table><thead><tr>${heads.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

/* ---------------- Summary (owner) ---------------- */
P.dashboard = async function (root) {
  const sm = await api('/summary?month=' + S.month);
  if (!root.isConnected) return;
  const k = sm.kpi; const r = sm.recon;
  const item = (x, good) => `<li><button class="item" data-go="${x.go}" data-preset="${x.preset || ''}" data-bus="${x.bus || ''}"><span class="ico ${good ? 'okc' : x.sev === 'serious' ? 'badc' : 'warnc'}" aria-hidden="true">${good ? '✓' : x.sev === 'serious' ? '✕' : '!'}</span><span class="grow">${esc(x.text)}</span><span class="muted" aria-hidden="true">›</span></button></li>`;
  const stmt = r ? (r.integrity_ok && !r.bank_only && !r.check ? ['good', '✓', 'Matches the bank'] : r.integrity_ok ? ['warn', '!', `${r.bank_only + r.check} to check`] : ['crit', '✕', 'Does not add up']) : ['neutral', '–', 'No statement yet'];
  root.innerHTML = `<div class="page-head"><div><h2>Summary</h2><div class="sub">What needs your attention and what is going well. Click any line to see the detail.</div></div><div class="row right">${monthPicker()}</div></div>
    <div class="tiles">
      <div class="tile ${k.profit < 0 ? 'alert' : ''}"><div class="k">Profit, ${monthLabel(S.month)}</div><div class="v ${k.profit < 0 ? 'neg' : ''}">${signed(k.profit)}</div><div class="s">${pct(k.margin)} of AED ${fmt(k.billed)} billed</div></div>
      <div class="tile"><div class="k">Parent fees collected</div><div class="v">${pct(k.collection_rate)}</div></div>
      <div class="tile"><div class="k">Buses</div><div class="v" style="font-size:15px;line-height:1.9"><span class="chip good"><span aria-hidden="true">✓</span>${k.green} healthy</span> <span class="chip warn"><span aria-hidden="true">!</span>${k.yellow} thin</span> <span class="chip crit"><span aria-hidden="true">✕</span>${k.red} losing</span></div></div>
      <div class="tile"><div class="k">Bank statement</div><div class="v" style="font-size:15px;line-height:1.9"><span class="chip ${stmt[0]}"><span aria-hidden="true">${stmt[1]}</span>${stmt[2]}</span></div></div></div>
    <div class="grid g2">
      <div class="card"><h3>Needs attention <span class="muted" style="font-weight:500">(${sm.wrong.length})</span></h3><div class="cap">Most serious first.</div><ul class="items">${sm.wrong.length ? sm.wrong.map((x) => item(x, false)).join('') : '<li class="muted">Nothing needs attention.</li>'}</ul></div>
      <div class="card"><h3>Going well <span class="muted" style="font-weight:500">(${sm.right.length})</span></h3><div class="cap">&nbsp;</div><ul class="items">${sm.right.length ? sm.right.map((x) => item(x, true)).join('') : '<li class="muted">Nothing to report yet.</li>'}</ul></div></div>
    <details id="more" style="margin-top:14px"><summary class="btn" style="display:inline-block">Charts and breakdowns</summary><div id="moreBody" style="margin-top:12px"></div></details>`;
  bindMonth(() => renderShell());
  $$('[data-go]', root).forEach((b) => { b.onclick = () => goTo(b.dataset.go, { preset: b.dataset.preset, bus: b.dataset.bus }); });
  let loaded = false;
  $('#more').addEventListener('toggle', async (e) => { if (!e.target.open || loaded) return; loaded = true; await drawCharts($('#moreBody')); });
};
async function drawCharts(box) {
  box.innerHTML = '<p class="muted">Loading…</p>';
  const [d, rows, trend] = await Promise.all([api('/dashboard?month=' + S.month), api('/bus-results?month=' + S.month), api('/trend')]);
  const k = d.kpi;
  const byProfit = [...rows].filter((x) => x.status === 'active').sort((a, b) => a.profit - b.profit);
  const worst = byProfit.slice(0, 12);
  const cb = Object.entries(d.costBreak).sort((a, b) => b[1] - a[1]);
  const fuel = rows.filter((x) => x.fuel_ratio).sort((a, b) => b.fuel_ratio - a.fuel_ratio).slice(0, 10);
  const part = (t) => (t.month === S.meta.today.slice(0, 7) ? ' (to date)' : '');
  box.innerHTML = `<div class="grid g2">
      ${chartCard('profit', 'Lowest-profit buses', `Twelve worst active buses, AED for ${monthLabel(S.month)}`, miniTable(['Bus', 'Profit', 'Margin', 'Students'], worst.map((x) => [x.code, signed(x.profit), pct(x.margin), x.students])), true)}
      ${chartCard('cost', 'Where the money goes', 'AED by cost group, all buses', miniTable(['Group', 'AED', 'Share'], cb.map(([n, v]) => [esc(n), fmt(v), pct(v / k.cost)])), true)}
      ${chartCard('fuel', 'Fuel use against the norm', 'Litres per 100 km, ten highest. Norm is the median of buses with the same seat count.', miniTable(['Bus', 'L/100 km', 'Norm', 'Over norm'], fuel.map((x) => [x.code, fmt1(x.l_per_100km), fmt1(x.fuel_norm), pct(x.fuel_ratio - 1)])))}
      ${chartCard('trend', 'Month by month', 'AED. The latest month is part-way through: costs run to today but fees are the full month, so its profit looks too high until the month ends.', miniTable(['Month', 'Billed', 'Cost', 'Profit'], trend.map((t) => [monthLabel(t.month) + part(t), fmt(t.billed), fmt(t.cost), signed(t.profit)])))}</div>`;
  bindToggles(box);
  S.charts.push(new Chart($('#cv_profit'), { type: 'bar', data: { labels: worst.map((x) => x.code), datasets: [{ label: 'Profit (AED)', data: worst.map((x) => Math.round(x.profit)), backgroundColor: worst.map((x) => (x.profit < 0 ? COL.orange : COL.blue)), borderRadius: 3, barThickness: 14 }] }, options: baseOpts({ indexAxis: 'y' }) }));
  S.charts.push(new Chart($('#cv_cost'), { type: 'bar', data: { labels: cb.map((x) => x[0]), datasets: [{ label: 'AED', data: cb.map((x) => Math.round(x[1])), backgroundColor: COL.blue, borderRadius: 3, barThickness: 16 }] }, options: baseOpts({ indexAxis: 'y' }) }));
  S.charts.push(new Chart($('#cv_fuel'), { type: 'bar', data: { labels: fuel.map((x) => x.code), datasets: [{ label: 'L/100 km', data: fuel.map((x) => +x.l_per_100km.toFixed(1)), backgroundColor: COL.blue, borderRadius: 3, barThickness: 14 }, { label: 'Norm for size', data: fuel.map((x) => +x.fuel_norm.toFixed(1)), backgroundColor: COL.orange, borderRadius: 3, barThickness: 14 }] }, options: baseOpts({ plugins: { legend: { display: true, labels: { boxWidth: 10, boxHeight: 10, color: COL.ink } } } }) }));
  S.charts.push(new Chart($('#cv_trend'), { type: 'line', data: { labels: trend.map((t) => monthLabel(t.month) + part(t)), datasets: [['Billed', 'billed', COL.blue], ['Cost', 'cost', COL.orange], ['Profit', 'profit', COL.aqua]].map(([l, key, c]) => ({ label: l, data: trend.map((t) => Math.round(t[key])), borderColor: c, backgroundColor: c, borderWidth: 2, pointRadius: 4, pointBackgroundColor: c, pointBorderColor: '#fff', pointBorderWidth: 2, tension: 0 })) }, options: baseOpts({ interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: true, labels: { boxWidth: 10, boxHeight: 10, color: COL.ink } } } }) }));
}

/* ---------------- Buses ---------------- */
P.buses = async function (root) {
  const rows = await api('/bus-results?month=' + S.month);
  let key = 'profit', dir = 1, rating = S.busPreset || '', text = S.busSearch || '', type = ''; S.busPreset = S.busSearch = '';
  function draw() {
    let list = rows.filter((r) => (!rating || r.rating === rating) && (!type || r.bus_type === type) && (!text || (r.code + ' ' + r.school).toLowerCase().includes(text.toLowerCase())));
    list = sortTable(list, key, dir);
    const th = (k, l, n) => `<th class="sortable ${n ? 'num' : ''}" data-k="${k}">${l}${key === k ? (dir === 1 ? ' ▲' : ' ▼') : ''}</th>`;
    $('#bt').innerHTML = `<table><thead><tr>${th('code', 'Bus')}${th('type_label', 'Type')}${th('school', 'School')}${th('students', 'Students', 1)}${th('occupancy', 'Occ.', 1)}${th('billed', 'Billed', 1)}${th('cost', 'Cost', 1)}${th('profit', 'Profit', 1)}${th('margin', 'Margin', 1)}${th('l_per_100km', 'L/100 km', 1)}${th('rating', 'Rating')}<th>What to look at</th></tr></thead><tbody>
      ${list.map((r) => `<tr class="clickable" data-bus="${r.code}"><td><b>${r.code}</b></td><td class="small">${esc(r.type_label)}</td><td class="small">${esc(r.school)}</td><td class="num">${r.students}/${r.seats}</td><td class="num">${pct(r.occupancy)}</td><td class="num">${fmt(r.billed)}</td><td class="num">${fmt(r.cost)}</td><td class="num ${r.profit < 0 ? 'neg' : ''}">${signed(r.profit)}</td><td class="num">${r.billed ? pct(r.margin) : ''}</td><td class="num ${r.fuel_ratio > S.meta.settings.fuel_flag_ratio ? 'neg' : ''}">${r.l_per_100km ? fmt1(r.l_per_100km) : ''}</td><td>${chip(r.rating)}</td><td class="small muted">${esc(r.action)}</td></tr>`).join('')}</tbody></table>`;
    $('#bc').textContent = `${list.length} of ${rows.length} buses`;
    $$('#bt th.sortable').forEach((h) => { h.onclick = () => { if (key === h.dataset.k) dir = -dir; else { key = h.dataset.k; dir = 1; } draw(); }; });
    $$('#bt [data-bus]').forEach((tr) => { tr.onclick = () => busDetail(rows.find((x) => x.code === tr.dataset.bus)); });
  }
  root.innerHTML = `<div class="page-head"><div><h2>Bus results</h2><div class="sub">Rating: Red loses money, Yellow has a thin margin or empty seats, Green is healthy. Click a bus for its cost breakdown. Rent applies to supplier buses only; shared overhead is split equally across active buses.</div></div><div class="row right">${monthPicker()}</div></div>
    <div class="row" style="margin-bottom:10px"><select id="fr"><option value="">All ratings</option>${['RED', 'YELLOW', 'GREEN', 'IDLE', 'NO DATA'].map((x) => `<option ${x === rating ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <select id="ft"><option value="">All bus types</option>${Object.entries(S.meta.bus_types).map(([k2, v]) => `<option value="${k2}">${esc(v)}</option>`).join('')}</select>
    <input id="fq" placeholder="Search bus or school" value="${esc(text)}" style="width:200px"><a class="btn" href="#/suppliers">Supplier summary</a><span class="muted small" id="bc"></span></div><div class="tbl-wrap" id="bt" style="max-height:640px"></div>`;
  bindMonth(() => renderShell());
  $('#fr').onchange = (e) => { rating = e.target.value; draw(); }; $('#ft').onchange = (e) => { type = e.target.value; draw(); };
  $('#fq').oninput = (e) => { text = e.target.value; draw(); };
  draw();
};
function busDetail(r) {
  const lines = [['Staff (driver, assistant)', r.staff], ['Supplier rent', r.rent], ['Fuel', r.fuel], ['Maintenance', r.maintenance], ['Salik', r.salik], ['Fines', r.fines], ['Other bus costs', r.other_bus], ['Insurance and registration', r.fixed], ['Shared overhead share', r.overhead]];
  modal(`${r.code} · ${r.rating === 'NO DATA' ? '' : ''}${esc(r.type_label)}`, `<div class="row" style="margin-bottom:8px">${chip(r.rating)}<span class="muted small">${esc(r.school)} · ${esc(r.route || '')}</span></div><p class="small">${esc(r.action)}</p>
    <table><tbody><tr><td>Billed to parents</td><td class="num">${fmt(r.billed)}</td></tr><tr><td>Collected (approved)</td><td class="num">${fmt(r.collected)}</td></tr>
    ${lines.filter((l) => l[1]).map((l) => `<tr><td>${l[0]}</td><td class="num">- ${fmt(l[1])}</td></tr>`).join('')}
    <tr><td><b>Profit</b></td><td class="num ${r.profit < 0 ? 'neg' : ''}"><b>${signed(r.profit)}</b></td></tr></tbody></table>
    <p class="small muted" style="margin-top:10px">Students ${r.students} of ${r.seats} seats (${pct(r.occupancy)}). Break-even needs about ${r.breakeven ?? '-'} students. ${r.km ? `Ran ${fmt(r.km)} km on ${r.run_days} days, ${fmt1(r.l_per_100km)} L/100 km${r.fuel_norm ? ` (norm ${fmt1(r.fuel_norm)})` : ''}.` : 'No distance logged.'} ${r.off_days ? `${r.off_days} days off road.` : ''} ${r.pending_cost ? `AED ${fmt(r.pending_cost)} of costs are still waiting for approval and are not counted.` : ''}</p>`);
}

/* ---------------- Drivers & assistants ---------------- */
P.people = async function (root) {
  const rows = await api('/people?month=' + S.month);
  let role = 'Driver'; let key = 'fines_amt', dir = -1;
  function draw() {
    const list = sortTable(rows.filter((r) => r.role === role), key, dir);
    const th = (k, l, n) => `<th class="sortable ${n ? 'num' : ''}" data-k="${k}">${l}${key === k ? (dir === 1 ? ' ▲' : ' ▼') : ''}</th>`;
    $('#pt').innerHTML = `<table><thead><tr>${th('code', 'Code')}${th('name', 'Name')}${th('bus_code', 'Bus')}${S.user.role === 'owner' ? th('pay_mode', 'Pay') : ''}${th('days', 'Days worked', 1)}${th('absent', 'Absent', 1)}${th('absent_rate', 'Absence rate', 1)}${th('fines_n', 'Fines', 1)}${th('fines_amt', 'Fines AED', 1)}${th('other_incidents', 'Other incidents', 1)}${role === 'Driver' ? th('l_per_100km', 'Bus L/100 km', 1) : ''}<th>Flag</th></tr></thead><tbody>
      ${list.map((r) => { const f = []; if (r.absent_rate >= 0.12) f.push('<span class="chip serious"><span aria-hidden="true">!</span>Absence</span>'); if (r.fines_amt >= 1000 || r.fines_n >= 4) f.push('<span class="chip crit"><span aria-hidden="true">✕</span>Fines</span>'); if (r.other_incidents >= 3) f.push('<span class="chip warn"><span aria-hidden="true">!</span>Incidents</span>'); if (role === 'Driver' && r.fuel_ratio > S.meta.settings.fuel_flag_ratio) f.push('<span class="chip warn"><span aria-hidden="true">!</span>Fuel</span>');
        return `<tr><td>${r.code}</td><td>${esc(r.name)}</td><td>${r.bus_code || ''}</td>${S.user.role === 'owner' ? `<td class="small">${r.pay_mode}</td>` : ''}<td class="num">${r.days}</td><td class="num">${r.absent}</td><td class="num">${pct(r.absent_rate)}</td><td class="num">${r.fines_n || ''}</td><td class="num">${r.fines_amt ? fmt(r.fines_amt) : ''}</td><td class="num">${r.other_incidents || ''}</td>${role === 'Driver' ? `<td class="num">${r.l_per_100km ? fmt1(r.l_per_100km) : ''}</td>` : ''}<td>${f.join(' ') || '<span class="muted small">none</span>'}</td></tr>`; }).join('')}</tbody></table>`;
    $$('#pt th.sortable').forEach((h) => { h.onclick = () => { if (key === h.dataset.k) dir = -dir; else { key = h.dataset.k; dir = h.dataset.k === 'name' || h.dataset.k === 'code' ? 1 : -1; } draw(); }; });
  }
  root.innerHTML = `<div class="page-head"><div><h2>Drivers and assistants</h2><div class="sub">${S.user.role === 'ops' ? '<a href="#/fleet">Back to buses and routes</a>. ' : ''}Last three months to ${monthLabel(S.month)}. Fines and incidents are linked to whoever the daily log shows on that bus that day. This shows patterns to discuss, not a verdict on a person.</div></div><div class="row right">${monthPicker()}<div class="seg">${['Driver', 'Bus assistant'].map((x) => `<button data-r="${x}" class="${x === role ? 'on' : ''}">${x === 'Driver' ? 'Drivers' : 'Assistants'}</button>`).join('')}</div></div></div><div class="tbl-wrap" id="pt" style="max-height:640px"></div>`;
  bindMonth(() => renderShell()); $$('[data-r]').forEach((b) => { b.onclick = () => { role = b.dataset.r; $$('[data-r]').forEach((x) => x.classList.toggle('on', x === b)); draw(); }; });
  draw();
};

/* ---------------- Bank reconciliation ---------------- */
P.recon = async function (root) {
  let sel = null; let tab = 'bank_only';
  async function load() {
    const list = await api('/bank');
    if (!sel && list.length) sel = list[0].id;
    const det = sel ? await api('/bank/' + sel) : null;
    const s = det && det.summary;
    root.innerHTML = `<div class="page-head"><div><h2>Bank reconciliation</h2><div class="sub">Upload the statement as PDF, CSV or Excel. It is only accepted if opening balance, every running balance and closing balance add up, so no line can be silently missed.</div></div></div>
      <div class="card" style="margin-bottom:14px"><div class="row"><div><label for="bf">Statement file</label><input type="file" id="bf" accept=".pdf,.csv,.xlsx"></div><div><label for="bn">Bank name</label><input id="bn" placeholder="optional"></div><div><label for="ba">Account (last 4 digits only)</label><input id="ba" maxlength="8" placeholder="e.g. 4417"></div><button class="btn primary" id="bu" style="align-self:flex-end">Upload and match</button></div><div id="bm" style="margin-top:10px"></div></div>
      ${list.length ? `<div class="row" style="margin-bottom:10px"><label for="ss" style="margin:0">Statement</label><select id="ss">${list.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${x.period_start} to ${x.period_end} · ${esc(x.filename)}</option>`).join('')}</select><button class="btn" id="rm">Match again</button></div>` : '<div class="note">No statement uploaded yet.</div>'}
      ${s && s.bounced ? `<div class="note bad"><b>${s.bounced} payments bounced for insufficient funds</b> (AED ${fmt(s.bounced_amt)}): direct debits and cheques. Each pair shows as Explained, because no money moved, but the bank charges a fee on some of them.</div>` : ''}
      ${s ? `<div class="tiles">
        <div class="tile"><div class="k">Bank lines</div><div class="v">${fmt(s.lines)}</div><div class="s">${fmt2(det.statement.opening)} to ${fmt2(det.statement.closing)}</div></div>
        <div class="tile"><div class="k">Matched</div><div class="v">${fmt(s.matched)}</div><div class="s">${((s.matched / s.lines) * 100).toFixed(1)}% of lines</div></div>
        <div class="tile ${s.check ? 'alert' : ''}"><div class="k">Check amount</div><div class="v">${s.check}</div><div class="s">linked but amount differs</div></div>
        <div class="tile ${s.bank_only ? 'alert' : ''}"><div class="k">In bank, no record</div><div class="v">${s.bank_only}</div><div class="s">out ${fmt(s.bank_only_out)} · in ${fmt(s.bank_only_in)} AED</div></div>
        <div class="tile ${s.book_only ? 'alert' : ''}"><div class="k">Recorded, not in bank</div><div class="v">${s.book_only}</div><div class="s">out ${fmt(s.book_only_out)} · in ${fmt(s.book_only_in)} AED</div></div>
        <div class="tile"><div class="k">Awaiting settlement</div><div class="v">${fmt(s.awaiting_settlement)}</div><div class="s">fuel card / Salik, AED ${fmt(s.awaiting_settlement_amt)}</div></div></div>
        <div class="seg" style="margin-bottom:10px" role="group" aria-label="View">${[['bank_only', 'Bank only'], ['check', 'Check amount'], ['book', 'Recorded, not in bank'], ['explained', 'Explained'], ['matched', 'Matched'], ['cash', 'Cash not deposited']].map(([k2, l]) => `<button data-t="${k2}" class="${tab === k2 ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="tbl-wrap" id="rt"></div>` : ''}`;
    $('#bu').onclick = async () => {
      const f = $('#bf').files[0]; if (!f) return toast('Choose a file first', true);
      const fd = new FormData(); fd.append('file', f); fd.append('bank', $('#bn').value); fd.append('account', $('#ba').value);
      $('#bm').innerHTML = '<span class="muted">Reading and matching…</span>';
      try { const r = await api('/bank/upload', { method: 'POST', body: fd }); sel = r.id; toast('Statement imported and matched'); load(); }
      catch (e) { const n = (e.data && e.data.notes) || []; $('#bm').innerHTML = `<div class="note bad"><b>${esc(e.message)}</b>${n.length ? '<ul style="margin:6px 0 0 18px">' + n.slice(0, 6).map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>' : ''}</div>`; }
    };
    if (!s) return;
    $('#ss').onchange = (e) => { sel = Number(e.target.value); load(); };
    $('#rm').onclick = async () => { await api(`/bank/${sel}/rematch`, { method: 'POST', body: {} }); toast('Matched again'); load(); };
    $$('[data-t]').forEach((b) => { b.onclick = () => { tab = b.dataset.t; load(); }; });
    const lineRows = (st) => det.lines.filter((l) => l.status === st);
    let html = '';
    const lt = (ls, withAct) => `<table><thead><tr><th>Date</th><th>Description</th><th class="num">Out</th><th class="num">In</th><th>Status</th><th>Reason / note</th><th></th></tr></thead><tbody>${ls.map((l) => `<tr><td class="small">${l.line_date}</td><td class="small">${esc(l.description)}</td><td class="num">${l.debit ? fmt2(l.debit) : ''}</td><td class="num">${l.credit ? fmt2(l.credit) : ''}</td><td>${statusChip(l.status)}</td><td class="small">${l.reason ? `<b>${esc(l.reason)}</b> ${esc(l.note || '')}<div class="muted">${esc(l.explained_by || '')}</div>` : ''}${l.note && !l.reason ? esc(l.note) : ''}</td><td>${withAct ? `<button class="btn sm" data-ex="${l.id}">Explain</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nothing here.</td></tr>'}</tbody></table>`;
    const bt = (ts) => `<table><thead><tr><th>ID</th><th>Date</th><th>Category</th><th class="num">AED</th><th>Bus / who</th><th>Reference</th><th>Method</th></tr></thead><tbody>${ts.map((t) => `<tr><td class="small">${tid(t.id)}</td><td class="small">${t.txn_date}</td><td>${esc(t.category)}</td><td class="num">${t.type === 'in' ? '+' : '-'}${fmt2(t.amount)}</td><td class="small">${[t.bus_code, t.student_code, t.staff_code].filter(Boolean).join(' · ')}</td><td class="small">${esc(t.receipt_ref)}</td><td class="small">${esc(t.method)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nothing here.</td></tr>'}</tbody></table>`;
    if (tab === 'book') html = '<div class="note">Approved bank, cheque or card entries with no matching bank line in this period. Either the payment has not cleared yet, or the entry is wrong.</div>' + bt(det.book_only);
    else if (tab === 'cash') html = '<div class="note">Cash received that has not yet been matched to a bank deposit.</div>' + bt(det.cash_undeposited);
    else html = (tab === 'bank_only' ? '<div class="note">Money moved in the bank with no entry in the books. Each one needs an explanation or a missing record.</div>' : '') + lt(lineRows(tab).slice(0, 400), tab === 'bank_only' || tab === 'check');
    $('#rt').innerHTML = html;
    $$('[data-ex]').forEach((b) => { b.onclick = () => {
      const m = modal('Explain this line', `<div class="field"><label>Reason</label><select id="xr">${['Timing', 'Bank charge', 'Missing record', 'Entry error', 'Suspected misuse', 'Checked: amount difference accepted'].map((x) => `<option>${x}</option>`).join('')}</select></div><div class="field"><label>Short note (required)</label><textarea id="xn" rows="3"></textarea></div><div id="xe"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Save</button>');
      $('#go', m).onclick = async () => { try { await api(`/bank/lines/${b.dataset.ex}/explain`, { method: 'POST', body: { reason: $('#xr', m).value, note: $('#xn', m).value } }); closeModal(); toast('Saved'); load(); } catch (e) { $('#xe', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } };
    }; });
  }
  await load();
};

/* ---------------- Suppliers (owner, read-only) ---------------- */
P.suppliers = async function (root) {
  const rows = await api('/suppliers?month=' + S.month);
  root.innerHTML = `<div class="page-head"><div><h2>Suppliers</h2><div class="sub">Rent is the fixed monthly amount per supplier bus. A bus with no rent shows zero and is flagged.</div></div><div class="row right">${monthPicker()}<a class="btn" href="#/buses">Back to buses</a></div></div>
    <div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Supplier</th><th class="num">Buses</th><th class="num">Rent AED</th><th class="num">Billed AED</th><th class="num">Profit after all costs</th><th class="num">Days off road</th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td>${s.code}</td><td>${esc(s.name)}</td><td class="num">${s.buses}</td><td class="num">${fmt(s.rent)}</td><td class="num">${fmt(s.billed)}</td><td class="num ${s.profit < 0 ? 'neg' : ''}">${signed(s.profit)}</td><td class="num">${s.off_days}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No suppliers yet.</td></tr>'}</tbody></table></div>`;
  bindMonth(() => renderShell());
};

/* ---------------- Setup ---------------- */
const SETTING_LABELS = { overhead_month: 'Shared overhead per month (AED)', margin_yellow: 'Margin below this is Yellow (0.10 = 10%)', occupancy_yellow: 'Occupancy below this is Yellow (0.70 = 70%)', fuel_flag_ratio: 'Fuel flag above norm x', approval_limit_maint: 'Maintenance above this (AED) needs owner approval' };
P.setup = async function (root) {
  const owner = isOwner();
  const [set, sups, audit] = await Promise.all([api('/settings'), api('/supplier-list'), owner ? api('/audit') : Promise.resolve([])]);
  const locked = S.meta.locked;
  root.innerHTML = `<div class="page-head"><div><h2>Setup</h2><div class="sub">${owner ? 'Month lock, settings in force and the audit log. To change a setting, the accountant asks and you approve.' : 'Settings. A change is approved by the owner.'}</div></div></div>
    <div class="note" style="margin-bottom:14px"><a href="#/rates">Fee per school</a>: ${owner ? 'view what is in force.' : 'set them here, once.'}</div>
    <div class="grid g2">
    <div class="card"><h3>Settings</h3><div class="cap">Thresholds used for ratings and flags.${owner ? '' : ' A change is sent to the owner and takes effect when approved.'}</div>
      <form id="sf" class="fgrid">${Object.keys(SETTING_LABELS).map((k) => `<div class="field"><label>${SETTING_LABELS[k]}</label><input name="${k}" type="number" step="any" value="${esc(set[k])}" ${owner ? 'disabled' : ''}></div>`).join('')}</form>
      ${owner ? '' : '<button class="btn primary" id="ss" style="margin-top:8px">Send changes for approval</button>'}</div>
    ${owner ? `<div class="card"><h3>Month lock</h3><div class="cap">Lock a month once it is reconciled. Nothing can be added or changed in it until you reopen it, and reopening needs a written reason.</div>
      <div class="row"><select id="lm">${monthOptions(S.month)}</select><button class="btn" id="lk">Lock</button><button class="btn" id="ul">Reopen</button></div><div class="small muted" style="margin-top:8px">Locked: ${locked.length ? locked.map(monthLabel).join(', ') : 'none'}</div></div>` : ''}
    ${owner ? `<div class="card"><h3>Suppliers</h3><div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Contact</th></tr></thead><tbody>${sups.map((s) => `<tr><td>${s.code}</td><td>${esc(s.name)}</td><td class="small">${esc(s.contact || '')}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None yet.</td></tr>'}</tbody></table></div></div>` : ''}
    </div>
    ${owner ? `<div class="card" style="margin-top:14px"><h3>Audit log</h3><div class="cap">Latest 300 actions. Entries cannot be edited or deleted.</div><div class="tbl-wrap" style="max-height:340px"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Detail</th></tr></thead><tbody>${audit.map((a) => `<tr><td class="small">${esc(a.ts)}</td><td>${esc(a.username)}</td><td>${esc(a.action)}</td><td class="small">${esc((a.entity || '') + ' ' + (a.ref || ''))}</td><td class="small">${esc(a.detail || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nothing yet.</td></tr>'}</tbody></table></div></div>` : ''}`;
  if (owner) {
    $('#lk').onclick = async () => { try { await api('/month/lock', { method: 'POST', body: { month: $('#lm').value } }); S.meta = await api('/meta'); toast('Month locked'); renderShell(); } catch (e) { toast(e.message, true); } };
    $('#ul').onclick = () => reasonModal('Reopen ' + $('#lm').value, 'Why is this month being reopened?', async (reason) => { await api('/month/unlock', { method: 'POST', body: { month: $('#lm').value, reason } }); S.meta = await api('/meta'); toast('Month reopened'); renderShell(); });
  } else {
    $('#ss').onclick = async () => {
      let n = 0; try { for (const k of Object.keys(SETTING_LABELS)) { const v = $(`[name=${k}]`).value; if (String(v) !== String(set[k])) { await api('/changes', { method: 'POST', body: { entity: 'setting', code: k, field: k, value: v } }); n++; } } toast(n ? `${n} change${n > 1 ? 's' : ''} sent to the owner` : 'Nothing changed'); } catch (e) { toast(e.message, true); }
    };
  }
};

/* ---------------- Buses & routes (operations manager) ---------------- */
P.fleet = async function (root) {
  const [rows, flags] = await Promise.all([api('/fleet'), api('/flags')]);
  if (!root.isConnected) return;
  let key = 'code', dir = 1, text = '', st = '';
  const soon = (d) => d && d <= shiftDate(S.meta.today, 30);
  function draw() {
    let list = rows.filter((r) => (!st || (st === 'empty' ? r.status === 'active' && r.empty_seats >= 10 : st === 'fuel' ? r.fuel_ratio > S.meta.settings.fuel_flag_ratio : st === 'expiry' ? soon(r.insurance_expiry) || soon(r.registration_expiry) : r.status === st)) && (!text || (r.code + ' ' + r.school + ' ' + r.route + ' ' + r.driver + ' ' + r.assistant).toLowerCase().includes(text.toLowerCase())));
    list = sortTable(list, key, dir);
    const th = (k, l, n) => `<th class="sortable ${n ? 'num' : ''}" data-k="${k}">${l}${key === k ? (dir === 1 ? ' ▲' : ' ▼') : ''}</th>`;
    $('#ft').innerHTML = `<table><thead><tr>${th('code', 'Bus')}${th('school', 'School')}${th('route', 'Route')}${th('driver', 'Driver')}${th('assistant', 'Assistant')}${th('students', 'Students', 1)}${th('empty_seats', 'Empty seats', 1)}${th('km', 'Km this month', 1)}${th('l_per_100km', 'L/100 km', 1)}${th('status', 'Status')}<th>Documents</th>${isOwner() ? '' : '<th></th>'}</tr></thead><tbody>
      ${list.map((r) => `<tr><td><b>${r.code}</b><div class="muted small">${r.seats} seats · ${esc(r.make || '')}</div></td><td class="small">${esc(r.school)}</td><td class="small">${esc(r.route || '')}</td><td class="small">${esc(r.driver || 'supplier driver')}</td><td class="small">${esc(r.assistant)}</td>
      <td class="num">${r.students}/${r.seats}</td><td class="num ${r.status === 'active' && r.empty_seats >= 10 ? 'neg' : ''}">${r.status === 'active' ? r.empty_seats : ''}</td><td class="num">${r.km ? fmt(r.km) : ''}</td>
      <td class="num">${r.l_per_100km ? fmt1(r.l_per_100km) : ''}${r.fuel_ratio > S.meta.settings.fuel_flag_ratio ? ' <span class="chip warn"><span aria-hidden="true">!</span>High</span>' : ''}</td>
      <td>${r.status === 'active' ? (r.off_days ? `<span class="chip warn"><span aria-hidden="true">!</span>${r.off_days} days off road</span>` : '<span class="chip good"><span aria-hidden="true">✓</span>Running</span>') : `<span class="chip neutral">${r.status}</span>`}</td>
      <td class="small">${soon(r.insurance_expiry) ? `<span class="chip warn"><span aria-hidden="true">!</span>Insurance ${r.insurance_expiry}</span> ` : ''}${soon(r.registration_expiry) ? `<span class="chip warn"><span aria-hidden="true">!</span>Registration ${r.registration_expiry}</span>` : ''}</td>${isOwner() ? '' : `<td><button class="btn sm" data-eb="${r.code}">Edit</button></td>`}</tr>`).join('') || '<tr><td colspan="12" class="muted">No buses yet. Add the first bus.</td></tr>'}</tbody></table>`;
    $$('[data-eb]').forEach((b) => { b.onclick = () => busForm(b.dataset.eb, () => renderShell()); });
    $('#fc').textContent = `${list.length} of ${rows.length} buses`;
    $$('#ft th.sortable').forEach((h) => { h.onclick = () => { if (key === h.dataset.k) dir = -dir; else { key = h.dataset.k; dir = 1; } draw(); }; });
  }
  root.innerHTML = `<div class="page-head"><div><h2>Buses and routes</h2><div class="sub">Everything for running the buses: who drives what, seats, distance and fuel, documents. Month to date.</div></div><div class="row right"><a class="btn" href="#/staff">Staff register</a>${isOwner() ? '<a class="btn" href="#/people">Driver results</a>' : '<button class="btn primary" id="addB">+ Add bus</button>'}</div></div>
    ${flags.length ? `<div class="card" style="margin-bottom:14px"><h3>To fix</h3><div class="cap">From the daily logs.</div><ul class="flags">${flags.map((f) => `<li class="${f.severity}"><span class="ico" aria-hidden="true">${f.severity === 'serious' ? '✕' : '!'}</span><span>${esc(f.text)}</span></li>`).join('')}</ul></div>` : '<div class="note ok">Nothing to fix right now.</div>'}
    <div class="row" style="margin-bottom:10px"><select id="fs"><option value="">All buses</option><option value="empty">10 or more empty seats</option><option value="fuel">High fuel use</option><option value="expiry">Documents expiring soon</option><option value="idle">Idle</option><option value="maintenance">In maintenance</option></select><input id="fq" placeholder="Search bus, school, route, person" style="width:260px"><span class="muted small" id="fc"></span></div>
    <div class="tbl-wrap" id="ft" style="max-height:640px"></div>`;
  if ($('#addB')) $('#addB').onclick = () => busForm(null, () => renderShell());
  $('#fs').onchange = (e) => { st = e.target.value; draw(); }; $('#fq').oninput = (e) => { text = e.target.value; draw(); };
  draw();
};
