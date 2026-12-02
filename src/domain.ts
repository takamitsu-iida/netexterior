import rackCatalog from './generated/rack-catalog.json' with { type: 'json' };
import { parseRackRecipe } from './catalogData.ts';

export const UNIT_HEIGHT_MM = 44.45;

export type DeviceId = string;

export interface RackSpec {
  totalUnits: number;
  outerWidthMm: number;
  frontRailOffsetMm: number;
  usableDepthMm: number;
  maxLoadKg: number;
}

export type RackSettings = Pick<
  RackSpec,
  'frontRailOffsetMm' | 'usableDepthMm' | 'maxLoadKg'
>;

export interface DeviceSpec {
  id: DeviceId;
  model: string;
  ports: number;
  uHeight: number;
  dimensionsMm: {
    width: number;
    height: number;
    depth: number;
  };
  panelWidthMm: number;
  clearanceMm: {
    frontCable: number;
    rearPowerCable: number;
  };
  weightKg: number;
  referencePowerW: number;
  powerCondition: string;
  depthCondition: string;
  appearanceNote: string;
  sourceUrl: string;
}

export interface MountedDevice {
  instanceId: string;
  deviceId: DeviceId;
  uPosition: number;
}

export interface DeviceCheck {
  overlapWith: string[];
  frontExcessMm: number;
  rearExcessMm: number;
}

export interface RackAnalysis {
  checks: Map<string, DeviceCheck>;
  usedUnits: number;
  freeUnits: number;
  weightKg: number;
  referencePowerW: number;
  powerEquivalentBtuPerHour: number;
  exceedsLoad: boolean;
}

export const DEFAULT_RACK: RackSpec = {
  totalUnits: 42,
  outerWidthMm: 600,
  frontRailOffsetMm: 100,
  usableDepthMm: 800,
  maxLoadKg: 1000,
};

const rackRecipes = rackCatalog.map(parseRackRecipe);
if (new Set(rackRecipes.map(({ device }) => device.id)).size !== rackRecipes.length) {
  throw new Error('Duplicate rack catalog IDs');
}
export const DEVICE_CATALOG: Record<DeviceId, DeviceSpec> = Object.fromEntries(
  rackRecipes.map(({ device }) => [device.id, device]),
);

export function getDeviceSpec(id: DeviceId): DeviceSpec {
  const spec = Object.hasOwn(DEVICE_CATALOG, id) ? DEVICE_CATALOG[id] : undefined;
  if (!spec) {
    throw new Error(`Unknown device: ${id}`);
  }
  return spec;
}

export function isValidPosition(
  position: number,
  height: number,
  totalUnits: number,
): boolean {
  return (
    Number.isInteger(position) &&
    Number.isInteger(height) &&
    Number.isInteger(totalUnits) &&
    height > 0 &&
    position >= 1 &&
    position + height - 1 <= totalUnits
  );
}

export function validateRackSettings(settings: RackSettings): string | null {
  const { frontRailOffsetMm, usableDepthMm, maxLoadKg } = settings;
  if (![frontRailOffsetMm, usableDepthMm, maxLoadKg].every(Number.isFinite)) {
    return 'すべての項目に数値を入力してください。';
  }
  if (frontRailOffsetMm < 0 || frontRailOffsetMm > 500) {
    return '前面扉までの距離は0〜500 mmで入力してください。';
  }
  if (usableDepthMm < 1 || usableDepthMm > 2000) {
    return '背面扉までの距離は1〜2000 mmで入力してください。';
  }
  if (maxLoadKg < 0.1 || maxLoadKg > 5000) {
    return '耐荷重は0.1〜5000 kgで入力してください。';
  }
  return null;
}

export function rangesOverlap(
  firstPosition: number,
  firstHeight: number,
  secondPosition: number,
  secondHeight: number,
): boolean {
  return (
    firstPosition <= secondPosition + secondHeight - 1 &&
    secondPosition <= firstPosition + firstHeight - 1
  );
}

export function getDeviceCenter(device: MountedDevice): [number, number, number] {
  const spec = getDeviceSpec(device.deviceId);
  return [
    0,
    (device.uPosition - 1) * UNIT_HEIGHT_MM + (spec.uHeight * UNIT_HEIGHT_MM) / 2,
    -spec.dimensionsMm.depth / 2,
  ];
}

export function findFirstAvailablePosition(
  rack: RackSpec,
  devices: readonly MountedDevice[],
  height: number,
): number | null {
  if (!Number.isInteger(height) || height < 1 || height > rack.totalUnits) {
    throw new RangeError('Device height must fit in the rack.');
  }
  for (let position = 1; position + height - 1 <= rack.totalUnits; position += 1) {
    if (
      devices.every((device) => {
        const other = getDeviceSpec(device.deviceId);
        return !rangesOverlap(position, height, device.uPosition, other.uHeight);
      })
    ) {
      return position;
    }
  }
  return null;
}

export function analyzeRack(rack: RackSpec, devices: readonly MountedDevice[]): RackAnalysis {
  const checks = new Map<string, DeviceCheck>();
  const usedUnits = new Set<number>();
  let weightKg = 0;
  let referencePowerW = 0;

  for (const device of devices) {
    const spec = getDeviceSpec(device.deviceId);
    if (!isValidPosition(device.uPosition, spec.uHeight, rack.totalUnits)) {
      throw new RangeError(`Invalid rack position for ${device.instanceId}.`);
    }
    if (checks.has(device.instanceId)) {
      throw new Error(`Duplicate device instance: ${device.instanceId}`);
    }
    for (let unit = device.uPosition; unit < device.uPosition + spec.uHeight; unit += 1) {
      usedUnits.add(unit);
    }
    weightKg += spec.weightKg;
    referencePowerW += spec.referencePowerW;
    checks.set(device.instanceId, {
      overlapWith: devices
        .filter((other) => {
          if (other.instanceId === device.instanceId) return false;
          const otherSpec = getDeviceSpec(other.deviceId);
          return rangesOverlap(device.uPosition, spec.uHeight, other.uPosition, otherSpec.uHeight);
        })
        .map((other) => other.instanceId),
      frontExcessMm: Math.max(0, spec.clearanceMm.frontCable - rack.frontRailOffsetMm),
      rearExcessMm: Math.max(
        0,
        spec.dimensionsMm.depth + spec.clearanceMm.rearPowerCable - rack.usableDepthMm,
      ),
    });
  }

  return {
    checks,
    usedUnits: usedUnits.size,
    freeUnits: rack.totalUnits - usedUnits.size,
    weightKg,
    referencePowerW,
    powerEquivalentBtuPerHour: referencePowerW * 3.412,
    exceedsLoad: weightKg > rack.maxLoadKg,
  };
}
