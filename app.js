import * as C from './core.js';
import * as DB from './db.js';

/* ---------- Small settings in localStorage (keys prefixed: the origin is shared with other tools) ---------- */
const K = {
  settings: 'warranty-vault-settings',
  theme: 'warranty-vault-theme',
  ui: 'warranty-vault-ui',
  backup: 'warranty-vault-backup',
};
const JSZIP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
const JSZIP_SRI = 'sha512-XMVd28F1oH/O71fzwBnV7HucLxVwtxf26XV8P4wPk26EDxuGZ91N8bsOttmnomcCD3CS5ZMRL50H0GgOHvegtg==';
const PHOTO_MAX = 1600, PHOTO_Q = 0.8, THUMB_MAX = 320, THUMB_Q = 0.72;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (id, pre = 'i') => `<svg class="i" aria-hidden="true"><use href="#${pre}-${id}"/></svg>`;
function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
function lsJSON(k, fallback) { try { const v = JSON.parse(lsGet(k) || 'null'); return v && typeof v === 'object' ? v : fallback; } catch (e) { return fallback; } }

/* ---------- State ---------- */
let today = C.todayISO();
let items = [];
let settings = defaultSettings();
let ui = { state: 'active', cat: 'all', store: 'all', sort: 'ending', endingDays: 30, q: '' };
let backupInfo = { last: null, snooze: null };
let dbOK = true;

function defaultSettings() { return { categories: C.DEFAULT_CATEGORIES.map(c => ({ ...c })), alarms: { warranty: [30, 7], ret: [2] } }; }
function normalizeAlarms(a) {
  const nums = v => Array.isArray(v) ? v.map(Number).filter(n => Number.isInteger(n) && n > 0 && n <= 365) : null;
  return { warranty: nums(a && a.warranty) ?? [30, 7], ret: nums(a && a.ret) ?? [2] };
}
function loadSettings() {
  const s = lsJSON(K.settings, {});
  settings = defaultSettings();
  if (s.categories) settings.categories = C.normalizeCategories(s.categories);
  if (s.alarms) settings.alarms = normalizeAlarms(s.alarms);
  ui = { ...ui, ...lsJSON(K.ui, {}), q: '' };
  if (![30, 90].includes(ui.endingDays)) ui.endingDays = 30;
  backupInfo = { last: null, snooze: null, ...lsJSON(K.backup, {}) };
}
const persistSettings = () => lsSet(K.settings, JSON.stringify(settings));
/* Tells Tuna Sync (Google Drive) that the saved data changed. Pulls from Drive write through
   persistSettings/DB directly and never call this, so they don't echo back. */
function syncChanged() { try { window.TunaSync?.changed('warranty-vault'); } catch (e) {} }
const saveSettings = () => { persistSettings(); syncChanged(); };
const saveUI = () => lsSet(K.ui, JSON.stringify({ state: ui.state, cat: ui.cat, store: ui.store, sort: ui.sort, endingDays: ui.endingDays }));
const saveBackupInfo = () => lsSet(K.backup, JSON.stringify(backupInfo));

