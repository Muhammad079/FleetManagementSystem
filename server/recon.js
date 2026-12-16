// Bank statement import (CSV, Excel, PDF) with an arithmetic integrity check, plus matching to recorded transactions.
const { parse: csvParse } = require('csv-parse/sync');
const ExcelJS = require('exceljs');
const { db } = require('./db');

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

function parseDate(s) {
  if (s == null) return null;
  if (s instanceof Date) return s.toISOString().slice(0, 10);
  s = String(s).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/))) { // day first (UAE)
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${y}-${pad(m[2])}-${pad(m[1])}`;
  }
  if ((m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3})[A-Za-z]*[\s\-\/,]*(\d{2,4})/))) {
    const mo = MON[m[2].toLowerCase()]; if (!mo) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${y}-${pad(mo)}-${pad(m[1])}`;
  }
  return null;
}

function parseNum(s) {
  if (s == null || s === '') return null;
  if (typeof s === 'number') return s;
  let t = String(s).trim();
  if (!t || t === '-') return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (/(DR|D)$/i.test(t)) { neg = true; t = t.replace(/\s*(DR|D)$/i, ''); }
  t = t.replace(/\s*(CR|C)$/i, '');
  if (t.endsWith('-')) { neg = true; t = t.slice(0, -1); }
  if (t.startsWith('-')) { neg = !neg; t = t.slice(1); }
  t = t.replace(/[,\sAED]/gi, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return neg ? -v : v;
}

// ---------- tabular (CSV / Excel) ----------
function mapHeader(row) {
  const idx = {};
  row.forEach((h, i) => {
    const t = String(h || '').toLowerCase().trim();
    if (!t) return;
    if (/^(date|txn date|transaction date|posting date|value date)/.test(t) && idx.date == null) idx.date = i;
    else if (/(desc|narration|details|particular|remark|reference)/.test(t) && idx.desc == null) idx.desc = i;
    else if (/(debit|withdraw|dr\b)/.test(t)) idx.debit = i;
    else if (/(credit|deposit|cr\b)/.test(t)) idx.credit = i;
    else if (/^(amount|txn amount)/.test(t)) idx.amount = i;
    else if (/(balance)/.test(t)) idx.balance = i;
    else if (/^(type|dr\/cr|cr\/dr)/.test(t)) idx.drcr = i;
  });
  return idx;
}

function fromRows(rows) {
  let h = -1, idx = {};
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const m = mapHeader(rows[i]);
    if (m.date != null && (m.debit != null || m.credit != null || m.amount != null)) { h = i; idx = m; break; }
  }
  if (h < 0) throw new Error('Could not find a header row with Date and Debit/Credit (or Amount) columns.');
  const lines = []; let opening = null, closing = null;
  for (let i = 0; i < h; i++) {
    const txt = rows[i].join(' ').toLowerCase();
    const nums = rows[i].map(parseNum).filter(v => v != null);
    if (/opening balance|brought forward/.test(txt) && nums.length) opening = nums[nums.length - 1];
  }
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i];
    const txt = r.join(' ').toLowerCase();
    if (/closing balance|carried forward/.test(txt)) { const n = r.map(parseNum).filter(v => v != null); if (n.length) closing = n[n.length - 1]; continue; }
    if (/opening balance|brought forward/.test(txt)) { const n = r.map(parseNum).filter(v => v != null); if (n.length) opening = n[n.length - 1]; continue; }
    const date = parseDate(r[idx.date]);
    if (!date) continue;
    let debit = 0, credit = 0;
    if (idx.debit != null || idx.credit != null) {
      debit = Math.abs(parseNum(r[idx.debit]) || 0); credit = Math.abs(parseNum(r[idx.credit]) || 0);
    } else {
      const a = parseNum(r[idx.amount]) || 0;
      const t = String(r[idx.drcr] || '').toLowerCase();
      if (/^d|debit|dr/.test(t) && t) debit = Math.abs(a); else if (/^c|credit|cr/.test(t) && t) credit = Math.abs(a);
      else if (a < 0) debit = -a; else credit = a;
    }
    lines.push({ date, description: String(r[idx.desc] || '').replace(/\s+/g, ' ').trim(), debit, credit, balance: parseNum(r[idx.balance]) });
  }
  return { lines, opening, closing };
}

