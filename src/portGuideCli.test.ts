import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pngMetadata } from '../scripts/port-guides.ts';
import { compilePortGuide } from './portGuideData.ts';
import type { PortRecipe } from './portGuideData.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'netexterior-port-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ['scripts', 'src', 'data/port-guides', 'public/visio-textures']) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  copyFileSync(new URL('../scripts/port-guides.ts', import.meta.url), join(root, 'scripts/port-guides.ts'));
  copyFileSync(new URL('./portGuideData.ts', import.meta.url), join(root, 'src/portGuideData.ts'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAAAUElEQVR4nO3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPwZ6sQAAZV8l2IAAAAASUVORK5CYII=', 'base64');
  const recipe: PortRecipe = {
    version: 2, id: 'fixture', model: 'Fixture',
    stencil: { file: 'Fixture.vssx', master: 'Fixture Front' },
    image: { file: 'fixture-front.png', ...pngMetadata(png) },
    portCount: 4,
    naming: { type: 'GigabitEthernet', alias: 'Gi', slot: 0, memberMax: 8 },
    layout: { columnX: [10, 70], rows: [{ y: 10, portNumbers: [1, 3] }, { y: 50, portNumbers: [2, 4] }], width: 30, height: 20 },
    evidence: { status: 'diagram-only', note: 'Test fixture', sources: [{ label: 'Fixture', url: 'https://example.test/guide' }] },
  };
  const definition = join(root, 'data/port-guides/fixture.json');
  const image = join(root, 'public/visio-textures/fixture-front.png');
  const generated = join(root, 'src/generated/port-guides/fixture.json');
  writeFileSync(definition, JSON.stringify(recipe));
  writeFileSync(image, png);
  function run(...args: string[]) {
    return spawnSync(process.execPath, [join(root, 'scripts/port-guides.ts'), ...args], { cwd: root, encoding: 'utf8' });
  }
  return { root, recipe, definition, image, generated, png, run };
}

test('CLI generation is deterministic and check rejects stale or duplicated port data', (t) => {
  const f = fixture(t);
  const first = f.run('generate');
  assert.equal(first.status, 0, first.stderr);
  const original = readFileSync(f.generated, 'utf8');
  assert.equal(f.run('check').status, 0);
  assert.equal(f.run('generate').status, 0);
  assert.equal(readFileSync(f.generated, 'utf8'), original);

  const updated = { ...f.recipe, evidence: { ...f.recipe.evidence, note: 'Updated review' } };
  writeFileSync(f.definition, JSON.stringify(updated));
  const stale = f.run('check');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale/);
  assert.equal(f.run('generate').status, 0);
  assert.equal(f.run('check').status, 0);

  const duplicate = compilePortGuide(updated);
  const firstPort = duplicate.ports[0];
  assert.ok(firstPort);
  firstPort.number = 2;
  writeFileSync(f.generated, JSON.stringify(duplicate));
  const invalid = f.run('check');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /generated ports/);
});

test('CLI refuses changed images, unknown models and stale model sets without rewriting outputs', (t) => {
  const f = fixture(t);
  assert.equal(f.run('generate').status, 0);
  const original = readFileSync(f.generated, 'utf8');
  writeFileSync(f.image, Buffer.concat([f.png, Buffer.from('changed')]));
  const changed = f.run('generate');
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /image hash changed/);
  assert.equal(readFileSync(f.generated, 'utf8'), original);
  writeFileSync(f.image, f.png);

  writeFileSync(f.definition, JSON.stringify({ ...f.recipe, image: { ...f.recipe.image, width: 201 } }));
  const dimensions = f.run('check');
  assert.equal(dimensions.status, 1);
  assert.match(dimensions.stderr, /dimensions differ/);
  writeFileSync(f.definition, JSON.stringify(f.recipe));
  assert.equal(f.run('generate', '--model', 'unknown').status, 1);
  assert.equal(f.run('check', '--model', 'fixture').status, 1);
  writeFileSync(join(f.root, 'src/generated/port-guides/obsolete.json'), original);
  const obsolete = f.run('check');
  assert.equal(obsolete.status, 1);
  assert.match(obsolete.stderr, /model set/);
});

