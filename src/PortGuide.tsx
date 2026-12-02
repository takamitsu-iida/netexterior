import { ExternalLink, Minus, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { interfaceName, lookupPort, parsePortGuide, portRowLabel } from './portGuideData.ts';
import type { PortGuideDefinition } from './portGuideData.ts';
import portCatalog from './generated/port-catalog.json';

const GUIDES = portCatalog.map(parsePortGuide).sort((first, second) => first.model.localeCompare(second.model));
if (new Set(GUIDES.map((guide) => guide.id)).size !== GUIDES.length) {
  throw new Error('Port-guide catalog contains duplicate models; run npm run catalog -- check');
}
const DEFAULT_MODEL = GUIDES.find((guide) => guide.id === 'c9300-48p')?.id ?? GUIDES[0]?.id;

export function PortGuide() {
  const [modelId, setModelId] = useState(DEFAULT_MODEL);
  if (!GUIDES.length) {
    return <main className="port-workspace"><p className="panel port-guide" role="status">ポート案内の対象機種が選択されていません。カタログのinclude.portsを設定し、確認後に生成してください。</p></main>;
  }
  const guide = GUIDES.find((item) => item.id === modelId);
  if (!guide) throw new Error(`Unknown port-guide model: ${modelId}`);
  return (
    <main className="port-workspace">
      <div className="panel port-model-picker">
        <label htmlFor="port-model">ポート案内の機種</label>
        <select id="port-model" value={guide.id} onChange={(event) => setModelId(event.target.value)}>
          {GUIDES.map((item) => <option key={item.id} value={item.id}>{item.model} / 固定{item.portCount}ポート</option>)}
        </select>
        <p>図面読取データ・実機未照合</p>
      </div>
      <ModelPortGuide key={guide.id} guide={guide} />
    </main>
  );
}

function ModelPortGuide({ guide }: { guide: PortGuideDefinition }) {
  const firstPort = guide.ports[0];
  if (!firstPort) throw new Error(`${guide.id}: no ports defined`);
  const [memberCount, setMemberCount] = useState(1);
  const [memberNumber, setMemberNumber] = useState(1);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [searchRevision, setSearchRevision] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialScrollDone = useRef(false);
  const examplePort = guide.ports.find((port) => port.number === 24)?.number ?? firstPort.number;

  const selectedPort = selectedNumber === null
    ? null
    : guide.ports.find((port) => port.number === selectedNumber);
  if (selectedNumber !== null && !selectedPort) {
    throw new Error(`Unknown ${guide.model} port: ${selectedNumber}`);
  }

  useEffect(() => {
    if (!imageLoaded || (selectedNumber === null && initialScrollDone.current)) return;
    const scroll = scrollRef.current;
    const button = scroll?.querySelector<HTMLButtonElement>(`[data-member="${memberNumber}"][data-port="${selectedNumber ?? firstPort.number}"]`);
    if (!scroll || !button) return;
    const bounds = scroll.getBoundingClientRect();
    const target = button.getBoundingClientRect();
    const left = target.left - bounds.left + scroll.scrollLeft;
    const right = left + target.width;
    const top = target.top - bounds.top + scroll.scrollTop;
    const bottom = top + target.height;
    if (!initialScrollDone.current) {
      // Skip a large blank area before the first fixed port on some panels.
      if (left > scroll.clientWidth / 2) scroll.scrollLeft = left - 32;
      initialScrollDone.current = true;
    }
    if (left < scroll.scrollLeft + 8 || right > scroll.scrollLeft + scroll.clientWidth - 8) {
      scroll.scrollTo({ left: left - (scroll.clientWidth - button.offsetWidth) / 2 });
    }
    if (top < scroll.scrollTop + 8 || bottom > scroll.scrollTop + scroll.clientHeight - 8) {
      scroll.scrollTo({ top: top - (scroll.clientHeight - button.offsetHeight) / 2 });
    }
  }, [imageLoaded, memberCount, memberNumber, selectedNumber, searchRevision, zoom, firstPort.number]);

  function selectPort(member: number, number: number) {
    setMemberNumber(member);
    setSelectedNumber(number);
    setQuery('');
    setSearchError(null);
    setSearchNotice(null);
  }

  function changeCount(number: number) {
    setMemberCount(number);
    if (memberNumber > number) {
      setMemberNumber(1);
      setSelectedNumber(null);
    }
    setQuery('');
    setSearchError(null);
    setSearchNotice(null);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = lookupPort(guide, query, memberNumber, memberCount);
    if ('error' in result) {
      setSelectedNumber(null);
      setSearchError(result.error);
      setSearchNotice(null);
      return;
    }
    setSearchNotice(
      result.memberNumber === memberNumber
        ? null
        : `メンバー${result.memberNumber}のポート${result.portNumber}を選択しました。`,
    );
    setMemberNumber(result.memberNumber);
    setSelectedNumber(result.portNumber);
    setSearchError(null);
    setSearchRevision((revision) => revision + 1);
  }

  return (
      <section className="panel port-guide" aria-labelledby="port-guide-heading">
        <div className="port-guide-heading">
          <div>
            <div className="section-eyebrow"><span>PORT GUIDE</span> / PROTOTYPE</div>
            <h2 id="port-guide-heading">{guide.model} ポート案内</h2>
            <p className="section-description">前面のポートを選択するか、インタフェース名から場所を検索できます。</p>
          </div>
          <div className="viewport-badge"><span /> 固定ポート {guide.portCount}</div>
        </div>

        <div className="port-controls">
          <div className="member-control">
            <label htmlFor="stack-count">スタックの表示台数</label>
            <select
              id="stack-count"
              value={memberCount}
              onChange={(event) => changeCount(Number(event.target.value))}
              aria-describedby="member-note"
            >
              {Array.from({ length: Math.min(6, guide.naming.memberMax) }, (_, index) => index + 1).map((number) => (
                <option key={number} value={number}>{number}台</option>
              ))}
            </select>
            <p id="member-note">同じ機種を上からメンバー1〜{memberCount}として表示します。</p>
          </div>
          <form className="port-search" onSubmit={search} noValidate>
            <label htmlFor="port-search">インタフェース名 / ポート番号を検索</label>
            <div className="port-search-row">
              <input
                id="port-search"
                type="search"
                value={query}
                placeholder={`例: ${guide.naming.alias}${memberNumber}/${guide.naming.slot}/${examplePort} または ${examplePort}`}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(searchError)}
                aria-describedby={searchError ? 'port-search-error' : 'port-search-note'}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchError(null);
                  setSearchNotice(null);
                }}
              />
              <button type="submit" disabled={!imageLoaded}>
                <Search size={16} aria-hidden="true" /> 検索
              </button>
            </div>
            {searchError ? (
              <p className="port-search-error" id="port-search-error" role="alert">{searchError}</p>
            ) : (
              <p id="port-search-note" aria-live="polite">
                {searchNotice ?? `正式名・${guide.naming.alias}形式に対応。番号だけの検索はメンバー${memberNumber}が対象です。`}
              </p>
            )}
          </form>
        </div>

        <div className="port-stage">
          <div className="port-stage-header">
            <div>
              <strong>FRONT PANEL</strong>
              <span>全台をまとめて拡大・上下左右にスクロールできます</span>
            </div>
            <div className="port-zoom" aria-label="正面図の拡大率">
              <button type="button" aria-label="正面図を縮小" disabled={!imageLoaded || zoom <= 100} onClick={() => setZoom((value) => Math.max(100, value - 25))}>
                <Minus size={16} aria-hidden="true" />
              </button>
              <output aria-live="polite">{zoom}%</output>
              <button type="button" aria-label="正面図を拡大" disabled={!imageLoaded || zoom >= 200} onClick={() => setZoom((value) => Math.min(200, value + 25))}>
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          {imageError ? (
            <div className="port-image-error" role="alert">
              <strong>{imageError}</strong>
              <p>READMEの手順で画像を生成し、ページを再読み込みしてください。</p>
            </div>
          ) : (
            <div
              className="port-scroll"
              ref={scrollRef}
              role="group"
              aria-label={`${guide.model} ${memberCount}台の固定ポート正面図`}
              aria-busy={!imageLoaded}
              tabIndex={0}
            >
              <div className="port-stack" style={{ width: `max(${1600 * zoom / 100}px, ${zoom}%)` }}>
                {Array.from({ length: memberCount }, (_, index) => index + 1).map((member) => (
                  <section className="port-member" key={member} aria-label={`メンバー${member}`}>
                    <h3 className="port-member-label">メンバー {member} / {guide.model}</h3>
                    <div className="port-image">
                      <img
                        src={`${import.meta.env.BASE_URL}visio-textures/${guide.image.file}`}
                        width={guide.image.width}
                        height={guide.image.height}
                        alt={`メンバー${member}: ${guide.model}のVisio正面画像`}
                        onLoad={(event) => {
                          const image = event.currentTarget;
                          if (image.naturalWidth !== guide.image.width || image.naturalHeight !== guide.image.height) {
                            setImageLoaded(false);
                            setImageError('画像の寸法がポート定義と異なります。CLIのcheckで画像と定義を確認してください。');
                            return;
                          }
                          setImageLoaded(true);
                        }}
                        onError={() => {
                          setImageLoaded(false);
                          setImageError('Visio正面画像を読み込めませんでした。');
                        }}
                      />
                      {imageLoaded && guide.ports.map((port) => {
                        const name = interfaceName(guide, member, port.number);
                        const row = portRowLabel(port.row, guide.layout.rows.length);
                        const selected = member === memberNumber && port.number === selectedNumber;
                        return (
                          <button
                            type="button"
                            key={port.number}
                            data-member={member}
                            data-port={port.number}
                            className={`port-button ${selected ? 'selected' : ''}`}
                            style={{
                              left: `${port.x / guide.image.width * 100}%`,
                              top: `${port.y / guide.image.height * 100}%`,
                              width: `${port.width / guide.image.width * 100}%`,
                              height: `${port.height / guide.image.height * 100}%`,
                            }}
                            aria-label={`${name}、左から${port.column}列目・${row}`}
                            aria-pressed={selected}
                            title={name}
                            onClick={() => selectPort(member, port.number)}
                          >
                            {port.number}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="port-selection" aria-live="polite" aria-atomic="true">
          {imageError ? (
            <p>画像を読み込めないため、ポートの選択・検索は利用できません。</p>
          ) : selectedPort ? (
            <>
              <div>
                <span>選択中のインタフェース</span>
                <strong>{interfaceName(guide, memberNumber, selectedPort.number)}</strong>
              </div>
              <p>メンバー {memberNumber} / 正面から見て左から {selectedPort.column} 列目・{portRowLabel(selectedPort.row, guide.layout.rows.length)} / 固定ポート {selectedPort.number}</p>
            </>
          ) : (
            <p>ポートを選択するか、インタフェース名を検索してください。</p>
          )}
        </div>

        <div className="port-disclaimer">
          <strong>試作データについて</strong>
          <p>{guide.evidence.note}</p>
          <p>誤配線を防ぐため、最終的な対応は公式資料と実機で確認してください。</p>
          <p>アップリンクや背面ポートは対象外です。この画面はラック内の機器とは連動しません。上からメンバー1〜{memberCount}という並びは表示上の仮定で、実機の番号・配置を保証しません。</p>
          {guide.evidence.sources.map((source) => (
            <a key={source.url} className="source-link" href={source.url} target="_blank" rel="noreferrer">
              {source.label} <ExternalLink size={13} aria-hidden="true" />
            </a>
          ))}
        </div>
      </section>
  );
}