async function parseCsv(buf) {
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const delim = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = csvParse(text, { delimiter: delim, relax_column_count: true, skip_empty_lines: true });
  return fromRows(rows);
}

async function parseXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const v = [];
    for (let c = 1; c <= row.cellCount; c++) {
      let x = row.getCell(c).value;
      if (x && typeof x === 'object' && !(x instanceof Date)) x = x.result != null ? x.result : (x.text || '');
      v.push(x instanceof Date ? x.toISOString().slice(0, 10) : x);
    }
    rows.push(v);
  });
  return fromRows(rows);
}

// ---------- PDF (generic text-layout parser; add a bank-specific template once a real statement is available) ----------

// Table layout with Date / Description / Withdrawal / Deposit / Balance columns on every page (e.g. RAKBANK).
// Each transaction is anchored on its date; description lines sit above and below the date line and belong to the nearest date.
// Statements may list newest first: the order is decided from the running balances, never assumed.
function amountOf(str) { const m = /^(-)?([\d,]+\.\d{2})(?:\s*(Cr|Dr)\.?)?$/i.exec(String(str).trim()); if (!m) return null; const v = parseFloat(m[2].replace(/,/g, '')); return (m[3] && /dr/i.test(m[3]) ? -v : v) * (m[1] ? -1 : 1); }
async function parseTable(doc) {
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push(tc.items.filter(i => i.str && i.str.trim()).map(i => ({ x: i.transform[4], y: i.transform[5], w: i.width, s: i.str.trim() })));
  }
  const find = (items, re) => items.find(i => re.test(i.s));
  const hdr = pages.map(it => ({ wd: find(it, /^Withdrawals?$/i), dp: find(it, /^Deposits?$/i), bl: find(it, /^Balance$/i), dt: find(it, /^Date$/i) }));
  if (!hdr.some(h => h.wd && h.dp && h.bl && h.dt)) return null;
  const text = pages[0].map(i => i.s).join(' ');
  const grab = (re) => { const m = re.exec(text); return m ? amountOf(m[1]) : null; };
  const opening = grab(/Opening Balance\s+AED\s+([\d,]+\.\d{2}\s*(?:Cr|Dr)\.?)/i), closing = grab(/Closing Balance\s+AED\s+([\d,]+\.\d{2}\s*(?:Cr|Dr)\.?)/i);
  const sumDep = grab(/Total Deposits\s+AED\s+([\d,]+\.\d{2})/i), sumWd = grab(/Total Withdrawals\s+AED\s+([\d,]+\.\d{2})/i);
  const rows = [];
  pages.forEach((items, pi) => {
    const h = hdr[pi]; if (!(h.wd && h.dp && h.bl && h.dt)) return;
    const top = h.dt.y - 22; // everything below the Arabic sub-header
    const body = items.filter(i => i.y < top && !/^(The National Bank|RAKBANK|Central Bank|\(the|“RAKBANK|صفحة|بنك|تجاري|المركزي)/.test(i.s));
    const dates = body.filter(i => Math.abs(i.x - h.dt.x) < 20 && /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(i.s)).sort((a, b) => b.y - a.y);
    const wdX = h.wd.x + h.wd.w / 2, dpX = h.dp.x + h.dp.w / 2, descX = (find(items, /^Description$/i) || { x: h.dt.x + 60 }).x - 8, idX = (find(items, /^Cheque\/Transaction ID$/i) || { x: 235 }).x + 5;
    const desc = dates.map(() => []);
    dates.forEach((d, k) => {
      const amt = body.filter(i => Math.abs(i.y - d.y) < 3 && i.x > idX + 60 && amountOf(i.s) != null);
      const balI = amt.filter(i => i.x > h.bl.x - 30).sort((a, b) => b.x - a.x)[0];
      const a = amt.filter(i => i !== balI)[0];
      d.bal = balI ? amountOf(balI.s) : null;
      d.amt = a ? Math.abs(amountOf(a.s)) : null;
      d.col = a ? (Math.abs(a.x + a.w / 2 - wdX) <= Math.abs(a.x + a.w / 2 - dpX) ? 'wd' : 'dp') : null;
    });
    const near = (i) => { let best = 0, bd = 1e9; dates.forEach((d, k) => { const dd = Math.abs(d.y - i.y); if (dd < bd) { bd = dd; best = k; } }); return best; };
    if (dates.length) body.filter(i => i.x >= (dates[0] ? dates[0].x : h.dt.x) + 45 && i.x < idX + 15 && amountOf(i.s) == null).forEach(i => desc[near(i)].push(i));
    dates.forEach((d, k) => {
      const ds = desc[k].sort((a, b) => b.y - a.y || a.x - b.x).map(i => i.s).join(' ').replace(/\s+/g, ' ').trim();
      const [dd, mon, yy] = d.s.split('-'); const mm = String(['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(mon.toLowerCase()) + 1).padStart(2, '0');
      rows.push({ date: `${yy}-${mm}-${dd}`, description: ds, amt: d.amt, col: d.col, balance: d.bal });
    });
  });
  if (!rows.length) return null;
  // decide the order from the balance chain: opening -> first line must follow
  const chain = (list) => { let b = opening, bad = 0; list.forEach(r => { if (r.amt == null || r.balance == null) { bad++; return; } const dr = Math.abs(b - r.amt - r.balance) < 0.011, cr = Math.abs(b + r.amt - r.balance) < 0.011; if (!dr && !cr) bad++; b = r.balance; }); return bad; };
  const rev = rows.slice().reverse();
  const fwdBad = chain(rows), revBad = chain(rev);
  const ordered = revBad < fwdBad ? rev : rows;
  let prev = opening; const lines = [];
  ordered.forEach(r => {
    let debit = 0, credit = 0;
    if (prev != null && r.balance != null && r.amt != null) {
      if (Math.abs(prev + r.amt - r.balance) < 0.011) credit = r.amt; else if (Math.abs(prev - r.amt - r.balance) < 0.011) debit = r.amt;
      else if (r.col === 'wd') debit = r.amt || 0; else credit = r.amt || 0;
    } else if (r.col === 'wd') debit = r.amt || 0; else credit = r.amt || 0;
    lines.push({ date: r.date, description: r.description, debit, credit, balance: r.balance });
    prev = r.balance;
  });
  return { lines, opening, closing, printed: { deposits: sumDep, withdrawals: sumWd } };
}
async function parsePdf(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: true, verbosity: 0 }).promise;
  const tbl = await parseTable(doc).catch(() => null);
  if (tbl && tbl.lines.length) return tbl;
  const rows = []; // {page, y, items:[{x,str,w}]}
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const byY = [];
    tc.items.forEach(it => {
      if (!it.str || !it.str.trim()) return;
      const y = it.transform[5], x = it.transform[4];
      let row = byY.find(r => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { page: p, y, items: [] }; byY.push(row); }
      row.items.push({ x, str: it.str.trim(), w: it.width });
    });
    byY.sort((a, b) => b.y - a.y).forEach(r => { r.items.sort((a, b) => a.x - b.x); rows.push(r); });
  }
  // column positions from header words
  let debitX = null, creditX = null, balX = null;
  rows.forEach(r => r.items.forEach(it => {
    const t = it.str.toLowerCase();
    if (debitX == null && /^(debit|withdrawals?|dr)$/.test(t)) debitX = it.x + (it.w || 0) / 2;
    if (creditX == null && /^(credit|deposits?|cr)$/.test(t)) creditX = it.x + (it.w || 0) / 2;
    if (balX == null && /^balance$/.test(t)) balX = it.x + (it.w || 0) / 2;
  }));
  const isNum = (s) => /^\(?-?[\d,]+\.\d{2}\)?(\s?(CR|DR))?-?$/i.test(s);
  const lines = []; let opening = null, closing = null; let last = null;
  rows.forEach(r => {
    const text = r.items.map(i => i.str).join(' ');
    const lower = text.toLowerCase();
    const nums = r.items.filter(i => isNum(i.str));
    if (/opening balance|balance brought forward/.test(lower) && nums.length) { opening = parseNum(nums[nums.length - 1].str); return; }
    if (/closing balance|balance carried forward/.test(lower) && nums.length) { closing = parseNum(nums[nums.length - 1].str); return; }
    const first = r.items[0];
    const date = parseDate(first && first.str) || (r.items[1] && /^\d/.test(first.str) ? null : null);
    let dateItem = date ? first : null;
    if (!dateItem) { // date may be split across items (e.g. "05" "Nov" "2026")
      const joined = r.items.slice(0, 3).map(i => i.str).join(' ');
      const d3 = parseDate(joined);
      if (d3) { return pushRow(r, d3, 3); }
      // continuation line of the previous description
      if (last && !nums.length) last.description += ' ' + text;
      return;
    }
    pushRow(r, date, 1);
    function pushRow(row, d, skip) {
      const its = row.items.slice(skip);
      const nn = its.filter(i => isNum(i.str));
      if (!nn.length) { return; }
      const balItem = nn[nn.length - 1];
      const bal = parseNum(balItem.str);
      const amtItem = nn.length >= 2 ? nn[nn.length - 2] : null;
      const desc = its.filter(i => !nn.includes(i)).map(i => i.str).join(' ').replace(/\s+/g, ' ');
      let debit = 0, credit = 0;
      if (amtItem) {
        const a = Math.abs(parseNum(amtItem.str));
        const cx = amtItem.x + (amtItem.w || 0) / 2;
        if (debitX != null && creditX != null) { if (Math.abs(cx - debitX) <= Math.abs(cx - creditX)) debit = a; else credit = a; }
        else { debit = a; credit = 0; }
      }
      last = { date: d, description: desc, debit, credit, balance: bal, _hasCols: debitX != null && creditX != null };
      lines.push(last);
    }
  });
  // when no debit/credit columns exist, decide direction from the running balance
  if (debitX == null || creditX == null) {
    let prev = opening;
    lines.forEach(l => {
      const a = l.debit || l.credit;
      if (prev != null && l.balance != null) {
        if (Math.abs(prev + a - l.balance) < 0.011) { l.credit = a; l.debit = 0; }
        else if (Math.abs(prev - a - l.balance) < 0.011) { l.debit = a; l.credit = 0; }
      }
      prev = l.balance;
    });
  }
  lines.forEach(l => delete l._hasCols);
  if (!lines.length) throw new Error('No transaction lines found in the PDF. It may be a scanned image (needs OCR) or an unusual layout; send a sample so a bank template can be added.');
  return { lines, opening, closing };
}

