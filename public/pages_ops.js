/* Daily-use screens: daily log, money (entries, receipts, approvals, changes), incidents, students, payroll. */
window.P = window.P || {};
const isMgmt = () => ['owner', 'accountant'].includes(S.user.role);
const isOwner = () => S.user.role === 'owner';
const isAcc = () => S.user.role === 'accountant';
const todayStr = () => S.meta.today;
const shiftDate = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const busOptions = (sel, blank = true) => (blank ? '<option value="">-</option>' : '') + S.meta.buses.map((b) => `<option value="${b.code}" ${b.code === sel ? 'selected' : ''}>${b.code}${b.status !== 'active' ? ' (' + b.status + ')' : ''}</option>`).join('');

/* ---- helpers ---- */
async function resizeImage(file) {
  if (!file.type.startsWith('image/') || file.size < 400 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file); const max = 1600; const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82)); return blob ? new File([blob], (file.name || 'receipt').replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch (e) { return file; }
}
async function showReceipts(txnId) {
  const list = await api(`/txns/${txnId}/attachments`);
  if (!list.length) return toast('No receipt attached to this entry');
  modal('Receipt for ' + tid(txnId), list.map((a) => a.mime === 'application/pdf' ? `<iframe src="/api/attachments/${a.id}" style="width:100%;height:65vh;border:1px solid var(--line)" title="Receipt PDF"></iframe>` : `<img src="/api/attachments/${a.id}" alt="Receipt" style="max-width:100%;border:1px solid var(--line);border-radius:8px">`).join('<hr>') + `<div class="small muted" style="margin-top:8px">Uploaded by ${esc(list[0].uploaded_by)} on ${esc(list[0].created_at.replace('T', ' '))}</div>`);
}
// Search-as-you-type picker. Fills hidden input `name` in form `form` with the chosen code.
function picker(box, { type, label, hint, onPick }) {
  box.innerHTML = `<label>${label}</label><input class="pk-in" placeholder="${hint}" autocomplete="off"><input type="hidden" class="pk-val"><div class="pk-list"></div>`;
  const inp = $('.pk-in', box), val = $('.pk-val', box), list = $('.pk-list', box); let t;
  inp.oninput = () => { val.value = ''; clearTimeout(t); t = setTimeout(async () => {
    if (inp.value.trim().length < 1) { list.innerHTML = ''; return; }
    try { const r = await api(`/lookup?type=${type}&q=${encodeURIComponent(inp.value.trim())}`);
      list.innerHTML = r.length ? r.map((x) => `<button type="button" class="pk-item" data-c="${x.code}" data-b="${x.bus_code || ''}">${x.code} <span class="muted">${type === 'staff' ? esc(x.name) + ' · ' + esc(x.role) : esc(x.school || '')}</span> <span class="muted">${x.bus_code || ''}</span></button>`).join('') : '<div class="muted small" style="padding:6px">No match</div>';
      $$('.pk-item', list).forEach((b) => { b.onclick = () => { val.value = b.dataset.c; inp.value = b.dataset.c; list.innerHTML = ''; if (onPick) onPick(b.dataset); }; });
    } catch (e) { list.innerHTML = ''; } }, 200); };
  return { get value() { return val.value; }, clear() { inp.value = ''; val.value = ''; } };
}

