initTopbar();

const state = { q: '', purposes: new Map(), editingId: null };
const $ = (id) => document.getElementById(id);
const money = (v) => (v ? Number(v).toLocaleString('en-NG') : '');

function bar(pct) {
  return `<div class="bar"><span style="width:${Math.min(Math.max(pct, 0), 100)}%"></span></div>`;
}

function nameCell(p) {
  return `
    <div class="strong">${escapeHtml(p.name)}
      ${p.status === 'closed' ? '<span class="badge">Closed</span>' : ''}
    </div>
    <div class="muted small">Started ${fmtDate(p.start_date || p.created_at)}</div>
    ${p.track_members && p.amount_per_member
      ? `<div class="muted small">${naira(p.amount_per_member)} per person</div>` : ''}`;
}

function actionsCell(p) {
  return `
    <button class="btn btn-small btn-outline" data-edit="${p.id}">Edit</button>
    <button class="btn btn-small btn-outline" data-toggle="${p.id}">${p.status === 'open' ? 'Close' : 'Reopen'}</button>`;
}

function incomeRow(p) {
  const target = Number(p.effective_target) || 0;
  const collected = Number(p.total_collected);
  let progress = '';
  if (target > 0) {
    const pct = (collected / target) * 100;
    progress += `${bar(pct)}<div class="small"><strong>${pct.toFixed(0)}%</strong> of ${naira(target)}</div>`;
  }
  if (p.track_members) {
    progress += `<div class="small muted">${p.paid_members} paid · ${p.member_total - p.paid_members} yet to pay</div>`;
  }
  return `
    <tr class="row-link ${p.status === 'closed' ? 'row-closed' : ''}" data-open="${p.id}">
      <td>${nameCell(p)}</td>
      <td class="money">
        <div class="strong">${naira(collected)}</div>
        <div class="muted small">${p.payment_count} payment${p.payment_count === 1 ? '' : 's'}</div>
      </td>
      <td class="progress-cell">${progress || '<span class="muted small">—</span>'}</td>
      <td class="actions">${actionsCell(p)}</td>
    </tr>`;
}

function expenseRow(p) {
  const budget = Number(p.target_amount) || 0;
  const spent = Number(p.total_spent);
  let budgetCell = '<span class="muted small">No budget set</span>';
  if (budget > 0) {
    const pct = (spent / budget) * 100;
    const left = budget - spent;
    budgetCell = `${bar(pct)}
      <div class="small"><strong>${pct.toFixed(0)}%</strong> of ${naira(budget)} used</div>
      <div class="small ${left < 0 ? 'neg' : 'muted'}">${left >= 0 ? `${naira(left)} left` : `Over by ${naira(-left)}`}</div>`;
  }
  return `
    <tr class="row-link ${p.status === 'closed' ? 'row-closed' : ''}" data-open="${p.id}">
      <td>${nameCell(p)}</td>
      <td class="money">
        <div class="strong">${naira(spent)}</div>
        <div class="muted small">${p.expense_count} item${p.expense_count === 1 ? '' : 's'}</div>
      </td>
      <td class="progress-cell">${budgetCell}</td>
      <td class="actions">${actionsCell(p)}</td>
    </tr>`;
}

// ---------- List ----------
async function load() {
  try {
    const data = await api(`/api/purposes?q=${encodeURIComponent(state.q)}`);
    state.purposes = new Map(data.purposes.map((p) => [p.id, p]));

    const income = data.purposes.filter((p) => p.kind === 'income');
    const expense = data.purposes.filter((p) => p.kind === 'expenditure');
    const empty = (what) => `<tr><td colspan="4" class="empty">${
      state.q ? 'No match.' : `No ${what} purposes yet.`}</td></tr>`;

    $('incomeRows').innerHTML = income.length ? income.map(incomeRow).join('') : empty('income');
    $('expenseRows').innerHTML = expense.length ? expense.map(expenseRow).join('') : empty('expenditure');

    const totalIn = income.reduce((s, p) => s + Number(p.total_collected), 0);
    const totalOut = expense.reduce((s, p) => s + Number(p.total_spent), 0);
    $('incomeTotal').textContent = `· ${naira(totalIn)}`;
    $('expenseTotal').textContent = `· ${naira(totalOut)}`;
    $('summary').innerHTML = `Income ${naira(totalIn)} · Expenditure ${naira(totalOut)} · `
      + `<strong class="${totalIn - totalOut < 0 ? 'neg' : ''}">Balance ${naira(totalIn - totalOut)}</strong>`;
  } catch (err) {
    $('summary').textContent = err.message;
  }
}

