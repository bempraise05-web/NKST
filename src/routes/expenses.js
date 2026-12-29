// Expenditure entries (money out)
const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const {
  httpError, withTransaction, logChange, parseId, parseDate, parseText,
} = require('../lib/helpers');
const { getColumns, buildEntryValues } = require('../lib/columns');

const router = express.Router();
router.use(requireAdmin);

function cleanItem(body) {
  const description = String(body.description || '').trim().replace(/\s+/g, ' ');
  if (!description) throw httpError(400, 'Say what the money was spent on.');
  if (description.length > 200) throw httpError(400, 'Item is too long (max 200 characters).');
  return {
    description,
    spent_on: parseDate(body.spent_on, { field: 'Date', required: true }),
    note: parseText(body.note, { field: 'Note', max: 500 }),
  };
}

async function getExpenditurePurpose(db, id) {
  const r = await db.query('SELECT * FROM purposes WHERE id = $1', [id]);
  const p = r.rows[0];
  if (!p) throw httpError(404, 'Purpose not found.');
  if (p.kind !== 'expenditure') throw httpError(400, 'This is an income purpose. Record a payment instead.');
  return p;
}

// POST /api/expenses
// body: { purpose_id, description, amount, spent_on, note, extra: { columnId: value } }
router.post('/', async (req, res) => {
  const purposeId = parseId(req.body.purpose_id, 'purpose');
  const data = cleanItem(req.body);

  const expense = await withTransaction(async (db) => {
    const purpose = await getExpenditurePurpose(db, purposeId);
    if (purpose.status !== 'open') {
      throw httpError(400, 'This purpose is closed. Reopen it to add items.');
    }
    const { extra, amount } = buildEntryValues(await getColumns(db, purposeId), req.body);

    const r = await db.query(
      `INSERT INTO expenses (purpose_id, description, amount, spent_on, note, extra, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [purposeId, data.description, amount, data.spent_on, data.note,
        JSON.stringify(extra), req.session.adminId]
    );
    await logChange(db, {
      table: 'expenses', recordId: r.rows[0].id, action: 'create',
      newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.status(201).json(expense);
});

// PUT /api/expenses/:id
router.put('/:id', async (req, res) => {
  const id = parseId(req.params.id, 'item');
  const data = cleanItem(req.body);

  const expense = await withTransaction(async (db) => {
    const old = await db.query('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [id]);
    const prev = old.rows[0];
    if (!prev) throw httpError(404, 'Item not found.');
    if (prev.cancelled) throw httpError(400, 'A cancelled item cannot be edited.');

    await getExpenditurePurpose(db, prev.purpose_id);
    const { extra, amount } = buildEntryValues(
      await getColumns(db, prev.purpose_id), req.body, prev.extra || {}
    );

    const r = await db.query(
      `UPDATE expenses
       SET description = $1, amount = $2, spent_on = $3, note = $4, extra = $5, updated_at = NOW()
       WHERE id = $6 RETURNING *`,
      [data.description, amount, data.spent_on, data.note, JSON.stringify(extra), id]
    );
    await logChange(db, {
      table: 'expenses', recordId: id, action: 'update',
      oldData: prev, newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(expense);
});

// POST /api/expenses/:id/cancel   body: { reason }
router.post('/:id/cancel', async (req, res) => {
  const id = parseId(req.params.id, 'item');
  const reason = parseText(req.body.reason, { field: 'Reason', max: 500 });
  if (!reason) throw httpError(400, 'Give a reason for cancelling.');

  await withTransaction(async (db) => {
    const old = await db.query('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [id]);
    if (!old.rows[0]) throw httpError(404, 'Item not found.');
    if (old.rows[0].cancelled) return;

    await db.query(
      'UPDATE expenses SET cancelled = TRUE, cancel_reason = $1, updated_at = NOW() WHERE id = $2',
      [reason, id]
    );
    await logChange(db, {
      table: 'expenses', recordId: id, action: 'cancel',
      oldData: old.rows[0], newData: { cancelled: true, cancel_reason: reason },
      adminId: req.session.adminId,
    });
  });

  res.json({ ok: true });
});

module.exports = router;
