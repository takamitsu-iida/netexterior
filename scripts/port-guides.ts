import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { compilePortGuide, parsePortGuide, parsePortRecipe } from '../src/portGuideData.ts';
import type { PortRecipe } from '../src/portGuideData.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFINITIONS = join(ROOT, 'data/port-guides');
const GENERATED = join(ROOT, 'src/generated/port-guides');
const IMAGES = join(ROOT, 'public/visio-textures');

export function pngMetadata(data: Buffer) {
  if (data.length < 33 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || data.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Expected a PNG image with an IHDR header');
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 8192 || height > 8192) throw new Error('Invalid PNG dimensions');
  return { width, height, sha256: createHash('sha256').update(data).digest('hex') };
}

export function verifyImage(recipe: PortRecipe, data: Buffer) {
  const actual = pngMetadata(data);
  if (actual.width !== recipe.image.width || actual.height !== recipe.image.height) {
    throw new Error(`${recipe.id}: image dimensions differ from the reviewed definition`);
  }
  if (actual.sha256 !== recipe.image.sha256) {
    throw new Error(`${recipe.id}: image hash changed; review the image and coordinates before updating its hash`);
  }
}

function definitions() {
  const files = readdirSync(DEFINITIONS).filter((file) => file.endsWith('.json')).sort();
  if (!files.length) throw new Error('No port-guide definitions found');
  return files.map((file) => {
    const recipe = parsePortRecipe(JSON.parse(readFileSync(join(DEFINITIONS, file), 'utf8')));
    if (file !== `${recipe.id}.json`) throw new Error(`${file}: filename must match model id`);
    return recipe;
  });
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status})`);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      image: { type: 'string' },
      stencil: { type: 'string' },
      converter: { type: 'string' },
      y: { type: 'string' },
      'compare-y': { type: 'string' },
      'expected-columns': { type: 'string' },
      'x-start': { type: 'string' },
      'x-end': { type: 'string' },
      'min-width': { type: 'string' },
      'max-width': { type: 'string' },
      threshold: { type: 'string' },
    },
  });
  const command = positionals[0];
  if (positionals.length !== 1 || !['list', 'extract', 'inspect', 'scan', 'generate', 'check'].includes(command ?? '')) {
    throw new Error('Usage: npm run ports -- list|extract|inspect|scan|generate|check [--model ID] [options]; see README');
  }
  const allowed: Record<string, string[]> = {
    list: ['stencil'], extract: ['model', 'converter'],
    inspect: ['image'], scan: ['image', 'y', 'compare-y', 'expected-columns', 'x-start', 'x-end', 'min-width', 'max-width', 'threshold'],
    generate: ['model'], check: [],
  };
  for (const option of Object.keys(values)) {
    if (!allowed[command ?? '']?.includes(option)) throw new Error(`--${option} is not supported by ${command}`);
  }
  if (command === 'list') {
    run('python3', ['scripts/extract_visio_images.py', '--list', ...(values.stencil ? ['--stencil', resolve(values.stencil)] : [])]);
    return;
  }
  if (command === 'inspect' || command === 'scan') {
    if (!values.image) throw new Error('--image is required');
    const path = resolve(values.image);
    const image = { file: basename(path), ...pngMetadata(readFileSync(path)) };
    if (command === 'inspect') {
      console.log(JSON.stringify(image, null, 2));
      return;
    }
    function number(value: string | undefined, field: string, min: number, max: number): number {
      const parsed = value === undefined || value.trim() === '' ? NaN : Number(value);
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(`${field}: integer ${min}..${max} required`);
      return parsed;
    }
    const y = number(values.y, '--y', 0, image.height - 1);
    const compareY = values['compare-y'] === undefined ? undefined
      : number(values['compare-y'], '--compare-y', y + 1, image.height - 1);
    const expectedColumns = values['expected-columns'] === undefined ? undefined
      : number(values['expected-columns'], '--expected-columns', 1, 128);
    const start = number(values['x-start'] ?? '0', '--x-start', 0, image.width - 1);
    const end = number(values['x-end'] ?? String(image.width), '--x-end', start + 1, image.width);
    const minWidth = number(values['min-width'] ?? '30', '--min-width', 1, image.width);
    const maxWidth = number(values['max-width'] ?? '90', '--max-width', minWidth, image.width);
    const threshold = number(values.threshold ?? '48', '--threshold', 1, 255);
    function scanRow(rowY: number) {
      const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', `crop=${end - start}:1:${start}:${rowY},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: image.width * 3 + 65536 });
      if (decoded.error) throw decoded.error;
      if (decoded.status !== 0) throw new Error(`Image scan failed: ${decoded.stderr.toString()}`);
      if (decoded.stdout.length !== (end - start) * 3) throw new Error('Unexpected scanline size');
      const candidates: { x: number; width: number }[] = [];
      let runStart: number | null = null;
      for (let x = 0; x <= end - start; x += 1) {
        const dark = x < end - start && Math.max(
          decoded.stdout.readUInt8(x * 3), decoded.stdout.readUInt8(x * 3 + 1), decoded.stdout.readUInt8(x * 3 + 2),
        ) < threshold;
        if (dark && runStart === null) runStart = x;
        if (!dark && runStart !== null) {
          const width = x - runStart;
          if (width >= minWidth && width <= maxWidth) candidates.push({ x: start + runStart, width });
          runStart = null;
        }
      }
      if (!candidates.length) throw new Error(`No socket candidates found at y=${rowY}; adjust the scanline and bounds`);
      if (expectedColumns !== undefined && candidates.length !== expectedColumns) {
        throw new Error(`y=${rowY}: expected ${expectedColumns} columns, found ${candidates.length}; review the scanline and bounds`);
      }
      return candidates;
    }
    const candidates = scanRow(y);
    const comparison = compareY === undefined ? undefined : { y: compareY, candidates: scanRow(compareY) };
    if (comparison && JSON.stringify(candidates) !== JSON.stringify(comparison.candidates)) {
      throw new Error('Scan rows differ in candidate count, X coordinates or widths; review manually');
    }
    console.log(JSON.stringify({
      image, y, candidates,
      ...(comparison ? { comparison, columnX: candidates.map((candidate) => candidate.x) } : {}),
      note: 'Candidates only: review row bounds and numbering manually.',
    }, null, 2));
    return;
  }
  const all = definitions();
  const selected = values.model ? all.filter((recipe) => recipe.id === values.model) : all;
  if (!selected.length) throw new Error(`Unknown model: ${values.model}`);
  if (command === 'extract') {
    for (const recipe of selected) {
      run('python3', [
        'scripts/extract_visio_images.py', '--definition', join(DEFINITIONS, `${recipe.id}.json`),
        '--stencil', join(ROOT, 'data/visio', recipe.stencil.file),
        ...(values.converter ? ['--converter', values.converter] : []),
      ]);
    }
    return;
  }
  const outputs = selected.map((recipe) => {
    verifyImage(recipe, readFileSync(join(IMAGES, recipe.image.file)));
    const guide = compilePortGuide(recipe);
    return { recipe, guide, content: `${JSON.stringify(guide, null, 2)}\n` };
  });
  if (command === 'check') {
    const actualFiles = readdirSync(GENERATED).filter((file) => file.endsWith('.json')).sort();
    const expectedFiles = all.map((recipe) => `${recipe.id}.json`).sort();
    if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) throw new Error('Generated model set differs from definitions; generate missing models and review obsolete outputs');
    for (const { recipe, guide } of outputs) {
      const actual = parsePortGuide(JSON.parse(readFileSync(join(GENERATED, `${recipe.id}.json`), 'utf8')));
      if (JSON.stringify(actual) !== JSON.stringify(guide)) throw new Error(`${recipe.id}: generated definition is stale; run generate`);
    }
  } else {
    mkdirSync(GENERATED, { recursive: true });
    for (const { recipe, content } of outputs) {
      const target = join(GENERATED, `${recipe.id}.json`);
      const temporary = `${target}.${process.pid}.tmp`;
      let created = false;
      try {
        writeFileSync(temporary, content, { flag: 'wx' });
        created = true;
        renameSync(temporary, target);
      } finally {
        if (created && existsSync(temporary)) rmSync(temporary);
      }
    }
  }
  console.log(JSON.stringify(outputs.map(({ recipe }) => ({
    model: recipe.id, ports: recipe.portCount, result: command, review: recipe.evidence.status,
  })), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
