initTopbar();

const $ = (id) => document.getElementById(id);
const purposeId = Number(window.location.pathname.split('/').pop());
const TYPE_LABEL = {
  text: 'Text', number: 'Number', money: 'Money', quantity: 'Quantity', unit_price: 'Unit price',
};
const NUMERIC = ['number', 'money', 'quantity', 'unit_price'];

const state = {
  data: null,
  section: 'entries',
  q: '',
  unpaidQ: '',
  editingId: null,
  memberId: null,
};

// ---------- Small helpers ----------
const money = (v) => (v || v === 0 ? Number(v).toLocaleString('en-NG') : '');
const num = (v) => Number(String(v ?? '').replace(/[,₦\s]/g, ''));
const matches = (text, q) => !q || String(text || '').toLowerCase().includes(q.toLowerCase());
const isIncome = () => state.data.purpose.kind === 'income';
const tracked = () => isIncome() && state.data.purpose.track_members;
const activeCols = () => state.data.columns.filter((c) => !c.removed);
const perPerson = () => Number(state.data.purpose.amount_per_member) || 0;
const required = () => perPerson() > 0 ? perPerson() : 0.01;

function calcCols() {
  const a = activeCols();
  return { q: a.find((c) => c.col_type === 'quantity'), p: a.find((c) => c.col_type === 'unit_price') };
}

function fmtVal(col, v) {
  if (v === undefined || v === null || v === '') return '';
  if (col.col_type === 'money' || col.col_type === 'unit_price') return naira(v);
  if (col.col_type === 'number' || col.col_type === 'quantity') return Number(v).toLocaleString('en-NG');
  return escapeHtml(v);
}

function statBox(label, value, sub = '', extra = '', cls = '') {
  return `<div class="stat">
    <div class="muted small">${label}</div>
    <div class="stat-value ${cls}">${value}</div>
    ${extra}
    ${sub ? `<div class="muted small">${sub}</div>` : ''}
  </div>`;
}

const bar = (pct) => `<div class="bar"><span style="width:${Math.min(Math.max(pct, 0), 100)}%"></span></div>`;

// ---------- Load ----------
async function load() {
  try {
    state.data = await api(`/api/purposes/${purposeId}/sheet`);
    render();
  } catch (err) {
    $('pName').textContent = err.status === 404 ? 'Purpose not found' : err.message;
  }
}

function render() {
  const p = state.data.purpose;
  const closed = p.status === 'closed';

  document.title = `${p.name} · NKST Records`;
  document.body.classList.toggle('is-closed', closed);
  document.body.classList.toggle('is-tracked', tracked());
  $('closedNote').hidden = !closed;

  $('pName').innerHTML = `${escapeHtml(p.name)}
    <span class="badge badge-${p.kind}">${p.kind === 'income' ? 'Income' : 'Expenditure'}</span>
    ${closed ? '<span class="badge">Closed</span>' : ''}`;

  const meta = [`Started ${fmtDate(p.start_date || p.created_at)}`];
  if (p.end_date) meta.push(`ends ${fmtDate(p.end_date)}`);
  if (tracked()) meta.push(perPerson() ? `${naira(perPerson())} per person` : 'Any amount per person');
  $('pMeta').innerHTML = escapeHtml(meta.join(' · '))
    + (p.description ? `<br>${escapeHtml(p.description)}` : '');

  const label = isIncome() ? 'Payments' : 'Items';
  $('entriesTabLabel').textContent = label;
  $('entriesPrintTitle').textContent = label;
  $('addEntryBtn').textContent = isIncome() ? '+ Record payment' : '+ Add item';
  $('entrySearch').placeholder = isIncome() ? 'Find a name…' : 'Find an item…';

  // If tracking was switched off while on a tracked-only section, go back to entries
  if (!tracked() && state.section !== 'entries') showSection('entries');

  renderStats();
  renderEntries();
  if (tracked()) {
    renderUnpaid();
    renderList();
  }
}

