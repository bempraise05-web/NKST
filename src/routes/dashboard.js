const express = require('express');
const pool = require('../db');
const { requireAdmin } = require('../middleware/auth');
const { SUMMARY_SQL } = require('../lib/queries');

const router = express.Router();
router.use(requireAdmin);

// GET /api/dashboard
router.get('/', async (req, res) => {
  const [totals, openPurposes, activity] = await Promise.all([
    // Totals across all purposes (cancelled entries not counted)
    pool.query(`
      SELECT
        (SELECT COALESCE(SUM(pa.amount), 0) FROM payments pa JOIN purposes pu ON pu.id = pa.purpose_id
          WHERE pa.cancelled = FALSE AND pu.kind = 'income')                   AS total_collected,
        (SELECT COALESCE(SUM(ex.amount), 0) FROM expenses ex JOIN purposes pu ON pu.id = ex.purpose_id
          WHERE ex.cancelled = FALSE AND pu.kind = 'expenditure')              AS total_spent,
        (SELECT COUNT(*)::int FROM members WHERE merged_into_id IS NULL AND is_member = TRUE) AS member_count,
        (SELECT COUNT(*)::int FROM purposes WHERE status = 'open')             AS open_purposes,
        (SELECT COUNT(*)::int FROM purposes WHERE status = 'closed')           AS closed_purposes
    `),

    // Open purposes with their progress
    pool.query(`${SUMMARY_SQL} WHERE pu.status = 'open' ORDER BY pu.created_at DESC`),

    // Last 15 changes, with the names involved
    pool.query(`
      SELECT cl.id, cl.table_name, cl.action, cl.old_data, cl.new_data, cl.changed_at,
             COALESCE(a.full_name, a.username) AS admin_name,
             m.full_name AS member_name,
             pu.name     AS purpose_name
      FROM change_log cl
      LEFT JOIN admins a    ON a.id = cl.admin_id
      LEFT JOIN payments pa ON cl.table_name = 'payments' AND pa.id = cl.record_id
      LEFT JOIN expenses ex ON cl.table_name = 'expenses' AND ex.id = cl.record_id
      LEFT JOIN members m   ON m.id = CASE
                                 WHEN cl.table_name = 'payments' THEN pa.member_id
                                 WHEN cl.table_name = 'members'  THEN cl.record_id
                               END
      LEFT JOIN purpose_columns pc ON cl.table_name = 'purpose_columns' AND pc.id = cl.record_id
      LEFT JOIN purposes pu ON pu.id = CASE
                                 WHEN cl.table_name = 'payments' THEN pa.purpose_id
                                 WHEN cl.table_name = 'expenses' THEN ex.purpose_id
                                 WHEN cl.table_name = 'purposes' THEN cl.record_id
                                 WHEN cl.table_name = 'purpose_columns' THEN pc.purpose_id
                                 WHEN cl.table_name = 'purpose_members'
                                   THEN COALESCE((cl.new_data->>'purpose_id')::int, (cl.old_data->>'purpose_id')::int)
                               END
      ORDER BY cl.changed_at DESC, cl.id DESC
      LIMIT 15
    `),
  ]);

  res.json({
    totals: totals.rows[0],
    purposes: openPurposes.rows,
    activity: activity.rows,
  });
});

module.exports = router;