test('CLI generates and checks explicit three-row sparse numbering', (t) => {
  const f = fixture(t);
  const recipe: PortRecipe = {
    ...f.recipe,
    portCount: 6,
    layout: {
      columnX: [10, 70], width: 30, height: 20,
      rows: [
        { y: 10, portNumbers: [10, 4] },
        { y: 40, portNumbers: [12, 7] },
        { y: 70, portNumbers: [20, 5] },
      ],
    },
  };
  writeFileSync(f.definition, JSON.stringify(recipe));
  const result = f.run('generate', '--model', 'fixture');
  assert.equal(result.status, 0, result.stderr);
  const actual = JSON.parse(readFileSync(f.generated, 'utf8'));
  assert.deepEqual(actual, compilePortGuide(recipe));
  assert.deepEqual(actual.ports.map(({ number, row, x, y }: { number: number; row: number; x: number; y: number }) => [number, row, x, y]), [
    [10, 1, 10, 10], [12, 2, 10, 40], [20, 3, 10, 70],
    [4, 1, 70, 10], [7, 2, 70, 40], [5, 3, 70, 70],
  ]);
  const checked = f.run('check');
  assert.equal(checked.status, 0, checked.stderr);
  const stale = { ...recipe, layout: { ...recipe.layout, rows: [
    { y: 10, portNumbers: [4, 10] }, recipe.layout.rows[1], recipe.layout.rows[2],
  ] } };
  writeFileSync(f.definition, JSON.stringify(stale));
  const changed = f.run('check');
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /stale/);
});

test('CLI scan compares rows and exports columns only when candidates agree', (t) => {
  const f = fixture(t);
  const pixels = Buffer.alloc(200 * 100 * 3, 255);
  for (const [y, columns, width] of [
    [10, [10, 70], 30], [50, [10, 70], 30],
    [60, [11, 70], 30], [70, [10, 70], 29], [80, [10], 30],
  ] as const) {
    for (const x of columns) pixels.fill(0, (y * 200 + x) * 3, (y * 200 + x + width) * 3);
  }
  const encoded = spawnSync('ffmpeg', [
    '-v', 'error', '-f', 'image2pipe', '-i', '-', '-frames:v', '1', '-y', f.image,
  ], { input: Buffer.concat([Buffer.from('P6\n200 100\n255\n'), pixels]) });
  assert.equal(encoded.status, 0, encoded.error?.message ?? encoded.stderr.toString());
  const args = ['--image', f.image, '--y', '10', '--x-start', '10', '--x-end', '100', '--min-width', '29', '--max-width', '30'];
  const single = f.run('scan', ...args);
  assert.equal(single.status, 0, single.stderr);
  const original = JSON.parse(single.stdout);
  assert.deepEqual(original.candidates, [{ x: 10, width: 30 }, { x: 70, width: 30 }]);
  assert.equal(original.comparison, undefined);
  assert.equal(original.columnX, undefined);

  const paired = f.run('scan', ...args, '--compare-y', '50', '--expected-columns', '2');
  assert.equal(paired.status, 0, paired.stderr);
  const result = JSON.parse(paired.stdout);
  assert.deepEqual(result.columnX, [10, 70]);
  assert.deepEqual(result.comparison, { y: 50, candidates: original.candidates });
  assert.deepEqual(result.image, { file: 'fixture-front.png', ...pngMetadata(readFileSync(f.image)) });
  for (const y of ['60', '70', '80']) {
    const mismatch = f.run('scan', ...args, '--compare-y', y);
    assert.equal(mismatch.status, 1);
    assert.equal(mismatch.stdout, '');
    assert.match(mismatch.stderr, /Scan rows differ/);
  }
  const wrongCount = f.run('scan', ...args, '--compare-y', '80', '--expected-columns', '2');
  assert.equal(wrongCount.status, 1);
  assert.match(wrongCount.stderr, /y=80: expected 2 columns, found 1/);
  for (const options of [
    ['--expected-columns', '3'], ['--expected-columns', '0'],
    ['--compare-y', '10'], ['--compare-y', '100'], ['--compare-y', ''],
    ['--compare-y', '90'],
  ]) {
    const invalid = f.run('scan', ...args, ...options);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    assert.notEqual(invalid.stderr.trim(), '');
  }
});
