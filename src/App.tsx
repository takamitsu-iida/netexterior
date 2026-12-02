import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Box,
  CheckCircle2,
  ExternalLink,
  Plus,
  Rotate3D,
  Settings2,
  Trash2,
} from 'lucide-react';
import { Component, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  analyzeRack,
  DEVICE_CATALOG,
  getDeviceSpec,
  validateRackSettings,
} from './domain.ts';
import type { DeviceCheck, MountedDevice, RackAnalysis, RackSettings, RackSpec } from './domain.ts';
import { AppHeader } from './AppHeader.tsx';
import { RackScene } from './RackScene.tsx';
import { useRackStore } from './store.ts';
import type { CameraView } from './store.ts';

const views: { id: CameraView; label: string }[] = [
  { id: 'iso', label: '斜め' },
  { id: 'front', label: '正面' },
  { id: 'rear', label: '背面' },
  { id: 'side', label: '側面' },
];

function number(value: number, digits = 1): string {
  return value.toLocaleString('ja-JP', { maximumFractionDigits: digits });
}

function formatExcess(value: number): string {
  return value < 0.1 ? '0.1 mm未満' : `${number(value)} mm`;
}

function checkFor(analysis: RackAnalysis, id: string): DeviceCheck {
  const check = analysis.checks.get(id);
  if (!check) throw new Error(`Missing analysis for ${id}`);
  return check;
}

class SceneErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('3D表示に失敗しました。', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="scene-error" role="alert">
          <strong>3D表示を開始できませんでした。</strong>
          <p>WebGLが利用できるか、Visio画像が生成されているか確認してください。画像生成の手順はREADMEを参照し、生成後に再読み込みしてください。</p>
          <small>{this.state.error.message}</small>
        </div>
      );
    }
    return this.props.children;
  }
}

function Catalog() {
  const addDevice = useRackStore((state) => state.addDevice);
  return (
    <aside className="panel side-panel catalog-panel" aria-labelledby="catalog-heading">
      <div className="section-eyebrow"><span>01</span> DEVICE CATALOG</div>
      <h2 id="catalog-heading">機器を追加</h2>
      <p className="section-description">Catalystのサンプル機器を配置できます。</p>
      <div className="catalog-list">
        {Object.keys(DEVICE_CATALOG).length === 0 && <p className="small-note" role="status">ラックの対象機種が選択されていません。カタログのinclude.rackを設定し、確認後に生成してください。</p>}
        {Object.values(DEVICE_CATALOG).map((spec) => (
          <article className="catalog-card" key={spec.id}>
            <div className="catalog-card-top">
              <span className="device-icon"><Box size={18} aria-hidden="true" /></span>
              <span className="device-kind">CISCO / SWITCH</span>
            </div>
            <h3>{spec.model}</h3>
            <p>{spec.ports} ポート · {spec.uHeight}U</p>
            <div className="catalog-specs">
              <span>奥行 <strong>{spec.dimensionsMm.depth} mm</strong></span>
              <span>重量 <strong>{number(spec.weightKg, 2)} kg</strong></span>
            </div>
            <button
              className="add-button"
              type="button"
              aria-label={`${spec.model}をラックへ追加`}
              onClick={() => addDevice(spec.id)}
            >
              <Plus size={16} aria-hidden="true" /> ラックへ追加
            </button>
          </article>
        ))}
      </div>
      <div className="catalog-note">
        <strong>表示について</strong>
        <p>正面・背面はVisio画像、筐体とケーブルは簡易図です。画像と寸法・電力の条件は異なる場合があります。正確性は保証しません。最終判断は公式資料と実機で確認してください。</p>
      </div>
    </aside>
  );
}

