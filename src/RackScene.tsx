import { Edges, OrbitControls, useTexture } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import type { ComponentRef } from 'react';
import { CanvasTexture, DoubleSide, SRGBColorSpace, Vector3 } from 'three';
import {
  getDeviceCenter,
  getDeviceSpec,
  UNIT_HEIGHT_MM,
} from './domain.ts';
import type { DeviceCheck, MountedDevice, RackAnalysis, RackSpec } from './domain.ts';
import type { CameraView } from './store.ts';

const PANEL_TEXTURE_BASE = `${import.meta.env.BASE_URL}visio-textures/`;

interface RackSceneProps {
  rack: RackSpec;
  devices: MountedDevice[];
  analysis: RackAnalysis;
  selectedId: string | null;
  cameraView: CameraView;
  cameraRevision: number;
  showClearance: boolean;
  showDoors: boolean;
  showRuler: boolean;
  onSelect: (id: string) => void;
}

function DeviceBox({
  device,
  check,
  selected,
  showClearance,
  onSelect,
}: {
  device: MountedDevice;
  check: DeviceCheck;
  selected: boolean;
  showClearance: boolean;
  onSelect: (id: string) => void;
}) {
  const spec = getDeviceSpec(device.deviceId);
  const textures = useTexture({
    front: `${PANEL_TEXTURE_BASE}${spec.id}-front.png`,
    rear: `${PANEL_TEXTURE_BASE}${spec.id}-rear.png`,
  });
  textures.front.colorSpace = SRGBColorSpace;
  textures.rear.colorSpace = SRGBColorSpace;

  const { width, height, depth } = spec.dimensionsMm;
  const overlapping = check.overlapWith.length > 0;
  const bodyColor = overlapping ? '#b93836' : selected ? '#416879' : '#344c57';
  const edgeColor = overlapping ? '#ef4444' : selected ? '#21b8b2' : '#627c85';

  return (
    <group
      position={getDeviceCenter(device)}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(device.instanceId);
      }}
    >
      <mesh>
        <boxGeometry args={[width, height, depth]} />
        <meshStandardMaterial color={bodyColor} metalness={0.28} roughness={0.65} />
        <Edges color={edgeColor} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (width / 2 + 9.4), 0, depth / 2 - 2]}>
          <boxGeometry args={[18.8, height, 4]} />
          <meshStandardMaterial color={bodyColor} />
        </mesh>
      ))}
      <mesh position={[0, 0, depth / 2 + 0.4]}>
        <planeGeometry args={[spec.panelWidthMm, height]} />
        <meshBasicMaterial map={textures.front} transparent alphaTest={0.01} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0, -depth / 2 - 0.4]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[spec.panelWidthMm, height]} />
        <meshBasicMaterial map={textures.rear} transparent alphaTest={0.01} toneMapped={false} />
      </mesh>
      {/* Keep the warning visible through transparent clearance volumes. */}
      {overlapping &&
        [-1, 1].map((side) => (
          <mesh
            key={`overlap-${side}`}
            position={[0, 0, side * (depth / 2 + 0.6)]}
            rotation={[0, side === -1 ? Math.PI : 0, 0]}
            renderOrder={1}
          >
            <planeGeometry args={[spec.panelWidthMm, height]} />
            <meshBasicMaterial color="#ef4444" transparent opacity={0.5} depthWrite={false} toneMapped={false} />
          </mesh>
        ))}
      {showClearance && (
        <>
          <mesh position={[0, 0, depth / 2 + spec.clearanceMm.frontCable / 2]}>
            <boxGeometry args={[width, height * 0.85, spec.clearanceMm.frontCable]} />
            <meshBasicMaterial
              color={check.frontExcessMm > 0 ? '#ef4444' : '#26b8ab'}
              transparent
              opacity={0.26}
              depthWrite={false}
            />
          </mesh>
          <mesh position={[0, 0, -depth / 2 - spec.clearanceMm.rearPowerCable / 2]}>
            <boxGeometry args={[width, height * 0.85, spec.clearanceMm.rearPowerCable]} />
            <meshBasicMaterial
              color={check.rearExcessMm > 0 ? '#ef4444' : '#26b8ab'}
              transparent
              opacity={0.26}
              depthWrite={false}
            />
          </mesh>
        </>
      )}
    </group>
  );
}

