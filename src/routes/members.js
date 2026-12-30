const express = require('express');
const pool = require('../db');
const { requireAdmin } = require('../middleware/auth');
const { httpError, withTransaction, logChange } = require('../lib/helpers');
const { getStatement } = require('../lib/statements');

const router = express.Router();
router.use(requireAdmin);

// Tidy and check the form fields
function cleanMember(body) {
  const full_name = String(body.full_name || '').trim().replace(/\s+/g, ' ');
  const phone = String(body.phone || '').trim() || null;
  const notes = String(body.notes || '').trim() || null;

  if (!full_name) throw httpError(400, 'Name is required.');
  if (full_name.length > 150) throw httpError(400, 'Name is too long (max 150 characters).');
  if (phone && phone.length > 20) throw httpError(400, 'Phone number is too long (max 20 characters).');

  // is_member false = not a church member (visitor, friend of the church)
  const is_member = !(body.is_member === false || body.is_member === 'false');
  return { full_name, phone, notes, is_member };
}

function parseId(value) {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id < 1) throw httpError(400, 'Invalid member.');
  return id;
}

// Members with their totals (cancelled payments are not counted)
const SELECT_WITH_TOTALS = `
  SELECT m.id, m.full_name, m.phone, m.notes, m.is_member, m.created_at, m.updated_at,
         COALESCE(SUM(p.amount) FILTER (WHERE p.cancelled = FALSE), 0) AS total_paid,
         COUNT(p.id) FILTER (WHERE p.cancelled = FALSE)              AS payment_count
  FROM members m
  LEFT JOIN payments p ON p.member_id = m.id
  WHERE m.merged_into_id IS NULL`;

// GET /api/members?q=&page=&limit=&type=member|non|all
// Search matches part of a name or phone, and also close spellings ("Terna" finds "Ternna")
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const offset = (page - 1) * limit;

  const type = ['member', 'non', 'all'].includes(req.query.type) ? req.query.type : 'member';

  let where = '';
  let order = 'm.full_name ASC';
  const params = [];

  if (q) {
    params.push(`%${q}%`, q);
    where = ` AND (m.full_name ILIKE $1 OR m.phone ILIKE $1 OR m.full_name % $2)`;
    order = `similarity(m.full_name, $2) DESC, m.full_name ASC`;
  }
  if (type === 'member') where += ' AND m.is_member = TRUE';
  if (type === 'non') where += ' AND m.is_member = FALSE';

  const [list, count] = await Promise.all([
    pool.query(
      `${SELECT_WITH_TOTALS}${where}
       GROUP BY m.id
       ORDER BY ${order}
       LIMIT ${limit} OFFSET ${offset}`,
      params
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM members m WHERE m.merged_into_id IS NULL${where}`,
      params
    ),
  ]);

  res.json({ members: list.rows, total: count.rows[0].total, page, limit });
});

// GET /api/members/:id
router.get('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const r = await pool.query(`${SELECT_WITH_TOTALS} AND m.id = $1 GROUP BY m.id`, [id]);
  if (!r.rows[0]) throw httpError(404, 'Member not found.');
  res.json(r.rows[0]);
});

// POST /api/members   (send force: true to save even if a similar name exists)
router.post('/', async (req, res) => {
  const data = cleanMember(req.body);

  if (!req.body.force) {
    const dupes = await pool.query(
      `SELECT id, full_name, phone
       FROM members
       WHERE merged_into_id IS NULL
         AND (LOWER(full_name) = LOWER($1)
              OR similarity(full_name, $1) > 0.5
              OR ($2::text IS NOT NULL AND phone = $2))
       ORDER BY similarity(full_name, $1) DESC
       LIMIT 5`,
      [data.full_name, data.phone]
    );
    if (dupes.rows.length) {
      throw httpError(409, 'A member with a similar name or the same phone already exists.', {
        duplicates: dupes.rows,
      });
    }
  }

  const member = await withTransaction(async (db) => {
    const r = await db.query(
      `INSERT INTO members (full_name, phone, notes, is_member) VALUES ($1, $2, $3, $4) RETURNING *`,
      [data.full_name, data.phone, data.notes, data.is_member]
    );
    await logChange(db, {
      table: 'members', recordId: r.rows[0].id, action: 'create',
      newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.status(201).json(member);
});

// PUT /api/members/:id
router.put('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const data = cleanMember(req.body);

  const member = await withTransaction(async (db) => {
    const old = await db.query(
      'SELECT * FROM members WHERE id = $1 AND merged_into_id IS NULL FOR UPDATE',
      [id]
    );
    if (!old.rows[0]) throw httpError(404, 'Member not found.');

    const r = await db.query(
      `UPDATE members SET full_name = $1, phone = $2, notes = $3, is_member = $4, updated_at = NOW()
       WHERE id = $5 RETURNING *`,
      [data.full_name, data.phone, data.notes, data.is_member, id]
    );
    await logChange(db, {
      table: 'members', recordId: id, action: 'update',
      oldData: old.rows[0], newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(member);
});

// POST /api/members/:id/merge   body: { into_id }
// Moves all payments from this member to the other one, then hides this member
router.post('/:id/merge', async (req, res) => {
  const sourceId = parseId(req.params.id);
  const targetId = parseId(req.body.into_id);
  if (sourceId === targetId) throw httpError(400, 'Choose a different member to merge into.');

  const result = await withTransaction(async (db) => {
    const both = await db.query(
      'SELECT * FROM members WHERE id = ANY($1::int[]) AND merged_into_id IS NULL FOR UPDATE',
      [[sourceId, targetId]]
    );
    const source = both.rows.find((m) => m.id === sourceId);
    const target = both.rows.find((m) => m.id === targetId);
    if (!source || !target) throw httpError(404, 'One of the members was not found.');

    const moved = await db.query(
      'UPDATE payments SET member_id = $1, updated_at = NOW() WHERE member_id = $2 RETURNING id',
      [targetId, sourceId]
    );
    // Move this person's places on purpose lists to the other person
    await db.query(
      `INSERT INTO purpose_members (purpose_id, member_id)
       SELECT purpose_id, $1 FROM purpose_members WHERE member_id = $2
       ON CONFLICT DO NOTHING`,
      [targetId, sourceId]
    );
    await db.query('DELETE FROM purpose_members WHERE member_id = $1', [sourceId]);
    await db.query(
      'UPDATE members SET merged_into_id = $1, updated_at = NOW() WHERE id = $2',
      [targetId, sourceId]
    );
    await logChange(db, {
      table: 'members', recordId: sourceId, action: 'merge',
      oldData: source,
      newData: {
        merged_into_id: targetId,
        merged_into_name: target.full_name,
        payments_moved: moved.rows.map((p) => p.id),
      },
      adminId: req.session.adminId,
    });
    return { merged: source.full_name, into: target.full_name, payments_moved: moved.rowCount };
  });

  res.json(result);
});

// GET /api/members/:id/statement
router.get('/:id/statement', async (req, res) => {
  const id = parseId(req.params.id);
  const r = await pool.query(
    'SELECT id, full_name, phone, is_member FROM members WHERE id = $1 AND merged_into_id IS NULL',
    [id]
  );
  if (!r.rows[0]) throw httpError(404, 'Member not found.');
  res.json({ member: r.rows[0], ...(await getStatement(id)) });
});

module.exports = router;
