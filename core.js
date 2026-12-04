/* Warranty Vault: pure logic (no DOM, no storage). Dates are ISO strings 'YYYY-MM-DD'
   handled in UTC so that time zones and DST never shift a day. */

export const APP_ID = 'warranty-vault';
export const DATA_VERSION = 1;

/* Portuguese defaults. General information, see the info sheet and README for sources. */
export const LEGAL = {
  newMonths: 36,          // DL 84/2021, art. 12(1): 3 years from delivery, purchases from 1 Jan 2022
  usedMonths: 18,         // DL 84/2021, art. 12(3): used goods, may be reduced to 18 months by agreement
  oldNewMonths: 24,       // DL 67/2003: 2 years for purchases before 1 Jan 2022
  oldUsedMonths: 12,      // DL 67/2003: used goods could be reduced to 1 year by agreement
  regimeStart: '2022-01-01',
  withdrawalDays: 14,     // DL 24/2014, art. 10: distance (online, phone) purchases
};

export const DEFAULT_CATEGORIES = [
  { id: 'electronics', name: 'Electronics' },
  { id: 'appliances', name: 'Appliances' },
  { id: 'furniture', name: 'Furniture' },
  { id: 'clothing', name: 'Clothing' },
  { id: 'tools', name: 'Tools' },
  { id: 'other', name: 'Other' },
];

/* ---------- Dates ---------- */
const pad = n => String(n).padStart(2, '0');
export function isISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const { y, m, d } = parseISO(s);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m) && y >= 1900 && y <= 2200;
}
export function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return { y, m, d }; }
export function toISO(y, m, d) { return `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`; }
export function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
export function todayISO(now = new Date()) { return toISO(now.getFullYear(), now.getMonth() + 1, now.getDate()); }
const toUTC = s => { const { y, m, d } = parseISO(s); return Date.UTC(y, m - 1, d); };
export function addDays(s, n) { const t = new Date(toUTC(s) + n * 86400000); return toISO(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
/* Adds calendar months. When the target month is shorter, the period ends on its last day
   (29 Feb 2024 + 36 months = 28 Feb 2027), as periods counted in months/years do in Portuguese law. */
export function addMonths(s, n) {
  const { y, m, d } = parseISO(s);
  const idx = (y * 12 + (m - 1)) + n;
  const ny = Math.floor(idx / 12), nm = idx - ny * 12 + 1;
  return toISO(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}
export function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); }
export const maxISO = (...xs) => xs.filter(Boolean).sort().pop() || null;

/* ---------- Item maths ---------- */
/* Suggested legal warranty length, from the purchase date and condition. */
export function legalMonths(condition, purchaseDate) {
  const old = isISODate(purchaseDate) && purchaseDate < LEGAL.regimeStart;
  if (condition === 'used') return old ? LEGAL.oldUsedMonths : LEGAL.usedMonths;
  return old ? LEGAL.oldNewMonths : LEGAL.newMonths;
}

/* The warranty and the withdrawal period run from delivery; the store's own return window from purchase. */
export function startDate(item) { return isISODate(item.deliveryDate) && item.deliveryDate >= item.purchaseDate ? item.deliveryDate : item.purchaseDate; }

export function dates(item) {
  const start = startDate(item);
  const legalEnd = item.warrantyMonths > 0 ? addMonths(start, item.warrantyMonths) : null;
  const extEnd = isISODate(item.extendedEnd) ? item.extendedEnd : null;
  const warrantyEnd = maxISO(legalEnd, extEnd);
  const storeReturnEnd = item.returnDays > 0 ? addDays(item.purchaseDate, item.returnDays) : null;
  const withdrawalEnd = item.channel === 'online' && item.withdrawalDays > 0 ? addDays(start, item.withdrawalDays) : null;
  const returnEnd = maxISO(storeReturnEnd, withdrawalEnd);
  return { start, legalEnd, extEnd, warrantyEnd, storeReturnEnd, withdrawalEnd, returnEnd, extended: !!(extEnd && legalEnd && extEnd > legalEnd) || (!!extEnd && !legalEnd) };
}

/* Status of an item on a given day. */
export function status(item, today) {
  const d = dates(item);
  const wLeft = d.warrantyEnd ? daysBetween(today, d.warrantyEnd) : null;
  const rLeft = d.returnEnd ? daysBetween(today, d.returnEnd) : null;
  return {
    ...d,
    warrantyLeft: wLeft,
    returnLeft: rLeft,
    active: wLeft !== null && wLeft >= 0,
    returnOpen: rLeft !== null && rLeft >= 0,
    noWarranty: !d.warrantyEnd,
  };
}

/* "ends in 23 days", "ends today", "ended 5 days ago", "ends in 14 months", "ends in 2 years 3 months". */
export function relLabel(days, verb = 'ends') {
  const past = verb === 'ends' ? 'ended' : verb === 'closes' ? 'closed' : verb + 'ed';
  if (days === 0) return `${verb} today`;
  if (days === 1) return `${verb} tomorrow`;
  if (days === -1) return `${past} yesterday`;
  const n = Math.abs(days);
  return days > 0 ? `${verb} in ${spanLabel(n)}` : `${past} ${spanLabel(n)} ago`;
}
export function spanLabel(n) {
  if (n < 100) return plural(n, 'day');
  const months = Math.round(n / 30.4375);
  if (months < 24) return plural(months, 'month');
  const y = Math.floor(months / 12), m = months % 12;
  return m ? `${plural(y, 'year')} ${plural(m, 'month')}` : plural(y, 'year');
}
export const plural = (n, w, ws = w + 's') => `${n} ${n === 1 ? w : ws}`;

/* Human length of a warranty in months: 36 -> "3 years", 18 -> "18 months". */
export function monthsLabel(m) {
  if (!m) return 'none';
  if (m % 12 === 0) return plural(m / 12, 'year');
  return plural(m, 'month');
}

/* ---------- Dashboard ---------- */
export function returnsClosing(items, today, withinDays = 30) {
  return items.map(it => ({ it, st: status(it, today) }))
    .filter(x => x.st.returnOpen && x.st.returnLeft <= withinDays)
    .sort((a, b) => a.st.returnLeft - b.st.returnLeft || a.it.name.localeCompare(b.it.name));
}
export function warrantiesEnding(items, today, withinDays) {
  return items.map(it => ({ it, st: status(it, today) }))
    .filter(x => x.st.active && x.st.warrantyLeft <= withinDays)
    .sort((a, b) => a.st.warrantyLeft - b.st.warrantyLeft || a.it.name.localeCompare(b.it.name));
}

/* Search and filters. q matches name, store, serial, notes and category name. */
export function filterItems(items, { q = '', cat = 'all', store = 'all', state = 'all' } = {}, today, catName = id => id) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  return items.filter(it => {
    if (cat !== 'all' && it.category !== cat) return false;
    if (store !== 'all' && norm(it.store) !== norm(store)) return false;
    if (state !== 'all') {
      const st = status(it, today);
      if (state === 'active' && !st.active) return false;
      if (state === 'expired' && st.active) return false;
    }
    if (!words.length) return true;
    const hay = norm([it.name, it.store, it.serial, it.notes, catName(it.category)].join(' '));
    return words.every(w => hay.includes(w));
  });
}
export const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function stores(items) {
  const seen = new Map();
  for (const it of items) { const k = norm(it.store); if (k && !seen.has(k)) seen.set(k, it.store.trim()); }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt'));
}