/* ---------- Formatting (pt-PT numbers and dates, English words) ---------- */
const dateFmt = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const fmtDate = iso => { if (!iso) return ''; const { y, m, d } = C.parseISO(iso); return dateFmt.format(new Date(Date.UTC(y, m - 1, d))); };
const moneyFmt = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });
const fmtMoney = n => moneyFmt.format(n);
const numFmt = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 });
function fmtBytes(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${numFmt.format(b / 1024)} KB`;
  if (b < 1024 ** 3) return `${numFmt.format(b / 1024 / 1024)} MB`;
  return `${numFmt.format(b / 1024 ** 3)} GB`;
}
const catOf = id => settings.categories.find(c => c.id === id) || { id: 'other', name: 'Other' };
const catName = id => catOf(id).name;
const catIcon = id => ['electronics', 'appliances', 'furniture', 'clothing', 'tools'].includes(id) ? icon(id, 'c') : icon('other', 'c');
const KIND = { receipt: 'Receipt', product: 'Product', other: 'Photo' };
const pillClass = days => days < 0 ? 'off' : days <= 7 ? 'urgent' : days <= 30 ? 'soon' : '';

/* ---------- Thumbnails (object URLs, cached) ---------- */
const thumbCache = new Map();
async function thumbURL(photoId) {
  if (thumbCache.has(photoId)) return thumbCache.get(photoId);
  const p = DB.getPhoto(photoId).then(rec => rec ? URL.createObjectURL(rec.thumb || rec.blob) : null).catch(() => null);
  thumbCache.set(photoId, p);
  return p;
}
function forgetThumb(id) { const p = thumbCache.get(id); if (p) p.then(u => u && URL.revokeObjectURL(u)); thumbCache.delete(id); }
function hydrateThumbs(root) {
  for (const el of $$('[data-thumb]', root)) {
    const id = el.dataset.thumb;
    el.removeAttribute('data-thumb');
    thumbURL(id).then(url => { if (url) el.innerHTML = `<img src="${url}" alt="${esc(el.dataset.alt || '')}" loading="lazy" decoding="async">`; });
  }
}
const coverPhoto = it => it.photos.find(p => p.kind === 'product') || it.photos[0];

/* ---------- Toast and undo ---------- */
let toastTimer = null;
function toast(text, { action = null, label = 'Undo', ms = 4000 } = {}) {
  const el = $('#toast'), btn = $('#toast-btn');
  // Modal dialogs live in the top layer, so the toast has to sit inside the top open one to be seen.
  const host = [...openStack].reverse().find(d => d.open) || document.body;
  if (el.parentElement !== host) host.append(el);
  $('#toast-text').textContent = text;
  btn.hidden = !action;
  btn.textContent = label;
  btn.onclick = action ? () => { hideToast(); action(); } : null;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? Math.max(ms, 8000) : ms);
}
function hideToast() { $('#toast').hidden = true; clearTimeout(toastTimer); }

/* ---------- Dialogs (with the back button closing the top one) ---------- */
const openStack = [];
let skipPop = 0;
function openDialog(dlg) {
  if (dlg.open) return;
  dlg.showModal();
  openStack.push(dlg);
  history.pushState({ wvDialog: dlg.id }, '');
}
/* Each open dialog owns one history entry. Closes in the same tick are batched into one go(-n),
   because several back() calls in a row are not reliably all performed. */
let backQueued = 0, backTimer = null;
function onDialogClosed(dlg) {
  const i = openStack.lastIndexOf(dlg);
  if (i < 0) return;
  openStack.splice(i, 1);
  backQueued++;
  if (!backTimer) backTimer = setTimeout(() => {
    const n = backQueued; backQueued = 0; backTimer = null;
    if (n && history.state && history.state.wvDialog) { skipPop++; history.go(-n); }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (skipPop) { skipPop--; return; }
  const top = openStack.pop();
  if (top && top.open) { top.dataset.viaBack = '1'; top.close(); }
});
for (const dlg of $$('dialog')) {
  dlg.addEventListener('close', () => { if (dlg.dataset.viaBack) { delete dlg.dataset.viaBack; return; } onDialogClosed(dlg); });
  dlg.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) dlg.close();
    else if (e.target === dlg && dlg.id !== 'editor' && dlg.id !== 'viewer') {
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
    }
  });
}

function confirmBox(text, { title = 'Are you sure?', ok = 'OK', danger = false } = {}) {
  return new Promise(resolve => {
    const dlg = $('#confirm-dlg');
    $('#cf-title').textContent = title;
    $('#cf-text').textContent = text;
    const yes = $('#cf-yes');
    yes.textContent = ok;
    yes.className = danger ? 'btn danger' : 'btn primary';
    let answer = false;
    yes.onclick = () => { answer = true; dlg.close(); };
    $('#cf-no').onclick = () => dlg.close();
    dlg.addEventListener('close', () => resolve(answer), { once: true });
    openDialog(dlg);
    $('#cf-no').focus();
  });
}

/* ---------- Tabs ---------- */
const TABS = ['overview', 'items', 'settings'];
let tab = 'overview';
function setTab(name, { scroll = true } = {}) {
  tab = TABS.includes(name) ? name : 'overview';
  for (const t of TABS) $(`#view-${t}`).hidden = t !== tab;
  $$('[data-tab]').forEach(b => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('.fab').hidden = tab === 'settings';
  history.replaceState(history.state, '', tab === 'overview' ? location.pathname + location.search : '#' + tab);
  if (tab === 'settings') renderSettings();
  if (scroll) window.scrollTo(0, 0);
}

/* ---------- Rendering ---------- */
function itemRow(it, st, mode) {
  const ph = coverPhoto(it);
  const thumb = ph ? `<span class="thumb" data-thumb="${ph.id}">${catIcon(it.category)}</span>` : `<span class="thumb">${catIcon(it.category)}</span>`;
  let right;
  if (mode === 'return') {
    right = `<span class="pill ${st.returnLeft <= 3 ? 'urgent' : 'ret'}">${esc(C.relLabel(st.returnLeft, 'closes'))}</span><span class="dt">Return by ${fmtDate(st.returnEnd)}</span>`;
  } else if (st.noWarranty) {
    right = `<span class="pill off">No warranty</span>`;
  } else {
    right = `<span class="pill ${pillClass(st.warrantyLeft)}">${esc(C.relLabel(st.warrantyLeft))}</span><span class="dt">${st.active ? 'Until' : 'Ended'} ${fmtDate(st.warrantyEnd)}</span>`;
  }
  const meta = (mode === 'list' ? [it.store, fmtDate(it.purchaseDate)] : [it.store || catName(it.category), it.price !== null ? fmtMoney(it.price) : '']).filter(Boolean).join(' · ');
  const label = `${it.name}. ${mode === 'return' ? C.relLabel(st.returnLeft, 'Return window closes') : st.noWarranty ? 'No warranty' : 'Warranty ' + C.relLabel(st.warrantyLeft)}`;
  return `<li><button type="button" class="row${!st.active && mode !== 'return' && !st.noWarranty ? ' expired' : ''}" data-open="${it.id}" aria-label="${esc(label)}">
    ${thumb}
    <span class="row-main"><span class="nm">${esc(it.name)}</span><span class="meta">${esc(meta)}</span></span>
    <span class="row-right">${right}</span></button></li>`;
}

function emptyState(where) {
  return `<div class="card empty">
    <div class="art">${icon('receipt')}</div>
    <h2>${where === 'items' ? 'No items yet' : 'Keep every receipt in one place'}</h2>
    <p>Photograph a receipt when you buy something. Warranty Vault works out when the warranty ends and how long you have to return it.</p>
    <ul>
      <li>${icon('shield')}<span>3-year legal guarantee for new goods pre-filled</span></li>
      <li>${icon('return')}<span>Return and 14-day online withdrawal deadlines</span></li>
      <li>${icon('db')}<span>Stored only on this phone, with a one-file backup</span></li>
    </ul>
    <div class="btn-row">
      <button type="button" class="btn primary" data-action="add">${icon('camera')}Add your first item</button>
      <button type="button" class="btn" data-action="examples">Try with examples</button>
    </div>
  </div>`;
}

function renderOverview() {
  const has = items.length > 0;
  $('#overview-empty').innerHTML = has ? '' : emptyState('overview');
  $('#overview-content').hidden = !has;
  if (!has) return;

  const sts = items.map(it => C.status(it, today));
  const active = sts.filter(s => s.active).length;
  const in90 = C.warrantiesEnding(items, today, 90).length;
  const value = items.reduce((sum, it, i) => sum + (sts[i].active && it.price ? it.price : 0), 0);
  $('#stats').innerHTML = `
    <div><div class="lbl">Under warranty</div><div class="big">${active}<span class="sr-only"> of ${items.length} items</span></div></div>
    <div><div class="lbl">Ending in 90 days</div><div class="big">${in90}</div></div>
    <div><div class="lbl">Value covered</div><div class="big money" title="${esc(fmtMoney(value))}">${esc(fmtMoney(value))}</div></div>`;

  const rets = C.returnsClosing(items, today, 30);
  $('#returns').innerHTML = rets.length ? rets.map(x => itemRow(x.it, x.st, 'return')).join('') : `<li class="none">No return windows open right now.</li>`;
  $('#returns-aside').textContent = rets.length ? `${rets.length} open` : '';

  $$('#ending-seg button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === ui.endingDays)));
  const ending = C.warrantiesEnding(items, today, ui.endingDays);
  $('#ending').innerHTML = ending.length ? ending.map(x => itemRow(x.it, x.st, 'warranty')).join('') : `<li class="none">Nothing ends in the next ${ui.endingDays} days.</li>`;

  renderBanners();
  hydrateThumbs($('#view-overview'));
}

function backupDue() {
  if (!items.length) return null;
  const lastChange = Math.max(...items.map(i => i.updatedAt || 0));
  if (backupInfo.snooze && Date.now() < backupInfo.snooze) return null;
  if (!backupInfo.last) {
    const oldest = Math.min(...items.map(i => i.createdAt || Date.now()));
    if (items.length >= 10 || Date.now() - oldest > 2 * 86400000) return { text: "You haven't made a backup yet. Your receipts exist only on this phone." };
    return null;
  }
  const last = new Date(backupInfo.last).getTime();
  const days = Math.floor((Date.now() - last) / 86400000);
  if (days >= 30 && lastChange > last) return { text: `Last backup ${C.plural(days, 'day')} ago. Save a fresh copy with your newer receipts.` };
  return null;
}
function renderBanners() {
  const box = $('#banners');
  const due = backupDue();
  box.hidden = !due;
  box.innerHTML = due ? `<div class="banner warn"><span>${esc(due.text)}</span><span class="btn-row">
    <button type="button" class="btn small primary" data-action="backup">${icon('download')}Back up now</button>
    <button type="button" class="btn small ghost" data-action="snooze">Later</button></span></div>` : '';
}

function renderFilters() {
  const cats = settings.categories;
  if (ui.cat !== 'all' && !cats.some(c => c.id === ui.cat)) ui.cat = 'all';
  $('#f-cat').innerHTML = `<option value="all">All categories</option>` + cats.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('#f-cat').value = ui.cat;
  const st = C.stores(items);
  if (ui.store !== 'all' && !st.some(s => C.norm(s) === C.norm(ui.store))) ui.store = 'all';
  $('#f-store').innerHTML = `<option value="all">All stores</option>` + st.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  $('#f-store').value = ui.store;
  $('#store-list').innerHTML = st.map(s => `<option value="${esc(s)}"></option>`).join('');
  $$('#f-state button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.state === ui.state)));
  $('#f-sort').value = ui.sort;
}

function renderItems() {
  const has = items.length > 0;
  $('#items-empty').innerHTML = has ? '' : emptyState('items');
  $('#items-content').hidden = !has;
  if (!has) return;
  renderFilters();
  const list = C.sortItems(C.filterItems(items, ui, today, catName), today, ui.sort);
  const total = items.length;
  const activeN = items.filter(it => C.status(it, today).active).length;
  $('#count-line').textContent = list.length === total ? `${C.plural(total, 'item')} · ${activeN} under warranty`
    : `${list.length} of ${C.plural(total, 'item')}`;
  $('#item-list').innerHTML = list.length ? list.map(x => itemRow(x.it, x.st, 'list')).join('')
    : `<li class="card empty" style="padding:22px"><p style="margin:0 0 12px">No items match.</p><button type="button" class="btn small" data-action="clear-filters">Clear filters</button></li>`;
  hydrateThumbs($('#item-list'));
}

function renderAll() {
  today = C.todayISO();
  renderOverview();
  renderItems();
  if (tab === 'settings') renderSettings();
}

/* ---------- Settings view ---------- */
async function renderSettings() {
  // Backup
  const lb = backupInfo.last ? new Date(backupInfo.last) : null;
  if (lb) {
    const days = Math.floor((Date.now() - lb.getTime()) / 86400000);
    $('#last-backup').innerHTML = `<strong>Last backup: ${days === 0 ? 'today' : days === 1 ? 'yesterday' : C.plural(days, 'day') + ' ago'}</strong> (${fmtDate(C.todayISO(lb))}).`;
  } else {
    $('#last-backup').innerHTML = items.length ? '<strong>No backup yet.</strong>' : '';
  }
  $('#share-zip').hidden = !canShareFiles();
  // Alarms
  $('#al-warranty').value = settings.alarms.warranty.join(',');
  if ($('#al-warranty').value !== settings.alarms.warranty.join(',')) $('#al-warranty').value = '30,7';
  $('#al-return').value = settings.alarms.ret.join(',');
  if ($('#al-return').value !== settings.alarms.ret.join(',')) $('#al-return').value = '2';
  const upcoming = items.reduce((n, it) => { const s = C.status(it, today); return n + (s.active ? 1 : 0) + (s.returnOpen ? 1 : 0); }, 0);
  $('#ics-note').textContent = upcoming ? `${C.plural(upcoming, 'upcoming deadline')} will be exported.` : 'No upcoming deadlines to export yet.';
  $('#export-ics').disabled = !upcoming;
  // Categories
  $('#cats').innerHTML = settings.categories.map((c, i) => `<div class="cat-row">
    <label class="sr-only" for="cat-${i}">Category name</label>
    <input id="cat-${i}" class="field" data-cat="${esc(c.id)}" value="${esc(c.name)}" maxlength="40" autocomplete="off">
    ${c.id === 'other' ? '<span></span>' : `<button type="button" class="icon-btn plain" data-cat-del="${esc(c.id)}" aria-label="Remove ${esc(c.name)}">${icon('trash')}</button>`}
  </div>`).join('');
  // Theme
  const pref = lsGet(K.theme) || 'system';
  $$('#theme-seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === pref)));
  renderStorage();
}

async function renderStorage() {
  const kv = [];
  let photos = { total: 0, count: 0 };
  try { photos = await DB.photoBytes(); } catch (e) {}
  kv.push(['Items', String(items.length)]);
  kv.push(['Photos', `${photos.count} · ${fmtBytes(photos.total)}`]);
  let est = null;
  try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) {}
  if (est && est.quota) kv.push(['Site storage used', `${fmtBytes(est.usage || 0)} of ${fmtBytes(est.quota)}`]);
  $('#storage-kv').innerHTML = kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  const meter = $('#storage-meter');
  meter.hidden = !(est && est.quota);
  if (est && est.quota) meter.firstElementChild.style.width = Math.min(100, (est.usage || 0) / est.quota * 100).toFixed(2) + '%';
  let persisted = null;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) {}
  $('#persist-note').textContent = persisted === true ? 'Protected: the browser won\'t clear this data to free up space.'
    : persisted === false ? 'Not protected yet: if the device runs low on space, the browser could clear this data. Backups are the real safety net.'
    : 'This browser does not report whether the data is protected. Keep backups.';
  $('#persist-btn').hidden = persisted !== false;
}

async function requestPersist(manual = false) {
  try {
    if (!navigator.storage || !navigator.storage.persist) return null;
    if (await navigator.storage.persisted()) return true;
    const ok = await navigator.storage.persist();
    if (manual) toast(ok ? 'Storage is now protected from clean-up' : 'The browser declined. Installing the app to the home screen often helps.');
    return ok;
  } catch (e) { return null; }
}

/* ---------- Image compression ---------- */
async function decode(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) {}
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 0); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Unreadable image')); };
    img.src = url;
  });
}
function draw(src, max, q) {
  const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
  const { w, h } = C.fitSize(w0, h0, max);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); // transparent PNGs become white, not black
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve({ blob: b, w, h }) : reject(new Error('Could not encode image')), 'image/jpeg', q));
}
/* Returns { blob, thumb, w, h, size, originalSize }. */
async function compress(file) {
  const src = await decode(file);
  try {
    const full = await draw(src, PHOTO_MAX, PHOTO_Q);
    const th = await draw(src, THUMB_MAX, THUMB_Q);
    return { blob: full.blob, thumb: th.blob, w: full.w, h: full.h, size: full.blob.size, originalSize: file.size };
  } finally { if (src.close) src.close(); }
}
async function makeThumb(blob) { const src = await decode(blob); try { return (await draw(src, THUMB_MAX, THUMB_Q)).blob; } finally { if (src.close) src.close(); } }

