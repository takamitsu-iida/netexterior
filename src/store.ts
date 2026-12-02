import { create } from 'zustand';
import {
  DEFAULT_RACK,
  DEVICE_CATALOG,
  findFirstAvailablePosition,
  getDeviceSpec,
  isValidPosition,
  validateRackSettings,
} from './domain.ts';
import type { DeviceId, MountedDevice, RackSettings, RackSpec } from './domain.ts';

export type CameraView = 'iso' | 'front' | 'rear' | 'side';

interface RackStore {
  rack: RackSpec;
  devices: MountedDevice[];
  selectedId: string | null;
  cameraView: CameraView;
  cameraRevision: number;
  showClearance: boolean;
  showDoors: boolean;
  showRuler: boolean;
  announcement: string;
  addDevice: (deviceId: DeviceId) => void;
  selectDevice: (instanceId: string) => void;
  moveDevice: (instanceId: string, position: number) => void;
  removeDevice: (instanceId: string) => void;
  updateRack: (settings: RackSettings) => void;
  setCameraView: (view: CameraView) => void;
  setShowClearance: (show: boolean) => void;
  setShowDoors: (show: boolean) => void;
  setShowRuler: (show: boolean) => void;
}

let nextDeviceId = 0;
const samples: MountedDevice[] = [
  { instanceId: 'sample-9300', deviceId: 'c9300-48p', uPosition: 24 },
  { instanceId: 'sample-9350', deviceId: 'c9350-24t', uPosition: 20 },
].filter((device) => Object.hasOwn(DEVICE_CATALOG, device.deviceId));

export const useRackStore = create<RackStore>((set) => ({
  rack: { ...DEFAULT_RACK },
  devices: samples,
  selectedId: samples[0]?.instanceId ?? null,
  cameraView: 'iso',
  cameraRevision: 0,
  showClearance: true,
  showDoors: false,
  showRuler: true,
  announcement: '',
  addDevice: (deviceId) =>
    set((state) => {
      const spec = getDeviceSpec(deviceId);
      const available = findFirstAvailablePosition(state.rack, state.devices, spec.uHeight);
      const position = available ?? 1;
      const instanceId = `device-${++nextDeviceId}`;
      return {
        devices: [...state.devices, { instanceId, deviceId, uPosition: position }],
        selectedId: instanceId,
        announcement:
          available === null
            ? `空きUがないため${spec.model}を1Uに重複して追加しました。`
            : `${spec.model}を${position}Uに追加しました。`,
      };
    }),
  selectDevice: (instanceId) =>
    set((state) => {
      if (!state.devices.some((device) => device.instanceId === instanceId)) {
        throw new Error(`Unknown device instance: ${instanceId}`);
      }
      return { selectedId: instanceId };
    }),
  moveDevice: (instanceId, position) =>
    set((state) => {
      const device = state.devices.find((item) => item.instanceId === instanceId);
      if (!device) throw new Error(`Unknown device instance: ${instanceId}`);
      const spec = getDeviceSpec(device.deviceId);
      if (!isValidPosition(position, spec.uHeight, state.rack.totalUnits)) {
        throw new RangeError(`Invalid rack position: ${position}`);
      }
      return {
        devices: state.devices.map((item) =>
          item.instanceId === instanceId ? { ...item, uPosition: position } : item,
        ),
        announcement: `${spec.model}を${position}Uに移動しました。`,
      };
    }),
  removeDevice: (instanceId) =>
    set((state) => {
      const device = state.devices.find((item) => item.instanceId === instanceId);
      if (!device) throw new Error(`Unknown device instance: ${instanceId}`);
      const remaining = state.devices.filter((item) => item.instanceId !== instanceId);
      return {
        devices: remaining,
        selectedId:
          state.selectedId === instanceId ? (remaining[0]?.instanceId ?? null) : state.selectedId,
        announcement: `${getDeviceSpec(device.deviceId).model}を削除しました。`,
      };
    }),
  updateRack: (settings) =>
    set((state) => {
      const error = validateRackSettings(settings);
      if (error) throw new RangeError(error);
      return { rack: { ...state.rack, ...settings }, announcement: 'ラック条件を更新しました。' };
    }),
  setCameraView: (view) =>
    set((state) => ({ cameraView: view, cameraRevision: state.cameraRevision + 1 })),
  setShowClearance: (showClearance) => set({ showClearance }),
  setShowDoors: (showDoors) => set({ showDoors }),
  setShowRuler: (showRuler) => set({ showRuler }),
}));
