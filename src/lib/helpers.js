const pool = require('../db');

// An error with an HTTP status, shown to the admin as-is
function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.extra = extra;
  return err;
}

// Run several queries as one unit: all succeed or none do
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Record a change in the edit history
async function logChange(db, { table, recordId, action, oldData = null, newData = null, adminId }) {
  await db.query(
    `INSERT INTO change_log (table_name, record_id, action, old_data, new_data, admin_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      table,
      recordId,
      action,
      oldData ? JSON.stringify(oldData) : null,
      newData ? JSON.stringify(newData) : null,
      adminId,
    ]
  );
}

// "5" -> 5   (rejects anything that is not a whole number above 0)
function parseId(value, label = 'record') {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id < 1) throw httpError(400, `Invalid ${label}.`);
  return id;
}

// "₦2,500,000.50" -> 2500000.5
function parseAmount(value, { field = 'Amount', required = true, allowZero = false } = {}) {
  const raw = String(value ?? '').replace(/[,\s₦]/g, '').trim();
  if (!raw) {
    if (required) throw httpError(400, `${field} is required.`);
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) {
    throw httpError(400, `${field} must be ${allowZero ? 'zero or more' : 'more than zero'}.`);
  }
  if (n > 999999999999) throw httpError(400, `${field} is too large.`);
  return Math.round(n * 100) / 100;
}

// "2026-12-21" (from a date box)
function parseDate(value, { field = 'Date', required = false } = {}) {
  const s = String(value || '').trim();
  if (!s) {
    if (required) throw httpError(400, `${field} is required.`);
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw httpError(400, `Invalid ${field.toLowerCase()}.`);
  }
  return s;
}

// Optional free text
function parseText(value, { field = 'Text', max = 1000 } = {}) {
  const s = String(value || '').trim();
  if (s.length > max) throw httpError(400, `${field} is too long (max ${max} characters).`);
  return s || null;
}

module.exports = {
  httpError,
  withTransaction,
  logChange,
  parseId,
  parseAmount,
  parseDate,
  parseText,
};