function Viewport({ analysis }: { analysis: RackAnalysis }) {
  const {
    rack,
    devices,
    selectedId,
    cameraView,
    cameraRevision,
    showClearance,
    showDoors,
    showRuler,
    selectDevice,
    setCameraView,
    setShowClearance,
    setShowDoors,
    setShowRuler,
  } = useRackStore();

  return (
    <section className="panel viewport-panel" aria-labelledby="viewport-heading">
      <div className="viewport-header">
        <div>
          <div className="section-eyebrow"><span>02</span> RACK VIEW</div>
          <h2 id="viewport-heading">42U ラック</h2>
          <p className="section-description">選択した機器は右側で移動できます。</p>
        </div>
        <div className="viewport-badge"><span /> VISIO + 概略</div>
      </div>
      <div className="viewport-toolbar">
        <div className="view-buttons" aria-label="視点プリセット">
          <Rotate3D size={16} aria-hidden="true" />
          {views.map((view) => (
            <button
              type="button"
              key={view.id}
              className={cameraView === view.id ? 'active' : ''}
              aria-pressed={cameraView === view.id}
              onClick={() => setCameraView(view.id)}
            >
              {view.label}
            </button>
          ))}
        </div>
        <div className="visibility-controls">
          <label><input type="checkbox" checked={showClearance} onChange={(event) => setShowClearance(event.target.checked)} /> ケーブル余裕</label>
          <label><input type="checkbox" checked={showDoors} onChange={(event) => setShowDoors(event.target.checked)} /> 扉</label>
          <label><input type="checkbox" checked={showRuler} onChange={(event) => setShowRuler(event.target.checked)} /> U目盛</label>
        </div>
      </div>
      <div className="scene-wrapper">
        <SceneErrorBoundary>
          <RackScene
            rack={rack}
            devices={devices}
            analysis={analysis}
            selectedId={selectedId}
            cameraView={cameraView}
            cameraRevision={cameraRevision}
            showClearance={showClearance}
            showDoors={showDoors}
            showRuler={showRuler}
            onSelect={selectDevice}
          />
        </SceneErrorBoundary>
        <div className="scene-legend" aria-label="表示の凡例">
          <span><i className="legend-safe" /> ケーブル余裕</span>
          <span><i className="legend-warning" /> 干渉・重複</span>
        </div>
        <div className="scene-axis" aria-hidden="true"><span>+Y</span><span>+Z 前面</span></div>
      </div>
      <div className="viewport-footer">
        <span>ドラッグで回転 · 右ドラッグで移動 · ホイールで拡大縮小</span>
        <span>1 unit = 1 mm</span>
      </div>
    </section>
  );
}

function RackSettingsForm({ rack, onUpdate }: {
  rack: RackSpec;
  onUpdate: (settings: RackSettings) => void;
}) {
  const [front, setFront] = useState(String(rack.frontRailOffsetMm));
  const [rear, setRear] = useState(String(rack.usableDepthMm));
  const [load, setLoad] = useState(String(rack.maxLoadKg));
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ([front, rear, load].some((value) => value.trim() === '')) {
      setError('すべての項目に数値を入力してください。');
      return;
    }
    const settings = {
      frontRailOffsetMm: Number(front),
      usableDepthMm: Number(rear),
      maxLoadKg: Number(load),
    };
    const validationError = validateRackSettings(settings);
    if (validationError) {
      setError(validationError);
      return;
    }
    onUpdate(settings);
    setError(null);
  }

  return (
    <form className="rack-settings" onSubmit={submit} noValidate>
      <div className="subheading">
        <h3><Settings2 size={16} aria-hidden="true" /> ラック条件</h3>
        <span className="assumption-badge">仮定値</span>
      </div>
      <p className="small-note">前後の距離を変更して、扉との干渉を試せます。</p>
      <label htmlFor="front-distance">前面扉〜レール <span>mm</span></label>
      <input id="front-distance" type="number" step="any" value={front} onChange={(event) => setFront(event.target.value)} />
      <label htmlFor="rear-distance">レール〜背面扉 <span>mm</span></label>
      <input id="rear-distance" type="number" step="any" value={rear} onChange={(event) => setRear(event.target.value)} />
      <label htmlFor="load-limit">ラック耐荷重 <span>kg</span></label>
      <input id="load-limit" type="number" step="any" value={load} onChange={(event) => setLoad(event.target.value)} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="secondary-button" type="submit">設定を反映</button>
    </form>
  );
}

