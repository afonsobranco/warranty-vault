// Tests for core.js. Run: node test/core.test.mjs
import assert from 'node:assert/strict';
import * as C from '../core.js';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; console.error('✗', name, '\n ', e.message); }
}
const item = over => C.normalizeItem({ name: 'Thing', purchaseDate: '2025-06-10', ...over }).item;

t('addMonths clamps to month end (29 Feb + 3 years)', () => {
  assert.equal(C.addMonths('2024-02-29', 36), '2027-02-28');
  assert.equal(C.addMonths('2024-02-29', 48), '2028-02-29');
  assert.equal(C.addMonths('2024-02-29', 18), '2025-08-29');
  assert.equal(C.addMonths('2025-01-31', 1), '2025-02-28');
  assert.equal(C.addMonths('2025-11-30', 3), '2026-02-28');
  assert.equal(C.addMonths('2025-12-15', 1), '2026-01-15');
});
t('addDays and daysBetween across DST and years', () => {
  assert.equal(C.addDays('2025-03-29', 2), '2025-03-31');
  assert.equal(C.addDays('2025-12-20', 14), '2026-01-03');
  assert.equal(C.addDays('2024-02-15', 14), '2024-02-29');
  assert.equal(C.daysBetween('2025-10-25', '2025-10-27'), 2);
  assert.equal(C.daysBetween('2026-01-01', '2025-12-31'), -1);
});
t('isISODate', () => {
  assert.ok(C.isISODate('2024-02-29'));
  assert.ok(!C.isISODate('2025-02-29'));
  assert.ok(!C.isISODate('2025-13-01'));
  assert.ok(!C.isISODate('25-01-01'));
});
t('legal defaults', () => {
  assert.equal(C.legalMonths('new', '2025-01-01'), 36);
  assert.equal(C.legalMonths('used', '2025-01-01'), 18);
  assert.equal(C.legalMonths('new', '2021-12-31'), 24);
  assert.equal(C.legalMonths('used', '2021-06-01'), 12);
  assert.equal(C.LEGAL.withdrawalDays, 14);
});
t('normalizeItem prefills the legal warranty and withdrawal', () => {
  const a = item({});
  assert.equal(a.warrantyMonths, 36);
  assert.equal(a.withdrawalDays, 0);
  const b = item({ condition: 'used' });
  assert.equal(b.warrantyMonths, 18);
  const c = item({ channel: 'online' });
  assert.equal(c.withdrawalDays, 14);
  assert.equal(item({ warrantyMonths: 24 }).warrantyMonths, 24);
  assert.equal(item({ category: 'nope' }).category, 'other');
  assert.ok(C.normalizeItem({ name: '', purchaseDate: '2025-01-01' }).error);
  assert.ok(C.normalizeItem({ name: 'x', purchaseDate: '2025-02-30' }).error);
});
t('dates: leap-day purchase, used item, extended warranty', () => {
  const leap = item({ purchaseDate: '2024-02-29' });
  assert.equal(C.dates(leap).warrantyEnd, '2027-02-28');
  const used = item({ purchaseDate: '2024-02-29', condition: 'used' });
  assert.equal(C.dates(used).warrantyEnd, '2025-08-29');
  const ext = item({ purchaseDate: '2024-02-29', extendedEnd: '2029-02-28' });
  assert.equal(C.dates(ext).warrantyEnd, '2029-02-28');
  assert.ok(C.dates(ext).extended);
  const shortExt = item({ purchaseDate: '2024-02-29', extendedEnd: '2026-01-01' });
  assert.equal(C.dates(shortExt).warrantyEnd, '2027-02-28');
  assert.ok(!C.dates(shortExt).extended);
});
t('dates: delivery date drives warranty and withdrawal, purchase date drives store return', () => {
  const it = item({ purchaseDate: '2025-12-20', deliveryDate: '2025-12-27', channel: 'online', returnDays: 30 });
  const d = C.dates(it);
  assert.equal(d.legalEnd, '2028-12-27');
  assert.equal(d.withdrawalEnd, '2026-01-10');
  assert.equal(d.storeReturnEnd, '2026-01-19');
  assert.equal(d.returnEnd, '2026-01-19');
  const inStore = item({ purchaseDate: '2025-12-20', returnDays: 0 });
  assert.equal(C.dates(inStore).returnEnd, null);
});
t('status and labels', () => {
  const it = item({ purchaseDate: '2023-01-10' });
  const s = C.status(it, '2025-12-18');
  assert.equal(s.warrantyEnd, '2026-01-10');
  assert.equal(s.warrantyLeft, 23);
  assert.ok(s.active);
  assert.equal(C.relLabel(23), 'ends in 23 days');
  assert.equal(C.relLabel(0), 'ends today');
  assert.equal(C.relLabel(1), 'ends tomorrow');
  assert.equal(C.relLabel(-1), 'ended yesterday');
  assert.equal(C.relLabel(-5), 'ended 5 days ago');
  assert.equal(C.relLabel(3, 'closes'), 'closes in 3 days');
  assert.equal(C.relLabel(-3, 'closes'), 'closed 3 days ago');
  assert.equal(C.relLabel(400), 'ends in 13 months');
  assert.equal(C.relLabel(1000), 'ends in 2 years 9 months');
  assert.equal(C.relLabel(730), 'ends in 2 years');
  assert.equal(C.monthsLabel(36), '3 years');
  assert.equal(C.monthsLabel(18), '18 months');
  const ended = C.status(it, '2026-01-11');
  assert.ok(!ended.active);
  assert.equal(ended.warrantyLeft, -1);
});
t('dashboard lists', () => {
  const today = '2026-12-04';
  const items = [
    item({ id: 'aaaa1', name: 'Soon', purchaseDate: '2023-12-20' }),          // ends 2026-12-20 (16 days)
    item({ id: 'aaaa2', name: 'Later', purchaseDate: '2024-02-15' }),         // ends 2027-02-15 (73 days)
    item({ id: 'aaaa3', name: 'Far', purchaseDate: '2026-01-01' }),           // 2029
    item({ id: 'aaaa4', name: 'Gone', purchaseDate: '2023-01-01' }),          // expired
    item({ id: 'aaaa5', name: 'Return', purchaseDate: '2026-11-20', returnDays: 30 }), // return 2026-12-20
    item({ id: 'aaaa6', name: 'Online', purchaseDate: '2026-11-28', channel: 'online' }), // withdrawal 2026-12-12
  ];
  assert.deepEqual(C.warrantiesEnding(items, today, 30).map(x => x.it.name), ['Soon']);
  assert.deepEqual(C.warrantiesEnding(items, today, 90).map(x => x.it.name), ['Soon', 'Later']);
  assert.deepEqual(C.returnsClosing(items, today).map(x => x.it.name), ['Online', 'Return']);
  assert.equal(C.returnsClosing(items, today)[0].st.returnLeft, 8);
  assert.deepEqual(C.filterItems(items, { state: 'expired' }, today).map(x => x.name), ['Gone']);
  assert.equal(C.filterItems(items, { state: 'active' }, today).length, 5);
  assert.deepEqual(C.sortItems(items, today).map(x => x.it.name).slice(0, 2), ['Soon', 'Later']);
  assert.equal(C.sortItems(items, today).at(-1).it.name, 'Gone');
});
t('search and filters', () => {
  const items = [
    item({ name: 'Máquina de café', store: 'Worten', category: 'appliances', serial: 'SN-123' }),
    item({ name: 'Sofa', store: 'IKEA', category: 'furniture' }),
    item({ name: 'Drill', store: 'worten ', category: 'tools' }),
  ];
  assert.equal(C.filterItems(items, { q: 'maquina' }, '2026-01-01').length, 1);
  assert.equal(C.filterItems(items, { q: 'sn-123' }, '2026-01-01').length, 1);
  assert.equal(C.filterItems(items, { store: 'Worten' }, '2026-01-01').length, 2);
  assert.equal(C.filterItems(items, { cat: 'furniture' }, '2026-01-01').length, 1);
  assert.deepEqual(C.stores(items), ['IKEA', 'Worten']);
});
t('parsePrice (pt-PT and en formats)', () => {
  assert.equal(C.parsePrice('1299,99'), 1299.99);
  assert.equal(C.parsePrice('1.299,99'), 1299.99);
  assert.equal(C.parsePrice('1 299,99 €'), 1299.99);
  assert.equal(C.parsePrice('1,299.99'), 1299.99);
  assert.equal(C.parsePrice('12.5'), 12.5);
  assert.equal(C.parsePrice('1.299'), 1299);
  assert.equal(C.parsePrice(''), null);
  assert.ok(Number.isNaN(C.parsePrice('abc')));
  assert.ok(Number.isNaN(C.parsePrice('-5')));
});
t('ics: VEVENTs with VALARMs, only future, folded, escaped', () => {
  const today = '2026-12-04';
  const it = item({ id: 'item01', name: 'TV, 55"; OLED', store: 'Fnac', purchaseDate: '2026-11-28', channel: 'online', serial: 'X1' });
  const { text, count } = C.buildICS([it, item({ name: 'Old', purchaseDate: '2020-01-01' })], today, { now: new Date('2026-12-04T10:00:00Z') });
  assert.equal(count, 2);
  assert.match(text, /^BEGIN:VCALENDAR\r\n/);
  assert.match(text, /END:VCALENDAR\r\n$/);
  assert.equal((text.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(text, /UID:item01-warranty@warranty-vault/);
  assert.match(text, /DTSTART;VALUE=DATE:20291128/);
  assert.match(text, /DTEND;VALUE=DATE:20291129/);
  assert.match(text, /DTSTART;VALUE=DATE:20261212/);
  assert.match(text, /SUMMARY:TV\\, 55"\\; OLED: warranty ends/);
  assert.equal((text.match(/BEGIN:VALARM/g) || []).length, 3);
  assert.match(text, /TRIGGER:-P29DT15H/);
  assert.match(text, /TRIGGER:-P6DT15H/);
  assert.match(text, /TRIGGER:-P1DT15H/);
  assert.ok(text.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75));
  assert.ok(!/Old/.test(text));
});
t('ics: skips alarms that would fire in the past', () => {
  const it = item({ purchaseDate: '2023-12-10' }); // ends 2026-12-10, 6 days after today
  const { text } = C.buildICS([it], '2026-12-04');
  assert.equal((text.match(/BEGIN:VALARM/g) || []).length, 0);
  const { text: t2 } = C.buildICS([item({ purchaseDate: '2023-12-20' })], '2026-12-04');
  assert.equal((t2.match(/BEGIN:VALARM/g) || []).length, 1);
});
t('backup parse and merge plan', () => {
  const data = { app: 'warranty-vault', version: 1, categories: [{ id: 'electronics', name: 'Tech' }], items: [
    { id: 'abcd1', name: 'Phone', purchaseDate: '2025-05-05', category: 'electronics', photos: [{ id: 'ph001', kind: 'receipt' }, { id: 'ph002' }] },
    { id: 'abcd2', name: '', purchaseDate: '2025-05-05' },
  ] };
  const r = C.parseBackup(data, new Set(['photos/ph001.jpg']));
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].photos.length, 1);
  assert.equal(r.missingPhotos, 1);
  assert.equal(r.errors.length, 1);
  assert.ok(r.categories.some(c => c.id === 'other'));
  assert.ok(C.parseBackup({ app: 'other' }).errors.length);
  assert.ok(C.parseBackup({ app: 'warranty-vault', version: 9, items: [] }).errors.length);
  const plan = C.mergePlan([{ id: 'abcd1' }], r.items.concat([{ id: 'zzzz9' }]));
  assert.deepEqual(plan.map(p => p.kind), ['update', 'new']);
});
t('fitSize', () => {
  assert.deepEqual(C.fitSize(4000, 3000, 1600), { w: 1600, h: 1200 });
  assert.deepEqual(C.fitSize(3000, 4000, 1600), { w: 1200, h: 1600 });
  assert.deepEqual(C.fitSize(800, 600, 1600), { w: 800, h: 600 });
});
t('claim text', () => {
  const it = item({ name: 'Kettle', store: 'Worten', serial: 'K-1', price: 29.99 });
  const s = C.claimText(it, { today: '2026-01-01', fmtMoney: n => n.toFixed(2) + ' €' });
  assert.match(s, /Warranty claim: Kettle/);
  assert.match(s, /Serial number: K-1/);
  assert.match(s, /Price: 29.99 €/);
  assert.match(s, /DL 84\/2021/);
});

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
