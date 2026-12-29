/*
  Summary of each purpose. Cancelled entries are never counted.

  Income purposes count payments; expenditure purposes count spending.

  For income purposes with "track who pays" switched on:
  - member_total: people on that purpose's list
  - paid_members: people on the list who have paid the full amount per member
                  (or anything at all, if no amount per member is set)

  effective_target:
  - income: the target if set, otherwise amount per member x people on the list
  - expenditure: the budget (target) if set
*/
const SUMMARY_SQL = `
  SELECT pu.id, pu.name, pu.description, pu.kind, pu.track_members,
         pu.amount_per_member, pu.target_amount,
         pu.start_date, pu.end_date, pu.status, pu.created_at, pu.updated_at,
         CASE WHEN pu.kind = 'income'      THEN COALESCE(inc.total, 0) ELSE 0 END AS total_collected,
         CASE WHEN pu.kind = 'income'      THEN COALESCE(inc.cnt, 0)   ELSE 0 END AS payment_count,
         CASE WHEN pu.kind = 'expenditure' THEN COALESCE(ex.total, 0)  ELSE 0 END AS total_spent,
         CASE WHEN pu.kind = 'expenditure' THEN COALESCE(ex.cnt, 0)    ELSE 0 END AS expense_count,
         COALESCE(lst.member_total, 0) AS member_total,
         COALESCE(lst.paid_members, 0) AS paid_members,
         CASE WHEN pu.kind = 'income'
              THEN COALESCE(pu.target_amount,
                            CASE WHEN pu.track_members THEN pu.amount_per_member * lst.member_total END)
              ELSE pu.target_amount
         END AS effective_target
  FROM purposes pu
  LEFT JOIN LATERAL (
    SELECT SUM(amount) AS total, COUNT(*)::int AS cnt
    FROM payments WHERE purpose_id = pu.id AND cancelled = FALSE
  ) inc ON TRUE
  LEFT JOIN LATERAL (
    SELECT SUM(amount) AS total, COUNT(*)::int AS cnt
    FROM expenses WHERE purpose_id = pu.id AND cancelled = FALSE
  ) ex ON TRUE
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS member_total,
           COUNT(*) FILTER (
             WHERE COALESCE(s.paid, 0) >= COALESCE(NULLIF(pu.amount_per_member, 0), 0.01)
           )::int AS paid_members
    FROM purpose_members pm
    JOIN members m ON m.id = pm.member_id AND m.merged_into_id IS NULL
    LEFT JOIN (
      SELECT member_id, SUM(amount) AS paid
      FROM payments
      WHERE purpose_id = pu.id AND cancelled = FALSE AND member_id IS NOT NULL
      GROUP BY member_id
    ) s ON s.member_id = pm.member_id
    WHERE pm.purpose_id = pu.id AND pu.track_members
  ) lst ON TRUE`;

module.exports = { SUMMARY_SQL };