function createRulerTexture(totalUnits: number): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = totalUnits * 48;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable.');
  context.fillStyle = '#44616d';
  context.font = 'bold 27px sans-serif';
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  for (let unit = 1; unit <= totalUnits; unit += 1) {
    const y = canvas.height - (unit - 0.5) * 48;
    context.fillText(String(unit), 90, y);
    context.fillRect(100, y - 1, 20, 2);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function RackFrame({ rack, showDoors, showRuler }: {
  rack: RackSpec;
  showDoors: boolean;
  showRuler: boolean;
}) {
  const ruler = useMemo(() => createRulerTexture(rack.totalUnits), [rack.totalUnits]);
  useEffect(() => () => ruler.dispose(), [ruler]);

  const height = rack.totalUnits * UNIT_HEIGHT_MM;
  const halfWidth = rack.outerWidthMm / 2;
  const front = rack.frontRailOffsetMm;
  const rear = -rack.usableDepthMm;
  const middleZ = (front + rear) / 2;
  const depth = front - rear;
  const railDepth = 12;

  return (
    <group>
      {[-1, 1].flatMap((side) =>
        [front, rear].map((z) => (
          <mesh key={`post-${side}-${z}`} position={[side * (halfWidth - 8), height / 2, z]}>
            <boxGeometry args={[16, height, 16]} />
            <meshStandardMaterial color="#526a73" />
          </mesh>
        )),
      )}
      {[0, height].flatMap((y) =>
        [front, rear].map((z) => (
          <mesh key={`cross-${y}-${z}`} position={[0, y, z]}>
            <boxGeometry args={[rack.outerWidthMm, 16, 16]} />
            <meshStandardMaterial color="#526a73" />
          </mesh>
        )),
      )}
      {[0, height].flatMap((y) =>
        [-1, 1].map((side) => (
          <mesh key={`depth-${y}-${side}`} position={[side * (halfWidth - 8), y, middleZ]}>
            <boxGeometry args={[16, 16, depth]} />
            <meshStandardMaterial color="#526a73" />
          </mesh>
        )),
      )}
      {[-1, 1].map((side) => (
        <mesh key={`rail-${side}`} position={[side * 241.3, height / 2, -railDepth / 2]}>
          <boxGeometry args={[14, height, railDepth]} />
          <meshStandardMaterial color="#7a9097" />
        </mesh>
      ))}
      {showRuler && (
        <mesh position={[-halfWidth + 18, height / 2, 8]}>
          <planeGeometry args={[43, height]} />
          <meshBasicMaterial map={ruler} transparent depthWrite={false} toneMapped={false} />
        </mesh>
      )}
      {showDoors &&
        [front, rear].map((z) => (
          <mesh key={`door-${z}`} position={[0, height / 2, z]}>
            <planeGeometry args={[rack.outerWidthMm - 20, height - 20]} />
            <meshBasicMaterial
              color="#8fb5bd"
              opacity={0.13}
              transparent
              depthWrite={false}
              side={DoubleSide}
            />
          </mesh>
        ))}
    </group>
  );
}

function CameraControls({
  rack,
  view,
  revision,
}: {
  rack: RackSpec;
  view: CameraView;
  revision: number;
}) {
  const { camera } = useThree();
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);

  useEffect(() => {
    const target = new Vector3(
      0,
      (rack.totalUnits * UNIT_HEIGHT_MM) / 2,
      (rack.frontRailOffsetMm - rack.usableDepthMm) / 2,
    );
    const distance = Math.max(3400, (rack.frontRailOffsetMm + rack.usableDepthMm) * 2);
    if (view === 'front') camera.position.set(0, target.y, target.z + distance);
    if (view === 'rear') camera.position.set(0, target.y, target.z - distance);
    if (view === 'side') camera.position.set(distance, target.y, target.z);
    if (view === 'iso') {
      camera.position.set(distance * 0.65, target.y + distance * 0.3, target.z + distance * 0.8);
    }
    camera.lookAt(target);
    if (controls.current) {
      controls.current.target.copy(target);
      controls.current.update();
    }
  }, [camera, rack.frontRailOffsetMm, rack.totalUnits, rack.usableDepthMm, revision, view]);

  return <OrbitControls ref={controls} makeDefault minDistance={300} maxDistance={9000} />;
}

export function RackScene({
  rack,
  devices,
  analysis,
  selectedId,
  cameraView,
  cameraRevision,
  showClearance,
  showDoors,
  showRuler,
  onSelect,
}: RackSceneProps) {
  const middleZ = (rack.frontRailOffsetMm - rack.usableDepthMm) / 2;
  return (
    <Canvas
      aria-label="3Dラック。機器は右側の一覧からも選択できます"
      style={{ position: 'absolute', inset: 0 }}
      camera={{ position: [2200, 1900, 2400], fov: 38, near: 1, far: 20000 }}
      fallback={<p role="alert">3D表示にはWebGLに対応したブラウザが必要です。</p>}
    >
      <color attach="background" args={['#edf4f5']} />
      <ambientLight intensity={1.4} />
      <directionalLight position={[1800, 2800, 2200]} intensity={2} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -20, middleZ]}>
        <planeGeometry args={[5000, 5000]} />
        <meshStandardMaterial color="#e5eff0" />
      </mesh>
      <gridHelper args={[3200, 32, '#becfd2', '#d2e0e1']} position={[0, -18, middleZ]} />
      <RackFrame rack={rack} showDoors={showDoors} showRuler={showRuler} />
      {devices.map((device) => {
        const check = analysis.checks.get(device.instanceId);
        if (!check) throw new Error(`Missing analysis for ${device.instanceId}`);
        return (
          <DeviceBox
            key={device.instanceId}
            device={device}
            check={check}
            selected={device.instanceId === selectedId}
            showClearance={showClearance}
            onSelect={onSelect}
          />
        );
      })}
      <CameraControls rack={rack} view={cameraView} revision={cameraRevision} />
    </Canvas>
  );
}
