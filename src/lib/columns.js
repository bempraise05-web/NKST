const { httpError, parseAmount } = require('./helpers');

const COLUMN_TYPES = ['text', 'number', 'money', 'quantity', 'unit_price'];

// All columns of a purpose (removed ones too), in display order
async function getColumns(db, purposeId) {
  const r = await db.query(
    `SELECT id, name, col_type, position, removed
     FROM purpose_columns WHERE purpose_id = $1
     ORDER BY position, id`,
    [purposeId]
  );
  return r.rows;
}

/*
  Check the values typed into the adjustable columns and work out the amount.
  - Values of removed columns are kept as they were.
  - If the purpose has both a Quantity and a Unit price column,
    Amount = Quantity x Unit price. Otherwise the typed amount is used.
*/
function buildEntryValues(columns, body, oldExtra = {}) {
  const active = columns.filter((c) => !c.removed);
  const input = body.extra && typeof body.extra === 'object' ? body.extra : {};
  const extra = {};

  for (const c of columns) {
    if (c.removed && oldExtra[c.id] !== undefined) extra[c.id] = oldExtra[c.id];
  }

  for (const c of active) {
    const raw = input[c.id];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;

    if (c.col_type === 'text') {
      const s = String(raw).trim();
      if (s.length > 200) throw httpError(400, `${c.name} is too long (max 200 characters).`);
      extra[c.id] = s;
    } else if (c.col_type === 'money' || c.col_type === 'unit_price') {
      extra[c.id] = parseAmount(raw, { field: c.name, required: false, allowZero: true });
    } else {
      const n = Number(String(raw).replace(/[,\s]/g, ''));
      if (!Number.isFinite(n)) throw httpError(400, `${c.name} must be a number.`);
      if (c.col_type === 'quantity' && n < 0) throw httpError(400, `${c.name} cannot be negative.`);
      extra[c.id] = n;
    }
  }

  const qty = active.find((c) => c.col_type === 'quantity');
  const price = active.find((c) => c.col_type === 'unit_price');
  let amount;

  if (qty && price) {
    if (extra[qty.id] === undefined || extra[price.id] === undefined) {
      throw httpError(400, `Enter both ${qty.name} and ${price.name}.`);
    }
    amount = Math.round(extra[qty.id] * extra[price.id] * 100) / 100;
    if (!(amount > 0)) throw httpError(400, 'Amount must be more than zero.');
  } else {
    amount = parseAmount(body.amount);
  }

  return { extra, amount };
}

module.exports = { COLUMN_TYPES, getColumns, buildEntryValues };