/* ---------- Item detail ---------- */
let detailId = null;
function openDetail(id) {
  detailId = id;
  renderDetail();
  openDialog($('#detail'));
}
function renderDetail() {
  const it = items.find(i => i.id === detailId);
  if (!it) { if ($('#detail').open) $('#detail').close(); return; }
  const st = C.status(it, today);
  $('#dt-title').textContent = it.name;
  const photos = it.photos;
  const strip = photos.length ? `<div class="strip" role="list" aria-label="Photos">${photos.map((p, i) => `<button type="button" role="listitem" data-view="${i}" aria-label="View ${KIND[p.kind].toLowerCase()} photo ${i + 1} of ${photos.length} full screen"><span data-thumb="${p.id}" data-alt="${esc(`${KIND[p.kind]} for ${it.name}`)}" style="display:contents"></span><span class="tg">${KIND[p.kind]}</span></button>`).join('')}</div>`
    : `<div class="no-photo">${icon('camera')}<span>No photos yet. <button type="button" class="link-btn" data-action="edit-photos">Add the receipt</button></span></div>`;

  let wCard;
  if (st.noWarranty) {
    wCard = `<div class="status-card"><div class="top-line"><span class="t">Warranty</span><span class="pill off">None recorded</span></div></div>`;
  } else {
    const total = Math.max(1, C.daysBetween(st.start, st.warrantyEnd));
    const left = Math.max(0, Math.min(100, (st.warrantyLeft / total) * 100));
    const cls = pillClass(st.warrantyLeft);
    wCard = `<div class="status-card">
      <div class="top-line"><span class="t">Warranty ${st.active ? 'until' : 'ended'}</span><span class="pill ${cls}">${esc(C.relLabel(st.warrantyLeft))}</span></div>
      <div class="v">${fmtDate(st.warrantyEnd)}</div>
      <div class="sub">${esc(warrantyExplain(it, st))}</div>
      <div class="bar ${cls}" role="img" aria-label="${Math.round(left)}% of the warranty left"><span style="width:${left.toFixed(1)}%"></span></div>
    </div>`;
  }
  let rCard = '';
  if (st.returnEnd) {
    const parts = [];
    if (st.withdrawalEnd) parts.push(`${it.withdrawalDays}-day withdrawal until ${fmtDate(st.withdrawalEnd)}`);
    if (st.storeReturnEnd) parts.push(`shop policy ${it.returnDays} days until ${fmtDate(st.storeReturnEnd)}`);
    rCard = `<div class="status-card">
      <div class="top-line"><span class="t">${st.returnOpen ? 'Return by' : 'Return window closed'}</span><span class="pill ${st.returnOpen ? (st.returnLeft <= 3 ? 'urgent' : 'ret') : 'off'}">${esc(C.relLabel(st.returnLeft, 'closes'))}</span></div>
      <div class="v">${fmtDate(st.returnEnd)}</div>
      <div class="sub">${esc(parts.join('; '))}</div>
    </div>`;
  }
  const facts = [
    ['Purchased', `${fmtDate(it.purchaseDate)}${it.channel === 'online' ? ' · online' : ''}`],
    it.deliveryDate && it.deliveryDate !== it.purchaseDate ? ['Delivered', fmtDate(it.deliveryDate)] : null,
    it.store ? ['Store', it.store] : null,
    it.price !== null ? ['Price', fmtMoney(it.price)] : null,
    ['Category', catName(it.category)],
    ['Condition', it.condition === 'used' ? 'Used' : 'New'],
    ['Warranty length', C.monthsLabel(it.warrantyMonths) + (st.extEnd ? ` · extended to ${fmtDate(st.extEnd)}` : '')],
  ].filter(Boolean);
  const serial = it.serial ? `<dt>Serial</dt><dd><span>${esc(it.serial)}</span><button type="button" class="copy" data-copy="${esc(it.serial)}" aria-label="Copy serial number">${icon('copy')}</button></dd>` : '';
  const notes = it.notes ? `<dt>Notes</dt><dd></dd><dd class="notes">${esc(it.notes)}</dd>` : '';
  $('#dt-body').innerHTML = `${strip}${wCard}${rCard}
    <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}${serial}${notes}</dl>
    <div class="detail-actions">
      <button type="button" class="btn primary wide" data-action="claim">${icon('share')}Share for a claim</button>
      <button type="button" class="btn" data-action="item-ics">${icon('cal')}Add to calendar</button>
      <button type="button" class="btn" data-action="edit">${icon('edit')}Edit</button>
      <button type="button" class="btn danger wide" data-action="delete">${icon('trash')}Delete item</button>
    </div>`;
  hydrateThumbs($('#dt-body'));
}
function warrantyExplain(it, st) {
  const from = it.deliveryDate && it.deliveryDate !== it.purchaseDate ? 'delivery' : 'purchase';
  if (st.extended) return `Extended warranty. The ${C.monthsLabel(it.warrantyMonths)} warranty from ${from} ended ${fmtDate(st.legalEnd)}.`;
  const legal = it.condition === 'new' && it.purchaseDate >= C.LEGAL.regimeStart && it.warrantyMonths === 36 ? ' (legal guarantee)' : '';
  return `${C.monthsLabel(it.warrantyMonths)} from ${from}${legal}.`;
}

/* ---------- Editor ---------- */
let draft = null; // { id, photos: [{id, kind, w, h, size, blob?, thumb?, isNew}], removed: [], monthsTouched, channel, condition }
function openEditor(id = null, { focusPhotos = false } = {}) {
  const it = id ? items.find(i => i.id === id) : null;
  draft = {
    id: it ? it.id : null,
    photos: it ? it.photos.map(p => ({ ...p })) : [],
    removed: [],
    monthsTouched: !!it,
    channel: it ? it.channel : 'store',
    condition: it ? it.condition : 'new',
    busy: 0,
  };
  $('#ed-title').textContent = it ? 'Edit item' : 'Add item';
  $('#ed-name').value = it ? it.name : '';
  $('#ed-store').value = it ? it.store : '';
  $('#ed-cat').innerHTML = settings.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('#ed-cat').value = it ? it.category : (ui.cat !== 'all' ? ui.cat : 'electronics');
  if (!$('#ed-cat').value) $('#ed-cat').value = 'other';
  $('#ed-price').value = it && it.price !== null ? it.price.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) : '';
  $('#ed-date').value = it ? it.purchaseDate : today;
  $('#ed-date').max = today;
  $('#ed-delivery').value = it ? it.deliveryDate : '';
  $('#ed-withdrawal').value = it && it.channel === 'online' ? it.withdrawalDays : C.LEGAL.withdrawalDays;
  $('#ed-return').value = it && it.returnDays ? it.returnDays : '';
  $('#ed-months').value = it ? it.warrantyMonths : C.legalMonths('new', today);
  $('#ed-ext').value = it ? it.extendedEnd : '';
  $('#ed-serial').value = it ? it.serial : '';
  $('#ed-notes').value = it ? it.notes : '';
  $('#ed-delete').hidden = !it;
  for (const id of ['name', 'price', 'date', 'delivery']) { $(`#ed-${id}-err`).hidden = true; $(`#ed-${id}`).removeAttribute('aria-invalid'); }
  syncEditor();
  renderEditorPhotos();
  openDialog($('#editor'));
  $('#editor .dlg-body').scrollTop = 0;
  if (focusPhotos) $('#ed-gal').closest('label').scrollIntoView({ block: 'center' });
  else if (!it && matchMedia('(pointer: fine)').matches) $('#ed-name').focus();
}

