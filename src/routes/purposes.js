const express = require('express');
const pool = require('../db');
const { requireAdmin } = require('../middleware/auth');
const {
  httpError, withTransaction, logChange, parseId, parseAmount, parseDate, parseText,
} = require('../lib/helpers');
const { SUMMARY_SQL } = require('../lib/queries');
const { COLUMN_TYPES, getColumns } = require('../lib/columns');

const router = express.Router();
router.use(requireAdmin);

const truthy = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';

// Tidy and check the purpose form
function cleanPurpose(body, kind) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (!name) throw httpError(400, 'Name is required.');
  if (name.length > 150) throw httpError(400, 'Name is too long (max 150 characters).');

  const track = kind === 'income' && truthy(body.track_members);
  const data = {
    name,
    description: parseText(body.description, { field: 'Description' }),
    track_members: track,
    amount_per_member: track
      ? parseAmount(body.amount_per_member, { field: 'Amount per member', required: false, allowZero: true })
      : null,
    target_amount: parseAmount(body.target_amount, {
      field: kind === 'income' ? 'Target' : 'Budget', required: false, allowZero: true,
    }),
    start_date: parseDate(body.start_date, { field: 'Start date' }),
    end_date: parseDate(body.end_date, { field: 'End date' }),
  };
  if (data.start_date && data.end_date && data.end_date < data.start_date) {
    throw httpError(400, 'End date cannot be before start date.');
  }
  return data;
}

// Stop two purposes having exactly the same name
async function checkNameFree(db, name, exceptId = null) {
  const r = await db.query(
    'SELECT id FROM purposes WHERE LOWER(name) = LOWER($1) AND ($2::int IS NULL OR id <> $2)',
    [name, exceptId]
  );
  if (r.rows.length) throw httpError(409, `A purpose named “${name}” already exists.`);
}

// Put every current church member on a purpose's list
async function addAllMembers(db, purposeId) {
  const r = await db.query(
    `INSERT INTO purpose_members (purpose_id, member_id)
     SELECT $1, id FROM members WHERE merged_into_id IS NULL AND is_member = TRUE
     ON CONFLICT DO NOTHING
     RETURNING member_id`,
    [purposeId]
  );
  return r.rowCount;
}

async function getPurpose(db, id, { lock = false } = {}) {
  const r = await db.query(`SELECT * FROM purposes WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw httpError(404, 'Purpose not found.');
  return r.rows[0];
}

// ===================== Purposes =====================

// GET /api/purposes?q=   (open purposes first, closed ones after)
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const params = [];
  let where = '';
  if (q) {
    params.push(`%${q}%`);
    where = ' WHERE (pu.name ILIKE $1 OR pu.description ILIKE $1)';
  }
  const r = await pool.query(
    `${SUMMARY_SQL}${where} ORDER BY (pu.status = 'closed'), pu.created_at DESC`,
    params
  );
  res.json({ purposes: r.rows });
});

// GET /api/purposes/:id/sheet   everything shown inside a purpose's tab
router.get('/:id/sheet', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const s = await pool.query(`${SUMMARY_SQL} WHERE pu.id = $1`, [id]);
  const purpose = s.rows[0];
  if (!purpose) throw httpError(404, 'Purpose not found.');

  const columns = await getColumns(pool, id);

  const entries = purpose.kind === 'income'
    ? await pool.query(
      `SELECT p.id, p.member_id, m.full_name, p.description, p.amount, p.paid_on AS entry_date,
              p.note, p.extra
       FROM payments p
       LEFT JOIN members m ON m.id = p.member_id
       WHERE p.purpose_id = $1 AND p.cancelled = FALSE
       ORDER BY p.paid_on DESC, p.id DESC`,
      [id]
    )
    : await pool.query(
      `SELECT id, description, amount, spent_on AS entry_date, note, extra
       FROM expenses
       WHERE purpose_id = $1 AND cancelled = FALSE
       ORDER BY spent_on DESC, id DESC`,
      [id]
    );

  let list = [];
  if (purpose.kind === 'income' && purpose.track_members) {
    const l = await pool.query(
      `SELECT m.id, m.full_name, m.phone, m.is_member, COALESCE(s.paid, 0) AS paid
       FROM purpose_members pm
       JOIN members m ON m.id = pm.member_id AND m.merged_into_id IS NULL
       LEFT JOIN (
         SELECT member_id, SUM(amount) AS paid
         FROM payments
         WHERE purpose_id = $1 AND cancelled = FALSE AND member_id IS NOT NULL
         GROUP BY member_id
       ) s ON s.member_id = m.id
       WHERE pm.purpose_id = $1
       ORDER BY m.full_name`,
      [id]
    );
    list = l.rows;
  }

  res.json({ purpose, columns, entries: entries.rows, list });
});

// POST /api/purposes
router.post('/', async (req, res) => {
  const kind = req.body.kind === 'expenditure' ? 'expenditure' : 'income';
  const data = cleanPurpose(req.body, kind);

  const purpose = await withTransaction(async (db) => {
    await checkNameFree(db, data.name);
    const r = await db.query(
      `INSERT INTO purposes (name, description, kind, track_members, amount_per_member,
                             target_amount, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [data.name, data.description, kind, data.track_members, data.amount_per_member,
        data.target_amount, data.start_date, data.end_date]
    );
    const p = r.rows[0];
    if (p.track_members) await addAllMembers(db, p.id);
    await logChange(db, {
      table: 'purposes', recordId: p.id, action: 'create', newData: p, adminId: req.session.adminId,
    });
    return p;
  });

  res.status(201).json(purpose);
});

