require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const ExcelJS = require('exceljs');
const { db, migrate } = require('./db');
const calc = require('./calc');
const recon = require('./recon');

const app = express();
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
if (process.env.NODE_ENV === 'production' && (SECRET === 'dev-secret-change-me' || SECRET.length < 24)) { console.error('Set JWT_SECRET to a long random value before running in production.'); process.exit(1); }
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': req.path.startsWith('/api/') ? 'no-store' : 'no-cache' }); next(); });
app.use(express.json({ limit: '2mb' }));
const receiptUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 1 } });
const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));

const nowIso = () => new Date().toISOString().slice(0, 19);
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: e.message || 'Server error' }); });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

async function audit(user, action, entity, id, detail) {
  await db().run('INSERT INTO audit_log (ts, username, action, entity, entity_id, detail) VALUES (?,?,?,?,?,?)', [nowIso(), user, action, entity, String(id || ''), typeof detail === 'string' ? detail : JSON.stringify(detail || {})]);
}

// ---------- auth ----------
function auth(req, res, next) {
  try { req.user = jwt.verify(req.cookies.bt || '', SECRET); next(); } catch (e) { res.status(401).json({ error: 'Not signed in' }); }
}
const need = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Your role cannot do this' }));
const MONEY_ROLES = ['owner', 'accountant'];
const OWNER = ['owner'];

const fails = new Map();
app.post('/api/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const fk = req.ip + '|' + String(username || '').toLowerCase(); const f = fails.get(fk);
  if (f && f.n >= 5 && Date.now() - f.t < 15 * 60 * 1000) return bad(res, 'Too many wrong attempts. Try again in 15 minutes.', 429);
  const u = await db().get('SELECT * FROM users WHERE username = ? AND active = 1', [String(username || '').toLowerCase()]);
  if (!u || !bcrypt.compareSync(String(password || ''), u.pass_hash)) { const g = fails.get(fk) || { n: 0, t: 0 }; fails.set(fk, { n: g.n + 1, t: Date.now() }); return bad(res, 'Wrong username or password', 401); }
  fails.delete(fk);
  const tok = jwt.sign({ username: u.username, name: u.name, role: u.role }, SECRET, { expiresIn: '12h' });
  res.cookie('bt', tok, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === '1', maxAge: 12 * 3600 * 1000 });
  await audit(u.username, 'login', 'user', u.id, '');
  res.json({ username: u.username, name: u.name, role: u.role });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('bt'); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json(req.user));
app.post('/api/password', auth, wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const u = await db().get('SELECT * FROM users WHERE username = ?', [req.user.username]);
  if (!u || !bcrypt.compareSync(String(current || ''), u.pass_hash)) return bad(res, 'Current password is wrong', 403);
  if (String(next || '').length < 10) return bad(res, 'The new password needs at least 10 characters');
  await db().run('UPDATE users SET pass_hash = ? WHERE username = ?', [bcrypt.hashSync(String(next), 10), req.user.username]);
  await audit(req.user.username, 'change_password', 'user', u.id, ''); res.json({ ok: true });
}));

app.get('/api/meta', auth, wrap(async (req, res) => {
  const d = db();
  const buses = await d.all('SELECT code, reg_no, make, seats, bus_type, supplier_code, school, route, status FROM buses ORDER BY code');
  const suppliers = await d.all('SELECT code, name FROM suppliers ORDER BY code');
  const locked = (await d.all('SELECT month FROM months_locked')).map(r => r.month);
  const fm = await d.get(`SELECT MIN(m) m FROM (SELECT MIN(month) m FROM txns UNION ALL SELECT MIN(SUBSTR(log_date,1,7)) FROM daily_log) x`);
  const pc = await d.get(`SELECT COUNT(*) n FROM changes WHERE status = 'pending'`);
  res.json({ today: calc.today(), first_month: (fm && fm.m) || calc.today().slice(0, 7), pending_changes: pc.n, buses, suppliers, locked, bus_types: calc.BUS_TYPES, in_cats: calc.IN_CATS, out_cats: calc.OUT_CATS, settings: req.user.role === 'owner' ? (await calc.getSettings()).raw : { fuel_flag_ratio: (await calc.getSettings()).raw.fuel_flag_ratio } });
}));

async function isLocked(month) { return !!(await db().get('SELECT month FROM months_locked WHERE month = ?', [month])); }

// ---------- daily log ----------
app.get('/api/daily', auth, wrap(async (req, res) => {
  const date = req.query.date || calc.today();
  const d = db();
  const buses = await d.all(`SELECT b.code, b.seats, b.bus_type, b.school, b.route, b.status,
      (SELECT code FROM staff s WHERE s.bus_code = b.code AND s.role = 'Driver' AND s.status = 'Active' LIMIT 1) driver_code,
      (SELECT code FROM staff s WHERE s.bus_code = b.code AND s.role = 'Bus assistant' AND s.status = 'Active' LIMIT 1) assistant_code
      FROM buses b ORDER BY b.code`);
  const logs = await d.all('SELECT * FROM daily_log WHERE log_date = ?', [date]);
  const by = Object.fromEntries(logs.map(l => [l.bus_code, l]));
  const prev = await d.all(`SELECT bus_code, MAX(odo_end) odo FROM daily_log WHERE log_date < ? AND odo_end IS NOT NULL GROUP BY bus_code`, [date]);
  const prevBy = Object.fromEntries(prev.map(p => [p.bus_code, p.odo]));
  res.json({ date, locked: await isLocked(date.slice(0, 7)), buses: buses.map(b => ({ ...b, prev_odo: prevBy[b.code] || null, log: by[b.code] || null })) });
}));

