// Database adapter: SQLite (demo / local) or MySQL (Hostinger). Same SQL for both.
// Set DB_CLIENT=mysql plus DB_HOST, DB_USER, DB_PASSWORD, DB_NAME in .env for production.
const path = require('path');

let impl;

function sqliteAdapter() {
  const Database = require('better-sqlite3');
  const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'busops.db');
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  return {
    dialect: 'sqlite',
    async all(sql, p = []) { return d.prepare(sql).all(...p); },
    async get(sql, p = []) { return d.prepare(sql).get(...p); },
    async run(sql, p = []) { const r = d.prepare(sql).run(...p); return { id: Number(r.lastInsertRowid), changes: r.changes }; },
    async exec(sql) { d.exec(sql); },
    async begin() { d.exec('BEGIN'); },
    async commit() { d.exec('COMMIT'); },
  };
}

function mysqlAdapter() {
  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 8,
    decimalNumbers: true,
    dateStrings: true,
    multipleStatements: true,
  });
  return {
    dialect: 'mysql',
    async all(sql, p = []) { const [rows] = await pool.query(sql, p); return rows; },
    async get(sql, p = []) { const [rows] = await pool.query(sql, p); return rows[0]; },
    async run(sql, p = []) { const [r] = await pool.query(sql, p); return { id: r.insertId, changes: r.affectedRows }; },
    async exec(sql) { await pool.query(sql); },
    async begin() {}, async commit() {},
  };
}

function db() {
  if (!impl) impl = (process.env.DB_CLIENT === 'mysql') ? mysqlAdapter() : sqliteAdapter();
  return impl;
}