// PUT /api/purposes/:id   (income/expenditure cannot be changed after creation)
router.put('/:id', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');

  const purpose = await withTransaction(async (db) => {
    const old = await getPurpose(db, id, { lock: true });
    const data = cleanPurpose(req.body, old.kind);
    await checkNameFree(db, data.name, id);

    const r = await db.query(
      `UPDATE purposes
       SET name = $1, description = $2, track_members = $3, amount_per_member = $4,
           target_amount = $5, start_date = $6, end_date = $7, updated_at = NOW()
       WHERE id = $8 RETURNING *`,
      [data.name, data.description, data.track_members, data.amount_per_member,
        data.target_amount, data.start_date, data.end_date, id]
    );

    // Switching "track who pays" on for the first time: fill the list with all members
    if (data.track_members && !old.track_members) {
      const existing = await db.query('SELECT 1 FROM purpose_members WHERE purpose_id = $1 LIMIT 1', [id]);
      if (!existing.rows.length) await addAllMembers(db, id);
    }

    await logChange(db, {
      table: 'purposes', recordId: id, action: 'update',
      oldData: old, newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(purpose);
});

// POST /api/purposes/:id/status   body: { status: 'open' | 'closed' }
router.post('/:id/status', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const status = req.body.status;
  if (!['open', 'closed'].includes(status)) throw httpError(400, 'Invalid status.');

  const purpose = await withTransaction(async (db) => {
    const old = await getPurpose(db, id, { lock: true });
    if (old.status === status) return old;

    const r = await db.query(
      'UPDATE purposes SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [status, id]
    );
    await logChange(db, {
      table: 'purposes', recordId: id, action: 'update',
      oldData: { status: old.status }, newData: { status }, adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(purpose);
});

// ===================== Adjustable columns =====================

function cleanColumnName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name) throw httpError(400, 'Give the column a name.');
  if (name.length > 60) throw httpError(400, 'Column name is too long (max 60 characters).');
  return name;
}

// Only one active column with a given name, and only one Quantity / Unit price column
async function checkColumnAllowed(db, purposeId, { name, col_type, exceptId = null }) {
  const cols = (await getColumns(db, purposeId)).filter((c) => !c.removed && c.id !== exceptId);
  if (cols.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    throw httpError(409, `There is already a column named “${name}”.`);
  }
  if (col_type === 'quantity' && cols.some((c) => c.col_type === 'quantity')) {
    throw httpError(409, 'This table already has a Quantity column.');
  }
  if (col_type === 'unit_price' && cols.some((c) => c.col_type === 'unit_price')) {
    throw httpError(409, 'This table already has a Unit price column.');
  }
}

async function getColumn(db, purposeId, colId) {
  const r = await db.query(
    'SELECT * FROM purpose_columns WHERE id = $1 AND purpose_id = $2 FOR UPDATE',
    [colId, purposeId]
  );
  if (!r.rows[0]) throw httpError(404, 'Column not found.');
  return r.rows[0];
}

// POST /api/purposes/:id/columns   body: { name, col_type }
router.post('/:id/columns', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const name = cleanColumnName(req.body.name);
  const col_type = req.body.col_type;
  if (!COLUMN_TYPES.includes(col_type)) throw httpError(400, 'Choose a column type.');

  const col = await withTransaction(async (db) => {
    await getPurpose(db, id, { lock: true });
    await checkColumnAllowed(db, id, { name, col_type });
    const r = await db.query(
      `INSERT INTO purpose_columns (purpose_id, name, col_type, position)
       VALUES ($1, $2, $3, (SELECT COALESCE(MAX(position), 0) + 1 FROM purpose_columns WHERE purpose_id = $1))
       RETURNING *`,
      [id, name, col_type]
    );
    await logChange(db, {
      table: 'purpose_columns', recordId: r.rows[0].id, action: 'add',
      newData: r.rows[0], adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.status(201).json(col);
});

// PUT /api/purposes/:id/columns/:colId   body: { name }   (rename)
router.put('/:id/columns/:colId', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const colId = parseId(req.params.colId, 'column');
  const name = cleanColumnName(req.body.name);

  const col = await withTransaction(async (db) => {
    const old = await getColumn(db, id, colId);
    await checkColumnAllowed(db, id, { name, col_type: null, exceptId: colId });
    const r = await db.query('UPDATE purpose_columns SET name = $1 WHERE id = $2 RETURNING *', [name, colId]);
    await logChange(db, {
      table: 'purpose_columns', recordId: colId, action: 'update',
      oldData: { name: old.name }, newData: { name }, adminId: req.session.adminId,
    });
    return r.rows[0];
  });

  res.json(col);
});

// POST /api/purposes/:id/columns/:colId/remove   (hidden; values are kept)
router.post('/:id/columns/:colId/remove', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const colId = parseId(req.params.colId, 'column');

  await withTransaction(async (db) => {
    const old = await getColumn(db, id, colId);
    if (old.removed) return;
    await db.query('UPDATE purpose_columns SET removed = TRUE WHERE id = $1', [colId]);
    await logChange(db, {
      table: 'purpose_columns', recordId: colId, action: 'remove',
      oldData: old, adminId: req.session.adminId,
    });
  });

  res.json({ ok: true });
});

// POST /api/purposes/:id/columns/:colId/restore
router.post('/:id/columns/:colId/restore', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const colId = parseId(req.params.colId, 'column');

  await withTransaction(async (db) => {
    const old = await getColumn(db, id, colId);
    if (!old.removed) return;
    await checkColumnAllowed(db, id, { name: old.name, col_type: old.col_type, exceptId: colId });
    await db.query('UPDATE purpose_columns SET removed = FALSE WHERE id = $1', [colId]);
    await logChange(db, {
      table: 'purpose_columns', recordId: colId, action: 'add',
      newData: { ...old, removed: false }, adminId: req.session.adminId,
    });
  });

  res.json({ ok: true });
});

// ===================== Who should pay (member list) =====================

async function getTrackedPurpose(db, id) {
  const p = await getPurpose(db, id, { lock: true });
  if (p.kind !== 'income' || !p.track_members) {
    throw httpError(400, 'This purpose does not track who pays.');
  }
  return p;
}

// POST /api/purposes/:id/list
//   body: { member_id }                      add an existing person
//   body: { full_name, force }               add a new non-member
router.post('/:id/list', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');

  const result = await withTransaction(async (db) => {
    await getTrackedPurpose(db, id);
    let member;

    if (req.body.member_id) {
      const memberId = parseId(req.body.member_id, 'member');
      const m = await db.query(
        'SELECT id, full_name FROM members WHERE id = $1 AND merged_into_id IS NULL',
        [memberId]
      );
      if (!m.rows[0]) throw httpError(404, 'Person not found.');
      member = m.rows[0];
    } else {
      const fullName = String(req.body.full_name || '').trim().replace(/\s+/g, ' ');
      if (!fullName) throw httpError(400, 'Type a name.');
      if (fullName.length > 150) throw httpError(400, 'Name is too long (max 150 characters).');

      if (!req.body.force) {
        const dupes = await db.query(
          `SELECT id, full_name, phone FROM members
           WHERE merged_into_id IS NULL
             AND (LOWER(full_name) = LOWER($1) OR similarity(full_name, $1) > 0.5)
           ORDER BY similarity(full_name, $1) DESC LIMIT 5`,
          [fullName]
        );
        if (dupes.rows.length) {
          throw httpError(409, 'A person with a similar name already exists.', { duplicates: dupes.rows });
        }
      }

      const created = await db.query(
        'INSERT INTO members (full_name, is_member) VALUES ($1, FALSE) RETURNING *',
        [fullName]
      );
      member = created.rows[0];
      await logChange(db, {
        table: 'members', recordId: member.id, action: 'create',
        newData: member, adminId: req.session.adminId,
      });
    }

    const ins = await db.query(
      `INSERT INTO purpose_members (purpose_id, member_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING RETURNING member_id`,
      [id, member.id]
    );
    if (ins.rowCount) {
      await logChange(db, {
        table: 'purpose_members', recordId: member.id, action: 'add',
        newData: { purpose_id: id, member_id: member.id, full_name: member.full_name },
        adminId: req.session.adminId,
      });
    }
    return { added: ins.rowCount > 0, member: { id: member.id, full_name: member.full_name } };
  });

  res.status(201).json(result);
});

// POST /api/purposes/:id/list/add-all   put every church member on the list
router.post('/:id/list/add-all', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const added = await withTransaction(async (db) => {
    await getTrackedPurpose(db, id);
    const n = await addAllMembers(db, id);
    if (n) {
      await logChange(db, {
        table: 'purpose_members', recordId: id, action: 'add',
        newData: { purpose_id: id, all_members: true, added: n }, adminId: req.session.adminId,
      });
    }
    return n;
  });
  res.json({ added });
});

// DELETE /api/purposes/:id/list/:memberId   (only if they haven't paid towards it)
router.delete('/:id/list/:memberId', async (req, res) => {
  const id = parseId(req.params.id, 'purpose');
  const memberId = parseId(req.params.memberId, 'member');

  await withTransaction(async (db) => {
    await getTrackedPurpose(db, id);
    const paid = await db.query(
      `SELECT 1 FROM payments WHERE purpose_id = $1 AND member_id = $2 AND cancelled = FALSE LIMIT 1`,
      [id, memberId]
    );
    if (paid.rows.length) {
      throw httpError(400, 'This person has already paid towards this purpose. Cancel their payments first.');
    }
    const del = await db.query(
      `DELETE FROM purpose_members pm USING members m
       WHERE pm.purpose_id = $1 AND pm.member_id = $2 AND m.id = pm.member_id
       RETURNING m.full_name`,
      [id, memberId]
    );
    if (del.rowCount) {
      await logChange(db, {
        table: 'purpose_members', recordId: memberId, action: 'remove',
        oldData: { purpose_id: id, member_id: memberId, full_name: del.rows[0].full_name },
        adminId: req.session.adminId,
      });
    }
  });

  res.json({ ok: true });
});

module.exports = router;