function MountedList({ devices, analysis, selectedId, onSelect }: {
  devices: MountedDevice[];
  analysis: RackAnalysis;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="mounted-section">
      <div className="subheading">
        <h3>ラック内の機器</h3>
        <span className="count-badge">{devices.length} 台</span>
      </div>
      {devices.length === 0 ? (
        <p className="small-note">機器はまだありません。</p>
      ) : (
        <div className="mounted-list">
          {devices.map((device) => {
            const spec = getDeviceSpec(device.deviceId);
            const check = checkFor(analysis, device.instanceId);
            const hasWarning = check.overlapWith.length > 0 || check.frontExcessMm > 0 || check.rearExcessMm > 0;
            return (
              <button
                type="button"
                key={device.instanceId}
                className={`mounted-item ${device.instanceId === selectedId ? 'selected' : ''}`}
                aria-label={`${spec.model} ${device.uPosition}Uを選択`}
                aria-pressed={device.instanceId === selectedId}
                onClick={() => onSelect(device.instanceId)}
              >
                <span className="unit-pill">{device.uPosition}U</span>
                <span className="mounted-model">{spec.model}<small>{spec.uHeight}U / {spec.dimensionsMm.depth} mm</small></span>
                {hasWarning && <AlertTriangle className="warning-icon" size={16} aria-label="警告あり" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DeviceInspector({ device, rack }: { device: MountedDevice; rack: RackSpec }) {
  const { moveDevice, removeDevice } = useRackStore();
  const spec = getDeviceSpec(device.deviceId);
  const maxPosition = rack.totalUnits - spec.uHeight + 1;
  return (
    <div className="device-inspector">
      <div className="subheading"><h3>選択中の機器</h3><span className="selected-badge">SELECTED</span></div>
      <div className="selected-title">{spec.model}</div>
      <label htmlFor="u-position">搭載U位置</label>
      <div className="position-controls">
        <select id="u-position" value={device.uPosition} onChange={(event) => moveDevice(device.instanceId, Number(event.target.value))}>
          {Array.from({ length: maxPosition }, (_, index) => index + 1).map((unit) => (
            <option key={unit} value={unit}>{unit}U</option>
          ))}
        </select>
        <button type="button" aria-label="U位置を1つ下げる" disabled={device.uPosition <= 1} onClick={() => moveDevice(device.instanceId, device.uPosition - 1)}><ArrowDown size={16} /></button>
        <button type="button" aria-label="U位置を1つ上げる" disabled={device.uPosition >= maxPosition} onClick={() => moveDevice(device.instanceId, device.uPosition + 1)}><ArrowUp size={16} /></button>
        <button className="delete-button" type="button" aria-label={`${spec.model}を削除`} onClick={() => removeDevice(device.instanceId)}><Trash2 size={16} /></button>
      </div>
      <dl className="detail-list">
        <div><dt>寸法 幅 × 高 × 奥行</dt><dd>{spec.dimensionsMm.width} × {spec.dimensionsMm.height} × {spec.dimensionsMm.depth} mm</dd></div>
        <div><dt>奥行の条件</dt><dd>{spec.depthCondition}</dd></div>
        <div><dt>ケーブル余裕（仮定）</dt><dd>前 {spec.clearanceMm.frontCable} / 後 {spec.clearanceMm.rearPowerCable} mm</dd></div>
        <div><dt>重量</dt><dd>{number(spec.weightKg, 2)} kg</dd></div>
        <div><dt>参考消費電力</dt><dd>{number(spec.referencePowerW)} W</dd></div>
      </dl>
      <p className="small-note">{spec.powerCondition}。U数は筐体高などからの参考値です。</p>
      <p className="small-note">{spec.appearanceNote}</p>
      <a className="source-link" href={spec.sourceUrl} target="_blank" rel="noreferrer">
        Cisco公式データシート <ExternalLink size={13} aria-hidden="true" />
      </a>
    </div>
  );
}

function Summary({ rack, devices, analysis }: {
  rack: RackSpec;
  devices: MountedDevice[];
  analysis: RackAnalysis;
}) {
  const warnings = devices.flatMap((device) => {
    const spec = getDeviceSpec(device.deviceId);
    const check = checkFor(analysis, device.instanceId);
    const prefix = `${spec.model}（${device.uPosition}U）`;
    const items: { id: string; text: string }[] = [];
    if (check.overlapWith.length > 0) {
      items.push({ id: `${device.instanceId}-overlap`, text: `${prefix}：他の機器とU位置が重複しています。` });
    }
    if (check.frontExcessMm > 0) {
      items.push({ id: `${device.instanceId}-front`, text: `${prefix}：前面ケーブルが扉位置を${formatExcess(check.frontExcessMm)}超過。` });
    }
    if (check.rearExcessMm > 0) {
      items.push({ id: `${device.instanceId}-rear`, text: `${prefix}：背面ケーブルが扉位置を${formatExcess(check.rearExcessMm)}超過。` });
    }
    return items;
  });
  if (analysis.exceedsLoad) warnings.push({ id: 'load', text: '機器の総重量がラック耐荷重を超えています。' });

  return (
    <div className="summary-section">
      <div className="subheading"><h3>ラックサマリー</h3><span className="count-badge">{rack.totalUnits}U</span></div>
      <div className="utilization-heading">
        <span>使用 <strong>{analysis.usedUnits}U</strong></span>
        <span>空き {analysis.freeUnits}U</span>
      </div>
      <div className="utilization-bar" aria-label={`${rack.totalUnits}U中${analysis.usedUnits}Uを使用`}>
        <span style={{ width: `${(analysis.usedUnits / rack.totalUnits) * 100}%` }} />
      </div>
      <dl className="summary-metrics">
        <div><dt>総重量 / 耐荷重</dt><dd>{number(analysis.weightKg, 2)} / {number(rack.maxLoadKg)} kg</dd></div>
        <div><dt>参考消費電力</dt><dd>{number(analysis.referencePowerW)} W</dd></div>
        <div><dt>電力の単純換算</dt><dd>{number(analysis.powerEquivalentBtuPerHour)} BTU/h</dd></div>
      </dl>
      <p className="small-note">電力は各機種の試験値の合計で、最大値ではありません。PoE給電や構成差は含まず、BTU/hは単純換算で実発熱量ではありません。</p>
      <div className={`warning-box ${warnings.length ? 'has-warning' : ''}`} aria-live="polite">
        {warnings.length ? (
          <>
            <strong><AlertTriangle size={16} aria-hidden="true" /> 干渉・負荷の警告</strong>
            <ul>{warnings.map((warning) => <li key={warning.id}>{warning.text}</li>)}</ul>
          </>
        ) : (
          <strong><CheckCircle2 size={16} aria-hidden="true" /> U重複・前後余裕・重量の警告はありません</strong>
        )}
      </div>
    </div>
  );
}

function Inspector({ analysis }: { analysis: RackAnalysis }) {
  const { rack, devices, selectedId, selectDevice, updateRack } = useRackStore();
  const selected = devices.find((device) => device.instanceId === selectedId);
  return (
    <aside className="panel side-panel inspector-panel" aria-labelledby="inspector-heading">
      <div className="section-eyebrow"><span>03</span> INSPECTOR</div>
      <h2 id="inspector-heading">配置と集計</h2>
      <p className="section-description">U位置とラック条件を調整します。</p>
      <MountedList devices={devices} analysis={analysis} selectedId={selectedId} onSelect={selectDevice} />
      {selected ? <DeviceInspector device={selected} rack={rack} /> : <p className="empty-selection">機器を選択すると詳細を表示します。</p>}
      <Summary rack={rack} devices={devices} analysis={analysis} />
      <RackSettingsForm rack={rack} onUpdate={updateRack} />
    </aside>
  );
}

export default function App() {
  const rack = useRackStore((state) => state.rack);
  const devices = useRackStore((state) => state.devices);
  const announcement = useRackStore((state) => state.announcement);
  const analysis = useMemo(() => analyzeRack(rack, devices), [rack, devices]);

  return (
    <div className="app-shell">
      <AppHeader app="rack" />
      <main className="workspace">
        <Catalog />
        <Viewport analysis={analysis} />
        <Inspector analysis={analysis} />
      </main>
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </div>
  );
}