$('search').addEventListener('input', debounce((e) => {
  state.q = e.target.value.trim();
  load();
}));

document.querySelector('main').addEventListener('click', async (e) => {
  const newBtn = e.target.closest('[data-new]');
  if (newBtn) return openPurposeDialog(null, newBtn.dataset.new);

  const editBtn = e.target.closest('[data-edit]');
  if (editBtn) return openPurposeDialog(state.purposes.get(Number(editBtn.dataset.edit)));

  const toggleBtn = e.target.closest('[data-toggle]');
  if (toggleBtn) {
    const p = state.purposes.get(Number(toggleBtn.dataset.toggle));
    const next = p.status === 'open' ? 'closed' : 'open';
    const question = next === 'closed'
      ? `Close “${p.name}”? No new entries can be added until it is reopened.`
      : `Reopen “${p.name}”?`;
    if (!confirm(question)) return;
    try {
      await api(`/api/purposes/${p.id}/status`, { method: 'POST', body: { status: next } });
      toast(next === 'closed' ? 'Purpose closed.' : 'Purpose reopened.');
      load();
    } catch (err) {
      toast(err.message);
    }
    return;
  }

  const row = e.target.closest('[data-open]');
  if (row) window.location.href = `/purposes/${row.dataset.open}`;
});

// ---------- Add / edit ----------
const form = $('purposeForm');

function currentKind() {
  return form.querySelector('input[name="kind"]:checked').value;
}

// Show the fields that fit income or expenditure
function updateFormForKind() {
  const income = currentKind() === 'income';
  $('trackBlock').hidden = !income;
  $('perMemberBlock').hidden = !(income && form.track_members.checked);
  $('targetLabel').textContent = income ? 'Target (₦)' : 'Budget (₦)';
  form.name.placeholder = income ? 'e.g. Church Roof Levy 2027' : 'e.g. Christmas Decorations';
}

form.querySelectorAll('input[name="kind"]').forEach((r) => r.addEventListener('change', updateFormForKind));
form.track_members.addEventListener('change', updateFormForKind);

function openPurposeDialog(p = null, kind = 'income') {
  state.editingId = p ? p.id : null;
  const k = p ? p.kind : kind;
  $('purposeDialogTitle').textContent = p
    ? `Edit ${k === 'income' ? 'income' : 'expenditure'} purpose`
    : `New ${k === 'income' ? 'income' : 'expenditure'} purpose`;

  form.querySelectorAll('input[name="kind"]').forEach((r) => {
    r.checked = r.value === k;
    r.disabled = !!p;
  });
  $('kindLocked').hidden = !p;

  form.name.value = p?.name || '';
  form.description.value = p?.description || '';
  form.track_members.checked = p ? !!p.track_members : false;
  form.amount_per_member.value = money(p?.amount_per_member);
  form.target_amount.value = money(p?.target_amount);
  form.start_date.value = p?.start_date || (p ? '' : todayISO());
  form.end_date.value = p?.end_date || '';
  $('purposeError').hidden = true;
  updateFormForKind();
  $('purposeDialog').showModal();
  form.name.focus();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    kind: currentKind(),
    name: form.name.value,
    description: form.description.value,
    track_members: form.track_members.checked,
    amount_per_member: form.amount_per_member.value,
    target_amount: form.target_amount.value,
    start_date: form.start_date.value,
    end_date: form.end_date.value,
  };
  $('purposeError').hidden = true;
  $('saveBtn').disabled = true;

  try {
    if (state.editingId) {
      await api(`/api/purposes/${state.editingId}`, { method: 'PUT', body });
      toast('Purpose updated.');
      $('purposeDialog').close();
      load();
    } else {
      const created = await api('/api/purposes', { method: 'POST', body });
      window.location.href = `/purposes/${created.id}`;
    }
  } catch (err) {
    $('purposeError').textContent = err.message;
    $('purposeError').hidden = false;
  } finally {
    $('saveBtn').disabled = false;
  }
});

load();
