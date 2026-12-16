/* Master data forms: buses and staff register. Entered by the accountant or operations manager; money fields go to the owner as requests. */
window.P = window.P || {};
const ROLES = ['Driver', 'Bus assistant', 'Foreman', 'Operations manager', 'Admin', 'Mechanic', 'Management'];

async function busForm(code, reload) {
  const acc = isAcc();
  const b = code ? await api('/buses/' + code) : {};
  const sups = await api('/supplier-list');
  const types = S.meta.bus_types;
  const m = modal(code ? 'Edit ' + code : 'Add bus', `<form id="bf"><div id="bw"></div><div class="fgrid">
    <div class="field"><label>Type</label><select name="bus_type" id="bt"><option value="">Choose</option>${Object.entries(types).map(([k, l]) => `<option value="${k}" ${b.bus_type === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div class="field" id="bsup"><label>Supplier (type the name)</label><input name="supplier_name" list="suplist" value="${esc((sups.find((s) => s.code === b.supplier_code) || {}).name || '')}" autocomplete="off"><datalist id="suplist">${sups.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist></div>
    <div class="field"><label>Registration plate</label><input name="reg_no" value="${esc(b.reg_no || '')}"></div>
    <div class="field"><label>Make / model</label><input name="make" value="${esc(b.make || '')}"></div>
    <div class="field"><label>Seats</label><input name="seats" type="number" min="1" max="99" value="${esc(b.seats || '')}"></div>
    <div class="field"><label>Status</label><select name="status">${['active', 'idle', 'maintenance'].map((s) => `<option ${b.status === s || (!b.status && s === 'active') ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div class="field"><label>School</label><input name="school" value="${esc(b.school || '')}"></div>
    <div class="field"><label>Route</label><input name="route" value="${esc(b.route || '')}"></div>
    <div class="field"><label>Insurance expires</label><input name="insurance_expiry" type="date" value="${esc(b.insurance_expiry || '')}"></div>
    <div class="field"><label>Registration expires</label><input name="registration_expiry" type="date" value="${esc(b.registration_expiry || '')}"></div>
    ${acc ? `<div class="field" id="brent"><label>Monthly rent to supplier (AED)</label><input name="monthly_rent" type="number" min="0" value="${b.monthly_rent || ''}"></div>
    <div class="field"><label>Insurance per year (AED)</label><input name="insurance_year" type="number" min="0" value="${b.insurance_year || ''}"></div>
    <div class="field"><label>Registration per year (AED)</label><input name="registration_year" type="number" min="0" value="${b.registration_year || ''}"></div>` : ''}
    </div><div class="muted small">${acc ? 'Rent and yearly costs are sent to the owner and apply once approved.' : 'The accountant adds the rent and yearly costs.'} The bus code is created automatically.</div></form>`,
    '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sv">Save</button>');
  const sync = () => { const own = $('#bt', m).value === 'own'; $('#bsup', m).style.display = own ? 'none' : ''; if ($('#brent', m)) $('#brent', m).style.display = own ? 'none' : ''; };
  $('#bt', m).onchange = sync; sync();
  $('#sv', m).onclick = async () => {
    const f = Object.fromEntries(new FormData($('#bf', m)).entries());
    try { const r = await api(code ? '/buses/' + code : '/buses', { method: code ? 'PUT' : 'POST', body: f }); S.meta = await api('/meta'); closeModal(); toast(code ? (r.messages.join(' ') || 'Saved') : `Added ${r.code}. ${r.warnings.join(' ')}`); reload(); } catch (e) { $('#bw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
  };
}

P.staff = async function (root) {
  const owner = isOwner(), acc = isAcc();
  const rows = await api('/staff');
  let q = '', role = '', showLeft = false;
  const pend = acc || owner ? (await api('/changes?status=pending')).filter((c) => c.entity === 'staff') : [];
  function draw() {
    let list = rows.filter((r) => (showLeft || r.status === 'Active') && (!role || r.role === role) && (!q || (r.code + ' ' + r.name + ' ' + (r.bus_code || '')).toLowerCase().includes(q.toLowerCase())));
    const noPay = (acc || owner) ? rows.filter((r) => r.status === 'Active' && !r.monthly_pay).length : 0;
    $('#st').innerHTML = `${noPay ? `<div class="note">${noPay} active staff have no pay set. They are left out of payroll until it is set.</div>` : ''}<div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Role</th><th>Bus</th>${owner || acc ? '<th>Pay mode</th><th class="num">Monthly pay</th>' : ''}<th>Status</th>${owner ? '' : '<th></th>'}</tr></thead><tbody>
      ${list.map((r) => { const p = pend.filter((c) => c.code === r.code); return `<tr><td>${r.code}</td><td>${esc(r.name)}</td><td class="small">${esc(r.role)}</td><td>${esc(r.bus_code || '')}</td>${owner || acc ? `<td>${esc(r.pay_mode)}</td><td class="num">${r.monthly_pay ? fmt(r.monthly_pay) : '<span class="chip warn"><span aria-hidden="true">!</span>not set</span>'}${p.length ? `<div class="muted small">change waiting: ${p.map((c) => esc(c.new_value)).join(', ')}</div>` : ''}</td>` : ''}<td>${r.status === 'Active' ? '<span class="chip good"><span aria-hidden="true">✓</span>Active</span>' : '<span class="chip neutral">Left</span>'}</td>${owner ? '' : `<td><button class="btn sm" data-e="${r.code}">Edit</button></td>`}</tr>`; }).join('') || `<tr><td colspan="8" class="muted">No staff yet.</td></tr>`}</tbody></table></div>`;
    $$('[data-e]').forEach((b) => { b.onclick = () => staffForm(rows.find((x) => x.code === b.dataset.e)); });
  }
  function staffForm(st) {
    const m = modal(st ? 'Edit ' + st.code : 'Add staff', `<form id="ff"><div id="fw"></div><div class="fgrid">
      <div class="field"><label>Full name</label><input name="name" value="${esc(st ? st.name : '')}"></div>
      <div class="field"><label>Role</label><select name="role" ${st ? 'disabled' : ''}>${ROLES.map((r) => `<option ${st && st.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
      <div class="field"><label>Bus (drivers and assistants)</label><select name="bus_code">${busOptions(st && st.bus_code)}</select></div>
      ${st ? `<div class="field"><label>Status</label><select name="status"><option ${st.status === 'Active' ? 'selected' : ''}>Active</option><option ${st.status === 'Left' ? 'selected' : ''}>Left</option></select></div>` : ''}
      ${acc ? `<div class="field"><label>Pay mode</label><select name="pay_mode"><option ${st && st.pay_mode === 'WPS' ? 'selected' : ''}>WPS</option><option ${st && st.pay_mode === 'Cash' ? 'selected' : ''}>Cash</option></select></div><div class="field"><label>Monthly pay (AED)</label><input name="monthly_pay" type="number" min="0" value="${st && st.monthly_pay ? st.monthly_pay : ''}"></div>` : ''}
      </div><div class="muted small">${acc ? 'Pay and pay mode are sent to the owner and apply once approved.' : 'The accountant sets pay.'} The employee code is created automatically.</div></form>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sv">Save</button>');
    $('#sv', m).onclick = async () => {
      const f = Object.fromEntries(new FormData($('#ff', m)).entries()); if (!st) f.role = $('[name=role]', m).value;
      try { const r = await api(st ? '/staff/' + st.code : '/staff', { method: st ? 'PUT' : 'POST', body: f }); closeModal(); toast(st ? (r.messages.join(' ') || 'Saved') : `Added ${r.code}. ${r.warnings.join(' ')}`); renderShell(); } catch (e) { $('#fw', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
    };
  }
  root.innerHTML = `<div class="page-head"><div><h2>Staff register</h2><div class="sub">Drivers, assistants and office staff. ${owner ? 'View only.' : 'Add people here one by one.'}</div></div><div class="row right"><a class="btn" href="#/${owner ? 'people' : 'fleet'}">Back</a>${owner ? '' : '<button class="btn primary" id="as">+ Add staff</button>'}</div></div>
    <div class="row" style="margin-bottom:10px"><select id="rf"><option value="">All roles</option>${ROLES.map((r) => `<option>${r}</option>`).join('')}</select><input id="sq" placeholder="Search code, name, bus" style="width:200px"><label class="check"><input type="checkbox" id="lf"> Show people who left</label></div><div id="st"></div>`;
  $('#rf').onchange = (e) => { role = e.target.value; draw(); }; $('#sq').oninput = (e) => { q = e.target.value; draw(); }; $('#lf').onchange = (e) => { showLeft = e.target.checked; draw(); };
  if ($('#as')) $('#as').onclick = () => staffForm(null);
  draw();
};

/* ---------------- Rates and supplier contracts ---------------- */
P.rates = async function (root) {
  const acc = isAcc();
  const schools = await api('/school-rates');
  const pend = (s) => s.pending.map((p) => (p.field === 'fee_all' ? `all students ${fmt(p.value)}` : `new students ${fmt(p.value)}`)).join(', ');
  root.innerHTML = `<div class="page-head"><div><h2>Fee per school</h2><div class="sub">${acc ? 'Set once. A new student at the school picks the fee up automatically. Every change goes to the owner for approval. Supplier and rent are typed on each bus under Buses and routes.' : 'What is in force. The accountant sets these and you approve them under Approvals.'}</div></div><div class="row right"></div></div>
    <div class="card" style="margin-bottom:14px"><h3>Monthly fee per school</h3><div class="cap">A new student at a school gets this fee automatically. Change a rate and it applies to new students only, unless you tick the box to include current students.</div>
    <div class="tbl-wrap"><table><thead><tr><th>School</th><th class="num">Students</th><th class="num">With a fee</th><th class="num">Fee AED</th><th>Waiting for owner</th>${acc ? '<th></th>' : ''}</tr></thead><tbody>
    ${schools.map((s) => `<tr><td>${esc(s.school)}</td><td class="num">${s.students}</td><td class="num ${s.students - s.with_fee > 0 ? 'neg' : ''}">${s.with_fee}</td><td class="num">${s.fee ? fmt(s.fee) : '<span class="chip warn"><span aria-hidden="true">!</span>not set</span>'}</td><td class="small">${pend(s) || ''}</td>${acc ? `<td><button class="btn sm" data-sf="${esc(s.school)}" data-fee="${s.fee}">${s.fee ? 'Change' : 'Set fee'}</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="6" class="muted">No schools yet. Add buses first; a bus carries its school.</td></tr>'}</tbody></table></div></div>
`;
  bindMonth(() => renderShell());
  $$('[data-sf]').forEach((b) => { b.onclick = () => { const m = modal('Fee for ' + b.dataset.sf, `<div class="field"><label>Monthly fee per student (AED)</label><input id="fv" type="number" min="1" value="${b.dataset.fee || ''}"></div><label class="check"><input type="checkbox" id="fa"> Also change the fee of current students at this school</label><div class="muted small" style="margin-top:6px">Without the tick it applies to new students only. Individual discounts you set per student are kept.</div><div id="fe"></div>`, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Send to owner</button>');
    $('#go', m).onclick = async () => { try { const r = await api('/school-rates', { method: 'POST', body: { school: b.dataset.sf, fee: $('#fv', m).value, apply_existing: $('#fa', m).checked } }); closeModal(); toast(r.requested ? 'Sent to the owner for approval' : 'No change'); renderShell(); } catch (e) { $('#fe', m).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } }; }; });
};
