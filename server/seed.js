// Demo data. Every name, number and reference is invented. Run: npm run seed
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { db, migrate } = require('./db');

function rng(seed) { let a = seed; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261215);
const rnd = (a, b) => a + R() * (b - a);
const ri = (a, b) => Math.floor(rnd(a, b + 1));
const pick = (arr) => arr[Math.floor(R() * arr.length)];
const chance = (p) => R() < p;
const pad = (n, l = 3) => String(n).padStart(l, '0');
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const dow = (s) => new Date(s + 'T00:00:00Z').getUTCDay();

const TODAY = process.env.TODAY || '2026-12-15';
const START = '2026-10-01';
const OFF_DAYS = new Set(['2026-12-02', '2026-12-03']); // national day holidays
const MONTHS = ['2026-10', '2026-11', '2026-12'];

(async () => {
  const d = db();
  await migrate();
  await d.run(`UPDATE settings SET v = '30000' WHERE k = 'overhead_month'`);
  for (const t of ['recon_links', 'bank_lines', 'bank_statements', 'payroll', 'incidents', 'txns', 'daily_log', 'students', 'staff', 'buses', 'suppliers', 'users', 'months_locked', 'audit_log']) await d.exec(`DELETE FROM ${t}`);
  if (d.dialect === 'sqlite') await d.exec(`DELETE FROM sqlite_sequence`);
  await d.begin();

  // users (demo password for all: demo1234)
  const hash = bcrypt.hashSync(process.env.DEMO_PASSWORD || 'demo1234', 8);
  const users = [['owner', 'Owner', 'owner'], ['ops', 'Operations manager', 'ops'], ['accountant', 'Accountant', 'accountant']];
  for (const [u, n, r] of users) await d.run('INSERT INTO users (username, name, role, pass_hash) VALUES (?,?,?,?)', [u, n, r, hash]);

  // suppliers
  const supNames = ['Al Noor Transport', 'Gulf Fleet Leasing', 'Emirates Coach Rentals', 'Desert Line Buses', 'Marina Mobility', 'Sharjah Bus Hire'];
  for (let i = 0; i < supNames.length; i++) await d.run('INSERT INTO suppliers (code, name, contact) VALUES (?,?,?)', ['SUP-' + pad(i + 1, 2), supNames[i], 'demo contact']);

  // buses
  const schools = ['Demo School A', 'Demo School B', 'Demo School C', 'Demo School D', 'Demo School E', 'Demo School F', 'Demo School G', 'Demo School H'];
  const types = [];
  for (let i = 0; i < 20; i++) types.push('own');
  for (let i = 0; i < 18; i++) types.push('sup_bus');
  for (let i = 0; i < 20; i++) types.push('sup_bus_driver');
  for (let i = 0; i < 10; i++) types.push('sup_bus_fuel_driver');
  for (let i = types.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [types[i], types[j]] = [types[j], types[i]]; }
  const seatOpts = [14, 30, 30, 30, 50, 50, 66];
  const RENT = { 14: [2600, 4300, 6200], 30: [3600, 5600, 7800], 50: [4900, 7300, 9900], 66: [6000, 8800, 11800] };
  const makes = { 14: 'Toyota Hiace', 30: 'Toyota Coaster', 50: 'Ashok Leyland', 66: 'Volvo coach' };
  const idleSet = new Set([14, 41, 57]);
  const buses = [];
  for (let i = 0; i < 68; i++) {
    const seats = pick(seatOpts), type = types[i];
    const sup = type === 'own' ? null : 'SUP-' + pad(ri(1, 6), 2);
    const rent = type === 'own' ? 0 : RENT[seats][type === 'sup_bus' ? 0 : type === 'sup_bus_driver' ? 1 : 2] * rnd(0.95, 1.05);
    const b = {
      code: 'BUS-' + pad(i + 1), reg_no: 'D ' + (10000 + ri(0, 89999)), make: makes[seats], seats, bus_type: type, supplier_code: sup,
      monthly_rent: Math.round(rent / 50) * 50, school: pick(schools), route: 'Route ' + pad(i + 1, 2),
      status: idleSet.has(i + 1) ? 'idle' : 'active', insurance_year: Math.round(2800 + seats * 70 + rnd(-300, 300)),
      registration_year: Math.round(rnd(900, 1500)), insurance_expiry: addDays(TODAY, ri(25, 340)), registration_expiry: addDays(TODAY, ri(30, 340)),
    };
    if (i + 1 === 22) b.insurance_expiry = addDays(TODAY, 12);
    buses.push(b);
    await d.run('INSERT INTO buses (code, reg_no, make, seats, bus_type, supplier_code, monthly_rent, school, route, status, insurance_year, registration_year, insurance_expiry, registration_expiry) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [b.code, b.reg_no, b.make, b.seats, b.bus_type, b.supplier_code, b.monthly_rent, b.school, b.route, b.status, b.insurance_year, b.registration_year, b.insurance_expiry, b.registration_expiry]);
  }

  // staff
  const staff = [];
  let drvN = 0, astN = 0;
  const firstNames = ['Driver', 'Driver'];
  for (const b of buses) {
    if (b.bus_type === 'own' || b.bus_type === 'sup_bus') {
      drvN++; const cash = chance(0.28);
      const s = { code: 'E' + pad(drvN + 100), name: 'Driver ' + drvN, role: 'Driver', bus_code: b.code, pay_mode: cash ? 'Cash' : 'WPS', monthly_pay: Math.round(rnd(3000, 3800) / 50) * 50 };
      staff.push(s); b.driver = s.code;
    }
    astN++; const cash2 = chance(0.12);
    const a = { code: 'E' + pad(astN + 300), name: 'Bus assistant ' + astN, role: 'Bus assistant', bus_code: b.code, pay_mode: cash2 ? 'Cash' : 'WPS', monthly_pay: Math.round(rnd(1600, 2100) / 50) * 50 };
    staff.push(a); b.assistant = a.code;
  }
  [['Foreman', 3, 5200], ['Operations manager', 1, 9500], ['Admin', 3, 4800], ['Mechanic', 3, 4200], ['Management', 1, 14000]].forEach(([role, n, pay]) => {
    for (let i = 1; i <= n; i++) staff.push({ code: 'E' + pad(500 + staff.length, 3), name: role + ' ' + i, role, bus_code: '', pay_mode: 'WPS', monthly_pay: pay });
  });
  for (const s of staff) await d.run('INSERT INTO staff (code, name, role, bus_code, pay_mode, monthly_pay, status) VALUES (?,?,?,?,?,?,?)', [s.code, s.name, s.role, s.bus_code, s.pay_mode, s.monthly_pay, 'Active']);

  // students
  const weak = new Set([5, 11, 18, 27, 33, 38, 44, 49, 53, 62]); // planted low-occupancy buses
  const students = [];
  let sn = 0;
  for (let i = 0; i < buses.length; i++) {
    const b = buses[i]; if (b.status !== 'active') continue;
    const occ = weak.has(i + 1) ? rnd(0.3, 0.55) : rnd(0.72, 0.97);
    const n = Math.max(3, Math.round(b.seats * occ));
    const baseFee = rnd(425, 625);
    for (let k = 0; k < n; k++) {
      sn++;
      const st = { code: 'S' + pad(sn, 4), bus_code: b.code, school: b.school, monthly_fee: Math.round(baseFee / 10) * 10, discount: chance(0.12) ? 50 : 0, start_date: chance(0.9) ? '2026-09-01' : addDays('2026-09-01', ri(7, 70)), end_date: '' };
      if (chance(0.025)) st.end_date = addDays('2026-10-01', ri(20, 70));
      students.push(st);
      await d.run('INSERT INTO students (code, bus_code, school, monthly_fee, discount, start_date, end_date) VALUES (?,?,?,?,?,?,?)', [st.code, st.bus_code, st.school, st.monthly_fee, st.discount, st.start_date, st.end_date]);
    }
    b.nStudents = n;
  }

  // daily logs
  const heavyAbsent = new Set(buses.filter(b => b.driver).slice(0, 40).filter((_, i) => [3, 11, 24].includes(i)).map(b => b.driver)); // 3 absent-prone drivers
  const gapBuses = new Set(['BUS-009', 'BUS-031', 'BUS-052']);       // odometer jumps (private use?)
  const fuelBuses = { 'BUS-007': 1.42, 'BUS-029': 1.55, 'BUS-046': 1.38 }; // fuel overuse multipliers
  const odo = {}; buses.forEach(b => { odo[b.code] = ri(30000, 160000); b.kmDay = Math.round({ 14: 85, 30: 105, 50: 120, 66: 135 }[b.seats] * rnd(0.85, 1.2)); });
  const logs = []; const kmByBusMonth = {};
  const offRoad = {};  // bus -> set of off-road dates
  [['BUS-012', '2026-10-14', 3], ['BUS-036', '2026-11-09', 4], ['BUS-040', '2026-11-23', 2], ['BUS-055', '2026-12-07', 3]].forEach(([c, s, n]) => { offRoad[c] = new Set(); for (let i = 0; i < n; i++) offRoad[c].add(addDays(s, i)); });
  for (let day = START; day <= TODAY; day = addDays(day, 1)) {
    const w = dow(day); if (w === 0 || w === 6 || OFF_DAYS.has(day)) continue;
    for (let bi = 0; bi < buses.length; bi++) {
      const b = buses[bi]; if (b.status !== 'active') continue;
      if (day === TODAY && bi >= 40) continue;           // today's entry still in progress
      if (day < TODAY && chance(0.004)) continue;        // an occasional missing log
      if (day === addDays(TODAY, -4) && bi % 9 === 0) continue; // a visible gap three days ago
      const isOff = offRoad[b.code] && offRoad[b.code].has(day);
      const drvAbsent = b.driver ? (heavyAbsent.has(b.driver) ? chance(0.17) : chance(0.025)) : false;
      const astAbsent = chance(0.03);
      let km = isOff ? 0 : Math.round(b.kmDay * rnd(0.92, 1.08));
      let start = odo[b.code];
      if (gapBuses.has(b.code) && chance(0.12) && !isOff) start += ri(40, 90);
      const end = start + km; odo[b.code] = end;
      const attend = b.nStudents ? Math.round(b.nStudents * rnd(0.9, 0.99)) : 0;
      logs.push([day, b.code, isOff ? 'off_road' : 'ran', b.driver || null, b.assistant || null, drvAbsent ? 0 : 1, astAbsent ? 0 : 1, drvAbsent ? 'Replacement ' + ri(1, 9) : null, isOff ? null : start, isOff ? null : end, isOff ? 0 : 2, isOff ? 0 : attend, isOff ? 0 : Math.max(0, attend - ri(0, 2)), isOff ? 'Breakdown: workshop' : null, 'ops', day < addDays(TODAY, -1) ? 'accountant' : null, day + 'T16:40:00']);
      if (!isOff) { const m = day.slice(0, 7); kmByBusMonth[b.code + m] = (kmByBusMonth[b.code + m] || 0) + km; }
    }
  }
  for (const l of logs) await d.run('INSERT INTO daily_log (log_date, bus_code, status, driver_code, assistant_code, driver_present, assistant_present, replacement_name, odo_start, odo_end, trips, students_am, students_pm, notes, entered_by, verified_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', l);

  // transactions
  let refN = 100000;
  const T = [];
  const addTxn = (t) => { T.push(t); };
  const mk = (date, type, category, amount, o = {}) => ({ txn_date: date, month: date.slice(0, 7), type, category, amount: Math.round(amount * 100) / 100, method: o.method || 'Bank transfer', bus_code: o.bus_code || null, student_code: o.student_code || null, staff_code: o.staff_code || null, supplier_code: o.supplier_code || null, description: o.description || '', receipt_ref: o.receipt_ref || ('REF' + (++refN)), litres: o.litres || null, odometer: o.odometer || null, entered_by: o.entered_by || 'ops', approved_by: null, status: 'pending', incident_id: o.incident_id || null });
  const payRate = { '2026-10': 0.965, '2026-11': 0.915, '2026-12': 0.6 };
  for (const s of students) {
    for (const m of MONTHS) {
      const first = m + '-01'; const last = m === '2026-12' ? addDays(TODAY, -1) : addDays(first.slice(0, 7) + '-28', 0);
      if (s.start_date > first.slice(0, 7) + '-28') continue;
      if (s.end_date && s.end_date < first) continue;
      if (!chance(payRate[m])) continue;
      let day = addDays(first, ri(0, m === '2026-12' ? 12 : 12));
      if (chance(0.12)) day = addDays(first, ri(13, 25));
      if (day > TODAY) continue;
      const r = R(); const method = r < 0.74 ? 'Bank transfer' : r < 0.9 ? 'Cash' : 'Cheque';
      const net = s.monthly_fee - s.discount;
      const ref = method === 'Cash' ? 'RCPT' + (++refN) : method === 'Cheque' ? 'CHQ' + pad(++refN, 6) : 'FT' + day.replace(/-/g, '').slice(2) + pad(++refN, 6);
      addTxn(mk(day, 'in', 'Parent fee', net, { method, bus_code: s.bus_code, student_code: s.code, receipt_ref: ref, entered_by: 'accountant', description: 'Fee ' + m }));
    }
  }
  const fuelPrice = 2.95;
  const allBuses = buses.filter(b => b.status === 'active');
  for (const b of allBuses) {
    const kmM = {}; MONTHS.forEach(m => { kmM[m] = kmByBusMonth[b.code + m] || 0; });
    if (b.bus_type !== 'sup_bus_fuel_driver') {
      const base = { 14: 15, 30: 24, 50: 33, 66: 40 }[b.seats] * (fuelBuses[b.code] || 1) * rnd(0.93, 1.07); // L / 100 km
      for (const m of MONTHS) {
        const litresM = kmM[m] * base / 100; if (!litresM) continue;
        const fills = Math.max(2, Math.round(litresM / 85));
        for (let f = 0; f < fills; f++) {
          const span = m === '2026-12' ? 13 : 27;
          let day = addDays(m + '-01', Math.min(span, Math.round((f + rnd(0.1, 0.9)) * span / fills)));
          if (dow(day) === 6) day = addDays(day, -1); if (dow(day) === 0) day = addDays(day, 1);
          if (day > TODAY) continue;
          const L = Math.round(litresM / fills * rnd(0.86, 1.14) * 10) / 10;
          addTxn(mk(day, 'out', 'Fuel', L * fuelPrice, { method: 'Fuel card', bus_code: b.code, litres: L, odometer: odo[b.code] - ri(0, 3000), receipt_ref: 'FC' + (++refN), description: 'Diesel' }));
        }
      }
    }
    for (const m of MONTHS) {
      if (chance(0.4)) { const day = addDays(m + '-01', ri(2, 24)); if (day <= TODAY) addTxn(mk(day, 'out', 'Maintenance and repairs', chance(0.1) ? rnd(2500, 5200) : rnd(150, 1900), { bus_code: b.code, receipt_ref: 'INV-' + ri(10000, 99999), description: 'Workshop', supplier_code: null })); }
      if (m !== '2026-12' || TODAY >= '2026-12-10') { const sa = Math.round(rnd(120, 520)); const day = addDays(m + '-01', 27 > 27 ? 27 : 4); if (day <= TODAY) addTxn(mk(m === '2026-12' ? '2026-12-05' : m + '-28', 'out', 'Salik and parking', sa, { method: 'Salik account', bus_code: b.code, receipt_ref: 'SLK' + m.replace('-', '') + b.code.slice(4), description: 'Salik + parking ' + m })); }
    }
  }
  // supplier rent: one invoice per supplier per month, covering all its buses
  const sups = [...new Set(buses.filter(b => b.supplier_code).map(b => b.supplier_code))];
  for (const m of MONTHS) {
    for (const sc of sups) {
      const inv = 'SINV-' + sc.slice(4) + '-' + m.replace('-', '');
      const day = m + '-' + (m === '2026-12' ? '09' : '07');
      if (day > TODAY) continue;
      buses.filter(b => b.supplier_code === sc && b.status === 'active').forEach(b => addTxn(mk(day, 'out', 'Supplier rent', b.monthly_rent, { bus_code: b.code, supplier_code: sc, receipt_ref: inv, description: 'Rent ' + m })));
    }
  }
  // payroll: one WPS batch per month, cash salaries per employee
  const wps = staff.filter(s => s.pay_mode === 'WPS').reduce((a, s) => a + s.monthly_pay, 0);
  const cashStaff = staff.filter(s => s.pay_mode === 'Cash');
  const cashTotal = cashStaff.reduce((a, s) => a + s.monthly_pay, 0);
  for (const m of ['2026-10', '2026-11']) {
    addTxn(mk(m + '-28', 'out', 'Salaries (WPS batch)', wps, { receipt_ref: 'WPS' + m.replace('-', ''), entered_by: 'accountant', description: 'WPS batch ' + m }));
    for (const s of cashStaff) addTxn(mk(m + '-29', 'out', 'Salaries (cash)', s.monthly_pay, { method: 'Cash', staff_code: s.code, receipt_ref: 'CASHPAY-' + s.code + '-' + m, entered_by: 'accountant', description: 'Cash salary ' + m }));
  }
  // overheads, loan
  for (const m of MONTHS) {
    const day1 = m + '-03'; if (day1 > TODAY) continue;
    addTxn(mk(day1, 'out', 'Office and overhead', 18000, { receipt_ref: 'RENT-' + m, description: 'Office rent', entered_by: 'accountant' }));
    addTxn(mk(m + '-12', 'out', 'Office and overhead', rnd(9000, 14000), { receipt_ref: 'OH-' + m + '-A', description: 'Utilities, admin, software', entered_by: 'accountant' }));
    addTxn(mk(m + '-10', 'out', 'Loan instalment', 35000, { receipt_ref: 'LOAN-' + m, description: 'Company loan (kept out of bus profit)', entered_by: 'accountant' }));
  }
  // fines and incidents (concentrated on a few drivers)
  const driversWithBus = buses.filter(b => b.driver && b.status === 'active');
  const finers = [driversWithBus[2], driversWithBus[9], driversWithBus[17], driversWithBus[26]];
  const incs = [];
  for (let i = 0; i < 46; i++) {
    const b = chance(0.6) ? pick(finers) : pick(driversWithBus);
    const day = addDays(START, ri(0, 72)); if (day > TODAY || dow(day) === 0 || dow(day) === 6) continue;
    const kind = pick(['Fine', 'Fine', 'Fine', 'Salik', 'Damage', 'Complaint', 'Breakdown']);
    const amount = kind === 'Fine' ? pick([300, 400, 500, 600, 800, 1000]) : kind === 'Damage' ? ri(300, 2200) : 0;
    incs.push({ day, bus: b.code, driver: b.driver, assistant: b.assistant, kind, amount });
  }
  const incidentRows = [];
  for (const x of incs) {
    const r = await d.run('INSERT INTO incidents (inc_date, bus_code, driver_code, assistant_code, kind, amount, description, ref, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [x.day, x.bus, x.driver, x.assistant, x.kind, x.amount, x.kind + ' (demo)', x.kind === 'Fine' ? 'TF' + ri(10000000, 99999999) : '', 'ops', x.day + 'T17:00:00']);
    incidentRows.push({ id: r.id, ...x });
  }
  for (const x of incidentRows) if (x.kind === 'Fine' && x.amount) addTxn(mk(addDays(x.day, ri(1, 6)), 'out', 'Fines', x.amount, { bus_code: x.bus, receipt_ref: 'TF' + ri(10000000, 99999999), incident_id: x.id, description: 'Traffic fine ' + x.day }));
  // other income & misc
  addTxn(mk('2026-11-18', 'in', 'Other income', 2400, { bus_code: 'BUS-020', receipt_ref: 'EVT-1188', description: 'Field trip charter' }));

  // approvals: everything older than 2 days verified by accountant; the newest left pending; a few older ones left pending on purpose
  T.sort((a, b) => a.txn_date.localeCompare(b.txn_date));
  const cutoff = addDays(TODAY, -2);
  let n = 0;
  for (const t of T) {
    n++;
    const old = t.txn_date < cutoff;
    t.status = old ? 'verified' : 'pending';
    if (old) t.approved_by = t.entered_by === 'accountant' ? 'owner' : 'accountant';
    if (old && t.txn_date >= '2026-12-01' && t.txn_date <= '2026-12-08' && n % 61 === 0) { t.status = 'pending'; t.approved_by = null; }
    t.created_at = t.txn_date + 'T10:00:00';
  }
  // a rejected entry and its re-entry
  for (const t of T) await d.run('INSERT INTO txns (txn_date, month, type, category, amount, method, bus_code, student_code, staff_code, supplier_code, description, receipt_ref, litres, odometer, entered_by, approved_by, status, incident_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [t.txn_date, t.month, t.type, t.category, t.amount, t.method, t.bus_code, t.student_code, t.staff_code, t.supplier_code, t.description, t.receipt_ref, t.litres, t.odometer, t.entered_by, t.approved_by, t.status, t.incident_id, t.created_at]);

  // payroll register for the latest paid month (cash salaries signed)
  for (const m of ['2026-10', '2026-11']) for (const s of staff) {
    const cash = s.pay_mode === 'Cash';
    await d.run('INSERT INTO payroll (month, staff_code, amount, pay_mode, status, paid_date, signed, witness, paid_by) VALUES (?,?,?,?,?,?,?,?,?)', [m, s.code, s.monthly_pay, s.pay_mode, 'paid', m + (cash ? '-29' : '-28'), 1, cash ? 'Foreman 1' : null, cash ? 'accountant' : 'accountant']);
  }
  await d.run('INSERT INTO months_locked (month, locked_by, locked_at) VALUES (?,?,?)', ['2026-10', 'owner', '2026-11-08T12:00:00']);
  await d.run(`INSERT INTO audit_log (ts, username, action, entity, entity_id, detail) VALUES (?,?,?,?,?,?)`, ['2026-11-08T12:00:00', 'owner', 'lock_month', 'month', '2026-10', 'Month locked after reconciliation']);
  await d.commit();

  const c = async (t) => (await d.get(`SELECT COUNT(*) n FROM ${t}`)).n;
  console.log('Seeded:', { buses: await c('buses'), staff: await c('staff'), students: await c('students'), logs: await c('daily_log'), txns: await c('txns'), incidents: await c('incidents') });
  require('fs').writeFileSync(require('path').join(__dirname, '..', 'data', 'seed_meta.json'), JSON.stringify({ wps, cashTotal, fuelBuses: Object.keys(fuelBuses), today: TODAY }));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