// Portable DDL. Dates are stored as 'YYYY-MM-DD' text so both engines behave the same.
function ddl(dialect) {
  const my = dialect === 'mysql';
  const PK = my ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const S = (n = 100) => (my ? `VARCHAR(${n})` : 'TEXT');
  const NUM = my ? 'DECIMAL(14,2)' : 'REAL';
  const T = 'TEXT';
  const eng = my ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  const stmts = [
    `CREATE TABLE IF NOT EXISTS users (id ${PK}, username ${S(60)} NOT NULL UNIQUE, name ${S(100)}, role ${S(20)} NOT NULL, pass_hash ${S(100)} NOT NULL, active INT DEFAULT 1)${eng}`,
    `CREATE TABLE IF NOT EXISTS suppliers (id ${PK}, code ${S(20)} NOT NULL UNIQUE, name ${S(120)}, contact ${S(120)})${eng}`,
    `CREATE TABLE IF NOT EXISTS buses (id ${PK}, code ${S(20)} NOT NULL UNIQUE, reg_no ${S(30)}, make ${S(60)}, seats INT, bus_type ${S(20)} NOT NULL, supplier_code ${S(20)}, monthly_rent ${NUM} DEFAULT 0, school ${S(80)}, route ${S(40)}, status ${S(20)} DEFAULT 'active', insurance_year ${NUM} DEFAULT 0, registration_year ${NUM} DEFAULT 0, insurance_expiry ${S(10)}, registration_expiry ${S(10)})${eng}`,
    `CREATE TABLE IF NOT EXISTS students (id ${PK}, code ${S(20)} NOT NULL UNIQUE, bus_code ${S(20)}, school ${S(80)}, monthly_fee ${NUM} DEFAULT 0, discount ${NUM} DEFAULT 0, start_date ${S(10)}, end_date ${S(10)})${eng}`,
    `CREATE TABLE IF NOT EXISTS staff (id ${PK}, code ${S(20)} NOT NULL UNIQUE, name ${S(100)}, role ${S(30)}, bus_code ${S(20)}, pay_mode ${S(10)} DEFAULT 'WPS', monthly_pay ${NUM} DEFAULT 0, status ${S(10)} DEFAULT 'Active')${eng}`,
    `CREATE TABLE IF NOT EXISTS daily_log (id ${PK}, log_date ${S(10)} NOT NULL, bus_code ${S(20)} NOT NULL, status ${S(20)} DEFAULT 'ran', driver_code ${S(20)}, assistant_code ${S(20)}, driver_present INT DEFAULT 1, assistant_present INT DEFAULT 1, replacement_name ${S(100)}, odo_start INT, odo_end INT, trips INT, students_am INT, students_pm INT, notes ${T}, entered_by ${S(60)}, verified_by ${S(60)}, created_at ${S(25)}, UNIQUE (log_date, bus_code))${eng}`,
    `CREATE TABLE IF NOT EXISTS txns (id ${PK}, txn_date ${S(10)} NOT NULL, month ${S(7)} NOT NULL, type ${S(5)} NOT NULL, category ${S(40)} NOT NULL, amount ${NUM} NOT NULL, method ${S(20)}, bus_code ${S(20)}, student_code ${S(20)}, staff_code ${S(20)}, supplier_code ${S(20)}, description ${T}, receipt_ref ${S(80)}, litres ${NUM}, odometer INT, entered_by ${S(60)}, approved_by ${S(60)}, status ${S(10)} DEFAULT 'pending', reject_reason ${T}, reverses_id INT, incident_id INT, created_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS incidents (id ${PK}, inc_date ${S(10)} NOT NULL, bus_code ${S(20)}, driver_code ${S(20)}, assistant_code ${S(20)}, kind ${S(20)}, amount ${NUM} DEFAULT 0, description ${T}, ref ${S(60)}, entered_by ${S(60)}, created_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS payroll (id ${PK}, month ${S(7)} NOT NULL, staff_code ${S(20)} NOT NULL, amount ${NUM}, pay_mode ${S(10)}, status ${S(10)} DEFAULT 'due', paid_date ${S(10)}, signed INT DEFAULT 0, witness ${S(80)}, paid_by ${S(60)}, UNIQUE (month, staff_code))${eng}`,
    `CREATE TABLE IF NOT EXISTS bank_statements (id ${PK}, filename ${S(200)}, bank ${S(80)}, account ${S(60)}, period_start ${S(10)}, period_end ${S(10)}, opening ${NUM}, closing ${NUM}, line_count INT, integrity_ok INT, integrity_note ${T}, uploaded_by ${S(60)}, created_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS bank_lines (id ${PK}, statement_id INT NOT NULL, line_no INT, line_date ${S(10)}, description ${T}, debit ${NUM} DEFAULT 0, credit ${NUM} DEFAULT 0, balance ${NUM}, status ${S(15)} DEFAULT 'bank_only', rule ${S(40)}, reason ${S(30)}, note ${T}, explained_by ${S(60)})${eng}`,
    `CREATE TABLE IF NOT EXISTS recon_links (id ${PK}, bank_line_id INT NOT NULL, txn_id INT NOT NULL, rule ${S(40)})${eng}`,
    `CREATE TABLE IF NOT EXISTS months_locked (month ${S(7)} PRIMARY KEY, locked_by ${S(60)}, locked_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS audit_log (id ${PK}, ts ${S(25)}, username ${S(60)}, action ${S(40)}, entity ${S(30)}, entity_id ${S(30)}, detail ${T})${eng}`,
    `CREATE TABLE IF NOT EXISTS changes (id ${PK}, entity ${S(20)} NOT NULL, code ${S(40)}, field ${S(40)} NOT NULL, label ${S(120)}, old_value ${S(100)}, new_value ${S(100)}, requested_by ${S(60)}, status ${S(10)} DEFAULT 'pending', decided_by ${S(60)}, reason ${T}, created_at ${S(25)}, decided_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS attachments (id ${PK}, txn_id INT NOT NULL, filename ${S(120)}, mime ${S(60)}, size INT, data ${my ? 'MEDIUMBLOB' : 'BLOB'}, uploaded_by ${S(60)}, created_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS school_rates (school ${S(80)} PRIMARY KEY, monthly_fee DOUBLE DEFAULT 0, updated_at ${S(25)})${eng}`,
    `CREATE TABLE IF NOT EXISTS settings (k ${S(60)} PRIMARY KEY, v ${S(200)})${eng}`,
  ];
  const idx = [
    'CREATE INDEX idx_txns_month ON txns (month, status)',
    'CREATE INDEX idx_txns_bus ON txns (bus_code, month)',
    'CREATE INDEX idx_log_date ON daily_log (log_date)',
    'CREATE INDEX idx_log_bus ON daily_log (bus_code, log_date)',
    'CREATE INDEX idx_lines_stmt ON bank_lines (statement_id)',
    'CREATE INDEX idx_links_line ON recon_links (bank_line_id)',
    'CREATE INDEX idx_links_txn ON recon_links (txn_id)',
  ];
  return { stmts, idx };
}

async function migrate() {
  const d = db();
  const { stmts, idx } = ddl(d.dialect);
  for (const s of stmts) await d.exec(s);
  for (const s of idx.concat(['CREATE INDEX idx_attach_txn ON attachments (txn_id)', 'CREATE INDEX idx_changes_status ON changes (status)'])) { try { await d.exec(s); } catch (e) { /* index already exists */ } }
  try { await d.exec('ALTER TABLE buses ADD COLUMN created_on VARCHAR(10)'); } catch (e) { /* column already exists */ }
  const defaults = {
    overhead_month: '30000',      // office rent, utilities, admin, software per month (AED); shared staff pay is added automatically
    margin_yellow: '0.10',        // YELLOW if profit margin below this
    occupancy_yellow: '0.70',     // YELLOW if occupancy below this
    fuel_flag_ratio: '1.25',      // flag a bus using this many times the fleet median litres/100km
    approval_limit_maint: '2000', // maintenance above this needs owner approval (informational)
    school_days: '1,2,3,4,5',     // Mon-Fri
  };
  for (const [k, v] of Object.entries(defaults)) {
    const ex = await d.get('SELECT k FROM settings WHERE k = ?', [k]);
    if (!ex) await d.run('INSERT INTO settings (k, v) VALUES (?, ?)', [k, v]);
  }
}

module.exports = { db, migrate };
