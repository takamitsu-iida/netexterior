import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { publishCatalog } from '../scripts/catalog.ts';
import { pngMetadata } from '../scripts/port-guides.ts';
import { parseRackRecipe, selectedCatalogEntries } from './catalogData.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'netexterior-catalog-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path: string, value: unknown) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.isBuffer(value) ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
  const source = Buffer.from('synthetic stencil identity');
  const sourceHash = createHash('sha256').update(source).digest('hex');
  const png = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
  png.write('IHDR', 12);
  png.writeUInt32BE(2285, 16);
  png.writeUInt32BE(218, 20);
  const front = { file: 'c9300-48p-front.png', ...pngMetadata(png) };
  const rear = { ...front, file: 'c9300-48p-rear.png' };
  const port = JSON.parse(readFileSync(new URL('../data/port-guides/c9300-48p.json', import.meta.url), 'utf8'));
  const rack = JSON.parse(readFileSync(new URL('../data/rack-devices/c9300-48p.json', import.meta.url), 'utf8'));
  port.stencil.file = rack.stencil.file = 'fixture.vssx';
  port.stencil.sha256 = rack.stencil.sha256 = sourceHash;
  port.image = front;
  rack.images = { front, rear };
  const entry = {
    key: 'fixture::C9300-48P Front', id: 'c9300-48p', name: 'C9300-48P Front',
    kind: 'front', available: true, include: { rack: true, ports: true },
    rearMaster: 'C9300-48P Rear',
    stencil: { file: 'fixture.vssx', master: 'C9300-48P Front', sha256: sourceHash },
  };
  const catalog = { version: 1, entries: [entry] };
  function prepare() {
    write('data/catalog.json', catalog);
    write('data/visio-work/prepared.json', {
      version: 1,
      catalogSha256: createHash('sha256').update(readFileSync(join(root, 'data/catalog.json'))).digest('hex'),
      models: entry.include.rack || entry.include.ports ? [{
        id: entry.id, stencil: entry.stencil,
        images: { front: { ...front, master: entry.name }, rear: { ...rear, master: entry.rearMaster } },
      }] : [],
    });
  }
  write('data/visio/fixture.vssx', source);
  write('data/visio-work/c9300-48p/c9300-48p-front.png', png);
  write('data/visio-work/c9300-48p/c9300-48p-rear.png', png);
  write('data/port-guides/c9300-48p.json', port);
  write('data/rack-devices/c9300-48p.json', rack);
  prepare();
  return { root, write, prepare, catalog, entry, rack, port, png };
}

test('publishes the independently selected SPA catalogs, including an empty selection', (t) => {
  const f = fixture(t);
  f.port.stencil.file = f.rack.stencil.file = 'original-reviewed-name.vssx';
  f.write('data/port-guides/c9300-48p.json', f.port);
  f.write('data/rack-devices/c9300-48p.json', f.rack);
  assert.deepEqual(publishCatalog(f.root, false), { rack: ['c9300-48p'], ports: ['c9300-48p'] });
  publishCatalog(f.root, true);
  f.entry.include.rack = false;
  f.prepare();
  assert.throws(() => publishCatalog(f.root, true), /stale catalog/);
  assert.deepEqual(publishCatalog(f.root, false), { rack: [], ports: ['c9300-48p'] });
  f.entry.include.ports = false;
  f.prepare();
  assert.deepEqual(publishCatalog(f.root, false), { rack: [], ports: [] });
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'src/generated/port-catalog.json'), 'utf8')), []);
});

test('rejects stale preparation, changed source/images and pending review without publishing', (t) => {
  const f = fixture(t);
  publishCatalog(f.root, false);
  const output = join(f.root, 'src/generated/rack-catalog.json');
  const original = readFileSync(output, 'utf8');
  f.entry.include.ports = false;
  f.write('data/catalog.json', f.catalog);
  assert.throws(() => publishCatalog(f.root, false), /Catalog changed/);
  f.prepare();
  f.rack.device.dimensionsMm.depth = null;
  f.write('data/rack-devices/c9300-48p.json', f.rack);
  assert.throws(() => publishCatalog(f.root, false), /documented numeric/);
  f.rack.device.dimensionsMm.depth = 449;
  f.rack.review.status = 'needs-review';
  f.write('data/rack-devices/c9300-48p.json', f.rack);
  assert.throws(() => publishCatalog(f.root, false), /documented review/);
  f.rack.review.status = 'documented';
  f.rack.stencil.sha256 = '0'.repeat(64);
  f.write('data/rack-devices/c9300-48p.json', f.rack);
  assert.throws(() => publishCatalog(f.root, false), /reviewed stencil hash/);
  f.rack.stencil.sha256 = f.entry.stencil.sha256;
  f.write('data/rack-devices/c9300-48p.json', f.rack);
  f.write('data/visio-work/c9300-48p/c9300-48p-front.png', Buffer.concat([f.png, Buffer.from('changed')]));
  assert.throws(() => publishCatalog(f.root, false), /image changed/);
  f.write('data/visio/fixture.vssx', Buffer.from('changed source'));
  assert.throws(() => publishCatalog(f.root, false), /source stencil changed/);
  assert.equal(readFileSync(output, 'utf8'), original);
});

test('requires a reviewed port recipe and rejects unassigned port numbers', (t) => {
  const f = fixture(t);
  f.port.evidence.status = 'needs-review';
  f.write('data/port-guides/c9300-48p.json', f.port);
  assert.throws(() => publishCatalog(f.root, false), /review status/);
  f.port.evidence.status = 'diagram-only';
  f.port.layout.rows[0].portNumbers[0] = null;
  f.write('data/port-guides/c9300-48p.json', f.port);
  assert.throws(() => publishCatalog(f.root, false), /expected an integer/);
  rmSync(join(f.root, 'data/port-guides/c9300-48p.json'));
  assert.throws(() => publishCatalog(f.root, false), /review the draft/);
});

test('rejects selected missing masters, duplicate IDs and invalid rack specifications', (t) => {
  const f = fixture(t);
  f.entry.available = false;
  assert.throws(() => selectedCatalogEntries(f.catalog), /available front/);
  f.entry.available = true;
  f.catalog.entries.push({ ...f.entry, key: 'other master' });
  assert.throws(() => selectedCatalogEntries(f.catalog), /Duplicate selected/);
  f.rack.device.dimensionsMm.height = 50;
  assert.throws(() => parseRackRecipe(f.rack), /exceeds the reviewed U/);
});