async function parseStatement(buf, filename) {
  const n = (filename || '').toLowerCase();
  let r;
  if (n.endsWith('.pdf')) r = await parsePdf(buf);
  else if (n.endsWith('.xlsx')) r = await parseXlsx(buf);
  else r = await parseCsv(buf);
  return checkIntegrity(r);
}

// opening + credits - debits must equal closing, and every running balance must follow from the line before it.
function checkIntegrity({ lines, opening, closing }) {
  const notes = []; let ok = true;
  let derived = false;
  if (opening == null && lines.length && lines[0].balance != null) {
    opening = lines[0].balance - lines[0].credit + lines[0].debit; derived = true;
    notes.push('Opening balance was not printed; derived from the first line, so the first line is not independently checked.');
  }
  if (closing == null && lines.length && lines[lines.length - 1].balance != null) {
    closing = lines[lines.length - 1].balance;
    notes.push('Closing balance was not printed; taken from the last running balance.');
  }
  let bal = opening; let bad = 0;
  lines.forEach((l, i) => {
    l.line_no = i + 1;
    if (l.balance != null && bal != null) {
      const exp = bal + l.credit - l.debit;
      if (Math.abs(exp - l.balance) > 0.011) { bad++; if (bad <= 5) notes.push(`Line ${i + 1} (${l.date}): running balance ${l.balance.toFixed(2)} does not follow from the previous line (expected ${exp.toFixed(2)}).`); l.broken = true; }
    }
    if (l.balance != null) bal = l.balance; else if (bal != null) bal = bal + l.credit - l.debit;
  });
  const cr = lines.reduce((a, l) => a + l.credit, 0), dr = lines.reduce((a, l) => a + l.debit, 0);
  if (opening != null && closing != null) {
    const diff = opening + cr - dr - closing;
    if (Math.abs(diff) > 0.011) { ok = false; notes.push(`Opening ${opening.toFixed(2)} + credits ${cr.toFixed(2)} - debits ${dr.toFixed(2)} = ${(opening + cr - dr).toFixed(2)}, but the closing balance is ${closing.toFixed(2)} (difference ${diff.toFixed(2)}). Some lines are missing or misread.`); }
  } else { ok = false; notes.push('Opening or closing balance could not be determined, so the totals cannot be proven.'); }
  if (bad) ok = false;
  if (ok) notes.unshift(`Checked: opening ${opening.toFixed(2)} + credits ${cr.toFixed(2)} - debits ${dr.toFixed(2)} = closing ${closing.toFixed(2)}.`);
  return { lines, opening, closing, ok, notes, credits: cr, debits: dr, derivedOpening: derived };
}