app.post('/api/daily', auth, need('ops'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.log_date || !b.bus_code) return bad(res, 'Date and bus are required');
  if (b.log_date > calc.today()) return bad(res, 'A log cannot be dated in the future');
  if (await isLocked(b.log_date.slice(0, 7))) return bad(res, 'That month is locked', 403);
  const d = db();
  const existing = await d.get('SELECT * FROM daily_log WHERE log_date = ? AND bus_code = ?', [b.log_date, b.bus_code]);
  const bus = await d.get('SELECT * FROM buses WHERE code = ?', [b.bus_code]);
  if (!bus) return bad(res, 'Unknown bus');
  const num = (v) => (v === '' || v == null ? null : Number(v));
  const os = num(b.odo_start), oe = num(b.odo_end);
  if (os != null && oe != null && oe < os) return bad(res, 'End odometer is lower than start odometer');
  const warn = [];
  const prev = await d.get('SELECT odo_end FROM daily_log WHERE bus_code = ? AND log_date < ? AND odo_end IS NOT NULL ORDER BY log_date DESC LIMIT 1', [b.bus_code, b.log_date]);
  if (prev && os != null && Math.abs(os - prev.odo_end) > 15) warn.push(`Start odometer differs from the last recorded end (${prev.odo_end}) by ${os - prev.odo_end} km.`);
  const vals = [b.status || 'ran', b.driver_code || null, b.assistant_code || null, b.driver_present === false || b.driver_present === 0 ? 0 : 1, b.assistant_present === false || b.assistant_present === 0 ? 0 : 1, b.replacement_name || null, os, oe, num(b.trips), num(b.students_am), num(b.students_pm), b.notes || null];
  if (existing) {
    await d.run('UPDATE daily_log SET status=?, driver_code=?, assistant_code=?, driver_present=?, assistant_present=?, replacement_name=?, odo_start=?, odo_end=?, trips=?, students_am=?, students_pm=?, notes=?, entered_by=? WHERE id=?', [...vals, req.user.username, existing.id]);
    await audit(req.user.username, 'update_log', 'daily_log', existing.id, `${b.bus_code} ${b.log_date}`);
  } else {
    const r = await d.run('INSERT INTO daily_log (status, driver_code, assistant_code, driver_present, assistant_present, replacement_name, odo_start, odo_end, trips, students_am, students_pm, notes, log_date, bus_code, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [...vals, b.log_date, b.bus_code, req.user.username, nowIso()]);
    await audit(req.user.username, 'add_log', 'daily_log', r.id, `${b.bus_code} ${b.log_date}`);
  }
  res.json({ ok: true, warnings: warn });
}));

