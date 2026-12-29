// Income entries (money in)
const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const {
  httpError, withTransaction, logChange, parseId, parseDate, parseText,
} = require('../lib/helpers');
const { getColumns, buildEntryValues } = require('../lib/columns');

const router = express.Router();
router.use(requireAdmin);

// Who the money came from: a person (member_id) or plain text (description)
function cleanWho(body) {
  const member_id = body.member_id ? parseId(body.member_id, 'member') : null;
  const description = member_id ? null : parseText(body.description, { field: 'From', max: 200 });
  if (!member_id && !description) {
    throw httpError(400, 'Choose a person, or type where the money came from.');
  }
  return { member_id, description };
}

async function checkMember(db, memberId) {
  if (!memberId) return;
  const r = await db.query('SELECT id FROM members WHERE id = $1 AND merged_into_id IS NULL', [memberId]);
  if (!r.rows[0]) throw httpError(400, 'That person was not found. Choose a name from the list.');
}

async function getIncomePurpose(db, id) {
  const r = await db.query('SELECT * FROM purposes WHERE id = $1', [id]);
  const p = r.rows[0];
  if (!p) throw httpError(404, 'Purpose not found.');
  if (p.kind !== 'income') throw httpError(400, 'This is an expenditure purpose. Record spending instead.');
  return p;
}

// If the purpose tracks who pays, make sure the payer is on its list
async function ensureOnList(db, purpose, memberId, adminId) {
  if (!purpose.track_members || !memberId) return;
  const r = await db.query(
    `INSERT INTO purpose_members (purpose_id, member_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING RETURNING member_id`,
    [purpose.id, memberId]
  );
  if (r.rowCount) {
    await logChange(db, {
      table: 'purpose_members', recordId: memberId, action: 'add',
      newData: { purpose_id: purpose.id, member_id: memberId, reason: 'made a payment' }, adminId,
    });
  }
}

// POST /api/payments
// body: { purpose_id, member_id | description, amount, paid_on, note, extra: { columnId: value } }
router.post('/', async (req, res) => {
  const purposeId = parseId(req.body.purpose_id, 'purpose');
  const who = cleanWho(req.body);
  const paid_on = parseDate(req.body.paid_on, { field: 'Date', required: true });
  const note = parseText(req.body.note, { field: 'Note', max: 500 });

  const payment = await withTransaction(async (db) => {
    const purpose = await getIncomePurpose(db, purposeId);
    if (purpose.status !== 'open') {
      throw httpError(400, 'This purpose is closed. Reopen it to record payments.');
    }
    await checkMember(db, who.member_id);
    const { extra, amount } = buildEntryValues(await getColumns(db, purposeId), req.body);

    const r = await db.query(
      `INSERT INTO payments (member_id, description, purpose_id, amount, paid_on, note, extra, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [who.member_id, who.description, purposeId, amount, paid_on, note,
        JSON.stringify(extra), req.session.adminId]
    );
    await ensureOnList(db, purpose, who.member_id, req.session.adminId);
    await logChange(db, {
      table: 'payments', recordId: r.rows[0].id, action: 'create',
      newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.status(201).json(payment);
});

// PUT /api/payments/:id
router.put('/:id', async (req, res) => {
  const id = parseId(req.params.id, 'payment');
  const who = cleanWho(req.body);
  const paid_on = parseDate(req.body.paid_on, { field: 'Date', required: true });
  const note = parseText(req.body.note, { field: 'Note', max: 500 });

  const payment = await withTransaction(async (db) => {
    const old = await db.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [id]);
    const prev = old.rows[0];
    if (!prev) throw httpError(404, 'Payment not found.');
    if (prev.cancelled) throw httpError(400, 'A cancelled payment cannot be edited.');

    const purpose = await getIncomePurpose(db, prev.purpose_id);
    await checkMember(db, who.member_id);
    const { extra, amount } = buildEntryValues(
      await getColumns(db, prev.purpose_id), req.body, prev.extra || {}
    );

    const r = await db.query(
      `UPDATE payments
       SET member_id = $1, description = $2, amount = $3, paid_on = $4, note = $5, extra = $6,
           updated_at = NOW()
       WHERE id = $7 RETURNING *`,
      [who.member_id, who.description, amount, paid_on, note, JSON.stringify(extra), id]
    );
    await ensureOnList(db, purpose, who.member_id, req.session.adminId);
    await logChange(db, {
      table: 'payments', recordId: id, action: 'update',
      oldData: prev, newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(payment);
});

// POST /api/payments/:id/cancel   body: { reason }
router.post('/:id/cancel', async (req, res) => {
  const id = parseId(req.params.id, 'payment');
  const reason = parseText(req.body.reason, { field: 'Reason', max: 500 });
  if (!reason) throw httpError(400, 'Give a reason for cancelling.');

  await withTransaction(async (db) => {
    const old = await db.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [id]);
    if (!old.rows[0]) throw httpError(404, 'Payment not found.');
    if (old.rows[0].cancelled) return;

    await db.query(
      'UPDATE payments SET cancelled = TRUE, cancel_reason = $1, updated_at = NOW() WHERE id = $2',
      [reason, id]
    );
    await logChange(db, {
      table: 'payments', recordId: id, action: 'cancel',
      oldData: old.rows[0], newData: { cancelled: true, cancel_reason: reason },
      adminId: req.session.adminId,
    });
  });

  res.json({ ok: true });
});

module.exports = router;
