import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { compilePortGuide, interfaceName, lookupPort, parsePortGuide, parsePortRecipe, portRowLabel } from './portGuideData.ts';

const recipe48 = parsePortRecipe(JSON.parse(readFileSync(new URL('../data/port-guides/c9300-48p.json', import.meta.url), 'utf8')));
const recipe24 = parsePortRecipe(JSON.parse(readFileSync(new URL('../data/port-guides/c9300-24p.json', import.meta.url), 'utf8')));
const C9300_FRONT_PORTS = compilePortGuide(recipe48).ports;

test('maps all 48 ports to the correct rows and image groups', () => {
  assert.equal(C9300_FRONT_PORTS.length, 48);
  assert.deepEqual(C9300_FRONT_PORTS.map((port) => port.number), Array.from({ length: 48 }, (_, index) => index + 1));
  const positions = [
    [1, 130, 55, 1], [2, 130, 118, 2],
    [12, 466, 118, 2], [13, 554, 55, 1],
    [24, 890, 118, 2], [25, 980, 55, 1],
    [36, 1315, 118, 2], [37, 1403, 55, 1],
    [47, 1739, 55, 1], [48, 1739, 118, 2],
  ] as const;
  for (const [number, x, y, row] of positions) {
    const port = C9300_FRONT_PORTS.find((item) => item.number === number);
    assert.deepEqual(port && [port.x, port.y, port.row], [x, y, row]);
  }
  for (let column = 1; column <= 24; column += 1) {
    const upper = C9300_FRONT_PORTS.find((port) => port.number === column * 2 - 1);
    const lower = C9300_FRONT_PORTS.find((port) => port.number === column * 2);
    assert.equal(upper?.column, column);
    assert.equal(lower?.column, column);
    assert.equal(upper?.x, lower?.x);
    assert.equal(upper?.row, 1);
    assert.equal(lower?.row, 2);
  }
});

test('finds ports by full name, Gi abbreviation, or port number', () => {
  assert.deepEqual(lookupPort(recipe48, ' GigabitEthernet2/0/48 ', 1), { memberNumber: 2, portNumber: 48 });
  assert.deepEqual(lookupPort(recipe48, 'gi 3/0/1', 1), { memberNumber: 3, portNumber: 1 });
  assert.deepEqual(lookupPort(recipe48, '8/0/24', 1), { memberNumber: 8, portNumber: 24 });
  assert.deepEqual(lookupPort(recipe48, '24', 4), { memberNumber: 4, portNumber: 24 });
});

test('rejects invalid numbers, unsupported slots and malformed names', () => {
  for (const query of ['', 'Gi1/0/0', '49', 'Gi0/0/1', 'Gi9/0/1', 'Gi1/1/1', 'TenGigabitEthernet1/0/1', 'Gi1/0/1extra']) {
    const result = lookupPort(recipe48, query, 1);
    assert.ok('error' in result && result.error.length > 0, query);
  }
  assert.throws(() => lookupPort(recipe48, '1', 0), RangeError);
});

test('limits stack searches to displayed members while preserving the selected member for bare numbers', () => {
  assert.deepEqual(lookupPort(recipe48, 'Gi6/0/48', 1, 6), { memberNumber: 6, portNumber: 48 });
  assert.deepEqual(lookupPort(recipe24, '24', 3, 6), { memberNumber: 3, portNumber: 24 });
  assert.deepEqual(lookupPort(recipe24, 'GigabitEthernet1/0/24', 3, 6), { memberNumber: 1, portNumber: 24 });
  for (const [query, count] of [['Gi6/0/24', 5], ['Gi2/0/24', 1], ['Gi7/0/24', 6]] as const) {
    const result = lookupPort(recipe24, query, 1, count);
    assert.ok('error' in result && result.error.includes('表示台数'), query);
  }
  assert.throws(() => lookupPort(recipe24, '24', 6, 5), RangeError);
  assert.throws(() => lookupPort(recipe24, '24', 1, 0), RangeError);
  assert.throws(() => lookupPort(recipe24, '24', 1, 9), RangeError);
});

