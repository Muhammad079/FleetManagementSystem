const { db } = require('./db');

const BUS_TYPES = {
  own: 'Own bus',
  sup_bus: 'Supplier: bus only',
  sup_bus_driver: 'Supplier: bus + driver',
  sup_bus_fuel_driver: 'Supplier: bus + fuel + driver',
};
const IN_CATS = ['Parent fee', 'Other income'];
const OUT_CATS = ['Fuel', 'Maintenance and repairs', 'Salik and parking', 'Fines', 'Other bus cost',
  'Insurance', 'Registration', 'Supplier rent', 'Salaries (WPS batch)', 'Salaries (cash)',
  'Office and overhead', 'Loan instalment'];
const BUS_DIRECT = ['Fuel', 'Maintenance and repairs', 'Salik and parking', 'Fines', 'Other bus cost'];

const today = () => process.env.TODAY || new Date().toISOString().slice(0, 10);
const monthOf = (d) => d.slice(0, 7);
const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const round = (n, d = 2) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sizeBand = (seats) => String(seats); // buses with the same seat count are compared with each other

async function getSettings() {
  const rows = await db().all('SELECT k, v FROM settings');
  const o = {}; rows.forEach(r => { o[r.k] = r.v; });
  return {
    overhead_month: Number(o.overhead_month || 0),
    margin_yellow: Number(o.margin_yellow || 0.1),
    occupancy_yellow: Number(o.occupancy_yellow || 0.7),
    fuel_flag_ratio: Number(o.fuel_flag_ratio || 1.25),
    approval_limit_maint: Number(o.approval_limit_maint || 0),
    raw: o,
  };
}