function readDraftItem() {
  const price = C.parsePrice($('#ed-price').value);
  return {
    id: draft.id || 'tmp00',
    name: $('#ed-name').value.trim() || 'Item',
    store: $('#ed-store').value,
    category: $('#ed-cat').value,
    purchaseDate: C.isISODate($('#ed-date').value) ? $('#ed-date').value : today,
    deliveryDate: draft.channel === 'online' ? $('#ed-delivery').value : '',
    price: Number.isFinite(price) ? price : null,
    condition: draft.condition,
    channel: draft.channel,
    withdrawalDays: $('#ed-withdrawal').value === '' ? 0 : Number($('#ed-withdrawal').value),
    returnDays: Number($('#ed-return').value) || 0,
    warrantyMonths: $('#ed-months').value === '' ? 0 : Number($('#ed-months').value),
    extendedEnd: $('#ed-ext').value,
    serial: $('#ed-serial').value,
    notes: $('#ed-notes').value,
  };
}

function syncEditor() {
  const date = C.isISODate($('#ed-date').value) ? $('#ed-date').value : today;
  if (!draft.monthsTouched) $('#ed-months').value = C.legalMonths(draft.condition, date);
  $$('#ed-channel button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === draft.channel)));
  $$('#ed-cond button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === draft.condition)));
  $('#ed-online').hidden = draft.channel !== 'online';
  $('#ed-online-hint').hidden = draft.channel !== 'online';
  $('#ed-delivery').min = date;
  $('#ed-ext-clear').hidden = !$('#ed-ext').value;
  const months = Number($('#ed-months').value);
  $$('#ed-month-chips .chip').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === months)));
  const ret = Number($('#ed-return').value) || 0;
  $$('#ed-return-chips .chip').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === ret)));

  // Hint about the legal default.
  const old = date < C.LEGAL.regimeStart;
  const legal = C.legalMonths(draft.condition, date);
  let hint;
  if (old) hint = draft.condition === 'used' ? 'Bought before 2022: the old rules apply (2 years, or 1 year for used goods if agreed with the seller).' : 'Bought before 2022: the old rule of 2 years applies (DL 67/2003).';
  else if (draft.condition === 'used') hint = 'Used goods: 3 years, or 18 months only if you agreed that with the seller. If you didn\'t, use 3 years.';
  else hint = 'Legal guarantee for new goods: 3 years from delivery (DL 84/2021).';
  if (draft.condition === 'new' && months < legal && $('#ed-months').value !== '') hint += ` This is shorter than the legal ${C.monthsLabel(legal)}.`;
  $('#ed-months-hint').innerHTML = `${esc(hint)} <button type="button" class="link-btn" data-action="info">Learn more</button>`;

  // Live summary.
  const r = C.normalizeItem(readDraftItem(), settings.categories.map(c => c.id));
  if (r.item) {
    const st = C.status(r.item, today);
    const lines = [];
    lines.push(st.warrantyEnd ? `<span>Warranty until <b>${fmtDate(st.warrantyEnd)}</b> · ${esc(C.relLabel(st.warrantyLeft))}</span>` : '<span>No warranty</span>');
    lines.push(st.returnEnd ? `<span>Return by <b>${fmtDate(st.returnEnd)}</b> · ${esc(C.relLabel(st.returnLeft, 'closes'))}</span>` : '<span>No return window</span>');
    $('#ed-summary').innerHTML = lines.join('');
  }
}

function renderEditorPhotos() {
  const box = $('#ed-photos');
  const name = $('#ed-name').value.trim() || 'this item';
  box.innerHTML = draft.photos.map((p, i) => `<div class="ph" data-i="${i}">
      <span data-ph="${p.id}" style="display:contents"></span>
      <button type="button" class="kind" data-kind="${i}" aria-label="Photo ${i + 1} is a ${KIND[p.kind].toLowerCase()} photo. Change type">${KIND[p.kind]}</button>
      <button type="button" class="rm" data-rm="${i}" aria-label="Remove photo ${i + 1}">${icon('x')}</button>
    </div>`).join('') + Array.from({ length: draft.busy }, () => `<div class="ph busy">Shrinking…</div>`).join('');
  for (const el of $$('[data-ph]', box)) {
    const p = draft.photos.find(x => x.id === el.dataset.ph);
    const alt = `${KIND[p.kind]} photo of ${name}`;
    if (p.thumb && p.isNew) {
      p.url = p.url || URL.createObjectURL(p.thumb);
      el.innerHTML = `<img src="${p.url}" alt="${esc(alt)}">`;
    } else {
      thumbURL(p.id).then(url => { if (url) el.innerHTML = `<img src="${url}" alt="${esc(alt)}">`; });
    }
  }
  const n = draft.photos.length;
  $('#ed-ph-hint').textContent = n ? `${C.plural(n, 'photo')}. Tap the label to mark each one as receipt or product.` : 'Tip: photograph the receipt flat, in good light. Thermal receipts fade, so a photo is worth having.';
}

async function addFiles(files) {
  const list = [...files].filter(f => f && (f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(f.name)));
  if (!list.length) return;
  draft.busy += list.length;
  renderEditorPhotos();
  let failed = 0, saved = 0, orig = 0;
  for (const f of list) {
    try {
      const c = await compress(f);
      // First photo is assumed to be the receipt, later ones the product.
      const kind = draft.photos.some(p => p.kind === 'receipt') ? 'product' : 'receipt';
      draft.photos.push({ id: C.uid(), kind, w: c.w, h: c.h, size: c.size, blob: c.blob, thumb: c.thumb, isNew: true });
      saved += c.size; orig += c.originalSize;
    } catch (e) { failed++; }
    draft.busy--;
    renderEditorPhotos();
  }
  if (failed) toast(`${C.plural(failed, 'photo')} couldn't be read. Try a JPEG or PNG.`);
  else if (orig > saved * 1.5) toast(`Photo${list.length > 1 ? 's' : ''} shrunk from ${fmtBytes(orig)} to ${fmtBytes(saved)}`);
}

function showErr(id, msg) {
  const e = $(`#ed-${id}-err`);
  e.textContent = msg || '';
  e.hidden = !msg;
  if (msg) $(`#ed-${id}`).setAttribute('aria-invalid', 'true'); else $(`#ed-${id}`).removeAttribute('aria-invalid');
  return !msg;
}

async function saveEditor() {
  if (draft.busy) { toast('Wait for the photos to finish'); return; }
  const name = $('#ed-name').value.trim();
  const date = $('#ed-date').value;
  const price = C.parsePrice($('#ed-price').value);
  const delivery = draft.channel === 'online' ? $('#ed-delivery').value : '';
  let ok = true;
  ok = showErr('name', name ? '' : 'Give the item a name.') && ok;
  ok = showErr('date', !C.isISODate(date) ? 'Enter the purchase date.' : date > today ? "The purchase date can't be in the future." : '') && ok;
  ok = showErr('price', Number.isNaN(price) ? 'Enter a price like 129,99, or leave it empty.' : '') && ok;
  ok = showErr('delivery', delivery && C.isISODate(date) && delivery < date ? 'Delivery can\'t be before the purchase.' : '') && ok;
  if (!ok) { const bad = $('#editor [aria-invalid="true"]'); if (bad) { bad.focus(); bad.scrollIntoView({ block: 'center' }); } return; }

  const prev = draft.id ? items.find(i => i.id === draft.id) : null;
  const raw = { ...readDraftItem(), id: draft.id || C.uid(), name, price: price ?? null, createdAt: prev ? prev.createdAt : Date.now(), updatedAt: Date.now(),
    photos: draft.photos.map(p => ({ id: p.id, kind: p.kind, w: p.w, h: p.h, size: p.size })) };
  if ($('#ed-months').value === '') raw.warrantyMonths = 0;
  const { item, error } = C.normalizeItem(raw, settings.categories.map(c => c.id));
  if (error) { toast(error); return; }
  const addPhotos = draft.photos.filter(p => p.isNew).map(p => ({ id: p.id, itemId: item.id, kind: p.kind, blob: p.blob, thumb: p.thumb, w: p.w, h: p.h, size: p.size, createdAt: Date.now() }));
  // Kind changes on existing photos are stored on the item; photo records keep blobs only.
  try {
    await DB.saveItem(item, { addPhotos, removePhotoIds: draft.removed });
    syncChanged();
  } catch (e) {
    toast(e && e.name === 'QuotaExceededError' ? 'The device is out of storage space. Remove some photos and try again.' : 'Could not save: ' + (e && e.message || e));
    return;
  }
  draft.removed.forEach(forgetThumb);
  for (const p of draft.photos) if (p.url) URL.revokeObjectURL(p.url);
  const isNew = !prev;
  items = prev ? items.map(i => i.id === item.id ? item : i) : [...items, item];
  draft = null;
  $('#editor').close();
  renderAll();
  if ($('#detail').open && detailId === item.id) renderDetail();
  toast(isNew ? `Added ${item.name}` : 'Saved');
  if (isNew) requestPersist();
}

