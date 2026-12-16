// Master data entered in the app (students, staff, buses, suppliers) and the change-request flow.
// Rule: ops and the accountant enter data; the owner only approves or rejects.
// Anything that moves money (fees, pay, rent, thresholds) takes effect only after the owner approves it.
const { db } = require('./db');
const calc = require('./calc');

module.exports = function register(app, h) {
  const { auth, need, wrap, bad, audit, nowIso } = h;
  const num = (v) => (v === '' || v == null ? null : Number(v));
  const str = (v, n = 120) => String(v == null ? '' : v).trim().slice(0, n);

  const MONEY_FIELDS = {
    bus: { monthly_rent: 'monthly rent', insurance_year: 'yearly insurance', registration_year: 'yearly registration' },
    staff: { monthly_pay: 'monthly pay', pay_mode: 'pay mode' },
    student: { monthly_fee: 'monthly fee', discount: 'monthly discount' },
    school: { monthly_fee: 'fee for new students', fee_all: 'fee for ALL current students' },
    setting: { overhead_month: 'shared overhead per month', margin_yellow: 'margin threshold', occupancy_yellow: 'occupancy threshold', fuel_flag_ratio: 'fuel flag ratio', approval_limit_maint: 'maintenance approval limit' },
  };
  const TABLE = { bus: 'buses', staff: 'staff', student: 'students' };

  async function currentValue(entity, code, field) {
    const d = db();
    if (entity === 'setting') { const r = await d.get('SELECT v FROM settings WHERE k = ?', [field]); return r ? r.v : null; }
    if (entity === 'school') { const r = await d.get('SELECT monthly_fee v FROM school_rates WHERE school = ?', [code]); return r ? r.v : 0; }
    const r = await d.get(`SELECT ${field} v FROM ${TABLE[entity]} WHERE code = ?`, [code]); return r ? r.v : null;
  }
  async function createChange(entity, code, field, value, user) {
    const d = db();
    if (!MONEY_FIELDS[entity] || !MONEY_FIELDS[entity][field]) throw new Error('This field cannot be changed here');
    let v = value;
    if (field === 'pay_mode') { if (!['WPS', 'Cash'].includes(v)) throw new Error('Pay mode must be WPS or Cash'); }
    else { v = Number(value); if (!isFinite(v) || v < 0) throw new Error('Enter a number of zero or more'); }
    const old = await currentValue(entity, code, field);
    if (old === null || old === undefined) { if (entity !== 'setting') throw new Error('Record not found'); }
    if (String(old) === String(v) && field !== 'fee_all') return null;
    await d.run(`UPDATE changes SET status = 'rejected', reason = 'Replaced by a newer request', decided_at = ? WHERE status = 'pending' AND entity = ? AND code = ? AND field = ?`, [nowIso(), entity, code || '', field]);
    const what = entity === 'setting' ? `Setting: ${MONEY_FIELDS.setting[field]}` : entity === 'school' ? `${code}: ${MONEY_FIELDS.school[field]}` : `${code} ${MONEY_FIELDS[entity][field]}`;
    const r = await d.run('INSERT INTO changes (entity, code, field, label, old_value, new_value, requested_by, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [entity, code || '', field, what, old == null ? '' : String(old), String(v), user, 'pending', nowIso()]);
    await audit(user, 'request_change', entity, code || field, `${what}: ${old} to ${v}`);
    return r.id;
  }

  async function applySchool(school, fee, all) {
    const d = db(); const ex = await d.get('SELECT school FROM school_rates WHERE school = ?', [school]);
    if (ex) await d.run('UPDATE school_rates SET monthly_fee = ?, updated_at = ? WHERE school = ?', [fee, nowIso(), school]);
    else await d.run('INSERT INTO school_rates (school, monthly_fee, updated_at) VALUES (?,?,?)', [school, fee, nowIso()]);
    if (all) await d.run(`UPDATE students SET monthly_fee = ? WHERE school = ? AND (end_date IS NULL OR end_date = '')`, [fee, school]);
  }
  // ---- change requests ----
  app.get('/api/changes', auth, need('owner', 'accountant'), wrap(async (req, res) => {
    const st = req.query.status;
    res.json(await db().all(`SELECT * FROM changes ${st ? 'WHERE status = ?' : ''} ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 200`, st ? [st] : []));
  }));
  app.post('/api/changes', auth, need('accountant'), wrap(async (req, res) => {
    const { entity, code, field, value } = req.body || {};
    try { const id = await createChange(entity, code, field, value, req.user.username); res.json({ id, unchanged: id === null }); } catch (e) { bad(res, e.message); }
  }));
  app.post('/api/changes/:id/decide', auth, need('owner'), wrap(async (req, res) => {
    const d = db(); const c = await d.get('SELECT * FROM changes WHERE id = ?', [Number(req.params.id)]);
    if (!c) return bad(res, 'Not found', 404);
    if (c.status !== 'pending') return bad(res, 'Already decided');
    const { decision, reason } = req.body || {};
    if (decision === 'reject') {
      if (!str(reason)) return bad(res, 'A reason is required to reject');
      await d.run(`UPDATE changes SET status = 'rejected', decided_by = ?, reason = ?, decided_at = ? WHERE id = ?`, [req.user.username, str(reason, 300), nowIso(), c.id]);
    } else if (decision === 'approve') {
      if (c.entity === 'setting') await d.run('UPDATE settings SET v = ? WHERE k = ?', [c.new_value, c.field]);
      else if (c.entity === 'school') await applySchool(c.code, Number(c.new_value), c.field === 'fee_all');
      else {
        const val = c.field === 'pay_mode' ? c.new_value : Number(c.new_value);
        await d.run(`UPDATE ${TABLE[c.entity]} SET ${c.field} = ? WHERE code = ?`, [val, c.code]);
      }
      await d.run(`UPDATE changes SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?`, [req.user.username, nowIso(), c.id]);
    } else return bad(res, 'Choose approve or reject');
    await audit(req.user.username, decision + '_change', c.entity, c.code || c.field, `${c.label}: ${c.old_value} to ${c.new_value}`);
    res.json({ ok: true });
  }));
  app.post('/api/changes/approve-all', auth, need('owner'), wrap(async (req, res) => {
    const d = db(); const rows = await d.all(`SELECT * FROM changes WHERE status = 'pending' ORDER BY id`); let n = 0;
    for (const c of rows) {
      if (c.entity === 'setting') await d.run('UPDATE settings SET v = ? WHERE k = ?', [c.new_value, c.field]);
      else if (c.entity === 'school') await applySchool(c.code, Number(c.new_value), c.field === 'fee_all');
      else await d.run(`UPDATE ${TABLE[c.entity]} SET ${c.field} = ? WHERE code = ?`, [c.field === 'pay_mode' ? c.new_value : Number(c.new_value), c.code]);
      await d.run(`UPDATE changes SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?`, [req.user.username, nowIso(), c.id]); n++;
    }
    await audit(req.user.username, 'approve_all_changes', 'changes', '', `${n} approved`); res.json({ approved: n });
  }));
  app.get('/api/settings', auth, need('owner', 'accountant'), wrap(async (req, res) => res.json((await calc.getSettings()).raw)));

  // ---- code generators ----
  async function nextCode(table, prefix, pad) {
    const rows = await db().all(`SELECT code FROM ${table} WHERE code LIKE ?`, [prefix + '%']);
    let max = 0; rows.forEach(r => { const n = parseInt(String(r.code).slice(prefix.length), 10); if (n > max) max = n; });
    return prefix + String(max + 1).padStart(pad, '0');
  }

  // ---- students ----
  app.get('/api/lookup', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const q = '%' + str(req.query.q, 40) + '%'; const d = db();
    if (req.query.type === 'staff') {
      if (req.user.role !== 'accountant') return bad(res, 'Not allowed', 403);
      return res.json(await d.all(`SELECT code, name, role, bus_code FROM staff WHERE status = 'Active' AND (code LIKE ? OR name LIKE ? OR bus_code LIKE ?) ORDER BY code LIMIT 15`, [q, q, q]));
    }
    res.json(await d.all(`SELECT code, bus_code, school FROM students WHERE (end_date IS NULL OR end_date = '') AND (code LIKE ? OR bus_code LIKE ? OR school LIKE ?) ORDER BY code LIMIT 15`, [q, q, q]));
  }));
  app.post('/api/students', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const bus = await d.get('SELECT code, school, seats FROM buses WHERE code = ?', [b.bus_code]);
    if (!bus) return bad(res, 'Choose a bus');
    const start = str(b.start_date, 10) || calc.today();
    if (start > calc.today()) return bad(res, 'Start date cannot be in the future');
    const n = await d.get(`SELECT COUNT(*) n FROM students WHERE bus_code = ? AND (end_date IS NULL OR end_date = '')`, [bus.code]);
    const code = await nextCode('students', 'S', 4);
    const school = str(b.school, 80) || bus.school;
    const rate = await d.get('SELECT monthly_fee FROM school_rates WHERE school = ?', [school]);
    const fee = rate && rate.monthly_fee > 0 ? rate.monthly_fee : 0;
    await d.run('INSERT INTO students (code, bus_code, school, monthly_fee, discount, start_date, end_date) VALUES (?,?,?,?,?,?,?)', [code, bus.code, school, fee, 0, start, '']);
    await audit(req.user.username, 'add_student', 'student', code, bus.code);
    const warnings = [];
    if (n.n >= bus.seats) warnings.push(`${bus.code} now has more students than seats (${n.n + 1} of ${bus.seats}).`);
    if (fee > 0 && !(b.monthly_fee !== '' && b.monthly_fee != null && Number(b.monthly_fee) !== fee)) warnings.push(`Fee ${fee} set from the ${school} rate.`);
    else if (req.user.role === 'accountant' && b.monthly_fee !== '' && b.monthly_fee != null) {
      try { await createChange('student', code, 'monthly_fee', b.monthly_fee, req.user.username); warnings.push('The fee is waiting for the owner to approve.'); } catch (e) { warnings.push(e.message); }
    } else if (!(fee > 0)) warnings.push('No fee yet: there is no rate for this school. The accountant sets it under Rates and contracts.');
    res.json({ code, warnings });
  }));
  app.put('/api/students/:code', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const st = await d.get('SELECT code FROM students WHERE code = ?', [req.params.code]); if (!st) return bad(res, 'Not found', 404);
    if (b.bus_code) { if (!(await d.get('SELECT code FROM buses WHERE code = ?', [b.bus_code]))) return bad(res, 'Unknown bus'); await d.run('UPDATE students SET bus_code = ? WHERE code = ?', [b.bus_code, st.code]); }
    if (b.school != null) await d.run('UPDATE students SET school = ? WHERE code = ?', [str(b.school, 80), st.code]);
    const msg = [];
    if (req.user.role === 'accountant') {
      for (const f of ['monthly_fee', 'discount']) if (b[f] !== undefined && b[f] !== '') { try { const id = await createChange('student', st.code, f, b[f], req.user.username); if (id) msg.push(f === 'monthly_fee' ? 'Fee change sent to the owner.' : 'Discount change sent to the owner.'); } catch (e) { return bad(res, e.message); } }
    }
    await audit(req.user.username, 'edit_student', 'student', st.code, JSON.stringify({ bus_code: b.bus_code, school: b.school }));
    res.json({ ok: true, messages: msg });
  }));

  // ---- staff ----
  app.post('/api/staff', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const name = str(b.name, 100); if (!name) return bad(res, 'Name is required');
    const role = ['Driver', 'Bus assistant', 'Foreman', 'Operations manager', 'Admin', 'Mechanic', 'Management'].includes(b.role) ? b.role : null;
    if (!role) return bad(res, 'Choose a role');
    if (b.bus_code && !(await d.get('SELECT code FROM buses WHERE code = ?', [b.bus_code]))) return bad(res, 'Unknown bus');
    const code = await nextCode('staff', 'E', 3);
    await d.run('INSERT INTO staff (code, name, role, bus_code, pay_mode, monthly_pay, status) VALUES (?,?,?,?,?,?,?)', [code, name, role, b.bus_code || null, 'WPS', 0, 'Active']);
    await audit(req.user.username, 'add_staff', 'staff', code, role);
    const warnings = [];
    if (req.user.role === 'accountant') {
      try {
        if (b.pay_mode === 'Cash') await createChange('staff', code, 'pay_mode', 'Cash', req.user.username);
        if (b.monthly_pay !== '' && b.monthly_pay != null) { await createChange('staff', code, 'monthly_pay', b.monthly_pay, req.user.username); warnings.push('Pay is waiting for the owner to approve.'); }
      } catch (e) { warnings.push(e.message); }
    } else warnings.push('No pay yet: the accountant sets it, and staff with no pay are left out of payroll.');
    res.json({ code, warnings });
  }));
  app.put('/api/staff/:code', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const st = await d.get('SELECT * FROM staff WHERE code = ?', [req.params.code]); if (!st) return bad(res, 'Not found', 404);
    if (b.name != null && str(b.name)) await d.run('UPDATE staff SET name = ? WHERE code = ?', [str(b.name, 100), st.code]);
    if (b.bus_code !== undefined) { if (b.bus_code && !(await d.get('SELECT code FROM buses WHERE code = ?', [b.bus_code]))) return bad(res, 'Unknown bus'); await d.run('UPDATE staff SET bus_code = ? WHERE code = ?', [b.bus_code || null, st.code]); }
    if (b.status && ['Active', 'Left'].includes(b.status)) await d.run('UPDATE staff SET status = ? WHERE code = ?', [b.status, st.code]);
    const msg = [];
    if (req.user.role === 'accountant') {
      try {
        if (b.pay_mode && b.pay_mode !== st.pay_mode) { if (await createChange('staff', st.code, 'pay_mode', b.pay_mode, req.user.username)) msg.push('Pay mode change sent to the owner.'); }
        if (b.monthly_pay !== undefined && b.monthly_pay !== '') { if (await createChange('staff', st.code, 'monthly_pay', b.monthly_pay, req.user.username)) msg.push('Pay change sent to the owner.'); }
      } catch (e) { return bad(res, e.message); }
    }
    await audit(req.user.username, 'edit_staff', 'staff', st.code, JSON.stringify({ name: b.name, bus_code: b.bus_code, status: b.status }));
    res.json({ ok: true, messages: msg });
  }));

  // ---- buses ----
  const OPS_BUS = ['reg_no', 'make', 'seats', 'bus_type', 'supplier_code', 'school', 'route', 'status', 'insurance_expiry', 'registration_expiry'];
  app.get('/api/buses/:code', auth, need('ops', 'accountant', 'owner'), wrap(async (req, res) => {
    const b = await db().get('SELECT * FROM buses WHERE code = ?', [req.params.code]); if (!b) return bad(res, 'Not found', 404);
    if (req.user.role === 'ops') { const { monthly_rent, insurance_year, registration_year, ...r } = b; return res.json(r); }
    res.json(b);
  }));
  // Supplier names are typed by hand (accountant or operations manager); an unknown name creates the supplier.
  async function resolveSupplier(b, user) {
    const name = str(b.supplier_name, 120).replace(/\s+/g, ' ');
    if (!name) return;
    const d = db(); const all = await d.all('SELECT code, name FROM suppliers');
    const nk = (x) => String(x).toUpperCase().replace(/\s+/g, ' ').trim();
    const hit = all.find(s => nk(s.name) === nk(name));
    if (hit) { b.supplier_code = hit.code; return; }
    const code = await nextCode('suppliers', 'SUP-', 2);
    await d.run('INSERT INTO suppliers (code, name, contact) VALUES (?,?,?)', [code, name, '']);
    await audit(user.username, 'add_supplier', 'supplier', code, name); b.supplier_code = code;
  }
  app.post('/api/supplier-name', auth, need('accountant'), wrap(async (req, res) => { const b = { supplier_name: (req.body || {}).name }; await resolveSupplier(b, req.user); res.json({ code: b.supplier_code || null }); }));
  function checkBus(b) {
    if (b.bus_type && !calc.BUS_TYPES[b.bus_type]) return 'Choose a bus type';
    if (b.seats != null && b.seats !== '' && !(Number(b.seats) > 0 && Number(b.seats) < 100)) return 'Seats must be between 1 and 99';
    for (const f of ['insurance_expiry', 'registration_expiry']) if (b[f] && !/^\d{4}-\d{2}-\d{2}$/.test(b[f])) return 'Expiry dates must be real dates';
    if (b.status && !['active', 'idle', 'maintenance'].includes(b.status)) return 'Status must be active, idle or maintenance';
    return null;
  }
  app.post('/api/buses', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const err = checkBus(b); if (err) return bad(res, err);
    if (!b.bus_type) return bad(res, 'Choose a bus type');
    if (b.bus_type !== 'own') await resolveSupplier(b, req.user);
    if (!Number(b.seats)) return bad(res, 'Seats are required');
    if (b.bus_type !== 'own') { if (!b.supplier_code) return bad(res, 'Type the supplier name for a supplier bus'); }
    if (b.supplier_code && !(await d.get('SELECT code FROM suppliers WHERE code = ?', [b.supplier_code]))) return bad(res, 'Unknown supplier');
    const code = await nextCode('buses', 'BUS-', 3);
    await d.run('INSERT INTO buses (code, reg_no, make, seats, bus_type, supplier_code, monthly_rent, school, route, status, insurance_year, registration_year, insurance_expiry, registration_expiry, created_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [code, str(b.reg_no, 30), str(b.make, 60), Number(b.seats), b.bus_type, b.bus_type === 'own' ? null : b.supplier_code, 0, str(b.school, 80), str(b.route, 40), b.status || 'active', 0, 0, b.insurance_expiry || null, b.registration_expiry || null, calc.today()]);
    await audit(req.user.username, 'add_bus', 'bus', code, b.bus_type);
    const warnings = [];
    if (req.user.role === 'accountant') {
      for (const f of ['monthly_rent', 'insurance_year', 'registration_year']) if (b[f] !== '' && b[f] != null) { try { await createChange('bus', code, f, b[f], req.user.username); } catch (e) { warnings.push(e.message); } }
      if (b.monthly_rent) warnings.push('Rent and yearly costs are waiting for the owner to approve.');
    } else warnings.push(b.bus_type === 'own' ? 'The accountant adds the yearly insurance and registration costs.' : 'The accountant adds the monthly rent.');
    res.json({ code, warnings });
  }));
  app.put('/api/buses/:code', auth, need('ops', 'accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    const cur = await d.get('SELECT * FROM buses WHERE code = ?', [req.params.code]); if (!cur) return bad(res, 'Not found', 404);
    const err = checkBus(b); if (err) return bad(res, err);
    if (b.bus_type !== 'own') await resolveSupplier(b, req.user);
    if (b.supplier_code && !(await d.get('SELECT code FROM suppliers WHERE code = ?', [b.supplier_code]))) return bad(res, 'Unknown supplier');
    const sets = [], p = [];
    OPS_BUS.forEach(k => { if (k in b) { sets.push(k + ' = ?'); p.push(b[k] === '' ? null : (k === 'seats' ? Number(b[k]) : b[k])); } });
    if (sets.length) await d.run(`UPDATE buses SET ${sets.join(', ')} WHERE code = ?`, [...p, cur.code]);
    const msg = [];
    if (req.user.role === 'accountant') {
      for (const f of ['monthly_rent', 'insurance_year', 'registration_year']) if (b[f] !== undefined && b[f] !== '') { try { if (await createChange('bus', cur.code, f, b[f], req.user.username)) msg.push('Change sent to the owner.'); } catch (e) { return bad(res, e.message); } }
    }
    await audit(req.user.username, 'edit_bus', 'bus', cur.code, JSON.stringify(Object.fromEntries(OPS_BUS.filter(k => k in b).map(k => [k, b[k]]))));
    res.json({ ok: true, messages: [...new Set(msg)] });
  }));

  // ---- suppliers ----
  app.post('/api/suppliers', auth, need('accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const name = str(b.name, 120); if (!name) return bad(res, 'Supplier name is required');
    const code = await nextCode('suppliers', 'SUP-', 2);
    await db().run('INSERT INTO suppliers (code, name, contact) VALUES (?,?,?)', [code, name, str(b.contact, 120)]);
    await audit(req.user.username, 'add_supplier', 'supplier', code, name); res.json({ code });
  }));
  app.put('/api/suppliers/:code', auth, need('accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const name = str(b.name, 120); if (!name) return bad(res, 'Supplier name is required');
    await db().run('UPDATE suppliers SET name = ?, contact = ? WHERE code = ?', [name, str(b.contact, 120), req.params.code]);
    await audit(req.user.username, 'edit_supplier', 'supplier', req.params.code, name); res.json({ ok: true });
  }));
  app.get('/api/supplier-list', auth, need('ops', 'accountant', 'owner'), wrap(async (req, res) => res.json(await db().all('SELECT code, name, contact FROM suppliers ORDER BY code'))));

  // ---- rates and supplier contracts ----
  app.get('/api/school-rates', auth, need('owner', 'accountant'), wrap(async (req, res) => {
    const d = db();
    const schools = await d.all(`SELECT school, COUNT(*) n FROM students WHERE (end_date IS NULL OR end_date = '') GROUP BY school`);
    const bs = await d.all(`SELECT DISTINCT school FROM buses WHERE school IS NOT NULL AND school <> ''`);
    const rates = Object.fromEntries((await d.all('SELECT school, monthly_fee FROM school_rates')).map(r => [r.school, r.monthly_fee]));
    const pend = await d.all(`SELECT code, field, new_value FROM changes WHERE status = 'pending' AND entity = 'school'`);
    const names = [...new Set([...schools.map(s => s.school), ...bs.map(b => b.school), ...Object.keys(rates)])].filter(Boolean).sort();
    const cnt = Object.fromEntries(schools.map(s => [s.school, s.n]));
    const off = await d.all(`SELECT school, COUNT(*) n FROM students WHERE (end_date IS NULL OR end_date = '') AND monthly_fee > 0 GROUP BY school`);
    res.json(names.map(s => ({ school: s, fee: rates[s] || 0, students: cnt[s] || 0, with_fee: (off.find(o => o.school === s) || {}).n || 0, pending: pend.filter(p => p.code === s).map(p => ({ field: p.field, value: p.new_value })) })));
  }));
  app.get('/api/contracts', auth, need('owner', 'accountant'), wrap(async (req, res) => {
    const d = db(); const month = req.query.month || calc.today().slice(0, 7);
    const sups = await d.all('SELECT code, name, contact FROM suppliers ORDER BY code');
    const buses = await d.all(`SELECT code, reg_no, seats, bus_type, supplier_code, monthly_rent, status, school FROM buses WHERE bus_type <> 'own' ORDER BY code`);
    const pend = await d.all(`SELECT code, new_value FROM changes WHERE status = 'pending' AND entity = 'bus' AND field = 'monthly_rent'`);
    const paid = await d.all(`SELECT supplier_code, status, SUM(amount) a FROM txns WHERE category = 'Supplier rent' AND month = ? AND status IN ('verified','pending') GROUP BY supplier_code, status`, [month]);
    res.json({ month, types: calc.BUS_TYPES, unassigned: buses.filter(b => !b.supplier_code).map(b => b.code), suppliers: sups.map(s => {
      const bs = buses.filter(b => b.supplier_code === s.code).map(b => ({ ...b, pending_rent: (pend.find(p => p.code === b.code) || {}).new_value ?? null }));
      const exp = bs.filter(b => b.status === 'active').reduce((a, b) => a + (b.monthly_rent || 0), 0);
      const pv = r => paid.filter(p => p.supplier_code === s.code && p.status === r).reduce((a, p) => a + p.a, 0);
      return { ...s, buses: bs, expected: exp, paid: pv('verified'), paid_pending: pv('pending') };
    }) });
  }));
  // Assign many buses to one supplier at one package and one rent per bus. The package and supplier apply at once;
  // the rent goes to the owner as a change request per bus.
  app.post('/api/contracts/assign', auth, need('accountant'), wrap(async (req, res) => {
    const b = req.body || {}; const d = db();
    if (!calc.BUS_TYPES[b.bus_type] || b.bus_type === 'own') return bad(res, 'Choose a supplier package');
    if (b.supplier_name) await resolveSupplier(b, req.user);
    if (!b.supplier_code || !(await d.get('SELECT code FROM suppliers WHERE code = ?', [b.supplier_code]))) return bad(res, 'Type the supplier name exactly as it appears on the bank statement');
    const codes = Array.isArray(b.buses) ? b.buses : []; if (!codes.length) return bad(res, 'Choose at least one bus');
    const rent = Number(b.rent); if (!isFinite(rent) || rent <= 0) return bad(res, 'Enter the monthly rent per bus');
    let n = 0, ch = 0;
    for (const c of codes) {
      if (!(await d.get('SELECT code FROM buses WHERE code = ?', [c]))) continue;
      await d.run('UPDATE buses SET supplier_code = ?, bus_type = ? WHERE code = ?', [b.supplier_code, b.bus_type, c]); n++;
      if (await createChange('bus', c, 'monthly_rent', rent, req.user.username)) ch++;
    }
    await audit(req.user.username, 'assign_buses', 'supplier', b.supplier_code, `${n} buses, ${b.bus_type}, ${rent} each`);
    res.json({ assigned: n, requests: ch });
  }));
  app.post('/api/school-rates', auth, need('accountant'), wrap(async (req, res) => {
    const { school, fee, apply_existing } = req.body || {}; const s = str(school, 80);
    if (!s) return bad(res, 'Choose the school');
    try {
      const a = await createChange('school', s, 'monthly_fee', fee, req.user.username);
      const b2 = apply_existing ? await createChange('school', s, 'fee_all', fee, req.user.username) : null;
      res.json({ requested: !!(a || b2) });
    } catch (e) { bad(res, e.message); }
  }));
};
