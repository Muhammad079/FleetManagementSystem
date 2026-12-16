// Builds an invented November 2026 bank statement (CSV) from the demo transactions, with deliberate discrepancies.
// Usage: node tools/make_statement.js   (run after npm run seed)
require('dotenv').config({ quiet: true });
const fs = require('fs'); const path = require('path');
const { db } = require('../server/db');

const fmtD = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';

(async () => {
  const d = db();
  const M0 = '2026-11-01', M1 = '2026-11-30';
  const lines = [];
  const add = (date, desc, debit, credit) => lines.push({ date, desc, debit: debit || 0, credit: credit || 0, ord: lines.length });
  const sups = Object.fromEntries((await d.all('SELECT code, name FROM suppliers')).map(s => [s.code, s.name]));

  const tx = await d.all(`SELECT * FROM txns WHERE status = 'verified' AND txn_date >= '2026-10-01' AND txn_date <= ? ORDER BY txn_date, id`, [M1]);
  const inRange = (t) => t.txn_date >= M0 && t.txn_date <= M1;

  // planted: one parent whose bank amount is lower than recorded, one duplicate payment, one recorded-but-never-paid entry
  const fee = tx.find(t => t.category === 'Parent fee' && t.method === 'Bank transfer' && t.txn_date >= '2026-11-10');
  const maint = tx.find(t => t.category === 'Maintenance and repairs' && inRange(t) && t.amount > 300 && t.amount < 1500);
  const dayAfter = (iso) => addDays(iso, 1);

  const cashPool = [];
  for (const t of tx) {
    if (t.type === 'in') {
      if (!inRange(t)) continue;
      if (t.method === 'Bank transfer') add(dayAfter(t.txn_date) > M1 ? t.txn_date : t.txn_date, `TRANSFER FROM PARENT ${t.student_code} REF ${t.receipt_ref}`, 0, t === fee ? t.amount - 50 : t.amount);
      else if (t.method === 'Cheque') add(addDays(t.txn_date, 2) > M1 ? t.txn_date : addDays(t.txn_date, 2), `CHQ DEPOSIT ${t.receipt_ref}`, 0, t.amount);
      else if (t.method === 'Cash') cashPool.push(t);
      else add(t.txn_date, `RECEIPT ${t.receipt_ref}`, 0, t.amount);
      continue;
    }
    // money out
    if (t.category === 'Fuel' || t.category === 'Salik and parking' || t.category === 'Supplier rent' || (t.method === 'Cash' && t.category === 'Salaries (cash)')) continue; // grouped below
    if (!inRange(t)) continue;
    const nm = t.category === 'Maintenance and repairs' ? 'TRANSFER TO WORKSHOP' : t.category === 'Fines' ? 'RTA TRAFFIC FINE' : t.category === 'Salaries (WPS batch)' ? 'WPS SALARY BATCH' : t.category === 'Loan instalment' ? 'LOAN INSTALMENT' : 'TRANSFER TO VENDOR';
    add(t.txn_date, `${nm} REF ${t.receipt_ref}`, t.amount, 0);
    if (t === maint) add(addDays(t.txn_date, 2), `${nm} REF ${t.receipt_ref}`, t.amount, 0); // duplicate payment
  }
  // cash receipts: deposited at the ATM machine every few days, as one amount
  cashPool.sort((a, b) => a.txn_date.localeCompare(b.txn_date) || a.id - b.id);
  let grp = [], gStart = null;
  const flush = () => { if (!grp.length) return; const last = grp[grp.length - 1].txn_date; add(addDays(last, 1) > M1 ? last : addDays(last, 1), 'CASH DEPOSIT CDM BRANCH 02', 0, grp.reduce((a, t) => a + t.amount, 0)); grp = []; gStart = null; };
  for (const t of cashPool) { if (gStart && (Date.parse(t.txn_date) - Date.parse(gStart)) / 864e5 >= 2) flush(); if (!gStart) gStart = t.txn_date; grp.push(t); }
  flush();
  // fuel card: October fills settled on 5 Nov (bank paid more than the fills that were logged)
  const fuelOct = tx.filter(t => t.category === 'Fuel' && t.method === 'Fuel card' && t.month === '2026-10').reduce((a, t) => a + t.amount, 0);
  add('2026-11-05', 'ADNOC DISTRIBUTION FUEL CARD SETTLEMENT', Math.round((fuelOct + 6420) * 100) / 100, 0);
  // salik recharge for November entries
  const salik = tx.filter(t => t.category === 'Salik and parking' && t.month === '2026-11').reduce((a, t) => a + t.amount, 0);
  add('2026-11-28', 'SALIK ACCOUNT RECHARGE', salik, 0);
  // supplier invoices, one transfer per invoice
  const inv = {};
  tx.filter(t => t.category === 'Supplier rent' && t.month === '2026-11').forEach(t => { (inv[t.receipt_ref] = inv[t.receipt_ref] || { sup: t.supplier_code, amt: 0, date: t.txn_date }).amt += t.amount; });
  for (const [ref, v] of Object.entries(inv)) add(v.date, `TRANSFER TO ${String(sups[v.sup] || 'SUPPLIER').toUpperCase()} INV ${ref}`, Math.round(v.amt * 100) / 100, 0);
  // cash withdrawal that funds cash salaries
  const cashSal = tx.filter(t => t.category === 'Salaries (cash)' && t.month === '2026-11').reduce((a, t) => a + t.amount, 0);
  add('2026-11-27', 'CASH WITHDRAWAL SELF', cashSal, 0);
  // transactions in the bank but not in the books
  add('2026-11-19', 'TRANSFER TO MR AHMED KHAN REF 7781233', 18500, 0);
  add('2026-11-24', 'CHQ 000412 PAID', 9200, 0);
  add('2026-11-30', 'BANK CHARGES NOV', 52.5, 0);
  add('2026-11-14', 'SWIFT / TRANSFER FEE', 26.25, 0);
  add('2026-11-30', 'VAT ON CHARGES', 3.94, 0);

  // recorded and approved, but never paid from the account (book-only exception)
  const ex = await d.get(`SELECT id FROM txns WHERE receipt_ref = 'INV-55012'`);
  if (!ex) await d.run(`INSERT INTO txns (txn_date, month, type, category, amount, method, bus_code, description, receipt_ref, entered_by, approved_by, status, created_at) VALUES ('2026-11-24','2026-11','out','Maintenance and repairs',3150,'Bank transfer','BUS-033','Gearbox repair','INV-55012','ops','accountant','verified','2026-11-24T11:00:00')`);

  lines.sort((a, b) => a.date.localeCompare(b.date) || a.ord - b.ord);
  let bal = 412350; const opening = bal;
  const out = [];
  out.push('Account Statement,Demo Bank PJSC');
  out.push('Account,AE00 0000 0000 0000 0001 (invented)');
  out.push('Period,01/11/2026 - 30/11/2026');
  out.push(`Opening Balance,,,,${opening.toFixed(2)}`);
  out.push('Date,Description,Debit,Credit,Balance');
  for (const l of lines) { bal = Math.round((bal + l.credit - l.debit) * 100) / 100; l.bal = bal; out.push([fmtD(l.date), q(l.desc), l.debit ? l.debit.toFixed(2) : '', l.credit ? l.credit.toFixed(2) : '', bal.toFixed(2)].join(',')); }
  out.push(`Closing Balance,,,,${bal.toFixed(2)}`);
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'demo_statement_nov2026.csv'), out.join('\n'));
  console.log('lines', lines.length, 'opening', opening, 'closing', bal);
  process.exit(0);
})();
