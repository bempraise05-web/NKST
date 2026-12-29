initTopbar();

const $ = (id) => document.getElementById(id);

// "2026-12-21T09:15:00Z" -> "21 Dec, 10:15"
function fmtWhen(ts) {
  return new Date(ts).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

// Turn one history entry into a plain sentence
function describe(a) {
  const n = a.new_data || {};
  const o = a.old_data || {};
  const member = escapeHtml(a.member_name || o.full_name || 'a member');
  const purpose = escapeHtml(a.purpose_name || n.name || o.name || 'a purpose');

  switch (`${a.table_name}:${a.action}`) {
    case 'payments:create':
      return `Payment of <b>${naira(n.amount)}</b> from ${a.member_name ? member : escapeHtml(n.description || 'someone')} for ${purpose}`;
    case 'payments:update':
      return `Edited payment from ${member} for ${purpose}`
        + (o.amount !== n.amount ? ` (${naira(o.amount)} → <b>${naira(n.amount)}</b>)` : '');
    case 'payments:cancel':
      return `Cancelled payment of <b>${naira(o.amount)}</b> from ${member} for ${purpose}`
        + (n.cancel_reason ? ` <span class="muted">– ${escapeHtml(n.cancel_reason)}</span>` : '');

    case 'expenses:create':
      return `Spent <b>${naira(n.amount)}</b> on ${escapeHtml(n.description)} for ${purpose}`;
    case 'expenses:update':
      return `Edited spending “${escapeHtml(n.description)}” for ${purpose}`
        + (o.amount !== n.amount ? ` (${naira(o.amount)} → <b>${naira(n.amount)}</b>)` : '');
    case 'expenses:cancel':
      return `Cancelled spending “${escapeHtml(o.description)}” (${naira(o.amount)}) for ${purpose}`
        + (n.cancel_reason ? ` <span class="muted">– ${escapeHtml(n.cancel_reason)}</span>` : '');

    case 'members:create':
      return `Added member ${escapeHtml(n.full_name)}`;
    case 'members:update':
      return o.full_name !== n.full_name
        ? `Renamed member ${escapeHtml(o.full_name)} → ${escapeHtml(n.full_name)}`
        : `Edited member ${escapeHtml(n.full_name)}`;
    case 'members:merge':
      return `Merged ${escapeHtml(o.full_name)} into ${escapeHtml(n.merged_into_name)}`;

    case 'purpose_members:add':
      return n.all_members
        ? `Added ${n.added} member${n.added === 1 ? '' : 's'} to the list for ${purpose}`
        : `Added ${escapeHtml(n.full_name || a.member_name || 'a person')} to the list for ${purpose}`;
    case 'purpose_members:remove':
      return `Removed ${escapeHtml(o.full_name || 'a person')} from the list for ${purpose}`;
    case 'purpose_columns:add':
      return `Added column “${escapeHtml(n.name)}” to ${purpose}`;
    case 'purpose_columns:update':
      return `Renamed column ${escapeHtml(o.name)} → ${escapeHtml(n.name)} in ${purpose}`;
    case 'purpose_columns:remove':
      return `Removed column “${escapeHtml(o.name)}” from ${purpose}`;

    case 'purposes:create':
      return `New purpose ${escapeHtml(n.name)}`;
    case 'purposes:update':
      if (n.status && !n.name) return `${n.status === 'closed' ? 'Closed' : 'Reopened'} purpose ${purpose}`;
      return o.name !== n.name
        ? `Renamed purpose ${escapeHtml(o.name)} → ${escapeHtml(n.name)}`
        : `Edited purpose ${escapeHtml(n.name)}`;

    default:
      return `${a.action} on ${a.table_name}`;
  }
}

async function load() {
  try {
    const { totals: t, purposes, activity } = await api('/api/dashboard');

    $('asOf').textContent = `As of ${new Date().toLocaleString('en-GB', {
      day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
    })}`;

    const balance = Number(t.total_collected) - Number(t.total_spent);
    $('tCollected').textContent = naira(t.total_collected);
    $('tSpent').textContent = naira(t.total_spent);
    $('tBalance').textContent = naira(balance);
    $('tBalance').classList.toggle('neg', balance < 0);
    $('tMembers').textContent = t.member_count;
    $('tPurposes').textContent = `${t.open_purposes} open · ${t.closed_purposes} closed purposes`;

    // Open purposes
    $('purposeList').innerHTML = purposes.length
      ? purposes.map((p) => {
        const income = p.kind === 'income';
        const target = Number(p.effective_target) || 0;
        const collected = Number(income ? p.total_collected : p.total_spent);
        const pct = target > 0 ? (collected / target) * 100 : null;
        return `
        <a class="purpose-card" href="/purposes/${p.id}">
          <div class="strong">${escapeHtml(p.name)}</div>
          <div class="small muted">Started ${fmtDate(p.start_date || p.created_at)}</div>
          ${pct !== null
            ? `<div class="bar"><span style="width:${Math.min(pct, 100)}%"></span></div>
               <div class="small"><b>${pct.toFixed(0)}%</b> of ${income ? '' : 'budget '}${naira(target)}</div>`
            : ''}
          <div class="small">${income ? 'Collected' : 'Spent'} <b>${naira(collected)}</b>
            <span class="badge badge-${p.kind}">${income ? 'Income' : 'Expenditure'}</span></div>
          ${p.track_members ? `<div class="small muted">${p.paid_members} paid · ${p.member_total - p.paid_members} yet to pay</div>` : ''}
        </a>`;
      }).join('')
      : '<p class="muted">No open purposes. <a href="/purposes">Create one</a>.</p>';

    // Recent activity
    $('activity').innerHTML = activity.length
      ? activity.map((a) => `
        <li>
          <div>${describe(a)}</div>
          <div class="small muted">${fmtWhen(a.changed_at)}${a.admin_name ? ` · by ${escapeHtml(a.admin_name)}` : ''}</div>
        </li>`).join('')
      : '<li class="muted">Nothing recorded yet.</li>';
  } catch (err) {
    $('asOf').textContent = err.message;
  }
}

load();