// Per-bus results for a month 'YYYY-MM'. Only VERIFIED transactions count.
async function busResults(month) {
  const d = db();
  const S = await getSettings();
  const end = lastDay(month);
  const buses = await d.all('SELECT * FROM buses ORDER BY code');
  const students = await d.all(
    `SELECT bus_code, COUNT(*) n, SUM(monthly_fee - discount) billed FROM students
     WHERE start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date > ?) GROUP BY bus_code`, [end, end]);
  const stuBy = Object.fromEntries(students.map(r => [r.bus_code, r]));
  const staff = await d.all(`SELECT bus_code, SUM(monthly_pay) pay, COUNT(*) n FROM staff WHERE status = 'Active' AND bus_code IS NOT NULL AND bus_code <> '' GROUP BY bus_code`);
  const staffBy = Object.fromEntries(staff.map(r => [r.bus_code, r]));
  const tx = await d.all(
    `SELECT bus_code, category, type, SUM(amount) amt, SUM(litres) litres FROM txns
     WHERE month = ? AND status = 'verified' AND bus_code IS NOT NULL AND bus_code <> '' GROUP BY bus_code, category, type`, [month]);
  const txBy = {};
  tx.forEach(r => { (txBy[r.bus_code] = txBy[r.bus_code] || {})[r.type + '|' + r.category] = r; });
  const pend = await d.all(`SELECT bus_code, SUM(amount) amt FROM txns WHERE month = ? AND status = 'pending' AND type = 'out' AND bus_code IS NOT NULL GROUP BY bus_code`, [month]);
  const pendBy = Object.fromEntries(pend.map(r => [r.bus_code, r.amt]));
  const km = await d.all(
    `SELECT bus_code, SUM(odo_end - odo_start) km, SUM(CASE WHEN status='ran' THEN 1 ELSE 0 END) days, SUM(CASE WHEN status<>'ran' THEN 1 ELSE 0 END) off_days
     FROM daily_log WHERE log_date >= ? AND log_date <= ? AND odo_end IS NOT NULL AND odo_start IS NOT NULL AND odo_end > odo_start GROUP BY bus_code`, [month + '-01', end]);
  const kmBy = Object.fromEntries(km.map(r => [r.bus_code, r]));
  const offDays = await d.all(`SELECT bus_code, COUNT(*) n FROM daily_log WHERE log_date >= ? AND log_date <= ? AND status = 'off_road' GROUP BY bus_code`, [month + '-01', end]);
  const offBy = Object.fromEntries(offDays.map(r => [r.bus_code, r.n]));

  const shared = await d.get(`SELECT COALESCE(SUM(monthly_pay),0) pay FROM staff WHERE status = 'Active' AND (bus_code IS NULL OR bus_code = '')`);
  const activeCount = buses.filter(b => b.status === 'active').length || 1;
  const overheadPer = (S.overhead_month + shared.pay) / activeCount;

  const rows = buses.map(b => {
    const st = stuBy[b.code] || { n: 0, billed: 0 };
    const sf = staffBy[b.code] || { pay: 0, n: 0 };
    const t = txBy[b.code] || {};
    const g = (k) => (t[k] ? t[k].amt : 0);
    const collected = g('in|Parent fee');
    const fuel = g('out|Fuel');
    const litres = t['out|Fuel'] ? t['out|Fuel'].litres || 0 : 0;
    const maint = g('out|Maintenance and repairs');
    const salik = g('out|Salik and parking');
    const fines = g('out|Fines');
    const other = g('out|Other bus cost');
    const rent = b.bus_type === 'own' ? 0 : (b.monthly_rent || 0);
    const fixed = ((b.insurance_year || 0) + (b.registration_year || 0)) / 12;
    const overhead = b.status === 'active' ? overheadPer : 0;
    const direct = fuel + maint + salik + fines + other;
    const cost = sf.pay + rent + direct + fixed;
    const costAll = cost + overhead;
    const billed = st.billed || 0;
    const profit = billed - costAll;
    const margin = billed > 0 ? profit / billed : 0;
    const seats = b.seats || 0;
    const occ = seats ? st.n / seats : 0;
    const k = kmBy[b.code] ? kmBy[b.code].km : 0;
    const lper100 = k > 0 && litres > 0 ? (litres / k) * 100 : null;
    const avgFee = st.n ? billed / st.n : 0;
    const breakeven = avgFee > 0 ? Math.ceil(costAll / avgFee) : null;
    let rating;
    if (b.status !== 'active') rating = 'IDLE';
    else if (!seats || (!st.n && !billed)) rating = 'NO DATA';
    else if (profit < 0) rating = 'RED';
    else if (margin < S.margin_yellow || occ < S.occupancy_yellow) rating = 'YELLOW';
    else rating = 'GREEN';
    let action = '';
    if (rating === 'IDLE') action = 'Idle bus still costs money: redeploy, return to supplier or sell';
    else if (rating === 'RED') action = occ < S.occupancy_yellow ? 'Loses money with empty seats: add students, merge route, or downsize bus' : 'Loses money at good occupancy: review cost lines (fuel, rent, repairs, fines)';
    else if (rating === 'YELLOW') action = occ < S.occupancy_yellow ? 'Thin margin, empty seats: fill seats' : 'Thin margin: review costs';
    return {
      code: b.code, reg_no: b.reg_no, make: b.make, seats, bus_type: b.bus_type, type_label: BUS_TYPES[b.bus_type],
      supplier_code: b.supplier_code, school: b.school, route: b.route, status: b.status,
      students: st.n, occupancy: occ, empty_seats: Math.max(0, seats - st.n),
      billed, collected, staff: sf.pay, rent, fuel, maintenance: maint, salik, fines, other_bus: other,
      fixed, overhead, direct, cost: costAll, profit, margin, breakeven,
      cash_result: collected - costAll, pending_cost: pendBy[b.code] || 0,
      km: k, litres, l_per_100km: lper100, run_days: kmBy[b.code] ? kmBy[b.code].days : 0, off_days: offBy[b.code] || 0,
      rating, action,
      idle_cost: b.status !== 'active' ? sf.pay + rent + fixed : 0,
    };
  });
  // fuel comparison against the median of the same size band
  const bands = {};
  rows.forEach(r => { if (r.l_per_100km) (bands[sizeBand(r.seats)] = bands[sizeBand(r.seats)] || []).push(r.l_per_100km); });
  const med = {}; Object.keys(bands).forEach(k => { med[k] = median(bands[k]); });
  rows.forEach(r => {
    r.fuel_norm = med[sizeBand(r.seats)] || null;
    r.fuel_ratio = r.l_per_100km && r.fuel_norm ? r.l_per_100km / r.fuel_norm : null;
  });
  return rows;
}

