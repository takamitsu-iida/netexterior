export interface PortRecipe {
  version: 2;
  id: string;
  model: string;
  stencil: { file: string; master: string; sha256?: string };
  image: { file: string; width: number; height: number; sha256: string };
  portCount: number;
  naming: { type: string; alias: string; slot: number; memberMax: number };
  layout: {
    columnX: number[];
    rows: { y: number; portNumbers: number[] }[];
    width: number;
    height: number;
  };
  evidence: {
    status: 'diagram-only';
    note: string;
    sources: { label: string; url: string }[];
  };
}

export interface FrontPort {
  number: number;
  column: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PortGuideDefinition extends PortRecipe {
  ports: FrontPort[];
}

export function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${field}: expected an object`);
  }
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field}: expected nonempty text`);
  return value;
}

export function integer(value: unknown, field: string, min: number, max = 8192): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field}: expected an integer from ${min} to ${max}`);
  }
  return value;
}

function identifier(value: unknown, field: string): string {
  const result = text(value, field);
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(result)) throw new Error(`${field}: invalid interface identifier`);
  return result;
}

export function parsePortRecipe(value: unknown): PortRecipe {
  const input = record(value, 'definition');
  if (input.version !== 2) throw new Error('Unsupported port definition version; use version 2');
  const id = text(input.id, 'id');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid model id');
  const stencil = record(input.stencil, 'stencil');
  const stencilFile = text(stencil.file, 'stencil.file');
  if (!/^[^/\\]+\.vssx$/i.test(stencilFile)) throw new Error('stencil.file must be a VSSX basename');
  if (stencil.sha256 !== undefined && (typeof stencil.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(stencil.sha256))) {
    throw new Error('stencil.sha256 must identify the reviewed VSSX');
  }
  const image = record(input.image, 'image');
  if (image.file !== `${id}-front.png`) throw new Error('image.file must match the model id');
  const sha256 = text(image.sha256, 'image.sha256');
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('image.sha256 must identify the reviewed image');
  const naming = record(input.naming, 'naming');
  const layout = record(input.layout, 'layout');
  if (!Array.isArray(layout.columnX) || layout.columnX.length === 0) throw new Error('layout.columnX must contain columns');
  if (!Array.isArray(layout.rows) || layout.rows.length === 0) throw new Error('layout.rows must contain rows');
  const evidence = record(input.evidence, 'evidence');
  if (evidence.status !== 'diagram-only') throw new Error('Only diagram-only review status is supported');
  if (!Array.isArray(evidence.sources) || evidence.sources.length === 0) throw new Error('Evidence sources are required');

  const recipe: PortRecipe = {
    version: 2,
    id,
    model: text(input.model, 'model'),
    stencil: {
      file: stencilFile, master: text(stencil.master, 'stencil.master'),
      ...(stencil.sha256 === undefined ? {} : { sha256: stencil.sha256 }),
    },
    image: {
      file: image.file,
      width: integer(image.width, 'image.width', 1),
      height: integer(image.height, 'image.height', 1),
      sha256,
    },
    portCount: integer(input.portCount, 'portCount', 1, 256),
    naming: {
      type: identifier(naming.type, 'naming.type'),
      alias: identifier(naming.alias, 'naming.alias'),
      slot: integer(naming.slot, 'naming.slot', 0, 16),
      memberMax: integer(naming.memberMax, 'naming.memberMax', 1, 16),
    },
    layout: {
      columnX: layout.columnX.map((x: unknown) => integer(x, 'layout.columnX', 0)),
      rows: layout.rows.map((value: unknown) => {
        const row = record(value, 'layout.rows');
        if (!Array.isArray(row.portNumbers)) throw new Error('layout.rows.portNumbers must be an array');
        return {
          y: integer(row.y, 'layout.rows.y', 0),
          portNumbers: row.portNumbers.map((number: unknown) => integer(number, 'layout.rows.portNumbers', 1)),
        };
      }),
      width: integer(layout.width, 'layout.width', 1),
      height: integer(layout.height, 'layout.height', 1),
    },
    evidence: {
      status: evidence.status,
      note: text(evidence.note, 'evidence.note'),
      sources: evidence.sources.map((source: unknown) => {
        const entry = record(source, 'evidence.sources');
        const url = text(entry.url, 'source.url');
        if (new URL(url).protocol !== 'https:') throw new Error('Source URLs must use HTTPS');
        return { label: text(entry.label, 'source.label'), url };
      }),
    },
  };
  const grid = recipe.layout;
  const numbers = new Set<number>();
  let previousBottom = 0;
  for (const row of grid.rows) {
    if (row.portNumbers.length !== grid.columnX.length) throw new Error(`${id}: row port count does not match the columns`);
    if (row.y < previousBottom) throw new Error(`${id}: port rows overlap or are out of order`);
    if (row.y + grid.height > recipe.image.height) throw new Error(`${id}: ports extend outside the image`);
    previousBottom = row.y + grid.height;
    for (const number of row.portNumbers) {
      if (numbers.has(number)) throw new Error(`${id}: duplicate port number ${number}`);
      numbers.add(number);
    }
  }
  if (numbers.size !== recipe.portCount) throw new Error(`${id}: port count does not match the layout`);
  let previousRight = 0;
  for (const x of grid.columnX) {
    if (x < previousRight) throw new Error(`${id}: port columns overlap or are out of order`);
    if (x + grid.width > recipe.image.width) throw new Error(`${id}: ports extend outside the image`);
    previousRight = x + grid.width;
  }
  return recipe;
}

export function compilePortGuide(recipe: PortRecipe): PortGuideDefinition {
  const { width, height, rows, columnX } = recipe.layout;
  return {
    ...recipe,
    ports: columnX.flatMap((x, index): FrontPort[] => rows.map((row, rowIndex) => {
      const number = row.portNumbers[index];
      if (number === undefined) throw new Error(`${recipe.id}: row port count does not match the columns`);
      return { number, column: index + 1, row: rowIndex + 1, x, y: row.y, width, height };
    })),
  };
}

export function parsePortGuide(value: unknown): PortGuideDefinition {
  const expected = compilePortGuide(parsePortRecipe(value));
  if (JSON.stringify(record(value, 'guide').ports) !== JSON.stringify(expected.ports)) {
    throw new Error(`${expected.id}: generated ports differ from the layout; regenerate the definition`);
  }
  return expected;
}

export function interfaceName(guide: PortRecipe, memberNumber: number, portNumber: number): string {
  return `${guide.naming.type}${memberNumber}/${guide.naming.slot}/${portNumber}`;
}

type PortLookup = { memberNumber: number; portNumber: number } | { error: string };

export function portRowLabel(row: number, rowCount: number): string {
  if (rowCount === 2) return row === 1 ? '上段' : '下段';
  return `上から${row}段目`;
}

export function lookupPort(guide: PortRecipe, query: string, currentMember: number, displayedMembers = guide.naming.memberMax): PortLookup {
  const { type, alias, slot: expectedSlot, memberMax } = guide.naming;
  if (!Number.isInteger(displayedMembers) || displayedMembers < 1 || displayedMembers > memberMax) {
    throw new RangeError(`Invalid displayed member count: ${displayedMembers}`);
  }
  if (!Number.isInteger(currentMember) || currentMember < 1 || currentMember > displayedMembers) {
    throw new RangeError(`Invalid stack member: ${currentMember}`);
  }
  const value = query.trim();
  if (!value) return { error: 'インタフェース名またはポート番号を入力してください。' };
  const fullName = new RegExp(`^(?:(?:${type}|${alias})\\s*)?(\\d+)\\/(\\d+)\\/(\\d+)$`, 'i').exec(value);
  if (!fullName && !/^\d+$/.test(value)) {
    const example = guide.layout.rows[0]?.portNumbers[0];
    if (example === undefined) throw new Error(`${guide.id}: no ports defined`);
    return { error: `${alias}1/${expectedSlot}/${example}または${example}のように入力してください。` };
  }
  const memberNumber = fullName ? Number(fullName[1]) : currentMember;
  const slot = fullName ? Number(fullName[2]) : expectedSlot;
  const portNumber = Number(fullName ? fullName[3] : value);
  if (!Number.isInteger(memberNumber) || memberNumber < 1 || memberNumber > memberMax) {
    return { error: `スタックメンバー番号は1〜${memberMax}で入力してください。` };
  }
  if (memberNumber > displayedMembers) {
    return { error: `メンバー${memberNumber}は表示されていません。表示台数を増やしてください（現在${displayedMembers}台）。` };
  }
  if (slot !== expectedSlot) {
    return { error: `スロット${expectedSlot}の固定ポートのみ対応しています。アップリンクは対象外です。` };
  }
  const numbers = guide.layout.rows.flatMap((row) => row.portNumbers);
  if (!Number.isInteger(portNumber) || !numbers.includes(portNumber)) {
    const contiguous = numbers.every((number) => number >= 1 && number <= guide.portCount);
    return { error: contiguous
      ? `固定ポートの番号は1〜${guide.portCount}で入力してください。`
      : '指定した固定ポート番号はこの機種にありません。' };
  }
  return { memberNumber, portNumber };
}