/* ---------- Delete with undo ---------- */
async function deleteItem(id) {
  const it = items.find(i => i.id === id);
  if (!it) return;
  let removed;
  try { removed = await DB.deleteItem(id); } catch (e) { toast('Could not delete: ' + e.message); return; }
  syncChanged();
  items = items.filter(i => i.id !== id);
  if ($('#editor').open) $('#editor').close();
  if ($('#detail').open) $('#detail').close();
  renderAll();
  toast(`Deleted ${it.name}`, {
    action: async () => {
      try { await DB.restore({ item: removed.item || it, photos: removed.photos }); } catch (e) { toast('Could not restore: ' + e.message); return; }
      syncChanged();
      items = [...items.filter(i => i.id !== id), removed.item || it];
      renderAll();
      toast(`Restored ${it.name}`);
    },
  });
}

/* ---------- Full-screen viewer with zoom ---------- */
const V = { list: [], i: 0, name: '', url: null, blob: null, s: 1, x: 0, y: 0, bw: 0, bh: 0, ptrs: new Map(), pinch: null, swipe: null };
function openViewer(item, index) {
  V.list = item.photos; V.i = index; V.name = item.name;
  openDialog($('#viewer'));
  showPhoto();
}
async function showPhoto() {
  const p = V.list[V.i];
  const img = $('#v-img');
  $('#v-title').textContent = `${KIND[p.kind]} · ${V.i + 1} of ${V.list.length}`;
  $('#v-prev').disabled = V.i === 0;
  $('#v-next').disabled = V.i === V.list.length - 1;
  $('#v-prev').hidden = $('#v-next').hidden = V.list.length < 2;
  img.alt = `${KIND[p.kind]} photo of ${V.name}, ${V.i + 1} of ${V.list.length}`;
  const rec = await DB.getPhoto(p.id).catch(() => null);
  if (!rec) { toast('Photo not found'); return; }
  if (V.url) URL.revokeObjectURL(V.url);
  V.blob = rec.blob;
  V.url = URL.createObjectURL(rec.blob);
  img.onload = () => fitViewer();
  img.src = V.url;
  $('#v-share').hidden = !canShareFiles();
}
function fitViewer() {
  const img = $('#v-img'), st = $('#v-stage');
  const W = st.clientWidth, H = st.clientHeight;
  const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
  const k = Math.min(W / nw, H / nh, 1.5);
  V.bw = nw * k; V.bh = nh * k;
  img.style.width = V.bw + 'px'; img.style.height = V.bh + 'px';
  V.s = 1; V.x = (W - V.bw) / 2; V.y = (H - V.bh) / 2;
  applyV();
}
function clampV() {
  const st = $('#v-stage'), W = st.clientWidth, H = st.clientHeight;
  const w = V.bw * V.s, h = V.bh * V.s;
  V.x = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, V.x));
  V.y = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, V.y));
}
function applyV() { clampV(); $('#v-img').style.transform = `translate(${V.x}px, ${V.y}px) scale(${V.s})`; $('#v-out').disabled = V.s <= 1.001; $('#v-in').disabled = V.s >= 5.99; }
function zoomAt(px, py, s) {
  s = Math.min(6, Math.max(1, s));
  V.x = px - (px - V.x) * (s / V.s);
  V.y = py - (py - V.y) * (s / V.s);
  V.s = s;
  applyV();
}
function stagePoint(e) { const r = $('#v-stage').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function stageCenter() { const st = $('#v-stage'); return { x: st.clientWidth / 2, y: st.clientHeight / 2 }; }
function viewerStep(d) { const n = V.i + d; if (n >= 0 && n < V.list.length) { V.i = n; showPhoto(); } }
function setupViewer() {
  const st = $('#v-stage');
  st.addEventListener('pointerdown', e => {
    st.setPointerCapture(e.pointerId);
    V.ptrs.set(e.pointerId, stagePoint(e));
    if (V.ptrs.size === 2) {
      const [a, b] = [...V.ptrs.values()];
      V.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      V.swipe = null;
    } else if (V.ptrs.size === 1) {
      V.swipe = { x: e.clientX, y: e.clientY, t: Date.now() };
    }
  });
  st.addEventListener('pointermove', e => {
    if (!V.ptrs.has(e.pointerId)) return;
    const prev = V.ptrs.get(e.pointerId), cur = stagePoint(e);
    V.ptrs.set(e.pointerId, cur);
    if (V.ptrs.size === 2 && V.pinch) {
      const [a, b] = [...V.ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      V.x += m.x - V.pinch.m.x; V.y += m.y - V.pinch.m.y;
      zoomAt(m.x, m.y, V.s * (d / (V.pinch.d || d)));
      V.pinch = { d, m };
    } else if (V.ptrs.size === 1 && V.s > 1) {
      V.x += cur.x - prev.x; V.y += cur.y - prev.y;
      applyV();
    }
  });
  const end = e => {
    if (!V.ptrs.has(e.pointerId)) return;
    V.ptrs.delete(e.pointerId);
    if (V.ptrs.size < 2) V.pinch = null;
    if (V.swipe && V.ptrs.size === 0 && V.s <= 1.001) {
      const dx = e.clientX - V.swipe.x, dy = e.clientY - V.swipe.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - V.swipe.t < 600) viewerStep(dx < 0 ? 1 : -1);
    }
    if (V.ptrs.size === 0) V.swipe = null;
  };
  st.addEventListener('pointerup', end);
  st.addEventListener('pointercancel', end);
  st.addEventListener('dblclick', e => { const p = stagePoint(e); zoomAt(p.x, p.y, V.s > 1.5 ? 1 : 2.5); });
  st.addEventListener('wheel', e => { e.preventDefault(); const p = stagePoint(e); zoomAt(p.x, p.y, V.s * Math.exp(-e.deltaY * 0.0025)); }, { passive: false });
  $('#v-in').onclick = () => { const c = stageCenter(); zoomAt(c.x, c.y, V.s * 1.6); };
  $('#v-out').onclick = () => { const c = stageCenter(); zoomAt(c.x, c.y, V.s / 1.6); };
  $('#v-prev').onclick = () => viewerStep(-1);
  $('#v-next').onclick = () => viewerStep(1);
  $('#v-save').onclick = () => { if (V.blob) download(V.blob, `${slug(V.name)}-${KIND[V.list[V.i].kind].toLowerCase()}-${V.i + 1}.jpg`); };
  $('#v-share').onclick = () => { if (V.blob) shareFiles([new File([V.blob], `${slug(V.name)}-${V.i + 1}.jpg`, { type: 'image/jpeg' })], { title: V.name }); };
  $('#viewer').addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') viewerStep(-1);
    else if (e.key === 'ArrowRight') viewerStep(1);
    else if (e.key === '+' || e.key === '=') $('#v-in').click();
    else if (e.key === '-') $('#v-out').click();
  });
  $('#viewer').addEventListener('close', () => { if (V.url) URL.revokeObjectURL(V.url); V.url = null; V.blob = null; $('#v-img').removeAttribute('src'); V.ptrs.clear(); });
  window.addEventListener('resize', () => { if ($('#viewer').open) fitViewer(); });
}

/* ---------- Files: download and share ---------- */
const slug = s => C.norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function canShareFiles() {
  try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.jpg', { type: 'image/jpeg' })] })); } catch (e) { return false; }
}
async function shareFiles(files, data = {}) {
  try {
    if (navigator.canShare && navigator.canShare({ files })) { await navigator.share({ ...data, files }); return true; }
  } catch (e) { if (e.name === 'AbortError') return true; }
  return false;
}

/* ---------- Claims ---------- */
async function shareClaim(it) {
  const text = C.claimText(it, { fmtDate, fmtMoney, catName, today });
  const recs = (await Promise.all(it.photos.map(p => DB.getPhoto(p.id).catch(() => null)))).filter(Boolean);
  const receipts = recs.filter(r => (it.photos.find(p => p.id === r.id) || {}).kind === 'receipt');
  const chosen = (receipts.length ? receipts : recs).slice(0, 4);
  const files = chosen.map((r, i) => new File([r.blob], `${slug(it.name)}-${(it.photos.find(p => p.id === r.id) || {}).kind || 'photo'}-${i + 1}.jpg`, { type: 'image/jpeg' }));
  const title = `Warranty claim: ${it.name}`;
  if (files.length && navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ title, text, files }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  if (navigator.share) {
    try { await navigator.share({ title, text }); if (files.length) toast('This browser can\'t attach photos. Save the receipt from the photo viewer.'); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  // No Web Share: copy the text and offer the receipt as a download.
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch (e) {}
  if (files.length) toast(copied ? 'Claim details copied. Download the receipt to attach it?' : 'Sharing isn\'t available here. Download the receipt?', { action: () => files.forEach(f => download(f, f.name)), label: 'Download' });
  else toast(copied ? 'Claim details copied to the clipboard' : 'Sharing isn\'t available in this browser');
}

/* ---------- Calendar ---------- */
function exportICS(list, filename) {
  const { text, count } = C.buildICS(list, today, { warrantyAlarms: settings.alarms.warranty, returnAlarms: settings.alarms.ret, fmtDate });
  if (!count) { toast('Nothing upcoming to add: the warranty and return window have ended.'); return; }
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const file = new File([blob], filename, { type: 'text/calendar' });
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (coarse && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Warranty reminders' }).catch(e => { if (e.name !== 'AbortError') download(blob, filename); });
  } else {
    download(blob, filename);
  }
  toast(`${C.plural(count, 'calendar event')} exported`);
}

/* ---------- Backup (ZIP with photos) ---------- */
let jszipP = null;
function loadJSZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (jszipP) return jszipP;
  jszipP = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = JSZIP_URL; s.integrity = JSZIP_SRI; s.crossOrigin = 'anonymous'; s.referrerPolicy = 'no-referrer';
    s.onload = () => window.JSZip ? resolve(window.JSZip) : reject(new Error('JSZip did not load'));
    s.onerror = () => { jszipP = null; s.remove(); reject(new Error("Couldn't load the ZIP tool. Connect to the internet once and try again.")); };
    document.head.append(s);
  });
  return jszipP;
}