async function dashboard(month) {
  const d = db();
  const rows = await busResults(month);
  const S = await getSettings();
  const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const count = (r) => rows.filter(x => x.rating === r).length;
  const nonBusTx = await d.all(
    `SELECT category, type, SUM(amount) amt FROM txns WHERE month = ? AND status = 'verified' AND (bus_code IS NULL OR bus_code = '') GROUP BY category, type`, [month]);
  const pending = await d.get(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) amt FROM txns WHERE status = 'pending' AND month = ?`, [month]);
  const pendingAll = await d.get(`SELECT COUNT(*) n FROM txns WHERE status = 'pending'`);
  const costBreak = {
    'Drivers and assistants': sum('staff'), 'Supplier rent': sum('rent'), 'Fuel': sum('fuel'),
    'Maintenance': sum('maintenance'), 'Salik, fines and other': sum('salik') + sum('fines') + sum('other_bus'),
    'Insurance and registration': sum('fixed'), 'Shared overhead': sum('overhead'),
  };
  const end = lastDay(month);
  const fees = await d.get(
    `SELECT COALESCE(SUM(monthly_fee - discount),0) billed, COUNT(*) n FROM students WHERE start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date > ?)`, [end, end]);
  const paid = await d.get(`SELECT COALESCE(SUM(amount),0) amt FROM txns WHERE month = ? AND status='verified' AND category='Parent fee'`, [month]);
  const stmt = await d.get(`SELECT * FROM bank_statements ORDER BY period_end DESC, id DESC LIMIT 1`);
  let recon = null;
  if (stmt) {
    const c = await d.all(`SELECT status, COUNT(*) n, COALESCE(SUM(credit),0) cr, COALESCE(SUM(debit),0) dr FROM bank_lines WHERE statement_id = ? GROUP BY status`, [stmt.id]);
    const by = Object.fromEntries(c.map(r => [r.status, r]));
    const tot = c.reduce((a, r) => a + r.n, 0);
    recon = {
      statement_id: stmt.id, filename: stmt.filename, period_start: stmt.period_start, period_end: stmt.period_end,
      integrity_ok: !!stmt.integrity_ok, lines: tot,
      matched: (by.matched ? by.matched.n : 0), check: (by.check ? by.check.n : 0),
      bank_only: (by.bank_only ? by.bank_only.n : 0), explained: (by.explained ? by.explained.n : 0),
      bank_only_out: by.bank_only ? by.bank_only.dr : 0, bank_only_in: by.bank_only ? by.bank_only.cr : 0,
    };
  }
  const profit = sum('profit');
  return {
    month,
    kpi: {
      buses: rows.length, active: rows.filter(r => r.status === 'active').length,
      students: sum('students'), seats: rows.filter(r => r.status === 'active').reduce((a, r) => a + r.seats, 0),
      billed: sum('billed'), collected: paid.amt, collection_rate: fees.billed ? paid.amt / fees.billed : 0,
      cost: sum('cost'), profit, margin: sum('billed') ? profit / sum('billed') : 0,
      idle_cost: sum('idle_cost'), pending_n: pending.n, pending_amt: pending.amt, pending_all: pendingAll.n,
      red: count('RED'), yellow: count('YELLOW'), green: count('GREEN'), idle: count('IDLE'), nodata: count('NO DATA'),
      empty_seats: rows.filter(r => r.status === 'active').reduce((a, r) => a + r.empty_seats, 0),
      empty_seat_revenue: rows.filter(r => r.status === 'active').reduce((a, r) => a + r.empty_seats * (r.students ? r.billed / r.students : 0), 0),
    },
    costBreak, nonBusTx, recon, settings: S,
  };
}

async function people(month, span = 3) {
  const d = db();
  const end = lastDay(month);
  const [yy, mm] = month.split('-').map(Number);
  const startD = new Date(Date.UTC(yy, mm - span, 1)).toISOString().slice(0, 10);
  const busRows = await busResults(month);
  const byBus = Object.fromEntries(busRows.map(r => [r.code, r]));
  const staff = await d.all(`SELECT * FROM staff WHERE role IN ('Driver','Bus assistant') ORDER BY code`);
  const logs = await d.all(
    `SELECT driver_code, assistant_code, bus_code, driver_present, assistant_present, status, replacement_name FROM daily_log WHERE log_date >= ? AND log_date <= ?`, [startD, end]);
  const inc = await d.all(`SELECT * FROM incidents WHERE inc_date >= ? AND inc_date <= ?`, [startD, end]);
  const out = staff.map(s => {
    const isDrv = s.role === 'Driver';
    const mine = logs.filter(l => (isDrv ? l.driver_code : l.assistant_code) === s.code);
    const days = mine.filter(l => l.status === 'ran').length;
    const absent = mine.filter(l => (isDrv ? !l.driver_present : !l.assistant_present)).length;
    const myInc = inc.filter(i => (isDrv ? i.driver_code : i.assistant_code) === s.code);
    const fineInc = myInc.filter(i => i.kind === 'Fine' || i.kind === 'Salik');
    const busRow = byBus[s.bus_code];
    return {
      code: s.code, name: s.name, role: s.role, bus_code: s.bus_code, pay_mode: s.pay_mode,
      days, absent, absent_rate: days + absent ? absent / (days + absent) : 0,
      fines_n: fineInc.length, fines_amt: fineInc.reduce((a, i) => a + (i.amount || 0), 0),
      other_incidents: myInc.length - fineInc.length,
      l_per_100km: busRow ? busRow.l_per_100km : null, fuel_ratio: busRow ? busRow.fuel_ratio : null,
    };
  });
  return out;
}

// Exceptions the owner / finance should look at. Cleared by fixing the record, not by dismissing.
async function flags(asOf, month) {
  const d = db();
  const S = await getSettings();
  const out = [];
  const to = asOf || today();
  // 1. missing logs on the last 5 school days before today
  const days = [];
  for (let i = 1, c = 0; c < 5 && i < 15; i++) {
    const dt = new Date(to + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() - i);
    const dow = dt.getUTCDay();
    if (dow >= 1 && dow <= 5) { days.push(dt.toISOString().slice(0, 10)); c++; }
  }
  const active = await d.all(`SELECT code, created_on FROM buses WHERE status = 'active'`);
  const firstLog = (await d.get('SELECT MIN(log_date) m FROM daily_log') || {}).m;
  for (const day of days) {
    if (!firstLog || day < firstLog) continue;
    const have = await d.all(`SELECT bus_code FROM daily_log WHERE log_date = ?`, [day]);
    const set = new Set(have.map(r => r.bus_code));
    const miss = active.filter(b => !set.has(b.code) && (!b.created_on || b.created_on <= day)).map(b => b.code);
    if (miss.length) out.push({ type: 'missing_log', severity: 'serious', date: day, count: miss.length, buses: miss.slice(0, 12), text: `${miss.length} active bus${miss.length > 1 ? 'es' : ''} with no daily log on ${day}` });
  }
  // 2. unapproved entries older than one working day
  const cut = new Date(to + 'T00:00:00Z'); cut.setUTCDate(cut.getUTCDate() - 2);
  const old = await d.get(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) amt FROM txns WHERE status = 'pending' AND txn_date < ?`, [cut.toISOString().slice(0, 10)]);
  if (old.n) out.push({ type: 'unapproved', severity: 'warning', count: old.n, amount: old.amt, text: `${old.n} entries still not approved after two days (AED ${Math.round(old.amt).toLocaleString('en')})` });
  // 3. fuel anomalies this month
  const rows = await busResults(month);
  rows.filter(r => r.fuel_ratio && r.fuel_ratio > S.fuel_flag_ratio && r.status === 'active').forEach(r => {
    out.push({ type: 'fuel', severity: 'serious', bus: r.code, text: `${r.code} uses ${r.l_per_100km.toFixed(1)} L/100 km, ${Math.round((r.fuel_ratio - 1) * 100)}% above the norm for its size (${r.fuel_norm.toFixed(1)})` });
  });
  // 4. odometer gaps in the last 14 days
  const since = new Date(to + 'T00:00:00Z'); since.setUTCDate(since.getUTCDate() - 14);
  const logs = await d.all(`SELECT bus_code, log_date, odo_start, odo_end FROM daily_log WHERE log_date >= ? AND log_date <= ? AND odo_start IS NOT NULL ORDER BY bus_code, log_date`, [since.toISOString().slice(0, 10), to]);
  const prev = {}; const gaps = {};
  logs.forEach(l => {
    const p = prev[l.bus_code];
    if (p && p.odo_end != null && Math.abs(l.odo_start - p.odo_end) > 15) (gaps[l.bus_code] = gaps[l.bus_code] || []).push({ date: l.log_date, gap: l.odo_start - p.odo_end });
    prev[l.bus_code] = l;
  });
  Object.entries(gaps).forEach(([bus, g]) => {
    const last = g[g.length - 1];
    out.push({ type: 'odometer', severity: 'warning', bus, text: `${bus}: odometer jumped ${last.gap} km between logs (${last.date}). Bus used outside logged trips?` });
  });
  // 5. possible duplicate transactions
  const dup = await d.all(`SELECT txn_date, category, amount, bus_code, COUNT(*) n FROM txns WHERE status <> 'rejected' AND month = ? GROUP BY txn_date, category, amount, bus_code, student_code, staff_code HAVING COUNT(*) > 1 AND amount > 0 LIMIT 10`, [month]);
  dup.forEach(x => out.push({ type: 'duplicate', severity: 'warning', bus: x.bus_code, text: `Possible duplicate: ${x.n} entries of AED ${x.amount} ${x.category} on ${x.txn_date}${x.bus_code ? ' (' + x.bus_code + ')' : ''}` }));
  // 6. insurance / registration expiry within 30 days
  const lim = new Date(to + 'T00:00:00Z'); lim.setUTCDate(lim.getUTCDate() + 30);
  const exp = await d.all(`SELECT code, insurance_expiry, registration_expiry FROM buses WHERE status = 'active' AND ((insurance_expiry <> '' AND insurance_expiry <= ?) OR (registration_expiry <> '' AND registration_expiry <= ?))`, [lim.toISOString().slice(0, 10), lim.toISOString().slice(0, 10)]);
  if (exp.length) out.push({ type: 'expiry', severity: 'warning', count: exp.length, buses: exp.map(b => b.code), text: `${exp.length} bus${exp.length > 1 ? 'es have' : ' has'} insurance or registration expiring within 30 days: ${exp.slice(0, 8).map(b => b.code).join(', ')}${exp.length > 8 ? '...' : ''}` });
  // 7. buses with no driver on payroll (own / bus-only types)
  const nodrv = await d.all(`SELECT b.code FROM buses b WHERE b.status='active' AND b.bus_type IN ('own','sup_bus') AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.bus_code=b.code AND s.role='Driver' AND s.status='Active')`);
  nodrv.forEach(b => out.push({ type: 'no_driver', severity: 'serious', bus: b.code, text: `${b.code} is active but has no driver on payroll` }));
  // 8. paid-fuel on a fuel-included package
  const fuelInc = await d.all(`SELECT t.bus_code, COUNT(*) n, SUM(t.amount) amt FROM txns t JOIN buses b ON b.code = t.bus_code WHERE t.category='Fuel' AND t.month = ? AND t.status <> 'rejected' AND b.bus_type = 'sup_bus_fuel_driver' GROUP BY t.bus_code`, [month]);
  fuelInc.forEach(x => out.push({ type: 'fuel_in_rent', severity: 'warning', bus: x.bus_code, text: `${x.bus_code}: fuel paid (AED ${Math.round(x.amt)}) on a package where fuel is inside the rent` }));
  const rank = { serious: 0, warning: 1 };
  out.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return out;
}

module.exports = { BUS_TYPES, IN_CATS, OUT_CATS, BUS_DIRECT, busResults, dashboard, people, flags, getSettings, today, monthOf, lastDay, round, median };