// ---------- matching ----------
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const dayDiff = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);

// Lines that need no entry in the books: bounced items (the debit and its return cancel out), bank charges,
// loan instalments (kept out of bus profit) and transfers from the company's own other account.
async function autoExplain(stmtId) {
  const d = db();
  const all = await d.all(`SELECT * FROM bank_lines WHERE statement_id = ? AND status <> 'explained' ORDER BY line_no`, [stmtId]);
  const set = async (l, rule, note) => { await d.run(`UPDATE bank_lines SET status = 'explained', rule = ?, note = ? WHERE id = ?`, [rule, note, l.id]); l._x = true; };
  const key = (l) => { const m = /(\d{12,}[A-Z]{0,2}\d*)|(?:CHQ\.DRAWN|\(INF\))\s*(\d{5,})/i.exec(l.description); return m ? (m[1] || m[2]) : null; };
  const dd = all.filter(l => /^DIRECT DEBIT(?! RETURN)/i.test(l.description) && l.debit > 0), ddr = all.filter(l => /^DIRECT DEBIT RETURN/i.test(l.description) && l.credit > 0);
  for (const r of ddr) { const k = key(r); const m = dd.find(x => !x._x && key(x) === k && Math.abs(x.debit - r.credit) < 0.011); if (m) { await set(m, 'auto: bounced', 'Direct debit bounced (insufficient funds). No money moved.'); await set(r, 'auto: bounced', 'Direct debit bounced (insufficient funds). No money moved.'); } }
  const cq = all.filter(l => /CLG CHQ\.DRAWN/i.test(l.description) && l.debit > 0), cqr = all.filter(l => /RETURNED CHEQUE/i.test(l.description) && l.credit > 0);
  for (const r of cqr) { const k = key(r); const m = cq.find(x => !x._x && (!k || !key(x) || key(x) === k) && Math.abs(x.debit - r.credit) < 0.011); if (m) { await set(m, 'auto: bounced', 'Cheque returned (insufficient funds). No money moved.'); await set(r, 'auto: bounced', 'Cheque returned (insufficient funds). No money moved.'); } }
  for (const l of all) {
    if (l._x) continue;
    if (/CHARGE COLLECTION|SWITCH FEE|LATE PAYMENT FEE|COMMODITY DELIVERY/i.test(l.description)) await set(l, 'auto: bank charge', 'Bank charge');
    else if (/LOAN RECOVERY/i.test(l.description) && l.debit > 0) await set(l, 'auto: loan instalment', 'Loan instalment. Kept separate from bus profit.');
    else if (/TRF FM \d+/i.test(l.description) && l.credit > 0) await set(l, 'auto: own account', 'Transfer from the company\'s other account. Check that account\'s statement for the source.');
  }
}