/* Sort: active first by warranty end soonest, then expired most recently ended. */
export function sortItems(list, today, by = 'ending') {
  const withSt = list.map(it => ({ it, st: status(it, today) }));
  const cmp = {
    ending: (a, b) => (b.st.active - a.st.active) || (a.st.active ? (a.st.warrantyEnd || '9999').localeCompare(b.st.warrantyEnd || '9999') : (b.st.warrantyEnd || '').localeCompare(a.st.warrantyEnd || '')),
    recent: (a, b) => b.it.purchaseDate.localeCompare(a.it.purchaseDate) || b.it.createdAt - a.it.createdAt,
    name: (a, b) => a.it.name.localeCompare(b.it.name, 'pt'),
    price: (a, b) => (b.it.price ?? -1) - (a.it.price ?? -1),
  }[by] || (() => 0);
  return withSt.sort((a, b) => cmp(a, b) || a.it.name.localeCompare(b.it.name, 'pt'));
}

/* ---------- Parsing and validation ---------- */
/* Accepts "1299,99", "1 299,99", "1.299,99", "1299.99", "€ 12". Returns a number or null (empty), NaN when invalid. */
export function parsePrice(raw) {
  let s = String(raw ?? '').replace(/[€\s\u00a0]/g, '').replace(/eur$/i, '');
  if (!s) return null;
  if (!/^\d[\d.,]*$/.test(s)) return NaN;
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  const dec = Math.max(lastComma, lastDot);
  if (dec >= 0 && s.length - dec - 1 <= 2 && !(lastComma >= 0 && lastDot >= 0 && s.length - dec - 1 === 3)) {
    s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
  } else {
    s = s.replace(/[.,]/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.round(n * 100) / 100 : NaN;
}

const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const int = (v, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; };

/* Normalises an item from storage or a backup. Returns { item } or { error }. */
export function normalizeItem(raw, catIds = DEFAULT_CATEGORIES.map(c => c.id)) {
  if (!raw || typeof raw !== 'object') return { error: 'not an object' };
  const name = str(raw.name, 120);
  if (!name) return { error: 'missing name' };
  if (!isISODate(raw.purchaseDate)) return { error: `"${name}": invalid purchase date` };
  const id = typeof raw.id === 'string' && /^[\w-]{4,64}$/.test(raw.id) ? raw.id : uid();
  const price = raw.price === null || raw.price === undefined || raw.price === '' ? null : Number(raw.price);
  const photos = Array.isArray(raw.photos) ? raw.photos.filter(p => p && typeof p.id === 'string' && /^[\w-]{4,64}$/.test(p.id)).slice(0, 40).map(p => ({
    id: p.id, kind: p.kind === 'product' ? 'product' : p.kind === 'other' ? 'other' : 'receipt',
    w: int(p.w, 1, 20000) || 0, h: int(p.h, 1, 20000) || 0, size: int(p.size, 0, 1e9) || 0,
  })) : [];
  const item = {
    id, name,
    store: str(raw.store, 80),
    category: catIds.includes(raw.category) ? raw.category : 'other',
    purchaseDate: raw.purchaseDate,
    deliveryDate: isISODate(raw.deliveryDate) && raw.deliveryDate >= raw.purchaseDate ? raw.deliveryDate : '',
    price: Number.isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : null,
    condition: raw.condition === 'used' ? 'used' : 'new',
    channel: raw.channel === 'online' ? 'online' : 'store',
    warrantyMonths: int(raw.warrantyMonths, 0, 600) ?? legalMonths(raw.condition, raw.purchaseDate),
    extendedEnd: isISODate(raw.extendedEnd) ? raw.extendedEnd : '',
    returnDays: int(raw.returnDays, 0, 3650) || 0,
    withdrawalDays: raw.channel === 'online' ? (int(raw.withdrawalDays, 0, 365) ?? LEGAL.withdrawalDays) : 0,
    serial: str(raw.serial, 120),
    notes: str(raw.notes, 4000),
    photos,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
  };
  return { item };
}

export function normalizeCategories(raw) {
  const out = [];
  const seen = new Set();
  for (const c of Array.isArray(raw) ? raw : []) {
    const id = typeof c?.id === 'string' && /^[\w-]{1,40}$/.test(c.id) ? c.id : null;
    const name = str(c?.name, 40);
    if (id && name && !seen.has(id)) { seen.add(id); out.push({ id, name }); }
  }
  if (!seen.has('other')) out.push({ id: 'other', name: 'Other' });
  return out.length > 1 ? out : DEFAULT_CATEGORIES.map(c => ({ ...c }));
}

export function uid() {
  const a = new Uint8Array(9);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

/* ---------- Backup manifest ---------- */
/* Validates the JSON inside a backup ZIP. photoNames is the set of files present in the ZIP. */
export function parseBackup(data, photoNames = null) {
  const errors = [];
  if (!data || typeof data !== 'object') return { errors: ['The file has no backup data.'] };
  if (data.app !== APP_ID) return { errors: ['This file is not a Warranty Vault backup.'] };
  if (!(data.version >= 1 && data.version <= DATA_VERSION)) return { errors: [`Unsupported backup version (${data.version}).`] };
  const categories = normalizeCategories(data.categories);
  const ids = categories.map(c => c.id);
  const items = [];
  let missingPhotos = 0;
  for (const raw of Array.isArray(data.items) ? data.items : []) {
    const r = normalizeItem(raw, ids);
    if (r.error) { errors.push(r.error); continue; }
    if (photoNames) {
      const before = r.item.photos.length;
      r.item.photos = r.item.photos.filter(p => photoNames.has(`photos/${p.id}.jpg`));
      missingPhotos += before - r.item.photos.length;
    }
    items.push(r.item);
  }
  if (!items.length && !errors.length) errors.push('The backup has no items.');
  return { items, categories, errors, missingPhotos, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '' };
}

/* Merge plan: which incoming items are new and which replace existing ones (same id). */
export function mergePlan(existing, incoming) {
  const have = new Map(existing.map(i => [i.id, i]));
  return incoming.map(it => ({ it, kind: have.has(it.id) ? 'update' : 'new' }));
}

/* ---------- iCalendar ---------- */
export function icsEscape(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
/* Folds lines at 75 octets (UTF-8 safe). */
export function icsFold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', len = 0, limit = 75;
  for (const ch of line) {
    const l = enc.encode(ch).length;
    if (len + l > limit) { out.push(cur); cur = ''; len = 0; limit = 74; }
    cur += ch; len += l;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const icsDate = iso => iso.replace(/-/g, '');
const stamp = now => now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
/* Alarm at 09:00 local time, `days` days before an all-day event. */
function alarm(days, text) {
  const trig = days <= 0 ? 'PT9H' : `-P${days > 1 ? `${days - 1}D` : ''}T15H`;
  return ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(text)}`, `TRIGGER:${trig}`, 'END:VALARM'];
}

/* Events for one item: warranty end and return-window end (future ones only). */
export function icsEvents(item, today, { warrantyAlarms = [30, 7], returnAlarms = [2], fmtDate = s => s, now = new Date() } = {}) {
  const st = status(item, today);
  const ev = [];
  const head = (kind, date, summary, desc) => ['BEGIN:VEVENT',
    `UID:${item.id}-${kind}@warranty-vault.afonsobranco.github.io`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART;VALUE=DATE:${icsDate(date)}`,
    `DTEND;VALUE=DATE:${icsDate(addDays(date, 1))}`,
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape(desc)}`,
    'TRANSP:TRANSPARENT'];
  const who = [item.store && `Bought at ${item.store}`, `on ${fmtDate(item.purchaseDate)}`].filter(Boolean).join(' ');
  const serial = item.serial ? `\nSerial: ${item.serial}` : '';
  if (st.warrantyEnd && st.warrantyEnd >= today) {
    ev.push(...head('warranty', st.warrantyEnd, `${item.name}: warranty ends`,
      `${who}.${serial}\nCheck it works before the warranty ends; the receipt is in Warranty Vault.`));
    for (const d of warrantyAlarms) if (daysBetween(today, st.warrantyEnd) >= d) ev.push(...alarm(d, `${item.name}: warranty ends in ${plural(d, 'day')}`));
    ev.push('END:VEVENT');
  }
  if (st.returnEnd && st.returnEnd >= today) {
    ev.push(...head('return', st.returnEnd, `${item.name}: last day to return`,
      `${who}.${item.channel === 'online' ? '\nOnline purchase: 14-day right of withdrawal from delivery.' : ''}`));
    for (const d of returnAlarms) if (daysBetween(today, st.returnEnd) >= d) ev.push(...alarm(d, `${item.name}: return window closes in ${plural(d, 'day')}`));
    ev.push('END:VEVENT');
  }
  return ev;
}

export function buildICS(items, today, opts = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//afonsobranco//Warranty Vault//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Warranties'];
  let count = 0;
  for (const it of items) { const ev = icsEvents(it, today, opts); count += ev.filter(l => l === 'BEGIN:VEVENT').length; lines.push(...ev); }
  lines.push('END:VCALENDAR');
  return { text: lines.map(icsFold).join('\r\n') + '\r\n', count };
}

/* Fits w×h inside a box whose longest side is max, never upscaling. */
export function fitSize(w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/* Text for a claim message to a store or brand. */
export function claimText(item, { fmtDate = s => s, fmtMoney = n => String(n), catName = id => id, today } = {}) {
  const st = status(item, today);
  const lines = [
    `Warranty claim: ${item.name}`,
    '',
    `Purchased: ${fmtDate(item.purchaseDate)}${item.store ? ` at ${item.store}` : ''}`,
  ];
  if (item.deliveryDate && item.deliveryDate !== item.purchaseDate) lines.push(`Delivered: ${fmtDate(item.deliveryDate)}`);
  if (item.price !== null) lines.push(`Price: ${fmtMoney(item.price)}`);
  if (item.serial) lines.push(`Serial number: ${item.serial}`);
  lines.push(`Category: ${catName(item.category)}`);
  if (st.warrantyEnd) lines.push(`Warranty valid until: ${fmtDate(st.warrantyEnd)}${item.condition === 'new' && item.purchaseDate >= LEGAL.regimeStart && item.warrantyMonths >= 36 ? ' (legal guarantee, DL 84/2021)' : ''}`);
  lines.push('', 'Description of the problem:', '', '', 'The proof of purchase is attached.');
  return lines.join('\n');
}