function renderStats() {
  const p = state.data.purpose;
  const boxes = [];

  if (isIncome()) {
    const collected = Number(p.total_collected);
    const target = Number(p.effective_target) || 0;
    boxes.push(statBox('Collected', naira(collected), `${p.payment_count} payment${p.payment_count === 1 ? '' : 's'}`));
    if (target > 0) {
      const pct = (collected / target) * 100;
      boxes.push(statBox('Progress', `${pct.toFixed(0)}%`, `of ${naira(target)}`, bar(pct)));
    }
    if (tracked()) {
      const unpaid = state.data.list.filter((m) => Number(m.paid) < required());
      const owed = perPerson() ? unpaid.reduce((s, m) => s + (perPerson() - Number(m.paid)), 0) : 0;
      boxes.push(statBox('Paid', `${p.paid_members} of ${p.member_total}`, 'people on the list'));
      boxes.push(statBox('Yet to pay', unpaid.length, perPerson() ? `${naira(owed)} still owed` : 'people'));
    }
  } else {
    const spent = Number(p.total_spent);
    const budget = Number(p.target_amount) || 0;
    boxes.push(statBox('Spent', naira(spent), `${p.expense_count} item${p.expense_count === 1 ? '' : 's'}`));
    if (budget > 0) {
      const pct = (spent / budget) * 100;
      const left = budget - spent;
      boxes.push(statBox('Budget', naira(budget), `${pct.toFixed(0)}% used`, bar(pct)));
      boxes.push(statBox(left >= 0 ? 'Remaining' : 'Over budget', naira(Math.abs(left)), '', '', left < 0 ? 'neg' : ''));
    } else {
      boxes.push(statBox('Budget', '—', 'No budget set'));
    }
  }
  $('stats').innerHTML = boxes.join('');
}

// ---------- Entries table ----------
function entryName(x) {
  return isIncome() ? (x.full_name || x.description || '') : x.description;
}

function renderEntries() {
  const cols = activeCols();
  const base = isIncome() ? ['Name / From', 'Date'] : ['Item', 'Date'];

  $('entriesHead').innerHTML = `<tr>
    ${base.map((h) => `<th>${h}</th>`).join('')}
    ${cols.map((c) => `<th class="${NUMERIC.includes(c.col_type) ? 'num' : ''}">${escapeHtml(c.name)}</th>`).join('')}
    <th class="num">Amount</th><th></th>
  </tr>`;

  const list = state.data.entries.filter((x) => matches(entryName(x), state.q));
  const span = base.length + cols.length + 2;

  $('entriesRows').innerHTML = list.length
    ? list.map((x) => {
      const extra = x.extra || {};
      return `<tr>
        <td>
          <div class="strong">${escapeHtml(entryName(x))}</div>
          ${x.note ? `<div class="muted small">${escapeHtml(x.note)}</div>` : ''}
        </td>
        <td>${fmtDate(x.entry_date)}</td>
        ${cols.map((c) => `<td class="${NUMERIC.includes(c.col_type) ? 'num' : ''}">${fmtVal(c, extra[c.id])}</td>`).join('')}
        <td class="num strong">${naira(x.amount)}</td>
        <td class="actions">
          <button class="btn btn-small btn-outline" data-edit-entry="${x.id}">Edit</button>
          <button class="btn btn-small btn-outline" data-cancel-entry="${x.id}">Cancel</button>
        </td>
      </tr>`;
    }).join('')
    : `<tr><td colspan="${span}" class="empty">${
      state.q ? 'No match.' : isIncome() ? 'No payments recorded yet.' : 'No items added yet.'}</td></tr>`;

  // Totals row: every number column (except unit price) and the amount
  if (list.length) {
    const total = (fn) => list.reduce((s, x) => s + (Number(fn(x)) || 0), 0);
    $('entriesFoot').innerHTML = `<tr>
      <td colspan="${base.length}">Total${state.q ? ' (shown)' : ''}</td>
      ${cols.map((c) => {
        if (!['number', 'money', 'quantity'].includes(c.col_type)) return '<td></td>';
        return `<td class="num">${fmtVal(c, total((x) => (x.extra || {})[c.id]))}</td>`;
      }).join('')}
      <td class="num">${naira(total((x) => x.amount))}</td><td></td>
    </tr>`;
  } else {
    $('entriesFoot').innerHTML = '';
  }

  $('cEntries').textContent = state.data.entries.length;
}

