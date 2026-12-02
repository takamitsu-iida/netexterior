import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseImage, parseRackRecipe, selectedCatalogEntries } from '../src/catalogData.ts';
import type { ImageIdentity, RackRecipe } from '../src/catalogData.ts';
import { compilePortGuide, parsePortRecipe, record } from '../src/portGuideData.ts';
import type { PortGuideDefinition } from '../src/portGuideData.ts';
import { pngMetadata } from './port-guides.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function hash(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function bytesMatch(image: ImageIdentity, data: Buffer) {
  const actual = pngMetadata(data);
  if (actual.width !== image.width || actual.height !== image.height || actual.sha256 !== image.sha256) {
    throw new Error(`${image.file}: image changed; review the new image before updating the recipe`);
  }
}

function writeAtomic(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  let created = false;
  try {
    writeFileSync(temporary, data, { flag: 'wx' });
    created = true;
    renameSync(temporary, path);
  } finally {
    if (created && existsSync(temporary)) rmSync(temporary);
  }
}

export function catalogOutputs(root: string) {
  const catalogPath = join(root, 'data/catalog.json');
  const catalogBytes = readFileSync(catalogPath);
  const entries = selectedCatalogEntries(JSON.parse(catalogBytes.toString()));
  const prepared = record(json(join(root, 'data/visio-work/prepared.json')), 'prepared');
  if (prepared.version !== 1 || prepared.catalogSha256 !== hash(catalogBytes) || !Array.isArray(prepared.models)) {
    throw new Error('Catalog changed or preparation is missing; run catalog prepare');
  }
  const models = prepared.models.map((value: unknown) => record(value, 'prepared model'));
  if (models.length !== entries.length || new Set(models.map((m) => m.id)).size !== models.length) {
    throw new Error('Prepared model set differs from selected catalog');
  }
  const rack: RackRecipe[] = [];
  const ports: PortGuideDefinition[] = [];
  const images = new Map<string, Buffer>();
  for (const entry of entries) {
    const candidate = models.find((m) => m.id === entry.id);
    if (!candidate) throw new Error(`${entry.id}: run catalog prepare`);
    const candidateStencil = record(candidate.stencil, 'prepared stencil');
    if (JSON.stringify(candidateStencil) !== JSON.stringify(entry.stencil)) {
      throw new Error(`${entry.id}: prepared source differs from catalog`);
    }
    if (hash(readFileSync(join(root, 'data/visio', entry.stencil.file))) !== entry.stencil.sha256) {
      throw new Error(`${entry.id}: source stencil changed; run sync and prepare`);
    }
    const preparedImages = record(candidate.images, 'prepared images');
    function verifyReviewedSource(sha256: string | undefined) {
      if (sha256 !== entry.stencil.sha256) {
        throw new Error(`${entry.id}: reviewed stencil hash missing or differs from current source; review the recipe`);
      }
    }
    function image(view: 'front' | 'rear', reviewed: ImageIdentity, master: string) {
      const raw = record(preparedImages[view], `prepared ${view}`);
      if (raw.master !== master) throw new Error(`${entry.id}: prepared ${view} master differs from recipe`);
      const identity = parseImage(raw, `${entry.id}-${view}.png`);
      const data = readFileSync(join(root, 'data/visio-work', entry.id, identity.file));
      bytesMatch(identity, data);
      bytesMatch(reviewed, data);
      images.set(reviewed.file, data);
    }
    if (entry.include.ports) {
      const path = join(root, 'data/port-guides', `${entry.id}.json`);
      if (!existsSync(path)) throw new Error(`${entry.id}: review the draft and create ${path}`);
      const recipe = parsePortRecipe(json(path));
      if (recipe.id !== entry.id || recipe.stencil.master !== entry.name) {
        throw new Error(`${entry.id}: port recipe identity differs from catalog`);
      }
      verifyReviewedSource(recipe.stencil.sha256);
      image('front', recipe.image, recipe.stencil.master);
      ports.push(compilePortGuide(recipe));
    }
    if (entry.include.rack) {
      const path = join(root, 'data/rack-devices', `${entry.id}.json`);
      if (!existsSync(path)) throw new Error(`${entry.id}: review physical specifications and create ${path}`);
      const recipe = parseRackRecipe(json(path));
      if (recipe.device.id !== entry.id || recipe.stencil.front !== entry.name || recipe.stencil.rear !== entry.rearMaster) {
        throw new Error(`${entry.id}: rack recipe identity or rear master differs from catalog`);
      }
      verifyReviewedSource(recipe.stencil.sha256);
      image('front', recipe.images.front, recipe.stencil.front);
      image('rear', recipe.images.rear, recipe.stencil.rear);
      rack.push(recipe);
    }
  }
  return { rack, ports, images };
}

export function publishCatalog(root: string, check: boolean) {
  const { rack, ports, images } = catalogOutputs(root);
  const outputs: [string, string | Buffer][] = [
    [join(root, 'src/generated/rack-catalog.json'), `${JSON.stringify(rack, null, 2)}\n`],
    [join(root, 'src/generated/port-catalog.json'), `${JSON.stringify(ports, null, 2)}\n`],
    ...Array.from(images, ([file, data]): [string, Buffer] => [join(root, 'public/visio-textures', file), data]),
  ];
  // Validate every selected model before publishing any output.
  for (const [path, data] of outputs) {
    if (check) {
      if (!existsSync(path) || !readFileSync(path).equals(Buffer.from(data))) {
        throw new Error(`${path}: stale catalog output; run catalog generate`);
      }
    } else {
      writeAtomic(path, data);
    }
  }
  return { rack: rack.map((r) => r.device.id), ports: ports.map((p) => p.id) };
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  if (!['sync', 'prepare', 'specs', 'generate', 'check'].includes(command ?? '')) {
    throw new Error('Usage: npm run catalog -- sync|prepare|specs [--model <id>]|generate|check');
  }
  if (command === 'sync' || command === 'prepare' || command === 'specs') {
    const extraArgs = args.slice(1);
    if (command !== 'specs' && extraArgs.length > 0) {
      throw new Error(`Usage: npm run catalog -- ${command}`);
    }
    if (command === 'specs' && (extraArgs.length > 2 || (extraArgs.length > 0 &&
      (extraArgs[0] !== '--model' || !extraArgs[1])))) {
      throw new Error('Usage: npm run catalog -- specs [--model <id>]');
    }
    const result = spawnSync('python3', [
      join(ROOT, 'scripts/stencil_catalog.py'), command, ...extraArgs,
    ], { cwd: ROOT, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Catalog ${command} failed (${result.signal ?? result.status})`);
  } else {
    console.log(JSON.stringify(publishCatalog(ROOT, command === 'check'), null, 2));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
