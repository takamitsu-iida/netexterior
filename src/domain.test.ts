import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { parseRackRecipe } from './catalogData.ts';
import {
  analyzeRack,
  DEFAULT_RACK,
  DEVICE_CATALOG,
  findFirstAvailablePosition,
  getDeviceCenter,
  getDeviceSpec,
  isValidPosition,
  rangesOverlap,
  UNIT_HEIGHT_MM,
  validateRackSettings,
} from './domain.ts';
import type { MountedDevice } from './domain.ts';

const originalCatalog = { ...DEVICE_CATALOG };
before(() => {
  // Domain tests use fixed fixtures, independently of the user's SPA selection.
  for (const id of ['c9200-24p', 'c9300-48p', 'c9350-24t']) {
    const recipe = parseRackRecipe(JSON.parse(readFileSync(new URL(`../data/rack-devices/${id}.json`, import.meta.url), 'utf8')));
    DEVICE_CATALOG[id] = recipe.device;
  }
});
after(() => {
  for (const id of Object.keys(DEVICE_CATALOG)) delete DEVICE_CATALOG[id];
  Object.assign(DEVICE_CATALOG, originalCatalog);
});

const first: MountedDevice = {
  instanceId: 'first',
  deviceId: 'c9300-48p',
  uPosition: 1,
};
const second: MountedDevice = {
  instanceId: 'second',
  deviceId: 'c9350-24t',
  uPosition: 2,
};

test('positions devices from the bottom U and front rail', () => {
  assert.deepEqual(getDeviceCenter(first), [0, UNIT_HEIGHT_MM / 2, -449 / 2]);
  const top = getDeviceCenter({ ...first, uPosition: 42 });
  assert.ok(Math.abs(top[1] - (41.5 * UNIT_HEIGHT_MM)) < 1e-9);
});

test('validates U positions and detects overlaps at inclusive boundaries', () => {
  assert.equal(isValidPosition(1, 1, 42), true);
  assert.equal(isValidPosition(42, 1, 42), true);
  assert.equal(isValidPosition(42, 2, 42), false);
  assert.equal(isValidPosition(0, 1, 42), false);
  assert.equal(isValidPosition(1.5, 1, 42), false);
  assert.equal(rangesOverlap(10, 2, 11, 1), true);
  assert.equal(rangesOverlap(10, 2, 12, 1), false);
});

test('allows overlapping placements while counting occupied units only once', () => {
  const devices = [first, { ...second, uPosition: 1 }, { ...second, instanceId: 'third' }];
  const result = analyzeRack(DEFAULT_RACK, devices);
  assert.equal(result.usedUnits, 2);
  assert.equal(result.freeUnits, 40);
  assert.deepEqual(result.checks.get('first')?.overlapWith, ['second']);
  assert.deepEqual(result.checks.get('second')?.overlapWith, ['first']);
  assert.deepEqual(result.checks.get('third')?.overlapWith, []);
  assert.ok(
    Math.abs(result.weightKg - (getDeviceSpec('c9300-48p').weightKg + 2 * getDeviceSpec('c9350-24t').weightKg)) <
      1e-9,
  );
  assert.ok(Math.abs(result.powerEquivalentBtuPerHour - result.referencePowerW * 3.412) < 1e-9);
});

test('warns only when front or rear clearance exceeds the available distance', () => {
  const boundary = { ...DEFAULT_RACK, frontRailOffsetMm: 80, usableDepthMm: 549 };
  const fits = analyzeRack(boundary, [first]).checks.get('first');
  assert.equal(fits?.frontExcessMm, 0);
  assert.equal(fits?.rearExcessMm, 0);

  const tight = { ...boundary, frontRailOffsetMm: 79, usableDepthMm: 548 };
  const warning = analyzeRack(tight, [first]).checks.get('first');
  assert.equal(warning?.frontExcessMm, 1);
  assert.equal(warning?.rearExcessMm, 1);
});

test('uses the documented C9200-24P depth, reference power and cable clearance', () => {
  const device = { ...first, deviceId: 'c9200-24p' };
  const rack = { ...DEFAULT_RACK, frontRailOffsetMm: 80, usableDepthMm: 491 };
  const fit = analyzeRack(rack, [device]);
  assert.equal(fit.checks.get(device.instanceId)?.rearExcessMm, 0);
  assert.equal(fit.weightKg, 5.5);
  assert.equal(fit.referencePowerW, 53.14);
  const tight = analyzeRack({ ...rack, usableDepthMm: 490 }, [device]);
  assert.equal(tight.checks.get(device.instanceId)?.rearExcessMm, 1);
});

test('finds the first contiguous free position and reports a full rack', () => {
  const rack = { ...DEFAULT_RACK, totalUnits: 3 };
  assert.equal(findFirstAvailablePosition(rack, [first, second], 1), 3);
  assert.equal(findFirstAvailablePosition(rack, [first], 2), 2);
  assert.equal(
    findFirstAvailablePosition(rack, [first, second, { ...second, instanceId: 'third', uPosition: 3 }], 1),
    null,
  );
});

test('rejects invalid placements and flags load only above the limit', () => {
  assert.throws(() => analyzeRack(DEFAULT_RACK, [{ ...first, uPosition: 43 }]), RangeError);
  assert.throws(() => analyzeRack(DEFAULT_RACK, [first, first]), /Duplicate device instance/);
  const atLimit = { ...DEFAULT_RACK, maxLoadKg: getDeviceSpec(first.deviceId).weightKg };
  assert.equal(analyzeRack(atLimit, [first]).exceedsLoad, false);
  assert.equal(analyzeRack({ ...atLimit, maxLoadKg: atLimit.maxLoadKg - 0.01 }, [first]).exceedsLoad, true);
});

test('rejects invalid rack measurements with a visible validation message', () => {
  assert.equal(validateRackSettings(DEFAULT_RACK), null);
  assert.match(validateRackSettings({ ...DEFAULT_RACK, frontRailOffsetMm: -1 }) ?? '', /前面扉/);
  assert.match(validateRackSettings({ ...DEFAULT_RACK, usableDepthMm: 0 }) ?? '', /背面扉/);
  assert.match(validateRackSettings({ ...DEFAULT_RACK, maxLoadKg: Number.NaN }) ?? '', /数値/);
});
