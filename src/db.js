require('dotenv').config();
const { Pool, types } = require('pg');

// Return DATE columns as plain text (e.g. "2026-12-21") so dates never shift by a day
types.setTypeParser(1082, (value) => value);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }, // required for Supabase
});

pool.on('error', (err) => console.error('Database error:', err.message));

module.exports = pool;
