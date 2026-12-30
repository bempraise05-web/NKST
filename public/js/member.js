initTopbar();

const $ = (id) => document.getElementById(id);
const emptyRow = (text) => `<tr><td colspan="4" class="empty">${text}</td></tr>`;

async function load() {
  try {
    const id = window.location.pathname.split('/').pop();
    const { member, dues, payments } = await api(`/api/members/${encodeURIComponent(id)}/statement`);

    const paid = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const owing = dues.reduce((sum, d) => sum + (d.balance || 0), 0);

    document.title = `${member.full_name} · NKST Records`;
    $('name').textContent = member.full_name;
    $('info').textContent = [
      member.is_member ? 'Member' : 'Non-member',
      member.phone,
      `Total paid: ${naira(paid)}`,
      `Yet to pay: ${naira(owing)}`,
    ].filter(Boolean).join(' · ');

    $('dues').innerHTML = dues.map((d) => `
      <tr>
        <td><a href="/purposes/${d.id}">${escapeHtml(d.name)}</a>${d.status === 'closed' ? ' <span class="muted small">(closed)</span>' : ''}</td>
        <td class="num">${d.due ? naira(d.due) : 'Any amount'}</td>
        <td class="num">${naira(d.paid)}</td>
        <td class="num ${d.settled ? '' : 'neg'}">${d.settled ? 'Settled' : d.due ? naira(d.balance) : 'Not yet paid'}</td>
      </tr>`).join('') || emptyRow('Not on any payment list.');

    $('payments').innerHTML = payments.map((p) => `
      <tr>
        <td>${fmtDate(p.paid_on)}</td>
        <td>${escapeHtml(p.purpose_name)}</td>
        <td>${escapeHtml([p.description, p.note].filter(Boolean).join(' · ') || '—')}</td>
        <td class="num">${naira(p.amount)}</td>
      </tr>`).join('') || emptyRow('No payments yet.');
  } catch (err) {
    $('name').textContent = err.message;
  }
}

load();