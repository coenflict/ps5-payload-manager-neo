import test from 'node:test';
import assert from 'node:assert/strict';
import { filterCatalog, firmwareMismatch, groupCatalog, matchesSearch } from '../src/utils/catalog.js';

const t = (key, text, values = {}) => text.replace(/{{(\w+)}}/g, (_, name) => values[name]);
const list = [
  { name: 'websrv', author: 'ps5-payload-dev', category: 'Servers', srcId: 'a', last_update: '2026-01-02' },
  { name: 'kstuff', category: 'Kernel', srcId: 'a', fw: 'incompatible', fw_min: 100, fw_max: 1360, last_update: '2026-03-01' },
  { name: 'nanoDNS', description: 'A small DNS server', category: 'Servers', srcId: 'b', isInstalled: true, last_update: '2026-02-01' },
  { name: 'savemgr', category: 'Saves', srcId: 'a', isUpdate: true, last_update: '2025-01-01' },
  { name: 'oldtool', srcId: 'a', isUpdate: true, fw: 'incompatible' },
];
const names = entries => entries.map(p => p.name);

test('search covers name, author and description', () => {
  assert.ok(matchesSearch(list[0], ' PAYLOAD-dev '));
  assert.ok(matchesSearch(list[2], 'dns server'));
  assert.ok(!matchesSearch(list[0], 'dns'));
  assert.ok(matchesSearch({}, ''));
});

test('filters combine, and the firmware filter reports what it leaves out', () => {
  assert.deepEqual(names(filterCatalog(list, { category: 'Servers', source: 'a' }).entries), ['websrv']);
  assert.deepEqual(names(filterCatalog(list, { show: 'updates' }).entries), ['savemgr', 'oldtool']);
  assert.deepEqual(names(filterCatalog(list, { show: 'new' }).entries), ['websrv', 'kstuff']);
  const usable = filterCatalog(list, { show: 'firmware' });
  assert.deepEqual(names(usable.entries), ['websrv', 'nanoDNS', 'savemgr']);
  assert.equal(usable.hidden, 2);
  assert.equal(filterCatalog(list, { show: 'firmware', search: 'websrv' }).hidden, 0);
  assert.equal(filterCatalog(list).entries.length, list.length);
});

test('every payload lands in one section: updates first, other firmwares last', () => {
  for (const sort of ['name', 'update_time', 'category']) {
    const groups = groupCatalog(list, { sort });
    assert.equal(groups[0].id, 'updates');
    assert.deepEqual(names(groups[0].entries), ['savemgr']);
    assert.equal(groups.at(-1).id, 'other-firmware');
    assert.deepEqual(names(groups.at(-1).entries).sort(), ['kstuff', 'oldtool']);
    assert.deepEqual(groups.flatMap(g => names(g.entries)).sort(), names(list).sort());
  }
  assert.deepEqual(names(groupCatalog(list)[1].entries), ['nanoDNS', 'websrv']);
  assert.deepEqual(groupCatalog([]), []);
});

test('category sections use translated names', () => {
  const groups = groupCatalog([{ name: 'b', category: 'x' }, { name: 'a' }], { sort: 'category', categoryName: c => c ? 'Zaken' : 'Geen' });
  assert.deepEqual(groups.map(g => g.title), ['Geen', 'Zaken']);
});

test('a firmware mismatch is explained with what is known', () => {
  assert.equal(firmwareMismatch(list[1], '14.23', t), 'For firmware 1.00 to 13.60, this console runs 14.23');
  assert.equal(firmwareMismatch(list[1], '', t), 'For firmware 1.00 to 13.60');
  assert.equal(firmwareMismatch(list[4], '14.23', t), "Not made for this console's firmware");
  assert.equal(firmwareMismatch(list[0], '14.23', t), '');
  assert.equal(firmwareMismatch({ fw: 'unknown', fw_min: 100, fw_max: 200 }, '14.23', t), '');
});