async function matchStatement(stmtId) {
  const d = db();
  await d.run('DELETE FROM recon_links WHERE bank_line_id IN (SELECT id FROM bank_lines WHERE statement_id = ?)', [stmtId]);
  await d.run(`UPDATE bank_lines SET status = 'bank_only', rule = NULL WHERE statement_id = ? AND status <> 'explained'`, [stmtId]);
  await autoExplain(stmtId);
  const lines = await d.all(`SELECT * FROM bank_lines WHERE statement_id = ? AND status <> 'explained' ORDER BY line_date, line_no`, [stmtId]);
  if (!lines.length) return;
  const minD = lines[0].line_date, maxD = lines[lines.length - 1].line_date;
  const from = new Date(Date.parse(minD) - 45 * 864e5).toISOString().slice(0, 10);
  const to = new Date(Date.parse(maxD) + 10 * 864e5).toISOString().slice(0, 10);
  const txns = await d.all(
    `SELECT txns.*, (SELECT name FROM suppliers s WHERE s.code = txns.supplier_code) supplier_name FROM txns WHERE status = 'verified' AND txn_date >= ? AND txn_date <= ?
       AND id NOT IN (SELECT txn_id FROM recon_links)`, [from, to]);
  const linked = new Set();
  const byRef = {}; // normalised ref -> txns
  txns.forEach(t => { const k = norm(t.receipt_ref); if (k.length >= 5) (byRef[k] = byRef[k] || []).push(t); });
  const byKey = {}; // type|amount -> txns
  txns.forEach(t => { const k = t.type + '|' + Number(t.amount).toFixed(2); (byKey[k] = byKey[k] || []).push(t); });
  const sups = (await d.all('SELECT code, name FROM suppliers')).map(s => ({ ...s, n: norm(s.name) })).filter(s => s.n.length >= 6);
  const supOf = (l) => { const nd = norm(l.description); return sups.find(s => nd.includes(s.n)) || null; };
  const upd = [];
  const link = async (line, t, rule, status, note) => {
    linked.add(t.id);
    await d.run('INSERT INTO recon_links (bank_line_id, txn_id, rule) VALUES (?, ?, ?)', [line.id, t.id, rule]);
    upd.push({ id: line.id, status, rule, note: note || null });
    line._done = true;
  };
  const dirOf = (l) => (l.credit > 0 ? 'in' : 'out');
  const amtOf = (l) => (l.credit > 0 ? l.credit : l.debit);

  // 1. reference found in the bank description (one entry, or several entries sharing one invoice reference)
  for (const l of lines) {
    const nd = norm(l.description);
    let group = null, dupe = false;
    for (const k of Object.keys(byRef)) {
      if (!nd.includes(k)) continue;
      const list = byRef[k].filter(t => t.type === dirOf(l) && !linked.has(t.id));
      if (list.length) { group = list; break; }
      if (byRef[k].some(t => linked.has(t.id))) dupe = true;
    }
    if (group) {
      const sum = group.reduce((a, t) => a + t.amount, 0);
      const exactOne = group.length > 1 && Math.abs(sum - amtOf(l)) >= 0.011 ? group.find(t => Math.abs(t.amount - amtOf(l)) < 0.011) : null;
      if (exactOne) await link(l, exactOne, 'reference', 'matched');
      else if (Math.abs(sum - amtOf(l)) < 0.011) { for (const t of group) await link(l, t, group.length > 1 ? `reference (${group.length} entries)` : 'reference', 'matched'); }
      else { for (const t of group) await link(l, t, 'reference, amount differs', 'check', `Recorded AED ${sum.toFixed(2)}${group.length > 1 ? ' across ' + group.length + ' entries' : ''}, bank AED ${amtOf(l).toFixed(2)}`); }
    } else if (dupe) { upd.push({ id: l.id, status: 'bank_only', rule: null, note: 'Reference already matched to another bank line: possible duplicate payment' }); l._done = true; }
  }
  // 2. same amount, direction and date within 3 days
  for (const l of lines) {
    if (l._done) continue;
    const cands = (byKey[dirOf(l) + '|' + amtOf(l).toFixed(2)] || []).filter(t => !linked.has(t.id) && t.method !== 'Cash' && dayDiff(t.txn_date, l.line_date) <= 3);
    if (!cands.length) continue;
    const nd = norm(l.description);
    const sp = supOf(l);
    const keyed = cands.filter(t => (sp && t.supplier_code === sp.code) || [t.bus_code, t.student_code, t.staff_code, t.supplier_code].some(c => c && nd.includes(norm(c))));
    const pool = keyed.length ? keyed : cands;
    pool.sort((a, b) => dayDiff(a.txn_date, l.line_date) - dayDiff(b.txn_date, l.line_date));
    await link(l, pool[0], pool.length > 1 && !keyed.length ? 'amount + date (ambiguous)' : 'amount + date', 'matched');
  }
  // 2b. monthly settlements: fuel card and Salik statements paid as one lump for a month of entries
  const GROUPS = [{ re: /ADNOC|ENOC|EPPCO|FUEL ?CARD/i, category: 'Fuel', method: 'Fuel card' }, { re: /SALIK/i, category: 'Salik and parking', method: 'Salik account' }];
  for (const l of lines) {
    if (l._done || !(l.debit > 0)) continue;
    for (const g of GROUPS) {
      if (!g.re.test(l.description)) continue;
      const pool = txns.filter(t => t.type === 'out' && t.category === g.category && t.method === g.method && !linked.has(t.id));
      const byM = {}; pool.forEach(t => { (byM[t.month] = byM[t.month] || []).push(t); });
      let best = null;
      for (const [m, list] of Object.entries(byM)) { const sum = list.reduce((a, t) => a + t.amount, 0); const diff = l.debit - sum; if (!best || Math.abs(diff) < Math.abs(best.diff)) best = { m, list, sum, diff }; }
      if (best && Math.abs(best.diff) <= best.sum * 0.08) {
        const exact = Math.abs(best.diff) < 1;
        for (const t of best.list) await link(l, t, `monthly settlement (${best.m})`, exact ? 'matched' : 'check', exact ? null : `Bank paid AED ${l.debit.toFixed(2)} but ${best.list.length} recorded ${g.category.toLowerCase()} entries for ${best.m} total AED ${best.sum.toFixed(2)} (difference AED ${best.diff.toFixed(2)})`);
        break;
      }
    }
  }
  // 2c. cash withdrawal that funds cash payments (e.g. cash salaries)
  for (const l of lines) {
    if (l._done || !(l.debit > 0) || !/(withdraw|atm|cash wdl|cash chq)/i.test(l.description)) continue;
    const cashOut = txns.filter(t => t.type === 'out' && t.method === 'Cash' && !linked.has(t.id) && t.txn_date >= l.line_date && dayDiff(t.txn_date, l.line_date) <= 7);
    const sum = cashOut.reduce((a, t) => a + t.amount, 0);
    if (cashOut.length && Math.abs(sum - l.debit) < 0.5) for (const t of cashOut) await link(l, t, 'cash withdrawal funds cash payments', 'matched');
  }
  // 3. cash deposits = sum of cash receipts over the previous few days
  const cashIn = txns.filter(t => t.type === 'in' && t.method === 'Cash' && !linked.has(t.id)).sort((a, b) => a.txn_date.localeCompare(b.txn_date) || a.id - b.id);
  for (const l of lines) {
    if (l._done || !(l.credit > 0) || !/(cash|cdm|deposit)/i.test(l.description)) continue;
    const win = cashIn.filter(t => !linked.has(t.id) && t.txn_date <= l.line_date && dayDiff(t.txn_date, l.line_date) <= 5);
    let found = null;
    for (let i = 0; i < win.length && !found; i++) { let s = 0; for (let j = i; j < win.length; j++) { s += win[j].amount; if (Math.abs(s - l.credit) < 0.011) { found = win.slice(i, j + 1); break; } if (s > l.credit + 0.011) break; } }
    if (found) { for (const t of found) await link(l, t, 'cash deposit = sum of receipts', 'matched'); }
  }
  for (const l of lines) { // payment to a known supplier with no entry yet: say who, and what the contract expects
    if (l._done || !(l.debit > 0)) continue;
    const sp = supOf(l); if (!sp) continue;
    const exp = await d.get(`SELECT COALESCE(SUM(monthly_rent),0) s FROM buses WHERE supplier_code = ? AND status = 'active'`, [sp.code]);
    upd.push({ id: l.id, status: 'bank_only', rule: null, note: `Payment to supplier ${sp.name}. Contract rent is AED ${Math.round(exp.s).toLocaleString('en')} a month. Enter it as "Supplier rent" with the bank reference.` });
  }
  const supNames = await d.all('SELECT code, name FROM suppliers');
  for (const l of lines) {
    if (l._done || !(l.debit > 0)) continue;
    const s = supNames.find(x => norm(x.name).length >= 4 && norm(l.description).includes(norm(x.name)));
    if (s) upd.push({ id: l.id, status: 'bank_only', rule: null, note: `Payment to supplier ${s.name}. Record it as "Supplier rent" for ${s.name}.` });
  }
  for (const u of upd) await d.run('UPDATE bank_lines SET status = ?, rule = ?, note = COALESCE(?, note) WHERE id = ?', [u.status, u.rule, u.note, u.id]);
  for (const l of lines) if (!l._done) await d.run(`UPDATE bank_lines SET status = 'bank_only' WHERE id = ?`, [l.id]);
}