/* ---------------- Daily log ---------------- */
P.today = async function (root) {
  let date = S.logDate || todayStr(); let filter = 'all'; let q = '';
  async function load() {
    const d = await api('/daily?date=' + date);
    const active = d.buses.filter((b) => b.status === 'active');
    const logged = active.filter((b) => b.log).length;
    const canEdit = S.user.role === 'ops';
    let rows = d.buses.filter((b) => (filter === 'all' || (filter === 'missing' ? b.status === 'active' && !b.log : !!b.log)) && (!q || b.code.toLowerCase().includes(q.toLowerCase())));
    root.innerHTML = `<div class="page-head"><div><h2>Daily bus log</h2><div class="sub">One log per bus per day, entered by the operations manager by the end of each school day.</div></div>
      <div class="row right"><button class="btn" id="prev" aria-label="Previous day">‹</button><input type="date" id="dt" value="${date}" max="${todayStr()}"><button class="btn" id="next" aria-label="Next day" ${date >= todayStr() ? 'disabled' : ''}>›</button>
      ${canEdit && active.length - logged > 0 ? '<button class="btn" id="noserv">No school today</button>' : ''}</div></div>
      ${d.locked ? '<div class="note">This month is locked.</div>' : ''}
      ${!d.buses.length ? '<div class="note">No buses yet. Add them under Buses & routes.</div>' : ''}
      <div class="tiles"><div class="tile"><div class="k">Logged</div><div class="v">${logged}<span class="muted" style="font-size:15px"> / ${active.length}</span></div><div class="s">active buses</div></div>
      <div class="tile ${active.length - logged && date < todayStr() ? 'alert' : ''}"><div class="k">Not logged</div><div class="v">${active.length - logged}</div><div class="s">${date < todayStr() ? 'should be zero for a past day' : 'still to come today'}</div></div>
      <div class="tile"><div class="k">Drivers absent</div><div class="v">${active.filter((b) => b.log && !b.log.driver_present).length}</div><div class="s">${active.filter((b) => b.log && b.log.status === 'off_road').length} buses off road</div></div></div>
      <div class="row" style="margin-bottom:10px"><div class="seg" role="group" aria-label="Filter">${[['all', 'All'], ['missing', 'Not logged'], ['done', 'Logged']].map(([k, l]) => `<button data-f="${k}" class="${filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <input id="q" placeholder="Find bus, e.g. BUS-012" value="${esc(q)}" style="width:190px"></div>
      <div class="tbl-wrap"><table class="daily"><thead><tr><th>Bus</th><th>School</th><th>Driver</th><th>Assistant</th><th>Status</th><th class="num">Odometer</th><th class="num">Km</th><th class="num">Students am/pm</th><th>Entered by</th><th></th></tr></thead><tbody>
      ${rows.map((b) => { const l = b.log; const km = l && l.odo_end != null && l.odo_start != null ? l.odo_end - l.odo_start : null;
        return `<tr><td><b>${b.code}</b><div class="muted small">${b.seats} seats</div></td><td>${esc(b.school)}</td>
        <td>${esc(b.driver_code || 'supplier')}${l && !l.driver_present ? ' <span class="chip serious"><span aria-hidden="true">!</span>absent</span>' : ''}${l && l.replacement_name ? `<div class="muted small">${esc(l.replacement_name)}</div>` : ''}</td>
        <td>${esc(b.assistant_code || '')}${l && !l.assistant_present ? ' <span class="chip serious"><span aria-hidden="true">!</span>absent</span>' : ''}</td>
        <td>${b.status !== 'active' ? `<span class="chip neutral">${b.status}</span>` : !l ? '<span class="chip warn"><span aria-hidden="true">…</span>Not logged</span>' : l.status === 'ran' ? '<span class="chip good"><span aria-hidden="true">✓</span>Ran</span>' : `<span class="chip crit"><span aria-hidden="true">✕</span>${l.status === 'off_road' ? 'Off road' : 'No service'}</span>`}</td>
        <td class="num">${l && l.odo_start != null ? fmt(l.odo_start) + '–' + fmt(l.odo_end) : ''}</td><td class="num">${km != null ? km : ''}</td><td class="num">${l && l.students_am != null ? l.students_am + ' / ' + l.students_pm : ''}</td>
        <td class="small">${l ? esc(l.entered_by) : ''}</td>
        <td>${canEdit && b.status === 'active' && !d.locked ? `<button class="btn sm" data-edit="${b.code}">${l ? 'Edit' : 'Add log'}</button>` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`;
    $('#prev').onclick = () => { date = shiftDate(date, -1); S.logDate = date; load(); };
    $('#next').onclick = () => { date = shiftDate(date, 1); S.logDate = date; load(); };
    $('#dt').onchange = (e) => { date = e.target.value || date; S.logDate = date; load(); };
    $$('[data-f]').forEach((b) => { b.onclick = () => { filter = b.dataset.f; load(); }; });
    $('#q').oninput = (e) => { q = e.target.value; const pos = e.target.selectionStart; load().then(() => { const i = $('#q'); i.focus(); i.setSelectionRange(pos, pos); }); };
    if ($('#noserv')) $('#noserv').onclick = () => { const m = modal('No school today', `<p>This marks every active bus that has no log on ${date} as "no service" (holiday, school closed). Buses already logged are not changed.</p><div class="field"><label>Reason</label><input id="nr" value="School holiday"></div><div id="ne"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Mark all</button>');
      $('#go', m).onclick = async () => { try { const r = await api('/daily/no-service', { method: 'POST', body: { date, reason: $('#nr', m).value } }); closeModal(); toast(`${r.marked} buses marked`); load(); } catch (e) { $('#ne', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } }; };
    $$('[data-edit]').forEach((b) => { b.onclick = () => editLog(d.buses.find((x) => x.code === b.dataset.edit), date, d.locked, load); });
  }
  await load();
};

function editLog(b, date, locked, reload) {
  const l = b.log || {};
  const val = (v) => (v == null ? '' : v);
  const m = modal(`${b.code} · ${date}`, `<form id="lf">
    <div class="fgrid"><div class="field"><label>Bus status today</label><select name="status"><option value="ran" ${l.status === 'ran' || !l.status ? 'selected' : ''}>Ran</option><option value="off_road" ${l.status === 'off_road' ? 'selected' : ''}>Off road (breakdown)</option><option value="no_service" ${l.status === 'no_service' ? 'selected' : ''}>No service (holiday / school closed)</option></select></div>
    <div class="field"><label>Trips done</label><input name="trips" type="number" min="0" value="${val(l.trips ?? 2)}"></div>
    <div class="field"><label>Driver ${esc(b.driver_code || '(supplier driver)')}</label><select name="driver_present"><option value="1" ${l.driver_present !== 0 ? 'selected' : ''}>Present</option><option value="0" ${l.driver_present === 0 ? 'selected' : ''}>Absent</option></select></div>
    <div class="field"><label>Assistant ${esc(b.assistant_code || '')}</label><select name="assistant_present"><option value="1" ${l.assistant_present !== 0 ? 'selected' : ''}>Present</option><option value="0" ${l.assistant_present === 0 ? 'selected' : ''}>Absent</option></select></div>
    <div class="field" style="grid-column:1/-1"><label>Replacement driver or assistant (name, if any)</label><input name="replacement_name" value="${esc(l.replacement_name || '')}"></div>
    <div class="field"><label>Odometer at start (km)</label><input name="odo_start" type="number" min="0" value="${val(l.odo_start ?? b.prev_odo)}"></div>
    <div class="field"><label>Odometer at end (km)</label><input name="odo_end" type="number" min="0" value="${val(l.odo_end)}"></div>
    <div class="field"><label>Students on board, morning</label><input name="students_am" type="number" min="0" value="${val(l.students_am)}"></div>
    <div class="field"><label>Students on board, afternoon</label><input name="students_pm" type="number" min="0" value="${val(l.students_pm)}"></div>
    <div class="field" style="grid-column:1/-1"><label>Notes (breakdown, incident, delay)</label><textarea name="notes" rows="2">${esc(l.notes || '')}</textarea></div></div>
    <div class="muted small">Previous recorded end odometer: ${b.prev_odo != null ? fmt(b.prev_odo) : 'none'}. A different start reading is flagged.</div><div id="lw"></div></form>`,
    `<button class="btn" data-fuel>Add fuel fill</button><button class="btn primary" id="save">Save log</button>`);
  $('#save', m).onclick = async () => {
    const f = Object.fromEntries(new FormData($('#lf', m)).entries());
    const body = { ...f, log_date: date, bus_code: b.code, driver_code: b.driver_code, assistant_code: b.assistant_code, driver_present: f.driver_present === '1', assistant_present: f.assistant_present === '1' };
    try { const r = await api('/daily', { method: 'POST', body }); if (r.warnings && r.warnings.length) toast(r.warnings.join(' ')); else toast('Saved'); closeModal(); reload(); } catch (e) { $('#lw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
  };
  $('[data-fuel]', m).onclick = () => { closeModal(); moneyForm({ bus_code: b.code, txn_date: date, category: 'Fuel', odometer: l.odo_end || '' }, () => reload()); };
}

/* ---------------- Money ---------------- */
P.money = async function (root) {
  const mgmt = isMgmt();
  let status = mgmt ? 'pending' : '', category = '', text = '', tab = S.moneyTab || 'entries'; S.moneyTab = '';
  async function load() {
    const qs = new URLSearchParams({ limit: 400 }); if (status !== 'pending') qs.set('month', S.month); if (status) qs.set('status', status); if (category) qs.set('category', category); if (text) qs.set('q', text);
    const [d, changes] = await Promise.all([api('/txns?' + qs), mgmt ? api('/changes') : Promise.resolve([])]);
    const pendingChanges = changes.filter((c) => c.status === 'pending');
    if (isOwner()) { S.approvalCount = pendingChanges.length + (status === 'pending' ? d.total : S.approvalCount || 0); }
    const cats = [...S.meta.in_cats, ...S.meta.out_cats];
    const canApprove = mgmt;
    const pendingIds = d.rows.filter((t) => t.status === 'pending' && t.entered_by !== S.user.username).map((t) => t.id);
    const sub = isOwner() ? 'You approve or reject what the accountant enters, and changes to fees, pay and rent. You do not enter data.' : isAcc() ? "You approve the operations manager's entries and record money in and out. The owner approves yours." : 'Enter fuel, maintenance and fines with a photo of the receipt. The accountant approves each entry.';
    root.innerHTML = `<div class="page-head"><div><h2>${isOwner() ? 'Approvals' : mgmt ? 'Money in and out' : 'My entries'}</h2><div class="sub">${sub}</div></div>
      <div class="row right">${tab === 'entries' ? monthPicker() : ''}${isOwner() ? '' : '<a class="btn" href="#/incidents">Fines & incidents</a><button class="btn primary" id="add">+ New entry</button>'}</div></div>
      ${mgmt ? `<div class="seg" style="margin-bottom:12px" role="group" aria-label="View"><button data-tab="entries" class="${tab === 'entries' ? 'on' : ''}">Entries</button><button data-tab="changes" class="${tab === 'changes' ? 'on' : ''}">Changes to fees, pay and rent${pendingChanges.length ? ` (${pendingChanges.length})` : ''}</button></div>` : ''}
      <div id="pane"></div>`;
    const pane = $('#pane');
    if (tab === 'changes') {
      pane.innerHTML = `${isOwner() && pendingChanges.length > 1 ? `<div class="row" style="margin-bottom:10px"><button class="btn" id="cAll">Approve all ${pendingChanges.length}</button><span class="muted small">Use after checking the list below.</span></div>` : ''}<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>What</th><th class="num">Was</th><th class="num">Now</th><th>Asked by</th><th>Status</th><th></th></tr></thead><tbody>
        ${changes.map((c) => `<tr><td class="small">${esc(c.created_at.slice(0, 10))}</td><td>${esc(c.label)}</td><td class="num">${esc(c.old_value)}</td><td class="num"><b>${esc(c.new_value)}</b></td><td class="small">${esc(c.requested_by)}</td>
          <td>${c.status === 'pending' ? '<span class="chip warn"><span aria-hidden="true">…</span>Waiting</span>' : c.status === 'approved' ? `<span class="chip good"><span aria-hidden="true">✓</span>Approved</span>` : `<span class="chip crit"><span aria-hidden="true">✕</span>Rejected</span>`}${c.reason ? `<div class="muted small">${esc(c.reason)}</div>` : ''}</td>
          <td style="white-space:nowrap">${isOwner() && c.status === 'pending' ? `<button class="btn sm" data-cok="${c.id}">Approve</button> <button class="btn sm danger" data-cno="${c.id}">Reject</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No changes requested.</td></tr>'}</tbody></table></div>`;
      if ($('#cAll')) $('#cAll').onclick = async () => { try { const r = await api('/changes/approve-all', { method: 'POST', body: {} }); toast(`${r.approved} approved and applied`); S.meta = await api('/meta'); load(); } catch (e) { toast(e.message, true); } };
      $$('[data-cok]').forEach((b) => { b.onclick = async () => { try { await api(`/changes/${b.dataset.cok}/decide`, { method: 'POST', body: { decision: 'approve' } }); toast('Approved and applied'); S.meta = await api('/meta'); load(); } catch (e) { toast(e.message, true); } }; });
      $$('[data-cno]').forEach((b) => { b.onclick = () => reasonModal('Reject this change', 'Why is it rejected?', async (reason) => { await api(`/changes/${b.dataset.cno}/decide`, { method: 'POST', body: { decision: 'reject', reason } }); toast('Rejected'); load(); }); });
    } else {
      pane.innerHTML = `${S.meta.locked.includes(S.month) ? '<div class="note">This month is locked. Entries cannot be added to it.</div>' : ''}
      <div class="row" style="margin-bottom:10px"><div class="seg" role="group" aria-label="Status">${[['', 'All'], ['pending', mgmt ? 'To approve' : 'Pending'], ['verified', 'Approved'], ['rejected', 'Rejected / voided']].map(([k, l]) => `<button data-s="${k}" class="${status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="cat"><option value="">All categories</option>${cats.map((c) => `<option ${c === category ? 'selected' : ''}>${c}</option>`).join('')}</select>
      <input id="q" placeholder="Search reference, student, staff" value="${esc(text)}" style="width:240px">
      ${canApprove && status === 'pending' && pendingIds.length ? `<button class="btn" id="apAll">Approve all ${pendingIds.length}</button>` : ''}</div>
      <div class="muted small" style="margin-bottom:6px">${status === 'pending' ? 'Approval queue: pending entries from all months. ' : ''}${d.total > d.rows.length ? `Showing ${d.rows.length} of ${fmt(d.total)}. Narrow the filters to see the rest.` : `${fmt(d.total)} entr${d.total === 1 ? 'y' : 'ies'}`}</div>
      <div class="tbl-wrap"><table><thead><tr><th>ID</th><th>Date</th><th>Category</th><th class="num">AED</th><th>Bus / who</th><th>Reference</th><th>Receipt</th><th>Entered / approved</th><th>Status</th><th></th></tr></thead><tbody>
      ${d.rows.map((t) => `<tr><td class="small">${tid(t.id)}</td><td class="small">${t.txn_date}</td><td>${esc(t.category)}${t.litres ? `<div class="muted small">${fmt1(t.litres)} L @ ${t.odometer ? fmt(t.odometer) + ' km' : 'no km'}</div>` : ''}<div class="muted small">${esc(t.method)}</div></td>
      <td class="num ${t.type === 'in' ? 'pos' : ''}">${t.type === 'in' ? '+' : '-'}${fmt2(t.amount)}</td><td class="small">${[t.bus_code, t.student_code, t.staff_code, t.supplier_code].filter(Boolean).map(esc).join(' · ')}</td>
      <td class="small">${esc(t.receipt_ref)}</td><td>${t.receipt_id ? `<button class="btn sm" data-rc="${t.id}">View</button>` : '<span class="muted small">none</span>'}</td><td class="small">${esc(t.entered_by)}${t.approved_by ? ' → ' + esc(t.approved_by) : ''}${t.reject_reason ? `<div class="neg">${esc(t.reject_reason)}</div>` : ''}</td><td>${statusChip(t.status)}</td>
      <td style="white-space:nowrap">${canApprove && t.status === 'pending' ? `<button class="btn sm" data-ok="${t.id}" ${t.entered_by === S.user.username ? 'disabled title="Your own entry"' : ''}>Approve</button> <button class="btn sm danger" data-no="${t.id}" ${t.entered_by === S.user.username ? 'disabled title="Your own entry"' : ''}>Reject</button>` : ''}${isOwner() && t.status === 'verified' ? `<button class="btn sm" data-void="${t.id}">Void</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">Nothing here.</td></tr>'}
      </tbody></table></div>`;
      bindMonth(load);
      $$('[data-s]').forEach((b) => { b.onclick = () => { status = b.dataset.s; load(); }; });
      $('#cat').onchange = (e) => { category = e.target.value; load(); };
      $('#q').onchange = (e) => { text = e.target.value; load(); };
      $$('[data-rc]').forEach((b) => { b.onclick = () => showReceipts(b.dataset.rc).catch((e) => toast(e.message, true)); });
      if ($('#apAll')) $('#apAll').onclick = async () => { try { const r = await api('/txns/approve-batch', { method: 'POST', body: { ids: pendingIds } }); toast(`${r.approved} approved` + (r.skipped.length ? `, ${r.skipped.length} skipped (${[...new Set(r.skipped.map((x) => x.why))].join(', ')})` : '')); load(); } catch (e) { toast(e.message, true); } };
      $$('[data-ok]').forEach((b) => { b.onclick = async () => { try { await api(`/txns/${b.dataset.ok}/approve`, { method: 'POST', body: {} }); toast('Approved'); load(); } catch (e) { toast(e.message, true); } }; });
      $$('[data-no]').forEach((b) => { b.onclick = () => reasonModal('Reject entry ' + tid(b.dataset.no), 'Why is it rejected?', async (reason) => { await api(`/txns/${b.dataset.no}/reject`, { method: 'POST', body: { reason } }); toast('Rejected'); load(); }); });
      $$('[data-void]').forEach((b) => { b.onclick = () => reasonModal('Void entry ' + tid(b.dataset.void), 'Reason (kept in the record; the entry stays visible as voided)', async (reason) => { await api(`/txns/${b.dataset.void}/void`, { method: 'POST', body: { reason } }); toast('Voided'); load(); }); });
    }
    if ($('#add')) $('#add').onclick = () => moneyForm({}, load);
    $$('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; load(); }; });
    if (tab === 'changes') bindMonth(load);
  }
  await load();
};
function reasonModal(title, label, onOk) {
  const m = modal(title, `<div class="field"><label>${label}</label><textarea id="why" rows="3"></textarea></div><div id="we"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Confirm</button>');
  $('#go', m).onclick = async () => { try { await onOk($('#why', m).value); closeModal(); } catch (e) { $('#we', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } };
}

function moneyForm(pre, reload) {
  const role = S.user.role;
  const allowed = role === 'ops' ? ['Fuel', 'Maintenance and repairs', 'Salik and parking', 'Fines', 'Other bus cost'] : [...S.meta.in_cats, ...S.meta.out_cats];
  const methods = ['Bank transfer', 'Cash', 'Cheque', 'Card', 'Fuel card', 'Salik account'];
  const v = (k, d = '') => esc(pre[k] ?? d);
  const m = modal('New entry', `<form id="mf"><div id="mw"></div><div class="fgrid">
    <div class="field"><label>Date</label><input name="txn_date" type="date" value="${v('txn_date', todayStr())}" max="${todayStr()}" required></div>
    <div class="field"><label>Category</label><select name="category" id="mcat">${allowed.map((c) => `<option ${c === pre.category ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    <div class="field"><label>Amount (AED)</label><input name="amount" type="number" step="0.01" min="0.01" required></div>
    <div class="field"><label>Method</label><select name="method" id="mmeth">${methods.map((c) => `<option>${c}</option>`).join('')}</select></div>
    <div class="field"><label>Receipt number or bank reference</label><input name="receipt_ref" required></div>
    <div class="field"><label>Bus</label><select name="bus_code" id="mbus">${busOptions(pre.bus_code)}</select></div>
    <div class="field" id="pkS"></div>
    ${role === 'accountant' ? '<div class="field" id="pkE"></div>' : ''}
    ${role === 'accountant' ? `<div class="field" id="pkU"><label>Supplier (type the name)</label><input name="supplier_name" list="suplist2" autocomplete="off"><datalist id="suplist2">${(S.meta.suppliers || []).map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist></div>` : ''}
    <div class="field" id="fl1"><label>Litres (fuel)</label><input name="litres" type="number" step="0.1" min="0"></div>
    <div class="field" id="fl2"><label>Odometer (fuel)</label><input name="odometer" type="number" value="${v('odometer')}"></div>
    <div class="field" style="grid-column:1/-1"><label>Description</label><input name="description"></div>
    <div class="field" style="grid-column:1/-1"><label id="rcl">Photo or PDF of the receipt</label><input type="file" id="rcf" accept="image/*,application/pdf"><div class="muted small" id="rch"></div></div></div>
    <div class="muted small">Entered by ${esc(S.user.username)}. A different person must approve it.</div></form>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sv">Save entry</button>');
  const sp = picker($('#pkS', m), { type: 'student', label: 'Student (fees)', hint: 'Type student code, bus or school', onPick: (x) => { if (x.b) $('#mbus', m).value = x.b; } });
  const ep = role === 'accountant' ? picker($('#pkE', m), { type: 'staff', label: 'Employee', hint: 'Type code or name' }) : null;
  const sync = () => {
    const f = $('#mcat', m).value === 'Fuel'; $('#fl1', m).style.display = $('#fl2', m).style.display = f ? '' : 'none';
    const need = role === 'ops' || $('#mmeth', m).value === 'Cash';
    $('#rcl', m).textContent = 'Photo or PDF of the receipt' + (need ? ' (required)' : ' (optional for bank transfers: the statement is the proof)');
    $('#rch', m).textContent = need && role !== 'ops' ? 'Cash entries need a photo of the numbered receipt.' : '';
    $('#pkS', m).style.display = $('#mcat', m).value === 'Parent fee' ? '' : 'none';
    if ($('#pkU', m)) $('#pkU', m).style.display = $('#mcat', m).value === 'Supplier rent' ? '' : 'none';
    if (ep) $('#pkE', m).style.display = /Salar|Advance/.test($('#mcat', m).value) ? '' : 'none';
  };
  $('#mcat', m).onchange = sync; $('#mmeth', m).onchange = sync; sync();
  $('#sv', m).onclick = async () => {
    const fd = new FormData($('#mf', m));
    fd.set('type', S.meta.in_cats.includes(fd.get('category')) ? 'in' : 'out');
    if (sp.value) fd.set('student_code', sp.value); else fd.delete('student_code');
    if (ep && ep.value) fd.set('staff_code', ep.value);
    if (fd.get('category') === 'Supplier rent') {
      const nm = String(fd.get('supplier_name') || '').trim(); if (!nm) return $('#mw', m).innerHTML = '<div class="note bad">Type the supplier name.</div>';
      const hit = (S.meta.suppliers || []).find((x) => x.name.trim().toLowerCase() === nm.toLowerCase());
      if (hit) fd.set('supplier_code', hit.code); else { try { const r = await api('/supplier-name', { method: 'POST', body: { name: nm } }); fd.set('supplier_code', r.code); S.meta = await api('/meta'); } catch (e) { return $('#mw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } }
    }
    fd.delete('supplier_name');
    if (fd.get('category') === 'Parent fee' && !sp.value) return $('#mw', m).innerHTML = '<div class="note bad">Choose the student from the list.</div>';
    const f = $('#rcf', m).files[0]; if (f) fd.set('receipt', await resizeImage(f), f.name);
    $('#sv', m).disabled = true;
    try { const r = await api('/txns', { method: 'POST', body: fd }); toast(r.warnings.length ? 'Saved. ' + r.warnings.join(' ') : 'Saved, waiting for approval'); closeModal(); reload(); } catch (e) { $('#sv', m).disabled = false; $('#mw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
  };
}

/* ---------------- Incidents ---------------- */
P.incidents = async function (root) {
  async function load() {
    const rows = await api('/incidents?month=' + S.month);
    root.innerHTML = `<div class="page-head"><div><h2>Fines and incidents</h2><div class="sub">The driver and assistant on duty are filled in from the daily log for that bus and date.</div></div><div class="row right">${monthPicker()}<a class="btn" href="#/money">Back to money</a>${isOwner() ? '' : '<button class="btn primary" id="add">+ New</button>'}</div></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Bus</th><th>Driver</th><th>Assistant</th><th>Kind</th><th class="num">AED</th><th>Reference</th><th>Description</th></tr></thead><tbody>
      ${rows.map((i) => `<tr><td>${i.inc_date}</td><td>${esc(i.bus_code)}</td><td>${esc(i.driver_code)}</td><td>${esc(i.assistant_code)}</td><td>${esc(i.kind)}</td><td class="num">${i.amount ? fmt(i.amount) : ''}</td><td class="small">${esc(i.ref)}</td><td class="small">${esc(i.description)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Nothing recorded this month.</td></tr>'}</tbody></table></div>`;
    bindMonth(load);
    if ($('#add')) $('#add').onclick = () => {
      const m = modal('New incident or fine', `<form id="if"><div id="iw"></div><div class="fgrid"><div class="field"><label>Date</label><input name="inc_date" type="date" value="${todayStr()}" max="${todayStr()}" required></div>
        <div class="field"><label>Kind</label><select name="kind"><option>Fine</option><option>Salik</option><option>Damage</option><option>Complaint</option><option>Breakdown</option><option>Accident</option></select></div>
        <div class="field"><label>Bus</label><select name="bus_code">${busOptions('', true)}</select></div><div class="field"><label>Amount (AED, if any)</label><input name="amount" type="number" step="0.01" min="0"></div>
        <div class="field"><label>Fine / notice reference</label><input name="ref"></div><div class="field"><label>Payment method</label><select name="method"><option>Bank transfer</option><option>Cash</option><option>Card</option></select></div>
        <div class="field" style="grid-column:1/-1"><label>What happened</label><input name="description"></div>
        <label class="check" style="grid-column:1/-1"><input type="checkbox" name="record_payment"> Also record the payment as an entry for approval (needs a reference)</label></div></form>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sv">Save</button>');
      $('#sv', m).onclick = async () => {
        const f = Object.fromEntries(new FormData($('#if', m)).entries()); f.record_payment = !!f.record_payment;
        try { const r = await api('/incidents', { method: 'POST', body: f }); toast(`Saved. On duty: driver ${r.driver_code || 'unknown'}, assistant ${r.assistant_code || 'unknown'}`); closeModal(); load(); } catch (e) { $('#iw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
      };
    };
  }
  await load();
};

/* ---------------- Students & fees ---------------- */
P.students = async function (root) {
  let bus = ''; let only = false; let q = '';
  const canEdit = !isOwner();
  async function load() {
    const rows = await api(`/students?month=${S.month}${bus ? '&bus=' + bus : ''}`);
    const fees = S.user.role !== 'ops';
    const billed = fees ? rows.reduce((a, r) => a + r.net, 0) : 0, paid = fees ? rows.reduce((a, r) => a + r.paid, 0) : 0, out = fees ? rows.reduce((a, r) => a + r.outstanding, 0) : 0;
    const noFee = fees ? rows.filter((r) => !r.monthly_fee).length : 0;
    let list = only && fees ? rows.filter((r) => r.outstanding > 0) : rows;
    if (q) list = list.filter((r) => (r.code + ' ' + r.school + ' ' + r.bus_code).toLowerCase().includes(q.toLowerCase()));
    root.innerHTML = `<div class="page-head"><div><h2>Students${fees ? ' and parent fees' : ''}</h2><div class="sub">Codes only, no names. Give the parent the student code to quote as the payment reference. Withdraw a student the same day so the empty seat shows correctly.</div></div><div class="row right">${monthPicker()}<select id="bus">${busOptions(bus).replace('<option value="">-</option>', '<option value="">All buses</option>')}</select>${canEdit ? '<button class="btn primary" id="addS">+ Add student</button>' : ''}</div></div>
      <div class="tiles"><div class="tile"><div class="k">Students</div><div class="v">${fmt(rows.length)}</div></div>${!fees ? '' : `<div class="tile"><div class="k">Billed</div><div class="v">${fmt(billed)}</div><div class="s">AED</div></div>
      <div class="tile"><div class="k">Collected (approved)</div><div class="v">${fmt(paid)}</div><div class="s">${billed ? pct(paid / billed) : ''}</div></div><div class="tile ${out > 0 ? 'alert' : ''}"><div class="k">Outstanding</div><div class="v">${fmt(out)}</div><div class="s">${rows.filter((r) => r.outstanding > 0).length} students</div></div>${noFee ? `<div class="tile alert"><div class="k">No fee set</div><div class="v">${noFee}</div><div class="s">not being billed</div></div>` : ''}`}</div>
      <div class="row" style="margin-bottom:8px">${fees ? `<label class="check"><input type="checkbox" id="only" ${only ? 'checked' : ''}> Only students who still owe</label>` : ''}<input id="sq" placeholder="Search code, school, bus" value="${esc(q)}" style="width:220px"></div>
      <div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Bus</th><th>School</th>${fees ? '<th class="num">Net fee</th><th class="num">Paid</th><th class="num">Awaiting approval</th><th class="num">Owes</th>' : ''}<th>Since</th><th></th></tr></thead><tbody>
      ${list.slice(0, 500).map((r) => `<tr><td><b>${r.code}</b></td><td>${r.bus_code}</td><td class="small">${esc(r.school)}</td>${fees ? `<td class="num">${r.monthly_fee ? fmt(r.net) : '<span class="chip warn"><span aria-hidden="true">!</span>not set</span>'}</td><td class="num">${fmt(r.paid)}</td><td class="num">${r.paid_pending ? fmt(r.paid_pending) : ''}</td><td class="num ${r.outstanding > 0 ? 'neg' : ''}">${r.outstanding > 0 ? fmt(r.outstanding) : ''}</td>` : ''}<td class="small">${r.start_date}</td>
      <td style="white-space:nowrap">${canEdit ? `<button class="btn sm" data-edit="${r.code}">Edit</button> <button class="btn sm" data-end="${r.code}">Withdraw</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No students yet.</td></tr>'}</tbody></table></div>${list.length > 500 ? `<div class="muted small" style="margin-top:6px">Showing 500 of ${list.length}. Filter by bus.</div>` : ''}`;
    bindMonth(load); $('#bus').onchange = (e) => { bus = e.target.value; load(); }; if ($('#only')) $('#only').onchange = (e) => { only = e.target.checked; load(); };
    $('#sq').onchange = (e) => { q = e.target.value; load(); };
    if ($('#addS')) $('#addS').onclick = () => studentForm(null, load);
    $$('[data-edit]').forEach((b) => { b.onclick = () => studentForm(rows.find((x) => x.code === b.dataset.edit), load); });
    $$('[data-end]').forEach((b) => { b.onclick = () => { const m = modal('Withdraw ' + b.dataset.end, `<div class="field"><label>Last day of travel</label><input type="date" id="ed" value="${todayStr()}" max="${todayStr()}"></div><div id="ee"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Withdraw</button>'); $('#go', m).onclick = async () => { try { await api(`/students/${b.dataset.end}/end`, { method: 'POST', body: { end_date: $('#ed', m).value } }); toast('Withdrawn'); closeModal(); load(); } catch (e) { $('#ee', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } }; }; });
  }
  await load();
};
function studentForm(st, reload) {
  const acc = isAcc();
  const m = modal(st ? 'Edit ' + st.code : 'Add student', `<form id="sf"><div id="sw"></div><div class="fgrid">
    <div class="field"><label>Bus</label><select name="bus_code" required>${busOptions(st && st.bus_code, !st)}</select></div>
    <div class="field"><label>School</label><input name="school" value="${esc(st ? st.school : '')}" placeholder="from the bus if left empty"></div>
    ${st ? '' : `<div class="field"><label>Start date</label><input name="start_date" type="date" value="${todayStr()}" max="${todayStr()}"></div>`}
    ${acc ? `<div class="field"><label>Monthly fee (AED)${st ? '' : ''}</label><input name="monthly_fee" type="number" min="0" step="1" value="${st && st.monthly_fee ? st.monthly_fee : ''}"></div>${st ? `<div class="field"><label>Monthly discount (AED)</label><input name="discount" type="number" min="0" step="1" value="${st ? st.discount || 0 : ''}"></div>` : ''}` : ''}
    </div><div class="muted small">${acc ? 'Fee and discount changes go to the owner for approval before they apply.' : 'The accountant sets the fee.'} The student code is created automatically.</div></form>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sv">Save</button>');
  $('#sv', m).onclick = async () => {
    const f = Object.fromEntries(new FormData($('#sf', m)).entries());
    try { const r = await api(st ? '/students/' + st.code : '/students', { method: st ? 'PUT' : 'POST', body: f }); closeModal(); toast(st ? (r.messages.join(' ') || 'Saved') : `Added ${r.code}. ${r.warnings.join(' ')}`); reload(); } catch (e) { $('#sw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
  };
}

/* ---------------- Payroll ---------------- */
P.payroll = async function (root) {
  async function load() {
    const d = await api('/payroll?month=' + S.month);
    const cash = d.rows.filter((r) => r.pay_mode === 'Cash'); const canAct = isAcc();
    root.innerHTML = `<div class="page-head"><div><h2>Payroll register</h2><div class="sub">WPS staff are paid in one bank batch. The accountant pays cash salaries against the employee's signature and a witness.</div></div><div class="row right">${monthPicker()}<a class="btn" href="#/staff">Staff register</a>${canAct ? '<button class="btn" id="gen">Generate for this month</button>' : ''}</div></div>
      <div class="tiles"><div class="tile"><div class="k">WPS batch total</div><div class="v">${fmt(d.wps_total)}</div><div class="s">${d.rows.filter((r) => r.pay_mode === 'WPS').length} employees. Must equal the bank debit.</div></div>
      <div class="tile"><div class="k">Cash salaries</div><div class="v">${fmt(d.cash_total)}</div><div class="s">${cash.length} employees. Must equal the cash withdrawn.</div></div>
      <div class="tile ${cash.some((r) => r.status !== 'paid') ? 'alert' : ''}"><div class="k">Cash not yet signed for</div><div class="v">${cash.filter((r) => r.status !== 'paid').length}</div></div></div>
      ${d.rows.length ? `<h3 style="margin:8px 0">Cash salaries</h3><div class="tbl-wrap"><table><thead><tr><th>Employee</th><th>Name</th><th>Role</th><th class="num">AED</th><th>Status</th><th>Paid</th><th>Witness</th><th></th></tr></thead><tbody>
      ${cash.map((r) => `<tr><td>${r.staff_code}</td><td>${esc(r.name)}</td><td class="small">${esc(r.role)}</td><td class="num">${fmt(r.amount)}</td><td>${statusChip(r.status)}</td><td class="small">${r.paid_date || ''}${r.paid_by ? ' by ' + esc(r.paid_by) : ''}</td><td class="small">${esc(r.witness || '')}</td>
      <td>${canAct && r.status !== 'paid' ? `<button class="btn sm" data-pay="${r.id}" data-n="${esc(r.name)}">Record payment</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No cash salaries.</td></tr>'}</tbody></table></div>` : `<div class="note">No payroll rows for this month yet.${canAct ? ' Use "Generate for this month". Staff with no pay set are left out.' : ' The accountant generates them from the staff register.'}</div>`}`;
    bindMonth(load);
    if ($('#gen')) $('#gen').onclick = async () => { try { const r = await api('/payroll/generate', { method: 'POST', body: { month: S.month } }); toast(`${r.created} rows created`); load(); } catch (e) { toast(e.message, true); } };
    $$('[data-pay]').forEach((b) => { b.onclick = () => { const m = modal('Cash salary: ' + b.dataset.n, `<div class="field"><label>Date paid</label><input type="date" id="pd" value="${todayStr()}" max="${todayStr()}"></div><label class="check" style="margin-bottom:10px"><input type="checkbox" id="sg"> The employee signed the printed register</label><div class="field"><label>Witness (name)</label><input id="wt"></div><div id="pe"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Record</button>');
      $('#go', m).onclick = async () => { try { await api(`/payroll/${b.dataset.pay}/cash-paid`, { method: 'POST', body: { signed: $('#sg', m).checked, witness: $('#wt', m).value, paid_date: $('#pd', m).value } }); toast('Recorded'); closeModal(); load(); } catch (e) { $('#pe', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } }; }; });
  }
  await load();
};