test('uses the right-hand sockets and the 24-port limit for C9300-24P', () => {
  const guide = compilePortGuide(recipe24);
  assert.equal(guide.ports.length, 24);
  assert.deepEqual(guide.ports[0], { number: 1, column: 1, row: 1, x: 980, y: 55, width: 60, height: 42 });
  assert.deepEqual(guide.ports[23], { number: 24, column: 12, row: 2, x: 1739, y: 118, width: 60, height: 42 });
  assert.deepEqual(lookupPort(guide, 'Gi2/0/24', 1), { memberNumber: 2, portNumber: 24 });
  assert.ok('error' in lookupPort(guide, 'Gi2/0/25', 1));
  assert.equal(interfaceName(guide, 2, 24), 'GigabitEthernet2/0/24');
});

test('maps C9200 data-switch port groups and their last ports', () => {
  for (const [id, firstX, lastNumber] of [
    ['c9200-24t', 979, 24],
    ['c9200-48t', 134, 48],
  ] as const) {
    const recipe = parsePortRecipe(JSON.parse(readFileSync(new URL(`../data/port-guides/${id}.json`, import.meta.url), 'utf8')));
    const guide = compilePortGuide(recipe);
    assert.equal(guide.ports.length, lastNumber);
    assert.deepEqual(guide.ports[0], { number: 1, column: 1, row: 1, x: firstX, y: 56, width: 59, height: 45 });
    assert.deepEqual(guide.ports.at(-1), {
      number: lastNumber, column: lastNumber / 2, row: 2, x: 1729, y: 124, width: 59, height: 45,
    });
    assert.deepEqual(lookupPort(guide, `Gi2/0/${lastNumber}`, 1), { memberNumber: 2, portNumber: lastNumber });
    assert.ok('error' in lookupPort(guide, String(lastNumber + 1), 1));
  }
});

test('maps only the twelve C9200CX downlinks and rejects uplink and stack searches', () => {
  for (const id of ['c9200cx-12p-2xgh', 'c9200cx-12t-2x2g']) {
    const recipe = parsePortRecipe(JSON.parse(readFileSync(new URL(`../data/port-guides/${id}.json`, import.meta.url), 'utf8')));
    const guide = compilePortGuide(recipe);
    assert.deepEqual(guide.ports.map(({ number }) => number), Array.from({ length: 12 }, (_, index) => index + 1));
    assert.deepEqual(guide.ports[0], { number: 1, column: 1, row: 1, x: 233, y: 56, width: 59, height: 45 });
    assert.deepEqual(guide.ports[11], { number: 12, column: 6, row: 2, x: 565, y: 122, width: 59, height: 45 });
    assert.deepEqual(lookupPort(guide, 'Gi1/0/12', 1), { memberNumber: 1, portNumber: 12 });
    for (const query of ['Gi1/0/13', 'Gi1/1/1', 'Gi2/0/1']) {
      assert.ok('error' in lookupPort(guide, query, 1), query);
    }
  }
});

test('takes naming and member limits from the selected definition', () => {
  const guide = { ...recipe24, naming: { type: 'TenGigabitEthernet', alias: 'Te', slot: 0, memberMax: 4 } };
  assert.deepEqual(lookupPort(guide, 'Te4/0/1', 1), { memberNumber: 4, portNumber: 1 });
  assert.ok('error' in lookupPort(guide, 'Gi4/0/1', 1));
  assert.ok('error' in lookupPort(guide, 'Te5/0/1', 1));
  assert.equal(interfaceName(guide, 4, 1), 'TenGigabitEthernet4/0/1');
});

test('rejects incomplete, overlapping, out-of-image and unreviewed definitions', () => {
  assert.throws(() => parsePortRecipe({ ...recipe24, portCount: 48 }), /port count/);
  assert.throws(() => parsePortRecipe({ ...recipe24, layout: { ...recipe24.layout, columnX: Array(12).fill(980) } }), /overlap/);
  assert.throws(() => parsePortRecipe({ ...recipe24, layout: { ...recipe24.layout, rows: [{ ...recipe24.layout.rows[0], y: 55 }, { ...recipe24.layout.rows[1], y: 50 }] } }), /rows overlap/);
  assert.throws(() => parsePortRecipe({ ...recipe24, layout: { ...recipe24.layout, rows: [{ ...recipe24.layout.rows[0], y: 200 }] } }), /outside/);
  assert.throws(() => parsePortRecipe({ ...recipe24, image: { ...recipe24.image, file: '../other.png' } }), /image.file/);
  assert.throws(() => parsePortRecipe({ ...recipe24, evidence: { ...recipe24.evidence, sources: [] } }), /sources/);
  assert.throws(() => parsePortRecipe({ ...recipe24, image: { ...recipe24.image, sha256: '' } }), /sha256/);
  assert.throws(() => parsePortRecipe({ ...recipe24, version: 1 }), /version 2/);
});