// ---------- Yet to pay ----------
function renderUnpaid() {
  const all = state.data.list.filter((m) => Number(m.paid) < required());
  const list = all.filter((m) => matches(m.full_name, state.unpaidQ));
  $('owesHead').textContent = perPerson() ? 'Still owes' : '';

  $('unpaidRows').innerHTML = list.length
    ? list.map((m) => `<tr>
        <td class="strong">${escapeHtml(m.full_name)}${m.is_member ? '' : ' <span class="badge">Non-member</span>'}</td>
        <td>${escapeHtml(m.phone || '—')}</td>
        <td class="num">${naira(m.paid)}</td>
        <td class="num strong">${perPerson() ? naira(perPerson() - Number(m.paid)) : ''}</td>
        <td class="actions"><button class="btn btn-small btn-outline when-open" data-pay="${m.id}">Record payment</button></td>
      </tr>`).join('')
    : `<tr><td colspan="5" class="empty">${state.unpaidQ ? 'No match.' : 'Everyone on the list has paid. 🎉'}</td></tr>`;

  const owed = perPerson() ? list.reduce((s, m) => s + (perPerson() - Number(m.paid)), 0) : 0;
  $('unpaidFoot').innerHTML = list.length && perPerson()
    ? `<tr><td colspan="3">Total still owed${state.unpaidQ ? ' (shown)' : ''}</td><td class="num">${naira(owed)}</td><td></td></tr>`
    : '';
  $('cUnpaid').textContent = all.length;
}

