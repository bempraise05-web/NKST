require('dotenv').config();
const readline = require('node:readline/promises');
const bcrypt = require('bcryptjs');
const pool = require('../src/db');

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const username = (await rl.question('Username: ')).trim().toLowerCase();
  const fullName = (await rl.question('Full name: ')).trim();
  const password = await rl.question('Password (min 8 characters): ');
  rl.close();

  if (!username || password.length < 8) {
    console.error('Username is required and password must be at least 8 characters.');
    await pool.end();
    process.exit(1);
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const r = await pool.query(
      'INSERT INTO admins (username, password_hash, full_name) VALUES ($1, $2, $3) RETURNING id',
      [username, hash, fullName || null]
    );
    console.log(`Admin "${username}" created (id ${r.rows[0].id}).`);
  } catch (err) {
    console.error(err.code === '23505' ? 'That username already exists.' : err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