test('rejects stale or duplicated generated ports instead of displaying them', () => {
  const guide = compilePortGuide(recipe24);
  assert.deepEqual(parsePortGuide(guide), guide);
  assert.throws(() => parsePortGuide({ ...guide, ports: guide.ports.slice(1) }), /generated ports/);
  assert.throws(() => parsePortGuide({ ...guide, ports: Array(24).fill(guide.ports[0]) }), /generated ports/);
});

test('supports explicit numbers in one, two or three rows and searches sparse numbers', () => {
  const base = { ...recipe24, layout: { columnX: [100, 200], width: 60, height: 40 } };
  const single = parsePortRecipe({ ...base, portCount: 2, layout: { ...base.layout, rows: [
    { y: 10, portNumbers: [10, 4] },
  ] } });
  assert.deepEqual(compilePortGuide(single).ports.map(({ number, row, column, x, y }) => ({ number, row, column, x, y })), [
    { number: 10, row: 1, column: 1, x: 100, y: 10 }, { number: 4, row: 1, column: 2, x: 200, y: 10 },
  ]);
  assert.deepEqual(lookupPort(single, 'Gi2/0/10', 1), { memberNumber: 2, portNumber: 10 });
  assert.deepEqual(lookupPort(single, '4', 1), { memberNumber: 1, portNumber: 4 });
  assert.ok('error' in lookupPort(single, '1', 1));
  assert.ok('error' in lookupPort(single, '2', 1));
  const uplink = lookupPort(single, 'Gi1/1/10', 1);
  assert.ok('error' in uplink);
  assert.match(uplink.error, /スロット0/);

  const two = parsePortRecipe({ ...base, portCount: 4, layout: { ...base.layout, rows: [
    { y: 10, portNumbers: [1, 2] }, { y: 60, portNumbers: [3, 4] },
  ] } });
  assert.deepEqual(compilePortGuide(two).ports.map(({ number }) => number), [1, 3, 2, 4]);
  const three = parsePortRecipe({ ...base, portCount: 6, layout: { ...base.layout, rows: [
    { y: 10, portNumbers: [6, 5] }, { y: 60, portNumbers: [4, 3] }, { y: 110, portNumbers: [2, 1] },
  ] } });
  assert.deepEqual(compilePortGuide(three).ports.map(({ number, row, y }) => [number, row, y]), [
    [6, 1, 10], [4, 2, 60], [2, 3, 110], [5, 1, 10], [3, 2, 60], [1, 3, 110],
  ]);
  assert.equal(portRowLabel(1, 1), '上から1段目');
  assert.equal(portRowLabel(1, 2), '上段');
  assert.equal(portRowLabel(2, 2), '下段');
  assert.equal(portRowLabel(3, 3), '上から3段目');
});

test('rejects invalid explicit row definitions', () => {
  const base = { ...recipe24, portCount: 4, layout: { columnX: [100, 200], width: 60, height: 40 } };
  function withRows(rows: unknown) {
    return { ...base, layout: { ...base.layout, rows } };
  }
  assert.throws(() => parsePortRecipe(withRows([])), /rows must contain/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 10, portNumbers: [1] }, { y: 60, portNumbers: [2, 3] }])), /row port count/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 10, portNumbers: [1, 2] }, { y: 60, portNumbers: [2, 4] }])), /duplicate port number 2/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 10, portNumbers: [1, 0] }, { y: 60, portNumbers: [3, 4] }])), /portNumbers/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 10, portNumbers: [1, 2] }, { y: 49, portNumbers: [3, 4] }])), /rows overlap/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 60, portNumbers: [1, 2] }, { y: 10, portNumbers: [3, 4] }])), /rows overlap/);
  assert.throws(() => parsePortRecipe(withRows([{ y: 10, portNumbers: [1, 2] }, { y: 200, portNumbers: [3, 4] }])), /outside/);
});
