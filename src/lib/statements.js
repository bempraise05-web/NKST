const pool = require('../db');

// What one person has paid, should pay and still owes
async function getStatement(memberId) {
  const payments = await pool.query(
    `SELECT p.id, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.amount,
            p.description, p.note, pu.name AS purpose_name
     FROM payments p
     JOIN purposes pu ON pu.id = p.purpose_id
     WHERE p.member_id = $1 AND p.cancelled = FALSE AND pu.kind = 'income'
     ORDER BY p.paid_on DESC, p.id DESC`,
    [memberId]
  );

  const dues = await pool.query(
    `SELECT pu.id, pu.name, pu.status, pu.amount_per_member,
            COALESCE(SUM(p.amount), 0) AS paid
     FROM purpose_members pm
     JOIN purposes pu ON pu.id = pm.purpose_id
     LEFT JOIN payments p
       ON p.purpose_id = pu.id AND p.member_id = pm.member_id AND p.cancelled = FALSE
     WHERE pm.member_id = $1 AND pu.kind = 'income' AND pu.track_members
     GROUP BY pu.id
     ORDER BY pu.name`,
    [memberId]
  );

  return {
    payments: payments.rows,
    dues: dues.rows.map((d) => {
      const due = Number(d.amount_per_member) || null; // null = no set amount
      const paid = Number(d.paid);
      const balance = due ? Math.max(due - paid, 0) : null;
      const settled = due ? balance < 0.005 : paid > 0;
      return { ...d, due, paid, balance, settled };
    }),
  };
}

// Ledger grid: one row per person, one column per purpose
async function getLedger() {
  const [purposes, people, cells] = await Promise.all([
    pool.query(`SELECT id, name FROM purposes WHERE kind = 'income' ORDER BY created_at, id`),
    pool.query(`
      SELECT m.id, m.full_name FROM members m
      WHERE m.merged_into_id IS NULL AND (
        m.is_member
        OR EXISTS (SELECT 1 FROM purpose_members pm WHERE pm.member_id = m.id)
        OR EXISTS (SELECT 1 FROM payments p WHERE p.member_id = m.id AND p.cancelled = FALSE)
      )
      ORDER BY m.full_name, m.id`),
    pool.query(`
      WITH paid AS (
        SELECT member_id, purpose_id, SUM(amount) AS total
        FROM payments
        WHERE cancelled = FALSE AND member_id IS NOT NULL
        GROUP BY member_id, purpose_id
      ),
      listed AS (
        SELECT pm.member_id, pm.purpose_id, NULLIF(pu.amount_per_member, 0) AS due
        FROM purpose_members pm
        JOIN purposes pu ON pu.id = pm.purpose_id
        WHERE pu.track_members
      )
      SELECT member_id, purpose_id, listed.due, COALESCE(paid.total, 0) AS paid,
             listed.member_id IS NOT NULL AS on_list
      FROM listed FULL JOIN paid USING (member_id, purpose_id)`),
  ]);
  return { purposes: purposes.rows, people: people.rows, cells: cells.rows };
}

module.exports = { getStatement, getLedger };