async function statementDetail(id) {
  const d = db();
  const st = await d.get('SELECT * FROM bank_statements WHERE id = ?', [id]);
  if (!st) return null;
  const lines = await d.all(
    `SELECT l.*, (SELECT GROUP_CONCAT(txn_id) FROM recon_links r WHERE r.bank_line_id = l.id) txn_ids FROM bank_lines l WHERE statement_id = ? ORDER BY line_no`, [id]);
  const book = await d.all(
    `SELECT * FROM txns WHERE status = 'verified' AND txn_date >= ? AND txn_date <= ? AND method <> 'Cash'
       AND id NOT IN (SELECT txn_id FROM recon_links) ORDER BY txn_date, id`, [st.period_start, st.period_end]);
  const awaiting = book.filter(t => t.method === 'Fuel card' || t.method === 'Salik account');
  const bookOnly = book.filter(t => !(t.method === 'Fuel card' || t.method === 'Salik account'));
  const cash = await d.all(
    `SELECT * FROM txns WHERE status = 'verified' AND type = 'in' AND method = 'Cash' AND txn_date >= ? AND txn_date <= ?
       AND id NOT IN (SELECT txn_id FROM recon_links) ORDER BY txn_date`, [st.period_start, st.period_end]);
  const sum = (a, k) => a.reduce((x, r) => x + (r[k] || 0), 0);
  const by = (s) => lines.filter(l => l.status === s);
  const summary = {
    lines: lines.length, matched: by('matched').length, check: by('check').length,
    bank_only: by('bank_only').length, explained: by('explained').length,
    bank_only_in: sum(by('bank_only'), 'credit'), bank_only_out: sum(by('bank_only'), 'debit'),
    book_only: bookOnly.length, book_only_in: sum(bookOnly.filter(t => t.type === 'in'), 'amount'), book_only_out: sum(bookOnly.filter(t => t.type === 'out'), 'amount'),
    awaiting_settlement: awaiting.length, awaiting_settlement_amt: sum(awaiting, 'amount'),
    cash_undeposited: cash.length, cash_undeposited_amt: sum(cash, 'amount'),
    bounced: lines.filter(l => l.rule === 'auto: bounced' && l.credit > 0).length, bounced_amt: sum(lines.filter(l => l.rule === 'auto: bounced' && l.credit > 0), 'credit'),
  };
  return { statement: st, lines, book_only: bookOnly, cash_undeposited: cash, summary };
}

module.exports = { parseStatement, matchStatement, statementDetail, parseDate, parseNum };