async function buildBackup() {
  const JSZip = await loadJSZip();
  const zip = new JSZip();
  const data = { app: C.APP_ID, version: C.DATA_VERSION, exportedAt: new Date().toISOString(), categories: settings.categories, alarms: settings.alarms, items };
  zip.file('warranty-vault.json', JSON.stringify(data, null, 1), { compression: 'DEFLATE' });
  zip.file('README.txt', 'Warranty Vault backup.\r\nImport it in Settings > Backup > Import backup at https://afonsobranco.github.io/warranty-vault/\r\nphotos/ holds the receipt and product photos as JPEG files.\r\n');
  const wanted = new Set(items.flatMap(i => i.photos.map(p => p.id)));
  let n = 0;
  for (const rec of await DB.allPhotos()) {
    if (!wanted.has(rec.id)) continue;
    zip.file(`photos/${rec.id}.jpg`, rec.blob);
    if (rec.thumb) zip.file(`photos/${rec.id}-thumb.jpg`, rec.thumb);
    n++;
  }
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
  return { blob, photos: n, name: `warranty-vault-backup-${today}.zip` };
}

async function exportBackup({ share = false } = {}) {
  if (!items.length) { toast('Nothing to back up yet'); return; }
  const btn = share ? $('#share-zip') : $('#export-zip');
  btn.disabled = true;
  toast('Preparing backup…', { ms: 60000 });
  try {
    const { blob, photos, name } = await buildBackup();
    if (share) {
      const ok = await shareFiles([new File([blob], name, { type: 'application/zip' })], { title: 'Warranty Vault backup' });
      if (!ok) download(blob, name);
    } else {
      download(blob, name);
    }
    backupInfo.last = new Date().toISOString(); backupInfo.snooze = null; saveBackupInfo();
    toast(`Backup ready: ${C.plural(items.length, 'item')}, ${C.plural(photos, 'photo')}, ${fmtBytes(blob.size)}`);
    renderAll(); renderSettings();
  } catch (e) {
    toast(e.message || 'Backup failed');
  } finally { btn.disabled = false; }
}

let pendingImport = null;
async function readImport(file) {
  pendingImport = null;
  let JSZip;
  try { JSZip = await loadJSZip(); } catch (e) { toast(e.message); return; }
  let zip, data;
  try {
    zip = await JSZip.loadAsync(file);
    const f = zip.file('warranty-vault.json');
    if (!f) throw new Error('This ZIP is not a Warranty Vault backup (warranty-vault.json is missing).');
    data = JSON.parse(await f.async('string'));
  } catch (e) {
    const msg = e instanceof SyntaxError ? 'The backup data inside the ZIP is damaged.' : /^This ZIP/.test(e.message || '') ? e.message : "This isn't a ZIP file, or it is damaged.";
    showImport({ errors: [msg] });
    return;
  }
  const names = new Set(Object.keys(zip.files));
  const parsed = C.parseBackup(data, names);
  if (parsed.items && parsed.items.length) pendingImport = { zip, parsed, alarms: data.alarms };
  showImport(parsed, file.name);
}

function showImport(p, fileName = '') {
  const body = $('#im-body');
  const ok = p.items && p.items.length;
  $('#im-go').hidden = !ok;
  if (!ok) {
    body.innerHTML = `<p>This file can't be imported.</p><ul class="errs">${(p.errors || []).slice(0, 8).map(e => `<li>${esc(e)}</li>`).join('')}</ul>`;
    openDialog($('#import-dlg'));
    return;
  }
  const plan = C.mergePlan(items, p.items);
  const nNew = plan.filter(x => x.kind === 'new').length, nUpd = plan.length - nNew;
  const nPh = p.items.reduce((n, i) => n + i.photos.length, 0);
  const when = p.exportedAt ? fmtDate(C.todayISO(new Date(p.exportedAt))) : 'unknown date';
  body.innerHTML = `
    <p style="margin-top:0"><strong>${esc(fileName)}</strong><br><span class="hint">Made on ${esc(when)} · ${C.plural(p.items.length, 'item')} · ${C.plural(nPh, 'photo')}</span></p>
    <ul class="preview-list">${plan.map(x => `<li><span>${esc(x.it.name)} <span class="hint">· ${fmtDate(x.it.purchaseDate)}${x.it.photos.length ? ` · ${C.plural(x.it.photos.length, 'photo')}` : ''}</span></span><span class="st ${x.kind === 'update' ? 'upd' : ''}">${x.kind === 'update' ? 'Replaces' : 'New'}</span></li>`).join('')}</ul>
    ${p.errors.length ? `<p class="hint" style="margin:10px 0 0">${C.plural(p.errors.length, 'entry', 'entries')} skipped:</p><ul class="errs">${p.errors.slice(0, 5).map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    ${p.missingPhotos ? `<p class="hint" style="color:var(--warn)">${C.plural(p.missingPhotos, 'photo')} listed in the backup ${p.missingPhotos === 1 ? 'is' : 'are'} missing from the ZIP and will be skipped.</p>` : ''}
    <div style="margin-top:16px">
      <label class="radio"><input type="radio" name="im-mode" value="merge" checked><span><strong>Merge</strong><small>Add ${C.plural(nNew, 'new item')}${nUpd ? ` and replace ${nUpd} with the backup's version` : ''}. Everything else stays.</small></span></label>
      <label class="radio"><input type="radio" name="im-mode" value="replace"><span><strong>Replace everything</strong><small>Delete the ${C.plural(items.length, 'item')} on this device first, then import.</small></span></label>
    </div>`;
  openDialog($('#import-dlg'));
}

async function runImport() {
  if (!pendingImport) return;
  const mode = ($('input[name="im-mode"]:checked') || {}).value || 'merge';
  if (mode === 'replace' && items.length && !(await confirmBox(`This deletes the ${C.plural(items.length, 'item')} on this device and their photos, and puts the backup in their place.`, { title: 'Replace everything?', ok: 'Replace', danger: true }))) return;
  const { zip, parsed, alarms } = pendingImport;
  const btn = $('#im-go');
  btn.disabled = true; btn.textContent = 'Importing…';
  try {
    const photos = [];
    for (const it of parsed.items) {
      for (const p of it.photos) {
        const raw = await zip.file(`photos/${p.id}.jpg`).async('blob');
        const blob = new Blob([raw], { type: 'image/jpeg' });
        const tf = zip.file(`photos/${p.id}-thumb.jpg`);
        const thumb = tf ? new Blob([await tf.async('blob')], { type: 'image/jpeg' }) : await makeThumb(blob).catch(() => blob);
        photos.push({ id: p.id, itemId: it.id, kind: p.kind, blob, thumb, w: p.w, h: p.h, size: blob.size, createdAt: Date.now() });
        p.size = blob.size;
      }
    }
    let removePhotoIds = [];
    if (mode === 'merge') {
      const incoming = new Set(photos.map(p => p.id));
      for (const it of parsed.items) {
        const old = items.find(i => i.id === it.id);
        if (old) removePhotoIds.push(...old.photos.map(p => p.id).filter(id => !incoming.has(id)));
      }
      const have = new Set(settings.categories.map(c => c.id));
      const extra = parsed.categories.filter(c => !have.has(c.id));
      settings.categories = [...settings.categories.filter(c => c.id !== 'other'), ...extra.filter(c => c.id !== 'other'), settings.categories.find(c => c.id === 'other') || { id: 'other', name: 'Other' }];
    } else {
      settings.categories = parsed.categories;
      if (alarms) settings.alarms = { warranty: Array.isArray(alarms.warranty) ? alarms.warranty : settings.alarms.warranty, ret: Array.isArray(alarms.ret) ? alarms.ret : settings.alarms.ret };
    }
    saveSettings();
    await DB.bulkPut(parsed.items, photos, { replace: mode === 'replace', removePhotoIds });
    syncChanged();
    for (const id of [...removePhotoIds, ...photos.map(p => p.id)]) forgetThumb(id);
    if (mode === 'replace') items = parsed.items;
    else { const m = new Map(items.map(i => [i.id, i])); for (const it of parsed.items) m.set(it.id, it); items = [...m.values()]; }
    pendingImport = null;
    $('#import-dlg').close();
    renderAll(); renderSettings();
    toast(`Imported ${C.plural(parsed.items.length, 'item')} and ${C.plural(photos.length, 'photo')}`);
    requestPersist();
  } catch (e) {
    toast('Import failed: ' + (e.message || e));
  } finally { btn.disabled = false; btn.textContent = 'Import'; }
}

/* ---------- Examples (generated receipts, so the app can be tried right away) ---------- */
function receiptImage(store, lines, total, date) {
  const W = 1240, H = 2000;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#d8d2c8'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fbfaf6'; g.fillRect(170, 80, 900, 1840);
  for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.035})`; g.fillRect(170 + Math.random() * 900, 80 + Math.random() * 1840, 2, 2); }
  g.fillStyle = '#26221f'; g.textAlign = 'center';
  g.font = 'bold 64px ui-monospace, Menlo, monospace'; g.fillText(store.toUpperCase(), W / 2, 230);
  g.font = '34px ui-monospace, Menlo, monospace';
  g.fillText('NIF 500 000 000 · Lisboa', W / 2, 290);
  g.fillText(`Fatura simplificada  ${date}`, W / 2, 345);
  g.textAlign = 'left';
  let y = 470;
  for (const [txt, amt] of lines) { g.fillText(txt, 230, y); g.textAlign = 'right'; g.fillText(amt, 1010, y); g.textAlign = 'left'; y += 64; }
  g.fillRect(230, y, 780, 4); y += 80;
  g.font = 'bold 48px ui-monospace, Menlo, monospace'; g.fillText('TOTAL', 230, y); g.textAlign = 'right'; g.fillText(total, 1010, y);
  g.textAlign = 'center'; g.font = '32px ui-monospace, Menlo, monospace';
  g.fillText('IVA incluído à taxa de 23%', W / 2, y + 110);
  g.fillText('Garantia: 3 anos (DL 84/2021)', W / 2, y + 170);
  g.fillText('Obrigado pela preferência!', W / 2, y + 260);
  return new Promise(r => c.toBlob(r, 'image/png'));
}
async function loadExamples() {
  if (items.length && !(await confirmBox('Six example items will be added next to your own. You can delete them any time.', { title: 'Add examples?', ok: 'Add examples' }))) return;
  const ago = n => C.addDays(today, -n);
  const monthsAgo = (m, plus = 0) => C.addDays(C.addMonths(today, -m), plus);
  const defs = [
    { name: 'Robot vacuum', store: 'Worten', category: 'appliances', price: 299, purchaseDate: ago(10), returnDays: 30, serial: 'RV-7731-PT', receipt: [['Robot aspirador', '299,00']] },
    { name: 'Wireless headphones', store: 'Fnac.pt', category: 'electronics', price: 179.9, purchaseDate: ago(6), deliveryDate: ago(4), channel: 'online', notes: 'Order 2026-118812', receipt: [['Auscultadores BT', '179,90']] },
    { name: 'Coffee machine', store: 'Continente', category: 'appliances', price: 89.99, purchaseDate: C.addDays(C.addMonths(today, -36), 20), receipt: [['Máquina café', '89,99']] },
    { name: 'Road bike (used)', store: 'Bike shop Porto', category: 'other', price: 650, condition: 'used', warrantyMonths: 18, purchaseDate: monthsAgo(16, 25), notes: '18 months agreed with the seller, written on the invoice.' },
    { name: 'Sofa', store: 'IKEA', category: 'furniture', price: 749, purchaseDate: monthsAgo(20), extendedEnd: C.addMonths(today, 70) },
    { name: 'Cordless drill', store: 'Leroy Merlin', category: 'tools', price: 119, purchaseDate: monthsAgo(50) },
  ];
  toast('Adding examples…');
  for (const d of defs) {
    const id = C.uid();
    const photos = [];
    if (d.receipt) {
      try {
        const png = await receiptImage(d.store, d.receipt, d.receipt[0][1] + ' €', fmtDate(d.purchaseDate));
        const c = await compress(png);
        photos.push({ id: C.uid(), itemId: id, kind: 'receipt', blob: c.blob, thumb: c.thumb, w: c.w, h: c.h, size: c.size, createdAt: Date.now() });
      } catch (e) {}
    }
    const { item } = C.normalizeItem({ ...d, id, photos: photos.map(p => ({ id: p.id, kind: p.kind, w: p.w, h: p.h, size: p.size })), createdAt: Date.now(), updatedAt: Date.now() }, settings.categories.map(c => c.id));
    await DB.saveItem(item, { addPhotos: photos });
    items.push(item);
    syncChanged();
  }
  renderAll();
  toast('Examples added. Tap one to see the details.');
}