// ---------- Who should pay ----------
function renderList() {
  const list = state.data.list;
  $('listRows').innerHTML = list.length
    ? list.map((m) => {
      const hasPaid = Number(m.paid) > 0;
      return `<tr>
        <td class="strong">${escapeHtml(m.full_name)}${m.is_member ? '' : ' <span class="badge">Non-member</span>'}</td>
        <td>${escapeHtml(m.phone || '—')}</td>
        <td class="num">${naira(m.paid)}</td>
        <td class="actions">
          <button class="btn btn-small btn-outline" data-list-remove="${m.id}" ${hasPaid ? 'disabled title="Already paid towards this purpose"' : ''}>Remove</button>
        </td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="4" class="empty">Nobody is on this list. Add names above, or click “Add all church members”.</td></tr>';
  $('cList').textContent = list.length;
}

// ---------- Section tabs ----------
function showSection(section) {
  state.section = section;
  $('sectionTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.section === section));
  ['entries', 'unpaid', 'list'].forEach((s) => ($(`sec-${s}`).hidden = s !== section));
}

$('sectionTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-section]');
  if (btn) showSection(btn.dataset.section);
});
$('entrySearch').addEventListener('input', (e) => { state.q = e.target.value.trim(); renderEntries(); });
$('unpaidSearch').addEventListener('input', (e) => { state.unpaidQ = e.target.value.trim(); renderUnpaid(); });

// ---------- Person search (used in the payment form and the list) ----------
async function searchPeople(q) {
  const data = await api(`/api/members?q=${encodeURIComponent(q)}&limit=8&type=all`);
  return data.members;
}

function personButton(m, attr) {
  return `<li><button type="button" ${attr}="${m.id}" data-name="${escapeHtml(m.full_name)}">
    <span class="strong">${escapeHtml(m.full_name)}${m.is_member === false ? ' <span class="badge">Non-member</span>' : ''}</span>
    ${m.phone ? `<span class="muted small">${escapeHtml(m.phone)}</span>` : ''}
  </button></li>`;
}

// ---------- Entry form ----------
const form = $('entryForm');
const memberSearch = $('memberSearch');
const memberResults = $('memberResults');

function whoValue() {
  return form.querySelector('input[name="who"]:checked').value;
}
function setWho(value) {
  form.querySelectorAll('input[name="who"]').forEach((r) => (r.checked = r.value === value));
  $('whoMember').hidden = value !== 'member';
  $('whoOther').hidden = value !== 'other';
}
form.querySelectorAll('input[name="who"]').forEach((r) => r.addEventListener('change', () => setWho(whoValue())));

function updateCalc() {
  const { q, p } = calcCols();
  const amount = $('entryAmount');
  if (q && p) {
    const qv = num(form.querySelector(`[data-col="${q.id}"]`)?.value);
    const pv = num(form.querySelector(`[data-col="${p.id}"]`)?.value);
    amount.readOnly = true;
    amount.value = Number.isFinite(qv * pv) && qv && pv ? money(Math.round(qv * pv * 100) / 100) : '';
    $('amountHint').textContent = `Worked out as ${q.name} × ${p.name}.`;
  } else {
    amount.readOnly = false;
    $('amountHint').textContent = '';
  }
}
$('extraFields').addEventListener('input', updateCalc);

function openEntryDialog({ entry = null, member = null, amount = '' } = {}) {
  state.editingId = entry ? entry.id : null;
  const income = isIncome();
  $('entryTitle').textContent = entry
    ? (income ? 'Edit payment' : 'Edit item')
    : (income ? 'Record payment' : 'Add item');

  $('whoBlock').hidden = !income;
  $('itemBlock').hidden = income;

  if (income) {
    const isOther = entry && !entry.member_id;
    setWho(isOther ? 'other' : 'member');
    state.memberId = entry?.member_id || member?.id || null;
    memberSearch.value = entry?.full_name || member?.full_name || '';
    $('entryFrom').value = isOther ? entry.description : '';
  } else {
    $('entryItem').value = entry?.description || '';
  }
  memberResults.innerHTML = '';

  $('entryDate').value = entry ? entry.entry_date : todayISO();
  const extra = entry?.extra || {};
  $('extraFields').innerHTML = activeCols().map((c) => {
    const v = extra[c.id];
    const shown = v === undefined || v === null ? '' : (NUMERIC.includes(c.col_type) ? money(v) : v);
    return `<div>
      <label>${escapeHtml(c.name)}${c.col_type === 'money' || c.col_type === 'unit_price' ? ' (₦)' : ''}</label>
      <input data-col="${c.id}" ${NUMERIC.includes(c.col_type) ? 'inputmode="decimal"' : 'maxlength="200"'}
             value="${escapeHtml(shown)}" />
    </div>`;
  }).join('');

  $('entryAmount').value = entry ? money(entry.amount) : money(amount);
  $('entryNote').value = entry?.note || '';
  $('entryError').hidden = true;
  updateCalc();
  $('entryDialog').showModal();
  (income && !state.memberId && whoValue() === 'member' ? memberSearch : $('entryDate')).focus();
}

memberSearch.addEventListener('input', debounce(async () => {
  state.memberId = null;
  const q = memberSearch.value.trim().replace(/\s+/g, ' ');
  if (!q) { memberResults.innerHTML = ''; return; }
  const people = await searchPeople(q);
  const exact = people.some((m) => m.full_name.toLowerCase() === q.toLowerCase());
  memberResults.innerHTML = people.map((m) => personButton(m, 'data-member')).join('')
    + (exact ? '' : `
      <li><button type="button" class="add-new" data-new-person="member">+ Add “${escapeHtml(q)}” as a church member</button></li>
      <li><button type="button" class="add-new" data-new-person="non">+ Add “${escapeHtml(q)}” as a non-member</button></li>`);
}, 250));

memberResults.addEventListener('click', async (e) => {
  const pick = e.target.closest('[data-member]');
  if (pick) {
    state.memberId = Number(pick.dataset.member);
    memberSearch.value = pick.dataset.name;
    memberResults.innerHTML = '';
    return;
  }
  const add = e.target.closest('[data-new-person]');
  if (!add) return;
  const name = memberSearch.value.trim();
  try {
    const m = await api('/api/members', {
      method: 'POST',
      body: { full_name: name, is_member: add.dataset.newPerson === 'member', force: add.hasAttribute('data-force') },
    });
    toast(`“${m.full_name}” added.`);
    state.memberId = m.id;
    memberSearch.value = m.full_name;
    memberResults.innerHTML = '';
  } catch (err) {
    if (err.status === 409 && err.data.duplicates) {
      memberResults.innerHTML = '<li class="warn small">Similar names already exist. Is it one of these?</li>'
        + err.data.duplicates.map((d) => personButton(d, 'data-member')).join('')
        + `<li><button type="button" class="add-new" data-new-person="${add.dataset.newPerson}" data-force>
             No, add “${escapeHtml(name)}” as a new person</button></li>`;
    } else {
      $('entryError').textContent = err.message;
      $('entryError').hidden = false;
    }
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('entryError');
  err.hidden = true;
  const income = isIncome();

  const extra = {};
  form.querySelectorAll('[data-col]').forEach((input) => { extra[input.dataset.col] = input.value; });

  const body = {
    purpose_id: purposeId,
    amount: $('entryAmount').value,
    note: $('entryNote').value,
    extra,
  };

  if (income) {
    body.paid_on = $('entryDate').value;
    if (whoValue() === 'member') {
      if (!state.memberId) {
        err.textContent = 'Choose a person from the list.';
        err.hidden = false;
        return;
      }
      body.member_id = state.memberId;
    } else {
      body.description = $('entryFrom').value;
    }
  } else {
    body.spent_on = $('entryDate').value;
    body.description = $('entryItem').value;
  }

  const base = income ? '/api/payments' : '/api/expenses';
  $('saveEntryBtn').disabled = true;
  try {
    if (state.editingId) {
      await api(`${base}/${state.editingId}`, { method: 'PUT', body });
      toast('Saved.');
    } else {
      await api(base, { method: 'POST', body });
      toast(income ? 'Payment recorded.' : 'Item added.');
    }
    $('entryDialog').close();
    load();
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    $('saveEntryBtn').disabled = false;
  }
});

$('addEntryBtn').addEventListener('click', () =>
  openEntryDialog({ amount: tracked() && perPerson() ? perPerson() : '' })
);

// ---------- Who should pay: add / remove ----------
const listSearch = $('listSearch');
const listResults = $('listResults');

listSearch.addEventListener('input', debounce(async () => {
  const q = listSearch.value.trim().replace(/\s+/g, ' ');
  if (!q) { listResults.innerHTML = ''; return; }
  const onList = new Set(state.data.list.map((m) => m.id));
  const people = (await searchPeople(q)).filter((m) => !onList.has(m.id));
  const exact = people.some((m) => m.full_name.toLowerCase() === q.toLowerCase());
  listResults.innerHTML = people.map((m) => personButton(m, 'data-list-add')).join('')
    + (exact ? '' : `<li><button type="button" class="add-new" data-list-new>+ Add “${escapeHtml(q)}” as a non-member</button></li>`);
}, 250));

listResults.addEventListener('click', async (e) => {
  const pick = e.target.closest('[data-list-add]');
  const addNew = e.target.closest('[data-list-new]');
  if (!pick && !addNew) return;
  const name = listSearch.value.trim();
  try {
    const body = pick
      ? { member_id: Number(pick.dataset.listAdd) }
      : { full_name: name, force: addNew.hasAttribute('data-force') };
    const r = await api(`/api/purposes/${purposeId}/list`, { method: 'POST', body });
    toast(`${r.member.full_name} added to the list.`);
    listSearch.value = '';
    listResults.innerHTML = '';
    load();
  } catch (err) {
    if (err.status === 409 && err.data.duplicates) {
      listResults.innerHTML = '<li class="warn small">Similar names already exist. Is it one of these?</li>'
        + err.data.duplicates.map((d) => personButton(d, 'data-list-add')).join('')
        + `<li><button type="button" class="add-new" data-list-new data-force>No, add “${escapeHtml(name)}” as a new person</button></li>`;
    } else {
      toast(err.message);
    }
  }
});

$('addAllBtn').addEventListener('click', async () => {
  try {
    const r = await api(`/api/purposes/${purposeId}/list/add-all`, { method: 'POST' });
    toast(r.added ? `${r.added} member${r.added === 1 ? '' : 's'} added.` : 'All church members are already on the list.');
    load();
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Columns ----------
function renderColumns() {
  const cols = state.data.columns;
  const active = cols.filter((c) => !c.removed);
  const removed = cols.filter((c) => c.removed);
  $('baseColsNote').textContent = isIncome() ? 'Name / From, Date and Amount' : 'Item, Date and Amount';

  $('colList').innerHTML = active.length
    ? active.map((c) => `<li>
        <span><span class="strong">${escapeHtml(c.name)}</span> <span class="muted small">${TYPE_LABEL[c.col_type]}</span></span>
        <span>
          <button type="button" class="btn btn-small btn-outline" data-col-rename="${c.id}">Rename</button>
          <button type="button" class="btn btn-small btn-outline" data-col-remove="${c.id}">Remove</button>
        </span>
      </li>`).join('')
    : '<li class="muted small">No extra columns yet.</li>';

  $('removedWrap').hidden = !removed.length;
  $('removedList').innerHTML = removed.map((c) => `<li>
      <span><span class="strong">${escapeHtml(c.name)}</span> <span class="muted small">${TYPE_LABEL[c.col_type]}</span></span>
      <button type="button" class="btn btn-small btn-outline" data-col-restore="${c.id}">Bring back</button>
    </li>`).join('');
}

async function columnAction(fn) {
  $('colError').hidden = true;
  try {
    await fn();
    await load();
    renderColumns();
  } catch (err) {
    $('colError').textContent = err.message;
    $('colError').hidden = false;
  }
}

$('columnsBtn').addEventListener('click', () => {
  if (!state.data) return;
  renderColumns();
  $('newColName').value = '';
  $('colError').hidden = true;
  $('columnsDialog').showModal();
});

$('addColBtn').addEventListener('click', () => columnAction(async () => {
  await api(`/api/purposes/${purposeId}/columns`, {
    method: 'POST',
    body: { name: $('newColName').value, col_type: $('newColType').value },
  });
  $('newColName').value = '';
  toast('Column added.');
}));

$('columnsDialog').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.colRename) {
    const col = state.data.columns.find((c) => c.id === Number(b.dataset.colRename));
    const name = prompt('New name for this column:', col.name);
    if (name === null || !name.trim() || name.trim() === col.name) return;
    columnAction(() => api(`/api/purposes/${purposeId}/columns/${col.id}`, { method: 'PUT', body: { name } }));
  } else if (b.dataset.colRemove) {
    const col = state.data.columns.find((c) => c.id === Number(b.dataset.colRemove));
    if (!confirm(`Remove the “${col.name}” column? Its values are kept, and you can bring it back later.`)) return;
    columnAction(() => api(`/api/purposes/${purposeId}/columns/${col.id}/remove`, { method: 'POST' }));
  } else if (b.dataset.colRestore) {
    columnAction(() => api(`/api/purposes/${purposeId}/columns/${b.dataset.colRestore}/restore`, { method: 'POST' }));
  }
});

// ---------- Row buttons ----------
async function cancelEntry(id) {
  const label = isIncome() ? 'payment' : 'item';
  const reason = prompt(`Why are you cancelling this ${label}?\n(It will be removed from the totals but kept in the history.)`);
  if (reason === null) return;
  if (!reason.trim()) return toast('A reason is required to cancel.');
  try {
    await api(`/api/${isIncome() ? 'payments' : 'expenses'}/${id}/cancel`, { method: 'POST', body: { reason } });
    toast(`${label[0].toUpperCase()}${label.slice(1)} cancelled.`);
    load();
  } catch (err) {
    toast(err.message);
  }
}

document.querySelector('main').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || !state.data) return;

  if (b.dataset.editEntry) {
    openEntryDialog({ entry: state.data.entries.find((x) => x.id === Number(b.dataset.editEntry)) });
  } else if (b.dataset.cancelEntry) {
    cancelEntry(b.dataset.cancelEntry);
  } else if (b.dataset.pay) {
    const m = state.data.list.find((x) => x.id === Number(b.dataset.pay));
    openEntryDialog({ member: m, amount: perPerson() ? perPerson() - Number(m.paid) : '' });
  } else if (b.dataset.listRemove) {
    const m = state.data.list.find((x) => x.id === Number(b.dataset.listRemove));
    if (!confirm(`Remove ${m.full_name} from this purpose's list? They won't be expected to pay for it.`)) return;
    try {
      await api(`/api/purposes/${purposeId}/list/${m.id}`, { method: 'DELETE' });
      toast(`${m.full_name} removed from the list.`);
      load();
    } catch (err) {
      toast(err.message);
    }
  }
});

load();
