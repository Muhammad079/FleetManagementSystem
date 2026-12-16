// Create or reset a real user (no demo data needed).
// Usage: node tools/create_user.js <username> "<Full name>" <owner|ops|accountant> <password>
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { db, migrate } = require('../server/db');
(async () => {
  const [u, name, role, pw] = process.argv.slice(2);
  if (!u || !name || !pw || !['owner', 'ops', 'accountant'].includes(role)) { console.log('Usage: node tools/create_user.js <username> "<Full name>" <owner|ops|accountant> <password>'); process.exit(1); }
  if (pw.length < 10) { console.log('Use a password of at least 10 characters.'); process.exit(1); }
  await migrate(); const d = db(); const hash = bcrypt.hashSync(pw, 10);
  const ex = await d.get('SELECT id FROM users WHERE username = ?', [u]);
  if (ex) { await d.run('UPDATE users SET name = ?, role = ?, pass_hash = ?, active = 1 WHERE username = ?', [name, role, hash, u]); console.log('Updated', u); }
  else { await d.run('INSERT INTO users (username, name, role, pass_hash) VALUES (?,?,?,?)', [u, name, role, hash]); console.log('Created', u, '(' + role + ')'); }
  process.exit(0);
})();