/* ---------- Theme ---------- */
function effectiveDark() { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; }
function applyTheme(choice) {
  if (choice === 'light' || choice === 'dark') { document.documentElement.dataset.theme = choice; lsSet(K.theme, choice); }
  else { delete document.documentElement.dataset.theme; lsDel(K.theme); }
  syncThemeUI();
}
function syncThemeUI() {
  const dark = effectiveDark();
  const b = $('#theme-btn');
  b.innerHTML = icon(dark ? 'sun' : 'moon');
  b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  b.title = b.getAttribute('aria-label');
  const explicit = document.documentElement.dataset.theme;
  for (const m of $$('meta[name="theme-color"]')) m.content = explicit ? (explicit === 'dark' ? '#121110' : '#f6f5f3') : (m.media.includes('dark') ? '#121110' : '#f6f5f3');
  const pref = lsGet(K.theme) || 'system';
  $$('#theme-seg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.themeChoice === pref)));
}

/* ---------- Events ---------- */
function bind() {
  document.addEventListener('click', async e => {
    const t = e.target.closest('[data-tab],[data-action],[data-open],[data-view],[data-copy],[data-rm],[data-kind],[data-cat-del]');
    if (!t) return;
    if (t.dataset.tab) return setTab(t.dataset.tab);
    if (t.dataset.open) return openDetail(t.dataset.open);
    if (t.dataset.view !== undefined) { const it = items.find(i => i.id === detailId); if (it) openViewer(it, Number(t.dataset.view)); return; }
    if (t.dataset.copy !== undefined) { try { await navigator.clipboard.writeText(t.dataset.copy); toast('Serial number copied'); } catch (err) { toast("Couldn't copy"); } return; }
    if (t.dataset.rm !== undefined) {
      const [p] = draft.photos.splice(Number(t.dataset.rm), 1);
      if (p && !p.isNew) draft.removed.push(p.id);
      if (p && p.url) URL.revokeObjectURL(p.url);
      renderEditorPhotos();
      return;
    }
    if (t.dataset.kind !== undefined) {
      const p = draft.photos[Number(t.dataset.kind)];
      p.kind = p.kind === 'receipt' ? 'product' : p.kind === 'product' ? 'other' : 'receipt';
      renderEditorPhotos();
      return;
    }
    if (t.dataset.catDel) {
      const id = t.dataset.catDel;
      const n = items.filter(i => i.category === id).length;
      const name = catName(id);
      if (n && !(await confirmBox(`${C.plural(n, 'item')} in ${name} will move to Other.`, { title: `Remove ${name}?`, ok: 'Remove' }))) return;
      settings.categories = settings.categories.filter(c => c.id !== id);
      saveSettings();
      if (n) {
        const moved = items.filter(i => i.category === id).map(i => ({ ...i, category: 'other', updatedAt: Date.now() }));
        for (const it of moved) await DB.saveItem(it);
        syncChanged();
        items = items.map(i => moved.find(m => m.id === i.id) || i);
      }
      renderAll(); renderSettings();
      return;
    }
    const it = items.find(i => i.id === detailId);
    switch (t.dataset.action) {
      case 'add': return openEditor();
      case 'examples': return loadExamples();
      case 'info': return openDialog($('#info-dlg'));
      case 'backup': setTab('settings'); return exportBackup();
      case 'snooze': backupInfo.snooze = Date.now() + 7 * 86400000; saveBackupInfo(); return renderBanners();
      case 'clear-filters': ui = { ...ui, q: '', cat: 'all', store: 'all', state: 'all' }; $('#q').value = ''; saveUI(); return renderItems();
      case 'edit': return it && openEditor(it.id);
      case 'edit-photos': return it && openEditor(it.id, { focusPhotos: true });
      case 'delete': return it && deleteItem(it.id);
      case 'claim': return it && shareClaim(it);
      case 'item-ics': return it && exportICS([it], `${slug(it.name)}-warranty.ics`);
    }
  });

  $('#theme-btn').onclick = () => applyTheme(effectiveDark() ? 'light' : 'dark');
  $$('#theme-seg button').forEach(b => b.onclick = () => applyTheme(b.dataset.themeChoice));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeUI);

  // Overview window
  $$('#ending-seg button').forEach(b => b.onclick = () => { ui.endingDays = Number(b.dataset.days); saveUI(); renderOverview(); });

  // Filters
  let qTimer;
  $('#q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { ui.q = $('#q').value; renderItems(); }, 120); });
  $('#f-cat').onchange = () => { ui.cat = $('#f-cat').value; saveUI(); renderItems(); };
  $('#f-store').onchange = () => { ui.store = $('#f-store').value; saveUI(); renderItems(); };
  $('#f-sort').onchange = () => { ui.sort = $('#f-sort').value; saveUI(); renderItems(); };
  $$('#f-state button').forEach(b => b.onclick = () => { ui.state = b.dataset.state; saveUI(); renderItems(); });

  // Editor
  $('#ed-form').addEventListener('submit', e => { e.preventDefault(); saveEditor(); });
  $('#ed-delete').onclick = () => draft && draft.id && deleteItem(draft.id);
  $('#dt-edit').onclick = () => detailId && openEditor(detailId);
  $$('#ed-channel button').forEach(b => b.onclick = () => {
    draft.channel = b.dataset.v;
    if (draft.channel === 'online' && $('#ed-withdrawal').value === '') $('#ed-withdrawal').value = C.LEGAL.withdrawalDays;
    syncEditor();
  });
  $$('#ed-cond button').forEach(b => b.onclick = () => { draft.condition = b.dataset.v; syncEditor(); });
  $$('#ed-month-chips .chip').forEach(b => b.onclick = () => { $('#ed-months').value = b.dataset.v; draft.monthsTouched = true; syncEditor(); });
  $$('#ed-return-chips .chip').forEach(b => b.onclick = () => { $('#ed-return').value = b.dataset.v === '0' ? '' : b.dataset.v; syncEditor(); });
  $('#ed-months').addEventListener('input', () => { draft.monthsTouched = true; syncEditor(); });
  for (const id of ['ed-date', 'ed-delivery', 'ed-withdrawal', 'ed-return', 'ed-ext', 'ed-price']) $('#' + id).addEventListener('input', syncEditor);
  $('#ed-date').addEventListener('change', syncEditor);
  $('#ed-name').addEventListener('input', () => { if (!$('#ed-name-err').hidden && $('#ed-name').value.trim()) showErr('name', ''); });
  $('#ed-ext-clear').onclick = () => { $('#ed-ext').value = ''; syncEditor(); $('#ed-ext').focus(); };
  for (const id of ['ed-cam', 'ed-gal']) $('#' + id).addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('#editor').addEventListener('close', () => {
    if (draft) { for (const p of draft.photos) if (p.url) URL.revokeObjectURL(p.url); draft = null; }
  });
  // Paste an image (desktop) or drop files into the editor.
  $('#editor').addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length && draft) { e.preventDefault(); addFiles(f); } });
  $('#editor').addEventListener('dragover', e => { if (draft && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  $('#editor').addEventListener('drop', e => { if (draft && e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });

  // Settings
  $('#export-zip').onclick = () => exportBackup();
  $('#share-zip').onclick = () => exportBackup({ share: true });
  $('#import-zip').onclick = () => $('#import-file').click();
  $('#import-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) readImport(f); });
  $('#im-go').onclick = runImport;
  $('#export-ics').onclick = () => exportICS(items, 'warranty-vault.ics');
  const alarmList = v => v ? v.split(',').map(Number) : [];
  $('#al-warranty').onchange = () => { settings.alarms.warranty = alarmList($('#al-warranty').value); saveSettings(); };
  $('#al-return').onchange = () => { settings.alarms.ret = alarmList($('#al-return').value); saveSettings(); };
  $('#persist-btn').onclick = async () => { await requestPersist(true); renderStorage(); };
  $('#cats').addEventListener('change', e => {
    const inp = e.target.closest('[data-cat]');
    if (!inp) return;
    const c = settings.categories.find(x => x.id === inp.dataset.cat);
    const name = inp.value.trim().slice(0, 40);
    if (c && name) { c.name = name; saveSettings(); renderAll(); } else if (c) inp.value = c.name;
  });
  $('#cat-add').onclick = () => {
    let n = 1; while (settings.categories.some(c => c.id === 'custom-' + n)) n++;
    const other = settings.categories.findIndex(c => c.id === 'other');
    settings.categories.splice(other < 0 ? settings.categories.length : other, 0, { id: 'custom-' + n, name: 'New category' });
    saveSettings(); renderSettings(); renderFilters();
    const inputs = $$('#cats [data-cat]');
    const inp = inputs.find(i => i.dataset.cat === 'custom-' + n);
    if (inp) { inp.focus(); inp.select(); }
  };
  $('#wipe').onclick = async () => {
    const synced = !!window.TunaSync?.status?.('warranty-vault')?.connected;
    if (!(await confirmBox(`Every item, photo and setting on this device will be deleted${synced ? ', and in the Google Drive copy too (sync is on)' : ''}. Export a backup first if you might want them back. This can't be undone.`, { title: 'Delete everything?', ok: 'Delete everything', danger: true }))) return;
    try { await DB.clearAll(); } catch (e) { toast('Could not delete: ' + e.message); return; }
    for (const k of Object.values(K)) if (k !== K.theme) lsDel(k);
    syncChanged();
    for (const id of [...thumbCache.keys()]) forgetThumb(id);
    items = []; loadSettings(); renderAll(); renderSettings();
    toast('Everything was deleted');
  };

  $('#detail').addEventListener('close', () => { detailId = null; });

  // Day rollover and returning to the app.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && C.todayISO() !== today) renderAll(); });
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (TABS.includes(h)) setTab(h, { scroll: false }); });
}

/* ---------- Drive sync (Tuna Sync) ----------
   The synced data is the backup's JSON (items, categories, alarms) plus every photo as a Blob.
   Tuna Sync stores each Blob once in Drive, keyed by its SHA-256, so editing an item's text
   uploads only the small JSON and a new photo uploads just that photo. */
async function syncExport() {
  // Read from IndexedDB (the source of truth), sorted, so the same data always hashes the same.
  const [raw, recs] = await Promise.all([DB.allItems(), DB.allPhotos()]);
  const list = raw.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const wanted = new Set(list.flatMap(i => (i.photos || []).map(p => p.id)));
  const photos = {};
  for (const r of recs) if (wanted.has(r.id) && r.blob) photos[r.id] = { blob: r.blob, thumb: r.thumb || null };
  return { app: C.APP_ID, version: C.DATA_VERSION, categories: settings.categories, alarms: settings.alarms, items: list, photos };
}
async function syncImport(d) {
  const src = d && typeof d === 'object' ? d : { app: C.APP_ID, version: C.DATA_VERSION, items: [] };
  const blobs = src.photos && typeof src.photos === 'object' ? src.photos : {};
  const isBlob = v => v instanceof Blob;
  const names = new Set(Object.keys(blobs).filter(id => isBlob(blobs[id]?.blob)).map(id => `photos/${id}.jpg`));
  const parsed = C.parseBackup({ ...src, items: Array.isArray(src.items) ? src.items : [] }, names);
  if (!parsed.items) throw new Error(parsed.errors?.[0] || 'Unreadable Drive copy'); // wrong app/version: keep local data untouched
  const photos = [];
  for (const it of parsed.items) for (const p of it.photos) {
    const b = blobs[p.id];
    const thumb = isBlob(b.thumb) ? b.thumb : await makeThumb(b.blob).catch(() => b.blob);
    photos.push({ id: p.id, itemId: it.id, kind: p.kind, blob: b.blob, thumb, w: p.w, h: p.h, size: b.blob.size, createdAt: Date.now() });
  }
  await DB.bulkPut(parsed.items, photos, { replace: true });
  settings.categories = parsed.categories;
  settings.alarms = normalizeAlarms(src.alarms);
  persistSettings();
  for (const id of [...thumbCache.keys()]) forgetThumb(id);
  items = parsed.items;
  // The data under the screen was replaced: close anything that was showing or editing the old copy.
  for (const id of ['editor', 'detail', 'viewer', 'import-dlg']) { const dl = $('#' + id); if (dl && dl.open) dl.close(); }
  draft = null; pendingImport = null;
  renderAll();
  if (tab === 'settings') renderSettings();
}
function registerSync() {
  const ts = window.TunaSync;
  if (!ts || !ts.register) return; // the shared script didn't load (offline first visit, blocked): the app works as before
  ts.register({
    app: 'warranty-vault', title: 'Warranty Vault', schemaVersion: C.DATA_VERSION,
    exportData: syncExport,
    importData: syncImport,
    isEmpty: d => !d || !Array.isArray(d.items) || d.items.length === 0,
    summarize: d => {
      const n = Array.isArray(d.items) ? d.items.length : 0;
      const ph = Array.isArray(d.items) ? d.items.reduce((s, i) => s + (Array.isArray(i.photos) ? i.photos.length : 0), 0) : 0;
      return `${C.plural(n, 'item')} · ${C.plural(ph, 'photo')}`;
    },
  });
}

/* ---------- Start ---------- */
async function init() {
  if (history.state && history.state.wvDialog) history.replaceState(null, ''); // stale entry after a reload
  loadSettings();
  syncThemeUI();
  setupViewer();
  bind();
  try {
    const raw = await DB.allItems();
    const ids = settings.categories.map(c => c.id);
    items = raw.map(r => C.normalizeItem(r, ids).item).filter(Boolean);
  } catch (e) {
    dbOK = false;
    $('#storage-banner-text').textContent = "This browser isn't letting the app store data (private mode?). Items can't be saved here.";
    $('#storage-banner').hidden = false;
  }
  const h = location.hash.slice(1);
  setTab(TABS.includes(h) ? h : 'overview', { scroll: false });
  renderAll();
  if (h === 'add' && dbOK) openEditor();
  if (dbOK) registerSync();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
init();
