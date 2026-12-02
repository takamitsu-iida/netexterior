import { integer, record, text } from './portGuideData.ts';
import type { DeviceSpec } from './domain.ts';

export interface ImageIdentity {
  file: string;
  width: number;
  height: number;
  sha256: string;
}

export interface RackRecipe {
  version: 1;
  device: DeviceSpec;
  stencil: { file: string; front: string; rear: string; sha256: string };
  images: { front: ImageIdentity; rear: ImageIdentity };
  review: { status: 'documented'; note: string };
}

export interface CatalogEntry {
  key: string;
  id: string;
  name: string;
  kind: string;
  available: boolean;
  include: { rack: boolean; ports: boolean };
  rearMaster: string | null;
  stencil: { file: string; master: string; sha256: string };
}

function modelId(value: unknown): string {
  const id = text(value, 'id');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid model id');
  return id;
}

export function sha256(value: unknown): string {
  const hash = text(value, 'sha256');
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid SHA-256');
  return hash;
}

function stencilFile(value: unknown): string {
  const file = text(value, 'stencil.file');
  if (!/^[^/\\:]+\.vssx$/i.test(file)) throw new Error('Expected a VSSX basename');
  return file;
}

export function parseImage(value: unknown, file: string): ImageIdentity {
  const image = record(value, 'image');
  if (image.file !== file) throw new Error(`Expected image file ${file}`);
  return {
    file, width: integer(image.width, 'image.width', 1),
    height: integer(image.height, 'image.height', 1), sha256: sha256(image.sha256),
  };
}

function measurement(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field}: documented numeric value ${min}..${max} required`);
  }
  return value;
}

export function parseRackRecipe(value: unknown): RackRecipe {
  const input = record(value, 'rack recipe');
  if (input.version !== 1) throw new Error('Unsupported rack recipe version');
  const d = record(input.device, 'device');
  const id = modelId(d.id);
  const dimensions = record(d.dimensionsMm, 'dimensionsMm');
  const clearance = record(d.clearanceMm, 'clearanceMm');
  const stencil = record(input.stencil, 'stencil');
  const images = record(input.images, 'images');
  const review = record(input.review, 'review');
  if (review.status !== 'documented') throw new Error(`${id}: rack specifications require documented review`);
  const sourceUrl = text(d.sourceUrl, 'sourceUrl');
  if (new URL(sourceUrl).protocol !== 'https:') throw new Error('Source must use HTTPS');
  const device: DeviceSpec = {
    id, model: text(d.model, 'model'), ports: integer(d.ports, 'ports', 1, 8192),
    uHeight: integer(d.uHeight, 'uHeight', 1, 42),
    dimensionsMm: {
      width: measurement(dimensions.width, 'width', 1, 1000),
      height: measurement(dimensions.height, 'height', 1, 2000),
      depth: measurement(dimensions.depth, 'depth', 1, 2000),
    },
    panelWidthMm: measurement(d.panelWidthMm, 'panelWidthMm', 1, 1000),
    clearanceMm: {
      frontCable: measurement(clearance.frontCable, 'frontCable', 0, 1000),
      rearPowerCable: measurement(clearance.rearPowerCable, 'rearPowerCable', 0, 1000),
    },
    weightKg: measurement(d.weightKg, 'weightKg', 0.01, 5000),
    referencePowerW: measurement(d.referencePowerW, 'referencePowerW', 0, 100000),
    powerCondition: text(d.powerCondition, 'powerCondition'),
    depthCondition: text(d.depthCondition, 'depthCondition'),
    appearanceNote: text(d.appearanceNote, 'appearanceNote'),
    sourceUrl,
  };
  if (device.dimensionsMm.height > device.uHeight * 44.45) {
    throw new Error(`${id}: chassis height exceeds the reviewed U height`);
  }
  return {
    version: 1, device,
    stencil: { file: stencilFile(stencil.file), front: text(stencil.front, 'front'), rear: text(stencil.rear, 'rear'), sha256: sha256(stencil.sha256) },
    images: { front: parseImage(images.front, `${id}-front.png`), rear: parseImage(images.rear, `${id}-rear.png`) },
    review: { status: review.status, note: text(review.note, 'review.note') },
  };
}

export function selectedCatalogEntries(value: unknown): CatalogEntry[] {
  const catalog = record(value, 'catalog');
  if (catalog.version !== 1 || !Array.isArray(catalog.entries)) throw new Error('Invalid catalog version or entries');
  const keys = new Set<string>();
  const ids = new Set<string>();
  return catalog.entries.flatMap((value: unknown) => {
    const entry = record(value, 'entry');
    const key = text(entry.key, 'key');
    if (keys.has(key)) throw new Error(`Duplicate catalog key: ${key}`);
    keys.add(key);
    const include = record(entry.include, 'include');
    if (Object.keys(include).length !== 2 || typeof include.rack !== 'boolean' || typeof include.ports !== 'boolean') {
      throw new Error(`${key}: include.rack/ports must be booleans`);
    }
    if (!include.rack && !include.ports) return [];
    if (entry.available !== true || entry.kind !== 'front') throw new Error(`${key}: select an available front master`);
    const id = modelId(entry.id);
    if (ids.has(id)) throw new Error(`Duplicate selected model id: ${id}`);
    ids.add(id);
    const stencil = record(entry.stencil, 'stencil');
    const name = text(entry.name, 'name');
    if (stencil.master !== name) throw new Error(`${id}: stencil master differs from catalog name`);
    return [{
      key, id, name, kind: entry.kind, available: true,
      include: { rack: include.rack, ports: include.ports },
      rearMaster: entry.rearMaster === null ? null : text(entry.rearMaster, 'rearMaster'),
      stencil: { file: stencilFile(stencil.file), master: name, sha256: sha256(stencil.sha256) },
    }];
  });
}
