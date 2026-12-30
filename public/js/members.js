initTopbar();

const state = { page: 1, q: '', type: 'member', members: new Map(), editingId: null, mergeSource: null, mergeTargetId: null };

const $ = (id) => document.getElementById(id);
const rows = $('rows');

// ---------- List ----------
async function load() {
  try {
    const data = await api(`/api/members?q=${encodeURIComponent(state.q)}&page=${state.page}&type=${state.type}`);
    state.members = new Map(data.members.map((m) => [m.id, m]));

    if (!data.members.length) {
      rows.innerHTML = `<tr><td colspan="3" class="empty">${
        state.q ? 'Nobody matches your search.'
          : state.type === 'non' ? 'No non-members yet.' : 'No members yet. Click “+ Add member” to start.'
      }</td></tr>`;
    } else {
      rows.innerHTML = data.members.map((m) => `
        <tr>
          <td>
            <div class="strong"><a href="/members/${m.id}">${escapeHtml(m.full_name)}</a></div>
            ${m.notes ? `<div class="muted small">${escapeHtml(m.notes)}</div>` : ''}
          </td>
          <td>${escapeHtml(m.phone || '—')}</td>
          <td class="actions">
            <button class="btn btn-small btn-outline" data-edit="${m.id}">Edit</button>
            <button class="btn btn-small btn-outline" data-merge="${m.id}">Merge</button>
          </td>
        </tr>`).join('');
    }

    const from = data.total ? (data.page - 1) * data.limit + 1 : 0;
    const to = Math.min(data.page * data.limit, data.total);
    const word = state.type === 'non' ? 'non-member' : 'member';
    $('summary').textContent = `${data.total} ${word}${data.total === 1 ? '' : 's'}${state.q ? ' found' : ''}`;
    $('pageInfo').textContent = data.total ? `${from}–${to} of ${data.total}` : '';
    $('prevBtn').disabled = data.page <= 1;
    $('nextBtn').disabled = to >= data.total;
  } catch (err) {
    rows.innerHTML = `<tr><td colspan="3" class="error">${escapeHtml(err.message)}</td></tr>`;
  }
}

$('search').addEventListener('input', debounce((e) => {
  state.q = e.target.value.trim();
  state.page = 1;
  load();
}));
$('typeTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-type]');
  if (!btn) return;
  state.type = btn.dataset.type;
  state.page = 1;
  $('typeTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
  load();
});
$('prevBtn').addEventListener('click', () => { state.page--; load(); });
$('nextBtn').addEventListener('click', () => { state.page++; load(); });

rows.addEventListener('click', (e) => {
  const editId = e.target.dataset.edit;
  const mergeId = e.target.dataset.merge;
  if (editId) openMemberDialog(state.members.get(Number(editId)));
  if (mergeId) openMergeDialog(state.members.get(Number(mergeId)));
});

// Close buttons in dialogs
document.querySelectorAll('[data-close]').forEach((btn) =>
  btn.addEventListener('click', () => btn.closest('dialog').close())
);

// ---------- Add / edit ----------
const memberForm = $('memberForm');

function openMemberDialog(member = null) {
  state.editingId = member ? member.id : null;
  $('memberDialogTitle').textContent = member ? 'Edit member' : 'Add member';
  memberForm.full_name.value = member?.full_name || '';
  memberForm.phone.value = member?.phone || '';
  memberForm.notes.value = member?.notes || '';
  memberForm.non_member.checked = member ? member.is_member === false : state.type === 'non';
  $('memberError').hidden = true;
  $('dupeBox').hidden = true;
  $('saveAnywayBtn').hidden = true;
  $('memberDialog').showModal();
  memberForm.full_name.focus();
}

async function saveMember(force = false) {
  const body = {
    full_name: memberForm.full_name.value,
    phone: memberForm.phone.value,
    notes: memberForm.notes.value,
    is_member: !memberForm.non_member.checked,
    force,
  };
  $('memberError').hidden = true;
  $('saveBtn').disabled = true;

  try {
    if (state.editingId) {
      await api(`/api/members/${state.editingId}`, { method: 'PUT', body });
      toast('Member updated.');
    } else {
      await api('/api/members', { method: 'POST', body });
      toast('Member added.');
    }
    $('memberDialog').close();
    load();
  } catch (err) {
    if (err.status === 409 && err.data.duplicates) {
      $('dupeList').innerHTML = err.data.duplicates
        .map((d) => `<li>${escapeHtml(d.full_name)}${d.phone ? ` · ${escapeHtml(d.phone)}` : ''}</li>`)
        .join('');
      $('dupeBox').hidden = false;
      $('saveAnywayBtn').hidden = false;
    } else {
      $('memberError').textContent = err.message;
      $('memberError').hidden = false;
    }
  } finally {
    $('saveBtn').disabled = false;
  }
}

$('addBtn').addEventListener('click', () => openMemberDialog());
memberForm.addEventListener('submit', (e) => { e.preventDefault(); saveMember(false); });
$('saveAnywayBtn').addEventListener('click', () => saveMember(true));

// ---------- Merge ----------
function openMergeDialog(member) {
  state.mergeSource = member;
  state.mergeTargetId = null;
  $('mergeSourceName').textContent = member.full_name;
  $('mergeSourceName2').textContent = member.full_name;
  $('mergeSearch').value = '';
  $('mergeResults').innerHTML = '';
  $('mergeError').hidden = true;
  $('mergeBtn').disabled = true;
  $('mergeDialog').showModal();
  $('mergeSearch').focus();
}

$('mergeSearch').addEventListener('input', debounce(async (e) => {
  const q = e.target.value.trim();
  state.mergeTargetId = null;
  $('mergeBtn').disabled = true;
  if (!q) { $('mergeResults').innerHTML = ''; return; }

  const data = await api(`/api/members?q=${encodeURIComponent(q)}&limit=8&type=all`);
  const options = data.members.filter((m) => m.id !== state.mergeSource.id);
  $('mergeResults').innerHTML = options.length
    ? options.map((m) => `
        <li><button type="button" data-target="${m.id}">
          <span class="strong">${escapeHtml(m.full_name)}</span>
          <span class="muted small">${escapeHtml(m.phone || '')} · ${m.payment_count} payments · ${naira(m.total_paid)}</span>
        </button></li>`).join('')
    : '<li class="muted small">No match.</li>';
}));

$('mergeResults').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-target]');
  if (!btn) return;
  state.mergeTargetId = Number(btn.dataset.target);
  $('mergeResults').querySelectorAll('button').forEach((b) => b.classList.toggle('selected', b === btn));
  $('mergeBtn').disabled = false;
});

$('mergeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.mergeTargetId) return;
  $('mergeBtn').disabled = true;
  try {
    const r = await api(`/api/members/${state.mergeSource.id}/merge`, {
      method: 'POST',
      body: { into_id: state.mergeTargetId },
    });
    $('mergeDialog').close();
    toast(`Merged “${r.merged}” into “${r.into}” (${r.payments_moved} payments moved).`);
    load();
  } catch (err) {
    $('mergeError').textContent = err.message;
    $('mergeError').hidden = false;
    $('mergeBtn').disabled = false;
  }
});

// ---------- Toast message ----------
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 3500);
}

load();