app.post('/api/daily/no-service', auth, need('ops'), wrap(async (req, res) => {
  const { date, reason } = req.body || {}; const d = db();
  if (!date || date > calc.today()) return bad(res, 'Choose a date that is today or earlier');
  if (await isLocked(date.slice(0, 7))) return bad(res, 'That month is locked', 403);
  const buses = await d.all(`SELECT b.code, (SELECT code FROM staff s WHERE s.bus_code = b.code AND s.role = 'Driver' AND s.status = 'Active' LIMIT 1) drv, (SELECT code FROM staff s WHERE s.bus_code = b.code AND s.role = 'Bus assistant' AND s.status = 'Active' LIMIT 1) ast FROM buses b WHERE b.status = 'active' AND b.code NOT IN (SELECT bus_code FROM daily_log WHERE log_date = ?)`, [date]);
  for (const b of buses) await d.run(`INSERT INTO daily_log (log_date, bus_code, status, driver_code, assistant_code, driver_present, assistant_present, trips, notes, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [date, b.code, 'no_service', b.drv, b.ast, 1, 1, 0, String(reason || 'No school').slice(0, 200), req.user.username, nowIso()]);
  await audit(req.user.username, 'no_service_day', 'daily_log', date, `${buses.length} buses: ${reason || ''}`);
  res.json({ marked: buses.length });
}));

// ---------- transactions ----------
const OPS_CATS = ['Fuel', 'Maintenance and repairs', 'Salik and parking', 'Fines', 'Other bus cost'];

app.get('/api/txns', auth, wrap(async (req, res) => {
  const q = req.query; const w = []; const p = [];
  if (q.month) { w.push('month = ?'); p.push(q.month); }
  if (q.status) { w.push('status = ?'); p.push(q.status); }
  if (q.bus) { w.push('bus_code = ?'); p.push(q.bus); }
  if (q.category) { w.push('category = ?'); p.push(q.category); }
  if (q.q) { w.push('(receipt_ref LIKE ? OR description LIKE ? OR student_code LIKE ? OR staff_code LIKE ?)'); const l = '%' + q.q + '%'; p.push(l, l, l, l); }
  if (!MONEY_ROLES.includes(req.user.role)) { w.push('entered_by = ?'); p.push(req.user.username); }
  const lim = Math.min(Number(q.limit) || 300, 1000);
  const rows = await db().all(`SELECT txns.*, (SELECT MIN(a.id) FROM attachments a WHERE a.txn_id = txns.id) receipt_id FROM txns ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY txn_date DESC, id DESC LIMIT ${lim}`, p);
  const tot = await db().get(`SELECT COUNT(*) n FROM txns ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`, p);
  res.json({ rows, total: tot.n });
}));

app.post('/api/txns', auth, need('ops', 'accountant'), receiptUpload.single('receipt'), wrap(async (req, res) => {
  const b = req.body || {}; const d = db();
  const amount = Number(b.amount);
  if (!b.txn_date || !b.type || !b.category) return bad(res, 'Date, type and category are required');
  if (!(amount > 0)) return bad(res, 'Amount must be more than zero');
  if (!String(b.receipt_ref || '').trim()) return bad(res, 'A receipt or bank reference is required for every entry');
  if (b.txn_date > calc.today()) return bad(res, 'Date cannot be in the future');
  const role = req.user.role;
  if (role === 'ops' && !OPS_CATS.includes(b.category)) return bad(res, 'Your role cannot enter this category', 403);
  if (b.type !== (calc.IN_CATS.includes(b.category) ? 'in' : 'out')) return bad(res, 'Category does not match money in / money out');
  const month = b.txn_date.slice(0, 7);
  if (await isLocked(month)) return bad(res, `${month} is locked`, 403);
  if (req.file && !RECEIPT_TYPES.includes(req.file.mimetype)) return bad(res, 'The receipt must be a photo (JPG, PNG, WebP) or a PDF');
  if (!req.file && (role === 'ops' || b.method === 'Cash')) return bad(res, 'Attach a photo or PDF of the receipt');
  if (b.bus_code && !(await d.get('SELECT code FROM buses WHERE code = ?', [b.bus_code]))) return bad(res, 'Unknown bus');
  const dup = await d.get(`SELECT id FROM txns WHERE receipt_ref = ? AND amount = ? AND status <> 'rejected'`, [b.receipt_ref, amount]);
  if (dup) return bad(res, `Duplicate: reference ${b.receipt_ref} with the same amount is already entered (T${String(dup.id).padStart(5, '0')})`);
  const warn = [];
  if (b.category === 'Fuel') {
    const bus = b.bus_code && await d.get('SELECT bus_type FROM buses WHERE code = ?', [b.bus_code]);
    if (bus && bus.bus_type === 'sup_bus_fuel_driver') warn.push('This bus is on the fuel-included package: fuel should normally be in the rent.');
    if (!b.litres) warn.push('Litres missing: fuel use per 100 km cannot be checked for this fill.');
  }
  const r = await d.run('INSERT INTO txns (txn_date, month, type, category, amount, method, bus_code, student_code, staff_code, supplier_code, description, receipt_ref, litres, odometer, entered_by, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [b.txn_date, month, b.type, b.category, amount, b.method || 'Bank transfer', b.bus_code || null, b.student_code || null, b.staff_code || null, b.supplier_code || null, b.description || '', b.receipt_ref.trim(), b.litres ? Number(b.litres) : null, b.odometer ? Number(b.odometer) : null, req.user.username, 'pending', nowIso()]);
  if (req.file) await d.run('INSERT INTO attachments (txn_id, filename, mime, size, data, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?)', [r.id, String(req.file.originalname || 'receipt').slice(0, 120), req.file.mimetype, req.file.size, req.file.buffer, req.user.username, nowIso()]);
  await audit(req.user.username, 'add_txn', 'txn', r.id, `${b.category} ${amount}`);
  res.json({ id: r.id, warnings: warn });
}));

async function decide(req, res, status) {
  const d = db(); const id = Number(req.params.id);
  const t = await d.get('SELECT * FROM txns WHERE id = ?', [id]);
  if (!t) return bad(res, 'Not found', 404);
  if (t.status !== 'pending') return bad(res, 'Only pending entries can be approved or rejected');
  if (t.entered_by === req.user.username) return bad(res, 'You cannot approve or reject your own entry', 403);
  if (await isLocked(t.month) && req.user.role !== 'owner') return bad(res, `${t.month} is locked`, 403);
  const S = await calc.getSettings();
  if (status === 'verified' && t.category === 'Maintenance and repairs' && t.amount > S.approval_limit_maint && req.user.role !== 'owner') return bad(res, `Maintenance above AED ${S.approval_limit_maint} needs the owner`, 403);
  if (status === 'rejected' && !String((req.body || {}).reason || '').trim()) return bad(res, 'A reason is required to reject');
  await d.run('UPDATE txns SET status = ?, approved_by = ?, reject_reason = ? WHERE id = ?', [status, req.user.username, status === 'rejected' ? req.body.reason : null, id]);
  await audit(req.user.username, status === 'verified' ? 'approve_txn' : 'reject_txn', 'txn', id, status === 'rejected' ? req.body.reason : '');
  res.json({ ok: true });
}
app.get('/api/txns/:id/attachments', auth, wrap(async (req, res) => {
  const t = await db().get('SELECT entered_by FROM txns WHERE id = ?', [Number(req.params.id)]);
  if (!t) return bad(res, 'Not found', 404);
  if (!MONEY_ROLES.includes(req.user.role) && t.entered_by !== req.user.username) return bad(res, 'Not allowed', 403);
  res.json(await db().all('SELECT id, filename, mime, size, uploaded_by, created_at FROM attachments WHERE txn_id = ?', [Number(req.params.id)]));
}));
app.get('/api/attachments/:id', auth, wrap(async (req, res) => {
  const a = await db().get('SELECT a.*, t.entered_by FROM attachments a JOIN txns t ON t.id = a.txn_id WHERE a.id = ?', [Number(req.params.id)]);
  if (!a) return bad(res, 'Not found', 404);
  if (!MONEY_ROLES.includes(req.user.role) && a.entered_by !== req.user.username) return bad(res, 'Not allowed', 403);
  res.set({ 'Content-Type': a.mime, 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=3600' }); res.send(Buffer.from(a.data));
}));
app.post('/api/txns/:id/approve', auth, need('accountant', 'owner'), wrap((req, res) => decide(req, res, 'verified')));
app.post('/api/txns/:id/reject', auth, need('accountant', 'owner'), wrap((req, res) => decide(req, res, 'rejected')));
app.post('/api/txns/approve-batch', auth, need('accountant', 'owner'), wrap(async (req, res) => {
  const ids = (req.body || {}).ids || []; const d = db(); const S = await calc.getSettings(); let ok = 0; const skipped = [];
  for (const id of ids) {
    const t = await d.get('SELECT * FROM txns WHERE id = ?', [id]);
    if (!t || t.status !== 'pending') continue;
    if (t.entered_by === req.user.username) { skipped.push({ id, why: 'your own entry' }); continue; }
    if (await isLocked(t.month) && req.user.role !== 'owner') { skipped.push({ id, why: 'month locked' }); continue; }
    if (t.category === 'Maintenance and repairs' && t.amount > S.approval_limit_maint && req.user.role !== 'owner') { skipped.push({ id, why: 'needs owner' }); continue; }
    await d.run('UPDATE txns SET status = ?, approved_by = ? WHERE id = ?', ['verified', req.user.username, id]); ok++;
  }
  await audit(req.user.username, 'approve_batch', 'txn', '', `${ok} approved, ${skipped.length} skipped`);
  res.json({ approved: ok, skipped });
}));
app.post('/api/txns/:id/void', auth, need('owner'), wrap(async (req, res) => {
  const d = db(); const t = await d.get('SELECT * FROM txns WHERE id = ?', [Number(req.params.id)]);
  if (!t) return bad(res, 'Not found', 404);
  if (t.status !== 'verified') return bad(res, 'Only approved entries are voided; reject pending ones instead');
  if (!String((req.body || {}).reason || '').trim()) return bad(res, 'A reason is required');
  if (t.entered_by === req.user.username && req.user.role !== 'owner') return bad(res, 'You cannot void your own entry', 403);
  if (await isLocked(t.month) && req.user.role !== 'owner') return bad(res, `${t.month} is locked`, 403);
  if (await d.get('SELECT id FROM recon_links WHERE txn_id = ?', [t.id])) return bad(res, 'This entry is matched to a bank line; undo the match first', 409);
  await d.run(`UPDATE txns SET status = 'rejected', reject_reason = ? WHERE id = ?`, ['VOIDED: ' + req.body.reason, t.id]);
  await audit(req.user.username, 'void_txn', 'txn', t.id, req.body.reason);
  res.json({ ok: true });
}));

// ---------- incidents ----------
app.get('/api/incidents', auth, wrap(async (req, res) => {
  const m = req.query.month || calc.today().slice(0, 7);
  const rows = await db().all('SELECT * FROM incidents WHERE inc_date >= ? AND inc_date <= ? ORDER BY inc_date DESC, id DESC', [m + '-01', calc.lastDay(m)]);
  res.json(rows);
}));
app.post('/api/incidents', auth, need('ops', 'accountant'), wrap(async (req, res) => {
  const b = req.body || {}; const d = db();
  if (!b.inc_date || !b.kind) return bad(res, 'Date and kind are required');
  if (b.inc_date > calc.today()) return bad(res, 'Date cannot be in the future');
  let { driver_code, assistant_code } = b;
  if (b.bus_code && (!driver_code || !assistant_code)) {
    const lg = await d.get('SELECT driver_code, assistant_code FROM daily_log WHERE log_date = ? AND bus_code = ?', [b.inc_date, b.bus_code]);
    if (lg) { driver_code = driver_code || lg.driver_code; assistant_code = assistant_code || lg.assistant_code; }
  }
  const amount = Number(b.amount) || 0;
  const r = await d.run('INSERT INTO incidents (inc_date, bus_code, driver_code, assistant_code, kind, amount, description, ref, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [b.inc_date, b.bus_code || null, driver_code || null, assistant_code || null, b.kind, amount, b.description || '', b.ref || '', req.user.username, nowIso()]);
  let txnId = null;
  if (b.record_payment && amount > 0 && ['Fine', 'Salik'].includes(b.kind) && b.ref) {
    const t = await d.run('INSERT INTO txns (txn_date, month, type, category, amount, method, bus_code, description, receipt_ref, entered_by, status, incident_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [b.inc_date, b.inc_date.slice(0, 7), 'out', b.kind === 'Fine' ? 'Fines' : 'Salik and parking', amount, b.method || 'Bank transfer', b.bus_code || null, `${b.kind} ${b.inc_date}`, b.ref, req.user.username, 'pending', r.id, nowIso()]);
    txnId = t.id;
  }
  await audit(req.user.username, 'add_incident', 'incident', r.id, `${b.kind} ${b.bus_code || ''}`);
  res.json({ id: r.id, txn_id: txnId, driver_code, assistant_code });
}));

// ---------- analytics ----------
app.get('/api/dashboard', auth, need(...OWNER), wrap(async (req, res) => res.json(await calc.dashboard(req.query.month || calc.today().slice(0, 7)))));
app.get('/api/bus-results', auth, need(...OWNER), wrap(async (req, res) => res.json(await calc.busResults(req.query.month || calc.today().slice(0, 7)))));
app.get('/api/people', auth, need('owner', 'ops'), wrap(async (req, res) => {
  const rows = await calc.people(req.query.month || calc.today().slice(0, 7), Number(req.query.span) || 3);
  res.json(req.user.role === 'owner' ? rows : rows.map(({ pay_mode, ...r }) => r));
}));
const FLAG_TYPES = { ops: ['missing_log', 'fuel', 'odometer', 'expiry', 'no_driver'], accountant: ['unapproved', 'duplicate', 'fuel_in_rent', 'fee_missing', 'pay_missing', 'rent_missing'] };
async function extraFlags() {
  const d = db(); const out = [];
  const nf = await d.get(`SELECT COUNT(*) n FROM students s WHERE (s.end_date IS NULL OR s.end_date = '') AND s.monthly_fee = 0 AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.entity = 'student' AND c.code = s.code AND c.field = 'monthly_fee' AND c.status = 'pending')`);
  if (nf.n) out.push({ type: 'fee_missing', severity: 'warning', text: `${nf.n} students have no monthly fee set, so they are not being billed` });
  const np = await d.get(`SELECT COUNT(*) n FROM staff s WHERE s.status = 'Active' AND s.monthly_pay = 0 AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.entity = 'staff' AND c.code = s.code AND c.field = 'monthly_pay' AND c.status = 'pending')`);
  if (np.n) out.push({ type: 'pay_missing', severity: 'warning', text: `${np.n} active staff have no monthly pay set, so they are left out of payroll` });
  const nr = await d.get(`SELECT COUNT(*) n FROM buses b WHERE b.bus_type <> 'own' AND b.status = 'active' AND (b.monthly_rent IS NULL OR b.monthly_rent = 0) AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.entity = 'bus' AND c.code = b.code AND c.field = 'monthly_rent' AND c.status = 'pending')`);
  if (nr.n) out.push({ type: 'rent_missing', severity: 'serious', text: `${nr.n} supplier buses have no monthly rent entered, so their profit is overstated` });
  return out;
}
app.get('/api/flags', auth, wrap(async (req, res) => {
  const all = (await calc.flags(calc.today(), req.query.month || calc.today().slice(0, 7))).concat(req.user.role === 'ops' ? [] : await extraFlags());
  res.json(req.user.role === 'owner' ? all : all.filter(f => (FLAG_TYPES[req.user.role] || []).includes(f.type)));
}));

// Operations view: everything needed to run the buses, no money.
app.get('/api/fleet', auth, need('owner', 'ops', 'accountant'), wrap(async (req, res) => {
  const m = calc.today().slice(0, 7);
  const rows = await calc.busResults(m);
  const d = db();
  const staff = await d.all(`SELECT code, name, role, bus_code FROM staff WHERE status = 'Active' AND role IN ('Driver','Bus assistant')`);
  const exp = await d.all('SELECT code, insurance_expiry, registration_expiry FROM buses');
  const ex = Object.fromEntries(exp.map(e => [e.code, e]));
  res.json(rows.map(r => ({
    code: r.code, reg_no: r.reg_no, make: r.make, seats: r.seats, bus_type: r.bus_type, type_label: r.type_label, school: r.school, route: r.route, status: r.status,
    students: r.students, occupancy: r.occupancy, empty_seats: r.empty_seats, km: r.km, run_days: r.run_days, off_days: r.off_days, l_per_100km: r.l_per_100km, fuel_norm: r.fuel_norm, fuel_ratio: r.fuel_ratio,
    driver: (staff.find(x => x.bus_code === r.code && x.role === 'Driver') || {}).name || '', assistant: (staff.find(x => x.bus_code === r.code && x.role === 'Bus assistant') || {}).name || '',
    insurance_expiry: ex[r.code] && ex[r.code].insurance_expiry, registration_expiry: ex[r.code] && ex[r.code].registration_expiry,
  })));
}));

// Owner summary: what is wrong, what is right, each pointing at the detail screen.
app.get('/api/summary', auth, need(...OWNER), wrap(async (req, res) => {
  const month = req.query.month || calc.today().slice(0, 7);
  const [dsh, flags0, rows, extra, pch] = await Promise.all([calc.dashboard(month), calc.flags(calc.today(), month), calc.busResults(month), extraFlags(), db().get(`SELECT COUNT(*) n FROM changes WHERE status = 'pending'`)]);
  const flags = flags0.concat(extra);
  const k = dsh.kpi, r = dsh.recon; const aed = n => 'AED ' + Math.round(n).toLocaleString('en');
  const wrong = [], right = [];
  const sev = x => ({ serious: 'serious', warning: 'warning' }[x] || 'warning');
  const goFor = { missing_log: 'today', fuel: 'buses', odometer: 'buses', expiry: 'buses', no_driver: 'people', unapproved: 'money', duplicate: 'money', fuel_in_rent: 'money', fee_missing: 'students', pay_missing: 'staff', rent_missing: 'buses' };
  if (r) {
    const sm = await recon.statementDetail(r.statement_id); const s = sm.summary;
    if (!r.integrity_ok) wrong.push({ sev: 'serious', text: 'The latest bank statement does not add up, so it cannot be trusted.', go: 'recon' });
    if (s.bounced) wrong.push({ sev: 'serious', text: `${s.bounced} payments bounced for insufficient funds in the latest statement (${aed(s.bounced_amt)}): direct debits and cheques.`, go: 'recon' });
    if (s.bank_only) wrong.push({ sev: 'serious', text: `${s.bank_only} bank lines have no record in the books (${aed(s.bank_only_out)} out, ${aed(s.bank_only_in)} in).`, go: 'recon' });
    if (s.check) wrong.push({ sev: 'warning', text: `${s.check} payments matched but the amount differs from the record.`, go: 'recon' });
    if (s.book_only) wrong.push({ sev: 'warning', text: `${s.book_only} recorded payments (${aed(s.book_only_out + s.book_only_in)}) are not in the bank statement.`, go: 'recon' });
    if (r.integrity_ok && !s.bank_only && !s.check && !s.book_only) right.push({ text: 'Bank statement matches the records.', go: 'recon' });
    else if (r.integrity_ok) right.push({ text: `${s.matched.toLocaleString('en')} of ${s.lines.toLocaleString('en')} bank lines match a record.`, go: 'recon' });
  } else wrong.push({ sev: 'warning', text: 'No bank statement has been uploaded yet, so nothing has been checked against the bank.', go: 'recon' });
  if (pch.n) wrong.push({ sev: 'warning', text: `${pch.n} changes (fees, pay, rent or settings) are waiting for your approval.`, go: 'money', tab: 'changes' });
  if (k.pending_all) wrong.push({ sev: 'warning', text: `${k.pending_all} entries are waiting for approval.`, go: 'money', tab: 'entries' });
  flags.filter(f => !['unapproved'].includes(f.type)).forEach(f => wrong.push({ sev: sev(f.severity), text: f.text, go: goFor[f.type] || 'buses', bus: f.bus }));
  if (k.red) wrong.push({ sev: 'warning', text: `${k.red} buses lose money this month.`, go: 'buses', preset: 'RED' });
  if (k.billed > 0 && k.collection_rate < 0.9) wrong.push({ sev: 'warning', text: `Only ${Math.round(k.collection_rate * 100)}% of parent fees collected (${aed(k.billed - k.collected)} outstanding).`, go: 'students' });
  if (k.active > 0 && k.empty_seats > 0) wrong.push({ sev: 'warning', text: `${k.empty_seats} empty seats, about ${aed(k.empty_seat_revenue)} a month not billed.`, go: 'buses', preset: 'RED' });
  if (k.idle) wrong.push({ sev: 'warning', text: `${k.idle} buses are idle and still cost ${aed(k.idle_cost)} a month.`, go: 'buses', preset: 'IDLE' });
  if (k.billed === 0 && k.cost === 0) { /* nothing recorded yet */ } else if (k.profit >= 0) right.push({ text: `Profit this month ${aed(k.profit)} (${Math.round(k.margin * 100)}% margin).`, go: 'buses' }); else wrong.unshift({ sev: 'serious', text: `The business is losing ${aed(-k.profit)} this month.`, go: 'buses' });
  if (k.green) right.push({ text: `${k.green} of ${k.active} active buses are making a healthy profit.`, go: 'buses', preset: 'GREEN' });
  if (k.billed > 0 && k.collection_rate >= 0.9) right.push({ text: `${Math.round(k.collection_rate * 100)}% of parent fees collected.`, go: 'students' });
  if (k.active > 0 && !flags.some(f => f.type === 'missing_log')) right.push({ text: 'Every active bus has a daily log for the last 5 school days.', go: 'today' });
  if (k.active > 0 && !flags.some(f => f.type === 'fuel')) right.push({ text: 'No bus is using unusual amounts of fuel.', go: 'buses' });
  const order = { serious: 0, warning: 1 }; wrong.sort((a, b) => order[a.sev] - order[b.sev]);
  res.json({ month, wrong, right, kpi: { billed: k.billed, cost: k.cost, profit: k.profit, margin: k.margin, collection_rate: k.collection_rate, red: k.red, yellow: k.yellow, green: k.green, idle: k.idle }, recon: r });
}));
app.get('/api/trend', auth, need(...OWNER), wrap(async (req, res) => {
  const out = [];
  const ms = []; { let [y, mo] = calc.today().slice(0, 7).split('-').map(Number); for (let i = 0; i < 3; i++) { ms.unshift(`${y}-${String(mo).padStart(2, '0')}`); mo--; if (mo === 0) { mo = 12; y--; } } }
  for (const m of ms) { const k = (await calc.dashboard(m)).kpi; out.push({ month: m, billed: k.billed, collected: k.collected, cost: k.cost, profit: k.profit }); }
  res.json(out);
}));

app.get('/api/students', auth, need('ops', 'accountant', 'owner'), wrap(async (req, res) => {
  const m = req.query.month || calc.today().slice(0, 7); const end = calc.lastDay(m);
  const rows = await db().all(`SELECT s.*, COALESCE((SELECT SUM(amount) FROM txns t WHERE t.student_code = s.code AND t.month = ? AND t.status = 'verified' AND t.category = 'Parent fee'),0) paid,
      COALESCE((SELECT SUM(amount) FROM txns t WHERE t.student_code = s.code AND t.month = ? AND t.status = 'pending' AND t.category = 'Parent fee'),0) paid_pending
      FROM students s WHERE s.start_date <= ? AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date > ?) ${req.query.bus ? 'AND s.bus_code = ?' : ''} ORDER BY s.bus_code, s.code`, req.query.bus ? [m, m, end, end, req.query.bus] : [m, m, end, end]);
  rows.forEach(r => { r.net = r.monthly_fee - r.discount; r.outstanding = Math.max(0, r.net - r.paid - r.paid_pending); });
  res.json(req.user.role === 'ops' ? rows.map(({ monthly_fee, discount, net, paid, paid_pending, outstanding, ...r }) => r) : rows);
}));
app.post('/api/students/:code/end', auth, need('ops', 'accountant'), wrap(async (req, res) => {
  const date = (req.body || {}).end_date; if (!date) return bad(res, 'End date required');
  await db().run('UPDATE students SET end_date = ? WHERE code = ?', [date, req.params.code]);
  await audit(req.user.username, 'end_student', 'student', req.params.code, date); res.json({ ok: true });
}));
app.get('/api/staff', auth, wrap(async (req, res) => {
  const rows = await db().all('SELECT * FROM staff ORDER BY code');
  res.json(req.user.role === 'ops' ? rows.map(({ monthly_pay, pay_mode, ...r }) => r) : rows);
}));
app.get('/api/suppliers', auth, need(...OWNER), wrap(async (req, res) => {
  const m = req.query.month || calc.today().slice(0, 7);
  const sup = await db().all('SELECT * FROM suppliers ORDER BY code');
  const rows = await calc.busResults(m);
  res.json(sup.map(s => { const bs = rows.filter(r => r.supplier_code === s.code); return { ...s, buses: bs.length, rent: bs.reduce((a, r) => a + r.rent, 0), billed: bs.reduce((a, r) => a + r.billed, 0), profit: bs.reduce((a, r) => a + r.profit, 0), off_days: bs.reduce((a, r) => a + r.off_days, 0) }; }));
}));

// ---------- payroll ----------
app.get('/api/payroll', auth, need(...MONEY_ROLES), wrap(async (req, res) => {
  const m = req.query.month || calc.today().slice(0, 7);
  const rows = await db().all('SELECT p.*, s.name, s.role FROM payroll p JOIN staff s ON s.code = p.staff_code WHERE p.month = ? ORDER BY p.pay_mode, p.staff_code', [m]);
  const wps = rows.filter(r => r.pay_mode === 'WPS').reduce((a, r) => a + r.amount, 0), cash = rows.filter(r => r.pay_mode === 'Cash').reduce((a, r) => a + r.amount, 0);
  res.json({ month: m, rows, wps_total: wps, cash_total: cash });
}));
app.post('/api/payroll/generate', auth, need('accountant'), wrap(async (req, res) => {
  const m = (req.body || {}).month; if (!m) return bad(res, 'Month required');
  if (await isLocked(m)) return bad(res, `${m} is locked`, 403);
  const d = db(); const staff = await d.all(`SELECT * FROM staff WHERE status = 'Active' AND monthly_pay > 0`); let n = 0;
  for (const s of staff) { if (await d.get('SELECT id FROM payroll WHERE month = ? AND staff_code = ?', [m, s.code])) continue; await d.run('INSERT INTO payroll (month, staff_code, amount, pay_mode, status) VALUES (?,?,?,?,?)', [m, s.code, s.monthly_pay, s.pay_mode, 'due']); n++; }
  await audit(req.user.username, 'generate_payroll', 'payroll', m, `${n} rows`); res.json({ created: n });
}));
app.post('/api/payroll/:id/cash-paid', auth, need('accountant'), wrap(async (req, res) => {
  const d = db(); const p = await d.get('SELECT * FROM payroll WHERE id = ?', [Number(req.params.id)]);
  if (!p || p.pay_mode !== 'Cash') return bad(res, 'Not a cash salary row');
  const { witness, signed, paid_date } = req.body || {};
  if (!signed) return bad(res, 'The employee signature must be confirmed');
  if (!String(witness || '').trim()) return bad(res, 'A witness name is required');
  await d.run(`UPDATE payroll SET status = 'paid', paid_date = ?, signed = 1, witness = ?, paid_by = ? WHERE id = ?`, [paid_date || calc.today(), witness, req.user.username, p.id]);
  await audit(req.user.username, 'cash_salary_paid', 'payroll', p.id, p.staff_code); res.json({ ok: true });
}));

// ---------- bank statements ----------
app.get('/api/bank', auth, need(...MONEY_ROLES), wrap(async (req, res) => res.json(await db().all('SELECT * FROM bank_statements ORDER BY period_end DESC, id DESC'))));
app.get('/api/bank/:id', auth, need(...MONEY_ROLES), wrap(async (req, res) => { const r = await recon.statementDetail(Number(req.params.id)); r ? res.json(r) : bad(res, 'Not found', 404); }));
app.post('/api/bank/upload', auth, need('accountant'), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return bad(res, 'Choose a statement file');
  let p;
  try { p = await recon.parseStatement(req.file.buffer, req.file.originalname); } catch (e) { return res.status(422).json({ error: 'Could not read the statement: ' + e.message }); }
  if (!p.ok) return res.status(422).json({ error: 'Import rejected: the statement does not add up, so lines are missing or misread.', notes: p.notes, preview: p.lines.slice(0, 12), line_count: p.lines.length });
  const d = db();
  const dates = p.lines.map(l => l.date).sort();
  const dupe = await d.get('SELECT id FROM bank_statements WHERE period_start = ? AND period_end = ? AND line_count = ? AND account = ?', [dates[0], dates[dates.length - 1], p.lines.length, req.body.account || '']);
  if (dupe) return bad(res, 'This statement period has already been imported', 409);
  const st = await d.run('INSERT INTO bank_statements (filename, bank, account, period_start, period_end, opening, closing, line_count, integrity_ok, integrity_note, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [req.file.originalname, req.body.bank || '', req.body.account || '', dates[0], dates[dates.length - 1], p.opening, p.closing, p.lines.length, 1, p.notes.join(' | '), req.user.username, nowIso()]);
  await d.begin();
  for (const l of p.lines) await d.run('INSERT INTO bank_lines (statement_id, line_no, line_date, description, debit, credit, balance, status) VALUES (?,?,?,?,?,?,?,?)', [st.id, l.line_no, l.date, l.description, l.debit, l.credit, l.balance, 'bank_only']);
  await d.commit();
  await recon.matchStatement(st.id);
  await audit(req.user.username, 'upload_statement', 'bank_statement', st.id, `${req.file.originalname}: ${p.lines.length} lines`);
  const det = await recon.statementDetail(st.id);
  res.json({ id: st.id, notes: p.notes, summary: det.summary });
}));
app.post('/api/bank/:id/rematch', auth, need('accountant'), wrap(async (req, res) => { await recon.matchStatement(Number(req.params.id)); await audit(req.user.username, 'rematch', 'bank_statement', req.params.id, ''); res.json((await recon.statementDetail(Number(req.params.id))).summary); }));
app.post('/api/bank/lines/:id/explain', auth, need('accountant'), wrap(async (req, res) => {
  const { reason, note } = req.body || {};
  const REASONS = ['Timing', 'Bank charge', 'Missing record', 'Entry error', 'Suspected misuse', 'Checked: amount difference accepted'];
  if (!REASONS.includes(reason)) return bad(res, 'Choose a reason');
  if (!String(note || '').trim()) return bad(res, 'A short note is required');
  await db().run(`UPDATE bank_lines SET status = 'explained', reason = ?, note = ?, explained_by = ? WHERE id = ?`, [reason, note, req.user.username, Number(req.params.id)]);
  await audit(req.user.username, 'explain_line', 'bank_line', req.params.id, reason); res.json({ ok: true });
}));

// ---------- month control ----------
app.post('/api/month/lock', auth, need('owner'), wrap(async (req, res) => {
  const m = (req.body || {}).month; if (!/^\d{4}-\d{2}$/.test(m || '')) return bad(res, 'Month required');
  const d = db();
  const pend = await d.get(`SELECT COUNT(*) n FROM txns WHERE month = ? AND status = 'pending'`, [m]);
  if (pend.n && !(req.body || {}).force) return bad(res, `${pend.n} entries are still pending approval in ${m}. Approve or reject them first.`, 409);
  if (await isLocked(m)) return bad(res, 'Already locked');
  await d.run('INSERT INTO months_locked (month, locked_by, locked_at) VALUES (?,?,?)', [m, req.user.username, nowIso()]);
  await audit(req.user.username, 'lock_month', 'month', m, ''); res.json({ ok: true });
}));
app.post('/api/month/unlock', auth, need('owner'), wrap(async (req, res) => {
  const { month, reason } = req.body || {};
  if (!String(reason || '').trim()) return bad(res, 'A written reason is required to reopen a month');
  await db().run('DELETE FROM months_locked WHERE month = ?', [month]);
  await audit(req.user.username, 'unlock_month', 'month', month, reason); res.json({ ok: true });
}));
app.get('/api/audit', auth, need('owner'), wrap(async (req, res) => res.json(await db().all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300'))));

require('./master')(app, { auth, need, wrap, bad, audit, nowIso, MONEY_ROLES, isLocked });

app.get('/api/export', auth, need(...OWNER), wrap(async (req, res) => {
  const m = req.query.month || calc.today().slice(0, 7);
  const wb = new ExcelJS.Workbook();
  const b = wb.addWorksheet('Bus results');
  const rows = await calc.busResults(m);
  const cols = ['code', 'type_label', 'school', 'rating', 'students', 'seats', 'occupancy', 'billed', 'collected', 'staff', 'rent', 'fuel', 'maintenance', 'salik', 'fines', 'other_bus', 'fixed', 'overhead', 'cost', 'profit', 'margin', 'l_per_100km', 'breakeven'];
  b.addRow(cols); rows.forEach(r => b.addRow(cols.map(c => (typeof r[c] === 'number' ? Math.round(r[c] * 100) / 100 : r[c]))));
  b.getRow(1).font = { bold: true };
  const t = wb.addWorksheet('Transactions'); const tx = await db().all('SELECT * FROM txns WHERE month = ? ORDER BY txn_date, id', [m]);
  const tc = ['id', 'txn_date', 'type', 'category', 'amount', 'method', 'bus_code', 'student_code', 'staff_code', 'supplier_code', 'receipt_ref', 'entered_by', 'approved_by', 'status', 'reject_reason'];
  t.addRow(tc); tx.forEach(r => t.addRow(tc.map(c => r[c]))); t.getRow(1).font = { bold: true };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="busops_${m}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));

const PORT = process.env.PORT || 3000;
migrate().then(() => app.listen(PORT, () => console.log(`Bus operations app on http://localhost:${PORT}`)));
module.exports = app;
