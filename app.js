'use strict';
const APP_VERSION = '1.6';
const $ = s => document.querySelector(s);
const view = $('#view');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
};
const CALL_TYPES = ['Order', 'Rate', 'Stock', 'Dispatch', 'Billing', 'Other'];
const TYPES = [...CALL_TYPES, 'Mail', 'Reminder', 'To-do'];
const KINDS = ['Call', 'Mail', 'Reminder', 'To-do'];
const QUICK_TIMES = { '5 mins': 5, '10 mins': 10, '1 hour': 60, '24 hours': 1440 };
const QUICK_HINT = { 'To-do': 'Quick to-do for today', Call: 'Who called? (name and what they want)', Reminder: 'Remind me to…' };
const kind = x => x.type === 'Mail' ? 'Mail' : x.type === 'Reminder' ? 'Reminder' : x.type === 'To-do' || x.type === 'Task' ? 'To-do' : 'Call';
const S = { token: store.get('cl_token'), items: store.get('cl_items') || [], queue: store.get('cl_queue') || [],
  tab: 'home', filter: 'All', kind: 'All', q: '', show: 'All', type: '', from: '', to: '', found: null, qk: 'To-do', qm: '', busy: false, err: '', install: null,
  mail: store.get('cl_mail'), draft: null };

/* ---------- helpers ---------- */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ist = (ms = Date.now()) => new Date(ms + 19800000).toISOString();   // India time
/** Escapes text and turns web links in it into tappable links (shortened if long). */
function linkify(text) {
  return esc(text).replace(/\b(?:https?:\/\/|www\.)[^\s<]+/gi, m => {
    let url = m, tail = '';
    while (/[.,;:!?)\]'"]$/.test(url) && !(url.endsWith(')') && url.includes('('))) { tail = url.slice(-1) + tail; url = url.slice(0, -1); }
    const href = /^www\./i.test(url) ? 'https://' + url : url;
    const show = url.replace(/^https?:\/\//i, '');
    return `<a class="link" href="${href}" target="_blank" rel="noopener">${show.length > 45 ? show.slice(0, 42) + '…' : show}</a>${tail}`;
  });
}
const today = () => ist().slice(0, 10);
const now = () => ist().slice(0, 16).replace('T', ' ');
const dayPlus = n => ist(Date.now() + n * 864e5).slice(0, 10);
/** Next date of a repeating item. repeat is "Weekly|yyyy-mm-dd" (the first date). */
function nextDate(repeat, due) {
  const [every, first] = repeat.split('|');
  const after = due > today() ? due : today();
  const a = new Date(first + 'T00:00:00Z');
  for (let k = 0; k < 5000; k++) {
    const d = new Date(a);
    if (every === 'Monthly') {
      d.setUTCDate(1); d.setUTCMonth(a.getUTCMonth() + k);
      d.setUTCDate(Math.min(a.getUTCDate(), new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    } else d.setUTCDate(a.getUTCDate() + k * (every === 'Weekly' ? 7 : 1));
    const s = d.toISOString().slice(0, 10);
    if (s > after) return s;
  }
  return '';
}
const dmy = s => s ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` + (s.length > 10 ? s.slice(10) : '') : '';
function iso(t) {
  const x = String(t).trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (!x) return '';
  const d = new Date(Date.UTC(+x[3], x[2] - 1, +x[1]));
  return d.getUTCDate() === +x[1] && d.getUTCMonth() === x[2] - 1 ? d.toISOString().slice(0, 10) : '';
}
function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.className = '', 3500);
}
const on = (sel, fn, ev = 'click', root = document) => root.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => fn(el, e)));
document.addEventListener('input', e => {       // DD-MM-YYYY while typing
  if (!e.target.classList.contains('date') || (e.inputType || '').startsWith('delete')) return;
  const d = e.target.value.replace(/\D/g, '').slice(0, 8);
  e.target.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('-') + (d.length === 2 || d.length === 4 ? '-' : '');
});

/* ---------- server and sync ----------
   Every save goes to the phone first, then to the sheet. A change leaves the
   waiting list only when the sheet confirms it. */
async function api(action, data = {}) {
  let res, json;
  try {
    res = await fetch(window.APP_CONFIG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...data, action, token: S.token }) });
    json = await res.json();
  } catch (e) { throw new Error(navigator.onLine ? 'Could not reach the sheet.' : 'You are offline.'); }
  if (!json.ok) { const e = new Error(json.error); e.auth = json.auth; if (json.auth) logout(); throw e; }
  return json.data;
}
const persist = () => { store.set('cl_items', S.items); if (!store.set('cl_queue', S.queue)) toast('Phone storage is full', true); badge(); };
function upsert(list, x) { const i = list.findIndex(y => y.id === x.id); i < 0 ? list.push(x) : list[i] = x; }
function save(item, what) {
  item.updated = now();
  item.history = (item.history ? item.history + '\n' : '') + `${dmy(item.updated)} ${what}`;
  upsert(S.items, item);
  if (S.found) { const i = S.found.items.findIndex(y => y.id === item.id); if (i >= 0) S.found.items[i] = item; }
  S.queue.push({ n: Date.now() + Math.random(), item: { ...item } });
  persist(); draw(); sync();
}
async function sync() {
  if (S.busy || !S.token) return;
  S.busy = true; badge();
  let again = false;
  try {
    const sent = S.queue.filter(o => !o.error).slice(0, 25);
    const r = await api('sync', { ops: sent });
    S.queue = S.queue.filter(o => !r.done.includes(o.n));
    r.failed.forEach(f => { const o = S.queue.find(x => x.n === f.n); if (o) o.error = f.error; });
    const items = r.items;
    S.queue.forEach(o => upsert(items, o.item));          // keep what is not yet in the sheet
    if (r.warning) toast(r.warning, true);
    const changed = JSON.stringify(items) !== JSON.stringify(S.items);
    S.items = items; S.token = r.token; S.err = ''; store.set('cl_token', r.token);
    persist(); if (changed) draw();
    again = S.queue.some(o => !o.error);
  } catch (e) { S.err = e.message; }
  S.busy = false; badge();
  if (again) sync();
}
function badge() {
  const b = $('#sync'), bad = S.queue.filter(o => o.error).length, wait = S.queue.length - bad;
  b.className = bad ? 'bad' : wait ? 'wait' : '';
  b.textContent = bad ? `${bad} not saved` : wait ? `${navigator.onLine ? 'Saving' : 'Offline'} ${wait}` : S.busy ? 'Updating…' : S.err ? 'Offline' : '✓ Saved';
}

/* ---------- views ---------- */
const order = x => (x.due || '9999') + (x.priority === 'High' ? '0' : '1') + (x.time || '99:99') + x.logged;
const open = () => S.items.filter(x => x.status === 'Pending').sort((a, b) => order(a).localeCompare(order(b)));
const newest = list => list.slice().sort((a, b) => b.logged.localeCompare(a.logged));
const bucket = x => !x.due ? 'No date' : x.due < today() ? 'Overdue' : x.due === today() ? 'Today' : 'Upcoming';

function card(x) {
  const pending = x.status === 'Pending';
  const cls = pending ? { Overdue: 'late', Today: 'today', Upcoming: '', 'No date': '' }[bucket(x)] : x.status === 'Done' ? 'done' : '';
  const tel = x.phone.replace(/[^0-9+]/g, '');
  const wa = tel.replace(/\D/g, '').replace(/^0+/, '');
  return `<article class="card item ${cls}" data-id="${esc(x.id)}">
    <div class="line"><strong>${x.priority === 'High' ? '★ ' : ''}${linkify(x.name || (kind(x) === 'Call' ? 'No name' : x.note))}</strong><span class="tag">${esc(x.type)}${pending ? '' : ' · ' + esc(x.status)}</span></div>
    ${x.mailFrom && kind(x) === 'Mail' ? `<div class="muted">✉ ${esc(x.mailFrom)}</div>` : ''}
    ${x.note && (x.name || kind(x) === 'Call' || kind(x) === 'Mail') ? `<p>${linkify(x.note)}</p>` : ''}
    <div class="muted">${pending ? (x.due ? 'Due ' + dmy(x.due) + (x.time ? ' at ' + x.time : '') : 'No date') : x.closed ? 'Closed ' + dmy(x.closed) : ''}${x.repeat ? ' · ' + esc(x.repeat.split('|')[0]) : ''} · Added ${dmy(x.logged)}</div>
    <div class="acts">${pending ? '<button class="main" data-act="done">Done ✓</button>' + (x.type === 'Mail' && x.mailThread ? '<button data-act="reply">Reply</button>' : '') + '<button data-act="tomorrow">Tomorrow</button>' + (x.time && x.due <= today() ? '<button data-act="hour">+1 hour</button>' : '') : '<button data-act="reopen">Reopen</button>'}
      ${tel ? `<a href="tel:${tel}">Call</a><a href="https://wa.me/${wa.length === 10 ? '91' + wa : wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      ${x.mailThread ? `<a href="https://mail.google.com/mail/u/0/#all/${esc(x.mailThread)}" target="_blank" rel="noopener">Open mail</a>` : ''}
      <button data-act="edit">Edit</button></div>
    <details><summary>History</summary>${linkify(x.history)}</details></article>`;
}
const cards = (list, none) => list.length ? list.map(card).join('') : `<div class="card muted">${none}</div>`;

const PAGES = {
  home() {
    const o = open(), t = today();
    const late = o.filter(x => x.due && x.due < t), due = o.filter(x => x.due === t);
    const soon = o.filter(x => x.due > t && x.due <= dayPlus(7));
    const calls = S.items.filter(x => kind(x) === 'Call' && x.status !== 'Cancelled');
    const done = S.items.filter(x => x.status === 'Done' && x.closed.startsWith(t));
    const week = [6, 5, 4, 3, 2, 1, 0].map(n => { const d = dayPlus(-n); return [d, calls.filter(x => x.logged.startsWith(d)).length]; });
    const max = Math.max(1, ...week.map(w => w[1]));
    const byKind = KINDS.map(k => [k, o.filter(x => kind(x) === k).length]);
    const top = Math.max(1, ...byKind.map(a => a[1]));
    const tile = (cls, n, label, go) => `<button class="tile ${cls}" data-go="${go}"><b>${n}</b>${label}</button>`;
    return `<form class="row quick" id="quick"><input id="qt" placeholder="${QUICK_HINT[S.qk]}" autocomplete="off"><button class="main">Add</button><button type="button" class="newmail">✉ Mail</button></form>
      <div class="chips quickopts">${Object.keys(QUICK_HINT).map(k => `<button type="button" data-qk="${k}" class="${S.qk === k ? 'on' : ''}">${k}</button>`).join('')}<span class="sep"></span>${Object.keys(QUICK_TIMES).map(k => `<button type="button" data-qm="${k}" class="${S.qm === k ? 'on' : ''}">${k}</button>`).join('')}</div>
      <div class="tiles">${tile('red', late.length, 'Overdue', 'Overdue')}${tile('amber', due.length, 'Due today', 'Today')}
        ${tile('blue', calls.filter(x => x.logged.startsWith(t)).length, 'Calls today', 'calls')}${tile('green', done.length, 'Done today', 'done')}</div>
      <div class="cols"><section><h2>Do now</h2>${cards([...late, ...due], 'Nothing due. All clear.')}
      <h2>Next 7 days</h2>${cards(soon.slice(0, 8), 'Nothing planned.')}</section>
      <section><h2>Pending (${o.length})</h2><div class="card">${byKind.map(([k, n]) => `<div class="hbar"><span>${k}</span><span><i style="width:${n / top * 100}%"></i></span><b>${n}</b></div>`).join('')}</div>
      <h2>Calls, last 7 days</h2><div class="card bars">${week.map(([d, n]) => `<div>${n}<i style="height:${n / max * 75}%"></i>${d.slice(8)}-${d.slice(5, 7)}</div>`).join('')}</div></section></div>`;
  },
  tasks() {
    const o = open().filter(x => S.kind === 'All' || kind(x) === S.kind);
    const list = S.filter === 'All' ? o : o.filter(x => bucket(x) === S.filter);
    return `<div class="line"><h2>To do</h2>${S.kind === 'Mail' ? '<button class="newmail">✉ New mail</button>' : ''}</div><div class="chips">${['All', ...KINDS].map(k => `<button data-k="${k}" class="${S.kind === k ? 'on' : ''}">${k === 'All' ? 'Everything' : k + 's'}</button>`).join('')}</div>
      <div class="chips">${['All', 'Overdue', 'Today', 'Upcoming', 'No date'].map(f => `<button data-f="${f}" class="${S.filter === f ? 'on' : ''}">${f} ${f === 'All' ? o.length : o.filter(x => bucket(x) === f).length}</button>`).join('')}</div>${cards(list, 'Nothing here.')}`;
  },
  records() {
    return `<h2>Records and archive</h2><div class="card">
      <input id="q" placeholder="Search name, number or note" value="${esc(S.q)}">
      <div class="row"><select id="show">${['All', 'Pending', 'Done', 'Call only', 'Cancelled'].map(v => `<option ${S.show === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <select id="ty"><option value="">All types</option>${TYPES.map(v => `<option ${S.type === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="row"><input id="from" class="date" inputmode="numeric" placeholder="From DD-MM-YYYY" value="${esc(S.from)}"><input id="to" class="date" inputmode="numeric" placeholder="To DD-MM-YYYY" value="${esc(S.to)}"></div>
      <div class="row"><button id="older">Search whole sheet</button><button id="csv">Download for Excel</button></div></div><div id="list"></div>`;
  },
  more() {
    const bad = S.queue.filter(o => o.error);
    return `${bad.length ? `<h2>Not saved in the sheet</h2><div class="card">${bad.map(o => `<p>${esc(o.item.name || o.item.note)}: ${esc(o.error)}</p>`).join('')}<button id="retry">Try again</button></div>` : ''}
      <h2>Mail</h2><div class="card" id="mailbox"><span class="muted">Loading…</span></div>
      <h2>Change PIN</h2><form class="card" id="pf"><input id="np" type="password" inputmode="numeric" maxlength="6" placeholder="New 6 digit PIN" autocomplete="new-password"><button class="wide">Change PIN</button></form>
      <button class="wide" id="now">Refresh from sheet</button><button class="wide" id="inst">Install app on this phone</button><button class="wide" id="out">Log out</button>
      <p class="muted">Version ${APP_VERSION}. The phone keeps open items and the last 60 days. Everything stays in the sheet.</p>`;
  }
};

function filtered() {
  const from = iso(S.from), to = iso(S.to), q = S.q.toLowerCase();
  return newest(S.found ? S.found.items : S.items).filter(x => {
    const d = x.logged.slice(0, 10);
    return (S.show === 'All' || x.status === S.show) && (!S.type || x.type === S.type) && (!from || d >= from) && (!to || d <= to) &&
      (!q || (x.name + ' ' + x.phone + ' ' + x.note).toLowerCase().includes(q));
  });
}
function drawList() {
  const list = filtered(), box = $('#list');
  box.innerHTML = `<p class="muted">${list.length} entries${S.found ? ' from the whole sheet' + (S.found.total > 500 ? ' (latest 500, narrow the dates)' : '') : ''}</p>${cards(list.slice(0, 100), 'No entries.')}${list.length > 100 ? '<p class="muted">Showing 100. Search or filter to see the rest.</p>' : ''}`;
}
function download() {
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const rows = [['Added', 'Name', 'Phone', 'Type', 'Note', 'Due', 'Time', 'Repeat', 'Status', 'Closed'],
    ...filtered().map(x => [dmy(x.logged), x.name, x.phone, x.type, x.note, dmy(x.due), x.time || '', (x.repeat || '').split('|')[0], x.status, dmy(x.closed)])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = `todo-call-log-${dmy(today())}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function draw() {
  if (!S.token) return;
  // do not wipe a box the user is typing in
  if (view.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName) && (S.tab !== 'home' || $('#qt').value)) {
    if (S.tab === 'records') drawList();
    return;
  }
  view.innerHTML = PAGES[S.tab]();
  $('#nav').innerHTML = [['home', 'Dashboard'], ['tasks', 'To do'], ['records', 'Records'], ['more', 'More']].map(([k, n]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${n}</button>`).join('');
  on('[data-t]', el => go(el.dataset.t));
  on('[data-go]', el => {
    const g = el.dataset.go;
    S.kind = 'All';
    if (g === 'calls' || g === 'done') { Object.assign(S, { q: '', type: '', found: null, show: g === 'done' ? 'Done' : 'All', from: g === 'calls' ? dmy(today()) : '', to: '' }); go('records'); }
    else { S.filter = g; go('tasks'); }
  });
  on('[data-f]', el => { S.filter = el.dataset.f; draw(); });
  on('[data-k]', el => { S.kind = el.dataset.k; draw(); });
  on('.newmail', () => compose());
  // quick add options change only their buttons, so the typed text stays
  on('[data-qk]', el => {
    S.qk = el.dataset.qk;
    document.querySelectorAll('[data-qk]').forEach(b => b.classList.toggle('on', b === el));
    $('#qt').placeholder = QUICK_HINT[S.qk];
  });
  on('[data-qm]', el => {
    S.qm = S.qm === el.dataset.qm ? '' : el.dataset.qm;
    document.querySelectorAll('[data-qm]').forEach(b => b.classList.toggle('on', b.dataset.qm === S.qm));
  });
  on('#quick', (el, e) => {
    e.preventDefault();
    const text = $('#qt').value.trim();
    if (!text) return toast(S.qk === 'Call' ? 'Type who called' : 'Type what to do', true);
    if (S.qk === 'Reminder' && !S.qm) return toast('Pick when: 5 mins, 10 mins, 1 hour or 24 hours', true);
    const at = S.qm ? ist(Date.now() + QUICK_TIMES[S.qm] * 60000) : '';
    const call = S.qk === 'Call';
    save({ id: newId(), logged: now(), history: '', name: call ? text : '', phone: '', note: call ? '' : text, type: call ? 'Other' : S.qk,
      status: 'Pending', due: at ? at.slice(0, 10) : today(), time: at ? at.slice(11, 16) : '', repeat: '', priority: '', closed: '' }, 'added');
    toast(at ? `Saved. Alert at ${at.slice(11, 16)}${at.slice(0, 10) === today() ? '' : ' ' + dmy(at.slice(0, 10))}` : 'Added to today');
    $('#qt').value = ''; document.activeElement.blur();
    S.qk = 'To-do'; S.qm = ''; draw();
  }, 'submit');
  if (S.tab === 'records') {
    drawList();
    const read = () => { S.q = $('#q').value; S.show = $('#show').value; S.type = $('#ty').value; S.from = $('#from').value; S.to = $('#to').value; drawList(); };
    on('#q,#from,#to', () => { S.found = null; read(); }, 'input');
    on('#show,#ty', read, 'change');
    on('#csv', download);
    on('#older', async () => {
      try { S.found = await api('search', { q: S.q, from: iso(S.from), to: iso(S.to) }); S.queue.forEach(o => { if (S.found.items.some(x => x.id === o.item.id)) upsert(S.found.items, o.item); }); drawList(); }
      catch (e) { toast(e.message, true); }
    });
  }
  if (S.tab === 'more') {
    on('#pf', async (el, e) => {
      e.preventDefault();
      try { const r = await api('changePin', { pin: $('#np').value }); S.token = r.token; store.set('cl_token', r.token); el.reset(); toast('PIN changed'); }
      catch (err) { toast(err.message, true); }
    }, 'submit');
    drawMail();
    on('#retry', () => { S.queue.forEach(o => delete o.error); persist(); draw(); sync(); });
    on('#now', () => sync());
    on('#inst', install);
    on('#out', () => { if (!S.queue.length || confirm('Some entries are not in the sheet yet. They stay on this phone until you log in again. Log out?')) logout(); });
  }
}
function go(tab) { S.tab = tab; document.activeElement.blur(); draw(); window.scrollTo(0, 0); }

view.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  const x = { ...(S.items.find(i => i.id === id) || S.found.items.find(i => i.id === id)) };
  if (b.dataset.act === 'edit') return form(x);
  if (b.dataset.act === 'done') return x.type === 'Mail' && x.mailThread ? mailSheet(x, true) : done(x);
  if (b.dataset.act === 'reply') return mailSheet(x, false);
  if (b.dataset.act === 'hour') {
    const later = ist(Date.now() + 36e5);
    x.due = later.slice(0, 10); x.time = later.slice(11, 16); save(x, 'moved to ' + x.time); toast('Reminds again at ' + x.time);
  }
  if (b.dataset.act === 'tomorrow') { x.due = dayPlus(1); save(x, 'moved to ' + dmy(x.due)); toast('Moved to tomorrow'); }
  if (b.dataset.act === 'reopen') { x.status = 'Pending'; x.closed = ''; x.due = today(); save(x, 'reopened'); toast('Back in To do'); }
});

/* ---------- done, new and edit ---------- */
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function done(x) {
  x.status = 'Done'; x.closed = now();
  let next = '';
  if (x.repeat && x.due) {
    next = nextDate(x.repeat, x.due);
    const id = x.id.split('-')[0] + '-' + next.replace(/-/g, '');
    if (next && !S.items.some(i => i.id === id)) save({ ...x, id, status: 'Pending', closed: '', due: next, logged: now(), history: '' }, 'repeat');
  }
  save(x, 'done');
  toast(next ? 'Done. Next on ' + dmy(next) : 'Done. Moved to archive.');
}
function form(old, startKind = 'Call') {
  const x = old || { type: startKind === 'Call' ? 'Order' : startKind, name: '', phone: '', note: '', due: today(), time: '', repeat: '', priority: '', status: 'Pending' };
  let what = kind(x), type = what === 'Call' ? x.type : 'Order';
  const mailItem = what === 'Mail';
  let when = x.status !== 'Pending' ? 'None' : !x.due ? 'None' : x.due === today() ? 'Today' : x.due === dayPlus(1) ? 'Tomorrow' : 'Pick date';
  let every = x.repeat ? x.repeat.split('|')[0] : 'Once', important = x.priority === 'High';
  const closedEdit = old && (old.status === 'Done' || old.status === 'Cancelled');
  const sheet = $('#sheet');
  const contacts = 'contacts' in navigator && 'select' in navigator.contacts;
  const names = [...new Set(S.items.map(i => i.name).filter(Boolean))];
  sheet.hidden = false;
  sheet.innerHTML = `<div class="panel" role="dialog" aria-label="Entry"><div class="line"><h2>${old ? 'Edit' : 'New'}</h2><button id="close">Close</button></div>
    <div class="chips seg" id="kinds"></div>
    <div id="callbox"><div class="chips" id="types"></div>
      <input id="name" list="names" placeholder="Name / party" value="${esc(x.name)}" autocomplete="off"><datalist id="names">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="row"><input id="phone" type="tel" placeholder="Phone" value="${esc(x.phone)}">${contacts ? '<button id="pick" style="flex:0 0 auto;margin-bottom:8px">Contacts</button>' : ''}</div></div>
    <textarea id="note" rows="3">${esc(x.note)}</textarea>
    ${mailItem ? `<label for="reply">Note for the reply mail (optional)</label><textarea id="reply" rows="2">${esc(x.reply || '')}</textarea>` : ''}
    ${closedEdit ? '' : `<label id="whenlabel"></label><div class="chips" id="whens"></div><input id="due" class="date" inputmode="numeric" placeholder="DD-MM-YYYY">
    <label>Quick pick: remind me in</label><div class="chips" id="soon"></div>
    <div id="timebox"><label for="time" id="timelabel"></label><input id="time" type="time" value="${esc(x.time)}">
    <label>Repeat</label><div class="chips" id="every"></div></div>`}
    <div class="chips" id="star"></div>
    <button class="main wide" id="ok">Save</button>${old && old.status !== 'Cancelled' ? `<button class="wide" id="cancel">${x.repeat ? 'Stop repeating (kept in archive)' : 'Cancel entry (kept in archive)'}</button>` : ''}</div>`;
  const chips = (box, list, cur, pick) => {
    const el = $(box); if (!el) return;
    el.innerHTML = list.map(v => `<button type="button" data-v="${v}" class="${v === cur ? 'on' : ''}">${v === 'None' ? (what === 'Call' ? 'No action' : 'No date') : v}</button>`).join('');
    on('button', b => { pick(b.dataset.v); if (box !== '#kinds') chips(box, list, b.dataset.v, pick); }, 'click', el);
  };
  const setWhen = v => {
    when = v;
    if (closedEdit) return;
    $('#due').hidden = v !== 'Pick date';
    $('#timebox').hidden = v === 'None';
  };
  const star = () => chips('#star', ['★ Important'], important ? '★ Important' : '', () => { important = !important; setTimeout(star); });
  const layout = () => {
    chips('#kinds', mailItem ? ['Mail'] : ['Call', 'Reminder', 'To-do'], what, v => { what = v; if (what === 'Reminder' && when === 'None') when = 'Today'; layout(); });
    $('#callbox').hidden = what !== 'Call' && !mailItem;
    $('#types').hidden = mailItem;
    $('#note').placeholder = what === 'Call' ? 'What they want (tap the keyboard mic to speak)' : what === 'Reminder' ? 'Remind me to…' : 'What needs to be done';
    if (!closedEdit) {
      $('#whenlabel').textContent = what === 'Call' || mailItem ? 'Follow up by' : 'Date';
      $('#timelabel').textContent = what === 'Reminder' ? 'Time (your phone alerts you)' : 'Alert time (optional)';
      chips('#whens', what === 'Reminder' ? ['Today', 'Tomorrow', 'Pick date'] : ['Today', 'Tomorrow', 'Pick date', 'None'], when, setWhen);
    }
    setWhen(when);
  };
  chips('#types', CALL_TYPES, type, v => type = v);
  chips('#every', ['Once', 'Daily', 'Weekly', 'Monthly'], every, v => every = v);
  const SOON = { '5 mins': 5, '10 mins': 10, '1 hour': 60, '24 hours': 1440 };
  chips('#soon', Object.keys(SOON), '', v => {
    const t = ist(Date.now() + SOON[v] * 60000), d = t.slice(0, 10);
    when = d === today() ? 'Today' : d === dayPlus(1) ? 'Tomorrow' : 'Pick date';
    layout();
    $('#due').value = dmy(d); $('#time').value = t.slice(11, 16);
  });
  if ($('#due')) $('#due').value = when === 'Pick date' ? dmy(x.due) : '';
  layout(); star();
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };
  on('#close', close);
  on('#pick', async () => {
    try {
      const [c] = await navigator.contacts.select(['name', 'tel']);
      if (c) { $('#name').value = c.name?.[0] || ''; $('#phone').value = c.tel?.[0] || ''; }
    } catch (e) {}
  });
  on('#cancel', () => { const y = { ...old, status: 'Cancelled', closed: now() }; close(); save(y, 'cancelled'); toast('Moved to archive'); });
  on('#ok', () => {
    const call = what === 'Call', person = call || mailItem;
    const y = { ...x, type: call ? type : what, priority: important ? 'High' : '',
      name: person ? $('#name').value.trim() : '', phone: person ? $('#phone').value.trim() : '', note: $('#note').value.trim() };
    if (mailItem) y.reply = $('#reply').value.trim();
    if (!y.name && !y.phone && !y.note) return toast(call ? 'Type a name, number or note' : 'Type what to do', true);
    if (!closedEdit) {
      if (when === 'None') {
        y.due = ''; y.time = ''; y.repeat = '';
        y.status = call ? 'Call only' : 'Pending'; y.closed = call ? y.closed || now() : '';
      } else {
        const due = when === 'Today' ? today() : when === 'Tomorrow' ? dayPlus(1) : iso($('#due').value);
        if (!due) return toast('Enter the date as DD-MM-YYYY', true);
        y.status = 'Pending'; y.due = due; y.closed = ''; y.time = $('#time').value;
        if (what === 'Reminder' && !y.time) return toast('Set the reminder time', true);
        const same = old && x.repeat && x.repeat.startsWith(every + '|') && x.due === due;
        y.repeat = every === 'Once' ? '' : same ? x.repeat : every + '|' + due;
      }
    }
    if (!old) { y.id = newId(); y.logged = now(); y.history = ''; }
    close(); save(y, old ? 'edited' : 'added'); toast('Saved');
  });
}

/* ---------- mail ---------- */
const mailSet = () => S.mail || { on: true, self: true, watch: [], message: '', noteDefault: true };
const hasName = n => n && n !== 'No name';
function replyText(name, message, note, withNote) {
  return `Hi${hasName(name) ? ' ' + name : ''},\n\n${message.trim()}\n\n${withNote && note.trim() ? 'Note: ' + note.trim() + '\n\n' : ''}Thank you`;
}
/** Reply to a mail task. From Done, sending also closes the task; from Reply, the task stays open. */
function mailSheet(x, closing) {
  const st = mailSet(), sheet = $('#sheet');
  sheet.hidden = false;
  sheet.innerHTML = `<div class="panel" role="dialog" aria-label="Reply"><div class="line"><h2>${closing ? 'Reply and mark done' : 'Reply'}</h2><button id="close">Close</button></div>
    <p class="muted">To: ${esc(x.mailFrom)}</p>
    <label for="rn">Name</label><input id="rn" value="${esc(hasName(x.name) ? x.name : '')}" placeholder="No name: the mail starts with Hi,">
    <label for="rm">Message</label><textarea id="rm" rows="3">${esc(closing ? st.message : '')}</textarea>
    <label for="rt">Note (optional)</label><textarea id="rt" rows="2">${esc(x.reply || '')}</textarea>
    <label class="tick"><input type="checkbox" id="rk" ${st.noteDefault ? 'checked' : ''}> Add the note to the mail</label>
    <label>The mail will read</label><pre class="card preview" id="rp"></pre>
    ${closing ? `<button class="main wide" data-send="done">Send reply and mark done</button><button class="wide" data-send="open">Send reply, keep task open</button><button class="wide" id="plain">Mark done without mail</button>`
      : `<button class="main wide" data-send="open">Send reply</button><button class="wide" data-send="done">Send reply and mark done</button>`}</div>`;
  const body = () => replyText($('#rn').value.trim(), $('#rm').value, $('#rt').value, $('#rk').checked);
  const show = () => { $('#rp').textContent = body(); };
  on('#rn,#rm,#rt', show, 'input', sheet); on('#rk', show, 'change', sheet); show();
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };
  const keep = () => { if ($('#rn').value.trim()) x.name = $('#rn').value.trim(); x.reply = $('#rt').value.trim(); };
  on('#close', close);
  on('#plain', () => { keep(); close(); done(x); });
  on('[data-send]', async el => {
    if (!$('#rm').value.trim()) return toast('Type the message', true);
    const finish = el.dataset.send === 'done', label = el.textContent;
    sheet.querySelectorAll('button').forEach(b => b.disabled = true); el.textContent = 'Sending…';
    try {
      const r = await api('reply', { id: x.id, body: body() });
      keep(); close();
      x.history = (x.history ? x.history + '\n' : '') + `${dmy(now())} replied to ${r.to}`;
      if (finish) done(x); else { save(x, 'reply sent'); toast('Reply sent'); }
    } catch (e) { toast(e.message, true); sheet.querySelectorAll('button').forEach(b => b.disabled = false); el.textContent = label; }
  });
}
/** A new mail from the app, with an optional follow-up task. */
function compose(to = '', name = '') {
  const st = mailSet(), sheet = $('#sheet');
  let when = 'Today', edited = false;
  sheet.hidden = false;
  sheet.innerHTML = `<div class="panel" role="dialog" aria-label="New mail"><div class="line"><h2>New mail</h2><button id="close">Close</button></div>
    <div class="chips">${st.watch.map(e => `<button type="button" data-to="${esc(e)}">${esc(e.split('@')[0])}</button>`).join('')}</div>
    <label for="mto">To (more than one: separate with commas)</label><input id="mto" type="email" multiple value="${esc(to)}" list="mids" autocomplete="off">
    <datalist id="mids">${st.watch.map(e => `<option value="${esc(e)}">`).join('')}</datalist>
    <label for="mnm">Name (for "Hi name,")</label><input id="mnm" value="${esc(name)}" autocomplete="off">
    <label for="msub">Subject</label><input id="msub" autocomplete="off">
    <label for="mbody">Message</label><textarea id="mbody" rows="7"></textarea>
    <label class="tick"><input type="checkbox" id="mfu" checked> Add to To do, to follow up the reply</label>
    <div id="fubox"><div class="chips" id="fuw"></div><input id="fud" class="date" inputmode="numeric" placeholder="DD-MM-YYYY" hidden></div>
    <button class="main wide" id="msend">Send mail</button></div>`;
  const greet = () => { if (!edited) $('#mbody').value = `Hi${$('#mnm').value.trim() ? ' ' + $('#mnm').value.trim() : ''},\n\n\n\nThank you`; };
  const whens = () => {
    $('#fuw').innerHTML = ['Today', 'Tomorrow', 'Pick date'].map(v => `<button type="button" data-w="${v}" class="${v === when ? 'on' : ''}">${v}</button>`).join('');
    $('#fud').hidden = when !== 'Pick date';
    on('[data-w]', b => { when = b.dataset.w; whens(); }, 'click', $('#fuw'));
  };
  greet(); whens();
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };
  on('#close', close);
  on('[data-to]', b => { const v = $('#mto').value.trim(); if (!v.includes(b.dataset.to)) $('#mto').value = v ? v + ', ' + b.dataset.to : b.dataset.to; }, 'click', sheet);
  on('#mnm', greet, 'input', sheet);
  on('#mbody', () => { edited = true; }, 'input', sheet);
  on('#mfu', () => { $('#fubox').hidden = !$('#mfu').checked; }, 'change', sheet);
  on('#msend', async el => {
    const due = when === 'Today' ? today() : when === 'Tomorrow' ? dayPlus(1) : iso($('#fud').value);
    if (!$('#mto').value.trim()) return toast('Enter the To mail id', true);
    if (!$('#msub').value.trim()) return toast('Type a subject', true);
    if ($('#mfu').checked && !due) return toast('Enter the date as DD-MM-YYYY', true);
    el.disabled = true; el.textContent = 'Sending…';
    try {
      const r = await api('sendMail', { to: $('#mto').value, name: $('#mnm').value, subject: $('#msub').value, body: $('#mbody').value, followUp: $('#mfu').checked, due });
      close(); toast('Mail sent to ' + r.to); sync();
    } catch (e) { toast(e.message, true); el.disabled = false; el.textContent = 'Send mail'; }
  });
}
async function loadMail() {
  try { S.mail = await api('mailSettings'); store.set('cl_mail', S.mail); } catch (e) {}
}
function drawMail() {
  const box = $('#mailbox');
  if (!box) return;
  if (!S.mail) { loadMail().then(() => { if (S.mail) drawMail(); }); return; }
  const d = S.draft = S.draft || JSON.parse(JSON.stringify(S.mail));
  box.innerHTML = `<label class="tick"><input type="checkbox" id="mon" ${d.on ? 'checked' : ''}> Turn new mails into tasks (checked every 10 minutes)</label>
    <label class="tick"><input type="checkbox" id="mself" ${d.self ? 'checked' : ''}> Mails I send to myself become to-dos</label>
    <label>Mails from these ids</label>${d.watch.map((e, i) => `<div class="line watch"><span>${esc(e)}</span><button data-rm="${i}">Remove</button></div>`).join('') || '<p class="muted">None yet.</p>'}
    <form class="row" id="madd"><input id="mnew" type="email" placeholder="Add mail id" autocomplete="off"><button style="flex:0 0 auto;margin-bottom:8px">Add</button></form>
    <label for="mmsg">Reply message (after "Hi name,")</label><textarea id="mmsg" rows="3">${esc(d.message)}</textarea>
    <label class="tick"><input type="checkbox" id="mnote" ${d.noteDefault ? 'checked' : ''}> Add the task note to replies by default</label>
    <button class="main wide" id="msave">Save mail settings</button><button class="wide" id="mcheck">Check mail now</button>`;
  const read = () => { d.on = $('#mon').checked; d.self = $('#mself').checked; d.message = $('#mmsg').value; d.noteDefault = $('#mnote').checked; };
  on('input,textarea', read, 'change', box); on('#mmsg', read, 'input', box);
  on('[data-rm]', el => { read(); d.watch.splice(+el.dataset.rm, 1); drawMail(); }, 'click', box);
  on('#madd', (el, e) => {
    e.preventDefault(); read();
    const v = $('#mnew').value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return toast('Enter a mail id', true);
    if (!d.watch.includes(v)) d.watch.push(v);
    drawMail();
  }, 'submit', box);
  on('#msave', async el => {
    read(); el.disabled = true;
    try { S.mail = await api('saveMail', { settings: d }); store.set('cl_mail', S.mail); S.draft = null; drawMail(); toast('Mail settings saved'); }
    catch (e) { toast(e.message, true); el.disabled = false; }
  }, 'click', box);
  on('#mcheck', async el => {
    el.disabled = true; el.textContent = 'Checking…';
    try { const r = await api('checkMail'); toast(r.added ? `${r.added} new mail ${r.added === 1 ? 'task' : 'tasks'}` : 'No new mails'); await sync(); }
    catch (e) { toast(e.message, true); }
    el.disabled = false; el.textContent = 'Check mail now';
  }, 'click', box);
}

/* ---------- login and start ---------- */
function shell(yes) { $('#top').hidden = $('#nav').hidden = $('#fab').hidden = !yes; }
function logout() {
  S.token = null; S.items = []; S.found = null;
  store.set('cl_token', null); store.set('cl_items', null);   // the waiting list is kept
  $('#sheet').hidden = true; login();
}
function login() {
  shell(false);
  if (!window.APP_CONFIG.API_URL) { view.innerHTML = '<div class="card">Setup is not finished: paste the Apps Script link in config.js and push again.</div>'; return; }
  view.innerHTML = `<div class="login"><img src="icons/icon-192.png" alt="" width="88"><h2>To-do &amp; Call Log</h2><p class="muted">Version ${APP_VERSION}</p>
    <form class="card" id="lf"><input id="pin" type="password" inputmode="numeric" maxlength="6" placeholder="6 digit PIN" autocomplete="current-password"><button class="main wide">Log in</button></form></div>`;
  on('#lf', async (el, e) => {
    e.preventDefault();
    const b = el.querySelector('button'); b.disabled = true;
    try { S.token = (await api('login', { pin: $('#pin').value })).token; store.set('cl_token', S.token); start(); }
    catch (err) { toast(err.message, true); b.disabled = false; }
  }, 'submit');
}
function start() {
  shell(true); S.queue.forEach(o => upsert(S.items, o.item));
  go('home'); badge(); sync(); loadMail();
  const want = new URLSearchParams(location.search).get('new');
  if (want !== null) { history.replaceState(null, '', './'); form(null, { reminder: 'Reminder', todo: 'To-do' }[want] || 'Call'); }
}
async function install() {
  if (S.install) { S.install.prompt(); await S.install.userChoice; S.install = null; }
  else alert('Open the browser menu and choose "Install app" or "Add to Home screen". On iPhone use Share > Add to Home Screen.');
}
$('#fab').addEventListener('click', () => form());
$('#sync').addEventListener('click', () => S.queue.some(o => o.error) ? go('more') : sync());
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.install = e; });
window.addEventListener('online', sync);
window.addEventListener('offline', badge);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.token) { sync(); if ($('#sheet').hidden) draw(); } });
setInterval(() => { if (S.queue.length) sync(); }, 30000);
setInterval(() => { if (S.token && document.visibilityState === 'visible' && $('#sheet').hidden) sync(); }, 180000);   // new mail tasks
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
S.token ? start() : login();
