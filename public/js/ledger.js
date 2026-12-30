initTopbar();
document.getElementById('printBtn').addEventListener('click', () => window.print());

const $ = (id) => document.getElementById(id);
const num = (n) => Number(n).toLocaleString('en-NG');

async function load() {
  try {
    const { purposes, people, cells } = await api('/api/ledger');
    const map = new Map(cells.map((c) => [`${c.member_id}-${c.purpose_id}`, c]));
    const totals = purposes.map(() => 0);

    $('head').innerHTML = `<tr><th>S/N</th><th>Name</th>
      ${purposes.map((p) => `<th class="num">${escapeHtml(p.name)}</th>`).join('')}
      <th class="num">Total</th></tr>`;

    $('rows').innerHTML = people.map((m, i) => {
      let rowTotal = 0;
      const tds = purposes.map((p, j) => {
        const c = map.get(`${m.id}-${p.id}`);
        if (!c) return '<td class="num muted">—</td>';
        const paid = Number(c.paid);
        const balance = c.due ? Number(c.due) - paid : 0;
        rowTotal += paid;
        totals[j] += paid;
        return `<td class="num">${paid ? num(paid) : ''}${balance > 0 ? `<small>owes ${num(balance)}</small>` : ''}</td>`;
      }).join('');
      return `<tr><td>${i + 1}</td><td>${escapeHtml(m.full_name)}</td>${tds}<td class="num strong">${num(rowTotal)}</td></tr>`;
    }).join('');

    $('foot').innerHTML = `<tr><td></td><td>TOTAL</td>
      ${totals.map((t) => `<td class="num">${num(t)}</td>`).join('')}
      <td class="num">${num(totals.reduce((a, b) => a + b, 0))}</td></tr>`;

    $('info').textContent = `${people.length} people · amounts in ₦ · as at ${fmtDate(todayISO())}`;
  } catch (err) {
    $('info').textContent = err.message;
  }
}

load();