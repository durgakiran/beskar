import type { AnyRecord, GlideAsset } from './types.js';
import { aid } from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const MAX_SVG_BYTES = 1024 * 1024;
const MAX_SVG_ELEMENTS = 2_000;
const MAX_SVG_DEPTH = 32;
const MAX_PATH_BYTES = 256 * 1024;
const MAX_PATH_COMMANDS = 20_000;
const MAX_COORDINATE = 1_000_000;
const MAX_PASTE_BYTES = 1024 * 1024;
const MAX_RASTER_BYTES = 20 * 1024 * 1024;
const MAX_RASTER_DIMENSION = 16_384;
const MAX_RASTER_PIXELS = 64_000_000;

const SAFE_PAINT = /^(?:none|currentColor|#[0-9a-fA-F]{3,8}|rgba?\(\s*\d+(?:\.\d+)?%?(?:\s*,\s*\d+(?:\.\d+)?%?){2}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-zA-Z]+)$/;
const PATH_TOKEN = /[AaCcHhLlMmQqSsTtVvZz]|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/g;
const PATH_SEPARATORS = /^[\s,]*$/;
const SVG_PAINT_PROPERTIES = {
  fill: 'fill', stroke: 'stroke', 'stroke-width': 'strokeWidth',
  opacity: 'opacity', 'fill-opacity': 'fillOpacity', 'stroke-opacity': 'strokeOpacity',
  'fill-rule': 'fillRule', 'stroke-linecap': 'strokeLinecap', 'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
} as const;
const SVG_STYLE_PROPERTIES = new Set([
  ...Object.keys(SVG_PAINT_PROPERTIES), 'transform', 'display', 'visibility',
]);
const SVG_METADATA = ['role', 'aria-label', 'aria-hidden', 'focusable', 'class', 'id', 'tabindex'];
const SVG_COMMON_ATTRIBUTES = [...SVG_STYLE_PROPERTIES, ...SVG_METADATA, 'style', 'pointer-events', 'clip-path'];
const SVG_ROOT_ATTRIBUTES = new Set([...SVG_COMMON_ATTRIBUTES, 'viewBox', 'width', 'height', 'preserveAspectRatio', 'version', 'overflow']);
const SVG_GROUP_ATTRIBUTES = new Set(SVG_COMMON_ATTRIBUTES);
const SVG_SHAPE_ATTRIBUTES = new Map<string, ReadonlySet<string>>(
  Object.entries({
    path: ['d'],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: ['cx', 'cy', 'r'],
    ellipse: ['cx', 'cy', 'rx', 'ry'],
    line: ['x1', 'y1', 'x2', 'y2', 'marker-end'],
    polyline: ['points'],
    polygon: ['points'],
  }).map(([tag, names]) => [tag, new Set([...SVG_COMMON_ATTRIBUTES, ...names])]),
);

type SvgMatrix = readonly [number, number, number, number, number, number];
const IDENTITY_MATRIX: SvgMatrix = [1, 0, 0, 1, 0, 0];

export interface SanitizedSvgPath {
  readonly d: string;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly opacity?: number;
  readonly fillOpacity?: number;
  readonly strokeOpacity?: number;
  readonly fillRule?: 'nonzero' | 'evenodd';
  readonly strokeLinecap?: 'butt' | 'round' | 'square';
  readonly strokeLinejoin?: 'miter' | 'round' | 'bevel';
  readonly strokeDasharray?: readonly number[];
  readonly transform?: SvgMatrix;
}

type MutableSanitizedSvgPath = {
  -readonly [Key in keyof SanitizedSvgPath]: SanitizedSvgPath[Key];
};

export interface SanitizedSvg {
  readonly viewBox: readonly [number, number, number, number];
  readonly width: number;
  readonly height: number;
  readonly clipToViewBox?: true | readonly [number, number];
  readonly paths: readonly SanitizedSvgPath[];
}

export interface SanitizedSvgAssetProps extends Record<string, unknown> {
  readonly hash: string;
  readonly mimeType: 'image/svg+xml';
  readonly sanitizerVersion: 1;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly viewBox: readonly [number, number, number, number];
  readonly clipToViewBox?: true | readonly [number, number];
  readonly paths: readonly SanitizedSvgPath[];
}

export interface AssetProvenance {
  readonly ownerId?: string;
  readonly source?: string;
  readonly license?: string;
  readonly createdAt?: string;
}

export interface PreparedSanitizedSvgAsset {
  readonly asset: GlideAsset;
  readonly canonical: string;
}

export interface RasterMetadata {
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly width: number;
  readonly height: number;
}

export interface PreparedRasterAsset {
  readonly asset: GlideAsset;
  readonly bytes: Uint8Array;
}

export class ContentIngressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentIngressError';
  }
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function assertFiniteRange(value: number, label: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
    throw new ContentIngressError(`${label} is outside the supported coordinate range`);
  }
  return value;
}

function parseBoundedNumber(value: string, label: string): number {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) {
    throw new ContentIngressError(`${label} must be a plain number`);
  }
  return assertFiniteRange(Number(value), label);
}

function parseUnitInterval(value: string, label: string): number {
  const parsed = parseBoundedNumber(value, label);
  if (parsed < 0 || parsed > 1) throw new ContentIngressError(`${label} must be between 0 and 1`);
  return parsed;
}

function canonicalNumber(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

function sanitizePathData(source: string): string {
  if (utf8Bytes(source) > MAX_PATH_BYTES) throw new ContentIngressError('SVG path exceeds the byte limit');
  const tokens: string[] = [];
  let cursor = 0;
  let commands = 0;
  for (const match of source.matchAll(PATH_TOKEN)) {
    if (tokens.length >= MAX_PATH_COMMANDS) {
      throw new ContentIngressError('SVG path exceeds the command/parameter limit');
    }
    if (!PATH_SEPARATORS.test(source.slice(cursor, match.index))) {
      throw new ContentIngressError('SVG path contains unsupported syntax');
    }
    const token = match[0];
    if (/^[A-Za-z]$/.test(token)) {
      commands += 1;
      if (commands > MAX_PATH_COMMANDS) throw new ContentIngressError('SVG path exceeds the command limit');
      tokens.push(token);
    } else {
      tokens.push(canonicalNumber(assertFiniteRange(Number(token), 'SVG path coordinate')));
    }
    cursor = (match.index ?? 0) + token.length;
  }
  if (!PATH_SEPARATORS.test(source.slice(cursor)) || tokens.length === 0 || !/^[Mm]$/.test(tokens[0]!)) {
    throw new ContentIngressError('SVG path is malformed');
  }
  return tokens.join(' ');
}

function isSafePaint(value: unknown): value is string {
  return typeof value === 'string' && SAFE_PAINT.test(value) && !/url\s*\(/i.test(value);
}

function parseLength(value: string, label: string): number {
  return parseBoundedNumber(value.trim().replace(/px$/i, ''), label);
}

function parseNumberList(value: string, label: string): number[] {
  const input = value.trim();
  const separators = /(?:\s*,\s*|\s+)/;
  return input.split(separators).map(part => parseBoundedNumber(part, label));
}

function multiplyMatrices(left: SvgMatrix, right: SvgMatrix): SvgMatrix {
  const [a, b, c, d, e, f] = left;
  const [g, h, i, j, k, l] = right;
  const result: SvgMatrix = [
    a * g + c * h, b * g + d * h,
    a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f,
  ];
  for (const value of result) assertFiniteRange(value, 'SVG transform');
  return result;
}

function parseTransform(value: string, inline: boolean): SvgMatrix {
  if (inline && value === 'none') return IDENTITY_MATRIX;
  const operations = /([A-Za-z]+)\(\s*([^()]*)\)/g;
  let matrix = IDENTITY_MATRIX;
  let end = 0;
  let count = 0;
  for (const match of value.matchAll(operations)) {
    if (++count > 64) throw new ContentIngressError('SVG transform exceeds the operation limit');
    const gap = value.slice(end, match.index);
    if (!(end ? /^\s*,?\s*$/ : /^\s*$/).test(gap) || (inline && gap.includes(','))) {
      throw new ContentIngressError('Unsupported SVG transform syntax');
    }
    end = match.index + match[0].length;
    const operation = match[1]!;
    const args = match[2]!.trim().split(/(?:\s*,\s*|\s+)/).map((arg, index) => {
      if (inline && operation === 'translate') return parseLength(arg, 'SVG transform');
      if (inline && index === 0 && ['rotate', 'skewX', 'skewY'].includes(operation)) {
        return parseBoundedNumber(arg.replace(/deg$/i, ''), 'SVG transform');
      }
      return parseBoundedNumber(arg, 'SVG transform');
    });
    const [x = 0, y = 0, z = 0] = args;
    const radians = (x % 360) * Math.PI / 180;
    let next: SvgMatrix;
    if (operation === 'matrix' && args.length === 6) {
      next = [x, y, z, args[3]!, args[4]!, args[5]!];
    } else if (operation === 'translate' && (args.length === 1 || args.length === 2)) {
      next = [1, 0, 0, 1, x, y];
    } else if (operation === 'scale' && (args.length === 1 || args.length === 2)) {
      next = [x, 0, 0, args[1] ?? x, 0, 0];
    } else if (operation === 'rotate' && (args.length === 1 || (!inline && args.length === 3))) {
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      next = [cos, sin, -sin, cos, y * (1 - cos) + z * sin, z * (1 - cos) - y * sin];
    } else if (operation === 'skewX' && args.length === 1) {
      next = [1, 0, Math.tan(radians), 1, 0, 0];
    } else if (operation === 'skewY' && args.length === 1) {
      next = [1, Math.tan(radians), 0, 1, 0, 0];
    } else {
      throw new ContentIngressError('Unsupported SVG transform function or arguments');
    }
    matrix = multiplyMatrices(matrix, next);
  }
  if (!count || value.slice(end).trim()) throw new ContentIngressError('Unsupported SVG transform syntax');
  return matrix;
}

function readSvgStyle(element: Element): Map<string, string> {
  const style = new Map<string, string>();
  const source = element.getAttribute('style');
  if (source === null) return style;
  for (const declaration of source.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    if (!declaration.trim()) continue;
    const separator = declaration.indexOf(':');
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim();
    if (separator < 0 || !value) throw new ContentIngressError('Unsupported SVG inline style syntax');
    style.set(property, value);
  }
  return style;
}

function validateSvgStyle(style: ReadonlyMap<string, string>, root: boolean): void {
  for (const [property, value] of style) {
    if (SVG_STYLE_PROPERTIES.has(property) || property === 'clip-path') continue;
    if (root && property === 'overflow' && value === 'hidden') continue;
    // The static board asset does not use exporter layout or transitions.
    if (property === 'position' && value === 'absolute') continue;
    if (property === 'transition' && value.split(',').every(part =>
      /^(?:fill|stroke|fill-opacity|stroke-opacity|stroke-width|width|height|rx|ry) \d{1,5}ms$/.test(part.trim()))) continue;
    throw new ContentIngressError(`Unsupported SVG style property "${property}"`);
  }
}

function findSvgDefinition(elements: ReadonlyMap<string, Element | null>, value: string, tag: string): Element {
  const reference = /^url\(\s*(["']?)#([\w.:%-]+)\1\s*\)$/.exec(value);
  const definition = reference ? elements.get(reference[2]!) : undefined;
  if (definition?.namespaceURI !== SVG_NS || definition.localName !== tag
    || definition.parentElement?.namespaceURI !== SVG_NS || definition.parentElement.localName !== 'defs') {
    throw new ContentIngressError(`Unsupported SVG ${tag} reference`);
  }
  return definition;
}

function readViewportClip(clip: Element, viewBox: SanitizedSvg['viewBox']): readonly [number, number] {
  const rect = clip.firstElementChild;
  if (clip.children.length !== 1 || rect?.namespaceURI !== SVG_NS || rect.localName !== 'rect' || rect.children.length) {
    throw new ContentIngressError('Unsupported SVG viewport clip');
  }
  const clipAttributes = new Set(['id', 'clipPathUnits']);
  const rectAttributes = new Set(['x', 'y', 'width', 'height', 'rx', 'ry']);
  for (const attribute of Array.from(clip.attributes)) rejectUnsafeAttribute(attribute, clipAttributes);
  for (const attribute of Array.from(rect.attributes)) rejectUnsafeAttribute(attribute, rectAttributes);
  const read = (name: string) => parseLength(rect.getAttribute(name) ?? '0', name);
  if ((clip.hasAttribute('clipPathUnits') && clip.getAttribute('clipPathUnits') !== 'userSpaceOnUse')
    || ['x', 'y', 'width', 'height'].some((name, index) => read(name) !== viewBox[index])) {
    throw new ContentIngressError('Unsupported SVG viewport clip bounds');
  }
  const rx = read(rect.hasAttribute('rx') ? 'rx' : 'ry');
  const ry = read(rect.hasAttribute('ry') ? 'ry' : 'rx');
  if (rx < 0 || ry < 0) throw new ContentIngressError('Invalid SVG viewport clip radii');
  return [Math.min(rx, viewBox[2] / 2), Math.min(ry, viewBox[3] / 2)];
}

function flattenLineMarker(marker: Element, line: Element, path: SanitizedSvgPath, matrix: SvgMatrix): SanitizedSvgPath | undefined {
  const shape = marker.firstElementChild;
  if (marker.children.length !== 1 || shape?.namespaceURI !== SVG_NS || shape.localName !== 'path' || shape.children.length) {
    throw new ContentIngressError('Unsupported SVG line marker shape');
  }
  const allowed = new Set(['id', 'orient', 'markerUnits', 'markerWidth', 'markerHeight', 'viewBox',
    'refX', 'refY', 'fill', 'stroke', 'stroke-width', 'display', 'style']);
  for (const attribute of Array.from(marker.attributes)) rejectUnsafeAttribute(attribute, allowed);
  for (const attribute of Array.from(shape.attributes)) rejectUnsafeAttribute(attribute, new Set(['d']));
  for (const [property, value] of readSvgStyle(marker)) {
    if (property !== 'position' || value !== 'absolute') throw new ContentIngressError('Unsupported SVG line marker style');
  }
  const [minX, minY, width, height] = parseViewBox(marker);
  const markerWidth = parseLength(marker.getAttribute('markerWidth') ?? '3', 'markerWidth');
  const markerHeight = parseLength(marker.getAttribute('markerHeight') ?? '3', 'markerHeight');
  const markerStroke = marker.getAttribute('stroke') ?? 'none';
  const units = marker.getAttribute('markerUnits') ?? 'strokeWidth';
  const display = marker.getAttribute('display') ?? 'inline';
  if (marker.getAttribute('orient') !== 'auto' || !['strokeWidth', 'userSpaceOnUse'].includes(units)
    || !['inherit', 'inline', 'none'].includes(display) || markerWidth < 0 || markerHeight < 0
    || (markerStroke !== 'none' && parseLength(marker.getAttribute('stroke-width') ?? '1', 'marker stroke-width') !== 0)
    || (path.opacity !== undefined && path.opacity !== 1)) {
    throw new ContentIngressError('Unsupported SVG line marker layout');
  }
  if (!markerWidth || !markerHeight || display === 'none') return undefined;

  const paint = marker.getAttribute('fill') ?? 'black';
  const fill = paint === 'context-stroke' ? path.stroke ?? 'none' : paint;
  if (!isSafePaint(fill)) throw new ContentIngressError('Unsupported SVG line marker paint');
  if (fill === 'none') return undefined;
  const read = (name: string) => parseLength(line.getAttribute(name) ?? '0', name);
  const x = read('x2');
  const y = read('y2');
  const direction = Math.atan2(y - read('y1'), x - read('x1'));
  const cos = Math.cos(direction);
  const sin = Math.sin(direction);
  const scale = Math.min(markerWidth / width, markerHeight / height) * (units === 'strokeWidth' ? path.strokeWidth ?? 1 : 1);
  const refX = parseLength(marker.getAttribute('refX') ?? '0', 'refX');
  const refY = parseLength(marker.getAttribute('refY') ?? '0', 'refY');
  const d = sanitizePathData(shape.getAttribute('d') ?? '');
  // Marker viewBox clipping is equivalent for a path whose coordinates stay
  // within the viewBox. The supported straight-line commands keep that check simple.
  const tokens = d.split(' ');
  let coordinate = 0;
  for (const token of tokens) {
    if (['M', 'L', 'Z', 'z'].includes(token)) continue;
    const min = coordinate++ % 2 === 0 ? minX : minY;
    const size = coordinate % 2 === 1 ? width : height;
    const value = Number(token);
    if (!Number.isFinite(value) || value < min || value > min + size) throw new ContentIngressError('Unsupported SVG line marker path');
  }
  return Object.freeze({
    d, fill,
    ...(paint === 'context-stroke' && path.strokeOpacity !== undefined ? { fillOpacity: path.strokeOpacity } : {}),
    transform: Object.freeze(multiplyMatrices(matrix, [
      scale * cos, scale * sin, -scale * sin, scale * cos,
      x - scale * (refX * cos - refY * sin), y - scale * (refX * sin + refY * cos),
    ])),
  });
}

function readSvgPaint(read: (name: string) => string | undefined): Omit<SanitizedSvgPath, 'd' | 'transform'> {
  const paint: Omit<MutableSanitizedSvgPath, 'd' | 'transform'> = {};
  for (const name of ['fill', 'stroke'] as const) {
    const value = read(name);
    if (value === undefined) continue;
    if (!isSafePaint(value)) throw new ContentIngressError(`SVG ${name} contains an unsafe paint value`);
    paint[name] = value;
  }
  const strokeWidth = read('stroke-width');
  if (strokeWidth !== undefined) paint.strokeWidth = parseLength(strokeWidth, 'stroke-width');
  for (const name of ['opacity', 'fill-opacity', 'stroke-opacity'] as const) {
    const value = read(name);
    if (value !== undefined) paint[SVG_PAINT_PROPERTIES[name]] = parseUnitInterval(value, name);
  }
  const fillRule = read('fill-rule');
  if (fillRule !== undefined) {
    if (fillRule !== 'nonzero' && fillRule !== 'evenodd') throw new ContentIngressError('Unsupported fill-rule');
    paint.fillRule = fillRule;
  }
  const linecap = read('stroke-linecap');
  if (linecap !== undefined) {
    if (linecap !== 'butt' && linecap !== 'round' && linecap !== 'square') throw new ContentIngressError('Unsupported stroke-linecap');
    paint.strokeLinecap = linecap;
  }
  const linejoin = read('stroke-linejoin');
  if (linejoin !== undefined) {
    if (linejoin !== 'miter' && linejoin !== 'round' && linejoin !== 'bevel') throw new ContentIngressError('Unsupported stroke-linejoin');
    paint.strokeLinejoin = linejoin;
  }
  const dasharray = read('stroke-dasharray');
  if (dasharray !== undefined) {
    const dashes = dasharray === 'none' ? [] : parseNumberList(dasharray, 'stroke-dasharray');
    if (dashes.length > 64 || dashes.some(value => value < 0)) throw new ContentIngressError('Unsupported stroke-dasharray');
    paint.strokeDasharray = Object.freeze(dashes);
  }
  return paint;
}

function svgShapePath(element: Element): string | undefined {
  const read = (name: string): number | undefined => {
    const value = element.getAttribute(name);
    return value === null ? undefined : parseLength(value, name);
  };
  switch (element.localName) {
    case 'path': return element.getAttribute('d') ?? '';
    case 'line': return `M ${read('x1') ?? 0} ${read('y1') ?? 0} L ${read('x2') ?? 0} ${read('y2') ?? 0}`;
    case 'rect': {
      const x = read('x') ?? 0;
      const y = read('y') ?? 0;
      const width = read('width') ?? 0;
      const height = read('height') ?? 0;
      const rawRx = read('rx');
      const rawRy = read('ry');
      const rx = Math.min(rawRx ?? rawRy ?? 0, width / 2);
      const ry = Math.min(rawRy ?? rawRx ?? 0, height / 2);
      if (width < 0 || height < 0 || rx < 0 || ry < 0) throw new ContentIngressError('SVG rect dimensions must be non-negative');
      if (!width || !height) return undefined;
      const right = x + width;
      const bottom = y + height;
      if (!rx || !ry) return `M ${x} ${y} H ${right} V ${bottom} H ${x} Z`;
      return `M ${x + rx} ${y} H ${right - rx} A ${rx} ${ry} 0 0 1 ${right} ${y + ry} V ${bottom - ry}
        A ${rx} ${ry} 0 0 1 ${right - rx} ${bottom} H ${x + rx} A ${rx} ${ry} 0 0 1 ${x} ${bottom - ry} V ${y + ry}
        A ${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`;
    }
    case 'circle':
    case 'ellipse': {
      const x = read('cx') ?? 0;
      const y = read('cy') ?? 0;
      const r = read('r');
      const rx = r ?? read('rx') ?? 0;
      const ry = r ?? read('ry') ?? 0;
      if (rx < 0 || ry < 0) throw new ContentIngressError('SVG radii must be non-negative');
      if (!rx || !ry) return undefined;
      return `M ${x + rx} ${y} A ${rx} ${ry} 0 1 0 ${x - rx} ${y} A ${rx} ${ry} 0 1 0 ${x + rx} ${y} Z`;
    }
    case 'polyline':
    case 'polygon': {
      const raw = element.getAttribute('points')?.trim();
      if (!raw) return undefined;
      const points = parseNumberList(raw, 'points');
      if (points.length % 2 !== 0) throw new ContentIngressError('SVG points must be coordinate pairs');
      return `M ${points.join(' ')}${element.localName === 'polygon' ? ' Z' : ''}`;
    }
  }
}

function parseViewBox(root: Element): readonly [number, number, number, number] {
  const raw = root.getAttribute('viewBox');
  if (raw) {
    const values = raw.trim().split(/[\s,]+/).map((value, index) => parseBoundedNumber(value, `viewBox[${index}]`));
    if (values.length !== 4 || values[2]! <= 0 || values[3]! <= 0) {
      throw new ContentIngressError('SVG viewBox must contain four numbers with positive dimensions');
    }
    return [values[0]!, values[1]!, values[2]!, values[3]!];
  }
  const width = root.getAttribute('width');
  const height = root.getAttribute('height');
  if (!width || !height) throw new ContentIngressError('SVG requires a viewBox or numeric width and height');
  const w = parseLength(width, 'SVG width');
  const h = parseLength(height, 'SVG height');
  if (w <= 0 || h <= 0) throw new ContentIngressError('SVG dimensions must be positive');
  return [0, 0, w, h];
}

function rejectUnsafeAttribute(attribute: Attr, allowed: ReadonlySet<string>): void {
  const isSvgNamespaceDeclaration = attribute.name === 'xmlns' && attribute.value === SVG_NS;
  const isXlinkNamespaceDeclaration = attribute.name === 'xmlns:xlink' && attribute.value === XLINK_NS;
  if (isSvgNamespaceDeclaration || isXlinkNamespaceDeclaration) return;
  if (
    attribute.namespaceURI
    || /^on/i.test(attribute.name)
    || !allowed.has(attribute.name)
    || (!['style', 'clip-path', 'marker-end'].includes(attribute.name) && /(?:url\s*\(|javascript:|data:|https?:|file:)/i.test(attribute.value))
  ) {
    throw new ContentIngressError(`Unsupported or unsafe SVG attribute "${attribute.name}"`);
  }
}

/** Convert an active SVG document into a small, inert, engine-owned path model. */
export function sanitizeSvg(source: string): SanitizedSvg {
  if (utf8Bytes(source) > MAX_SVG_BYTES) throw new ContentIngressError('SVG exceeds the byte limit');
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new ContentIngressError('SVG DTDs and entities are not supported');
  if (typeof DOMParser === 'undefined') throw new ContentIngressError('SVG parsing is unavailable in this environment');

  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (document.querySelector('parsererror')) throw new ContentIngressError('SVG is malformed');
  const root = document.documentElement;
  if (root.namespaceURI !== SVG_NS || root.localName !== 'svg') {
    throw new ContentIngressError('Input is not an SVG document');
  }

  const all = [root, ...Array.from(root.querySelectorAll('*'))];
  if (all.length > MAX_SVG_ELEMENTS) throw new ContentIngressError('SVG exceeds the element limit');
  // Count discarded subtrees against the same limits as rendered content.
  const depths = new Map<Element, number>([[root, 0]]);
  const ids = new Map<string, Element | null>();
  for (const element of all.slice(1)) {
    const depth = depths.get(element.parentElement!)! + 1;
    if (depth > MAX_SVG_DEPTH) throw new ContentIngressError('SVG exceeds the nesting limit');
    depths.set(element, depth);
    const id = element.getAttribute('id');
    if (id) ids.set(id, ids.has(id) ? null : element);
  }
  const paths: SanitizedSvgPath[] = [];
  const viewBox = parseViewBox(root);
  const viewportClips = new Map<Element, readonly [number, number]>();
  let roundedClip: readonly [number, number] | undefined;
  let hasUnroundedPath = false;
  const rootStyle = readSvgStyle(root);
  const overflow = rootStyle.get('overflow') ?? root.getAttribute('overflow')?.trim();
  if (overflow !== undefined && overflow !== 'hidden') throw new ContentIngressError('Unsupported SVG overflow');
  const visit = (
    element: Element,
    inherited: Omit<SanitizedSvgPath, 'd' | 'transform'>,
    parentMatrix: SvgMatrix,
    displayed: boolean,
    visible: boolean,
  ): void => {
    if (element.namespaceURI !== SVG_NS) throw new ContentIngressError('Unsupported SVG namespace');

    const tag = element.localName;
    // Supported local definitions are read only when a visible shape uses them.
    // Empty foreign-object placeholders carry no visible artwork.
    const isEmptyForeignObject = tag === 'foreignObject' && ['none', 'inline'].includes(element.getAttribute('display') ?? '')
      && !element.children.length && !element.textContent?.trim();
    if (tag === 'defs' || isEmptyForeignObject) return;
    const container = element === root || tag === 'g';
    const allowed = element === root ? SVG_ROOT_ATTRIBUTES : tag === 'g' ? SVG_GROUP_ATTRIBUTES : SVG_SHAPE_ATTRIBUTES.get(tag);
    if (!allowed) throw new ContentIngressError(`Unsupported SVG element <${tag}>`);
    for (const attribute of Array.from(element.attributes)) rejectUnsafeAttribute(attribute, allowed);
    if (!container && element.children.length) throw new ContentIngressError(`Unsupported child element in SVG <${tag}>`);

    const style = element === root ? rootStyle : readSvgStyle(element);
    const read = (name: string) => style.get(name) ?? element.getAttribute(name)?.trim();
    const display = read('display');
    const visibility = read('visibility');
    if (display !== undefined && !['none', 'inline', 'block', 'inherit'].includes(display)) throw new ContentIngressError('Unsupported SVG display');
    if (visibility !== undefined && !['hidden', 'collapse', 'visible', 'inherit'].includes(visibility)) throw new ContentIngressError('Unsupported SVG visibility');
    const isDisplayed = displayed && display !== 'none';
    const isVisible = visibility === undefined || visibility === 'inherit' ? visible : visibility === 'visible';
    // Hidden, childless geometry needs neither its paint nor its definitions.
    if (!container && (!isDisplayed || !isVisible)) return;
    validateSvgStyle(style, element === root);
    const paint = readSvgPaint(read);
    const transform = read('transform');
    const matrix = transform === undefined ? parentMatrix : multiplyMatrices(parentMatrix, parseTransform(transform, style.has('transform')));
    const clip = read('clip-path');
    if (container && clip !== undefined && clip !== 'none') throw new ContentIngressError('Unsupported SVG container clip');
    if (container) {
      const { opacity, ...inheritable } = paint;
      if (opacity !== undefined && opacity !== 1) throw new ContentIngressError('Unsupported SVG group opacity');
      const nextPaint = { ...inherited, ...inheritable };
      for (const child of Array.from(element.children)) visit(child, nextPaint, matrix, isDisplayed, isVisible);
      return;
    }

    const sourcePath = svgShapePath(element);
    if (sourcePath === undefined) return;
    const d = sanitizePathData(sourcePath);
    const merged = { ...inherited, ...paint };
    // Keep canonical property order stable for existing hashes and server verification.
    const path: MutableSanitizedSvgPath = { d };
    for (const key of Object.values(SVG_PAINT_PROPERTIES)) {
      if (merged[key] !== undefined) Object.assign(path, { [key]: merged[key] });
    }
    const transformed = matrix.some((value, index) => value !== IDENTITY_MATRIX[index]);
    if (transformed) path.transform = Object.freeze(matrix);
    if (clip !== undefined && clip !== 'none') {
      if (transformed) throw new ContentIngressError('Unsupported transformed SVG viewport clip');
      const definition = findSvgDefinition(ids, clip, 'clipPath');
      let radii = viewportClips.get(definition);
      if (!radii) {
        radii = readViewportClip(definition, viewBox);
        viewportClips.set(definition, radii);
      }
      if (radii[0] && radii[1]) {
        if (roundedClip && (roundedClip[0] !== radii[0] || roundedClip[1] !== radii[1])) throw new ContentIngressError('Unsupported mixed SVG viewport clips');
        roundedClip = radii;
      } else if (overflow !== 'hidden') {
        throw new ContentIngressError('SVG viewport clips require a clipped root');
      }
      if (!radii[0] || !radii[1]) hasUnroundedPath = true;
    } else {
      hasUnroundedPath = true;
    }
    paths.push(Object.freeze(path));
    const marker = read('marker-end');
    if (marker !== undefined && marker !== 'none') {
      const arrowhead = flattenLineMarker(findSvgDefinition(ids, marker, 'marker'), element, path, matrix);
      if (arrowhead) paths.push(arrowhead);
    }
  };
  visit(root, {}, IDENTITY_MATRIX, true, true);
  if (paths.length === 0) throw new ContentIngressError('SVG contains no supported paths');
  if (paths.length > MAX_SVG_ELEMENTS) throw new ContentIngressError('SVG exceeds the path limit');
  if (roundedClip && hasUnroundedPath) throw new ContentIngressError('Unsupported mixed SVG viewport clips');
  const clipToViewBox = roundedClip ? Object.freeze(roundedClip) : overflow === 'hidden' ? true as const : undefined;
  return Object.freeze({
    viewBox,
    width: viewBox[2],
    height: viewBox[3],
    ...(clipToViewBox ? { clipToViewBox } : {}),
    paths: Object.freeze(paths),
  });
}

async function sha256(value: string | Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new ContentIngressError('SHA-256 is unavailable in this environment');
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digestInput = new Uint8Array(bytes.byteLength);
  digestInput.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', digestInput.buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function safeProvenance(provenance: AssetProvenance): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(provenance)) {
    if (typeof value !== 'string') continue;
    if (value.length > 2048) throw new ContentIngressError(`Asset ${key} metadata is too long`);
    metadata[key] = value;
  }
  return metadata;
}

export async function createSanitizedSvgAsset(
  source: string,
  provenance: AssetProvenance = {},
): Promise<PreparedSanitizedSvgAsset> {
  const sanitized = sanitizeSvg(source);
  const canonical = JSON.stringify(sanitized);
  const byteLength = utf8Bytes(canonical);
  if (byteLength > MAX_SVG_BYTES) throw new ContentIngressError('Sanitized SVG exceeds the byte limit');
  const hash = await sha256(canonical);
  const props: SanitizedSvgAssetProps = {
    hash,
    mimeType: 'image/svg+xml',
    sanitizerVersion: 1,
    byteLength,
    width: sanitized.width,
    height: sanitized.height,
    viewBox: sanitized.viewBox,
    ...(sanitized.clipToViewBox ? { clipToViewBox: sanitized.clipToViewBox } : {}),
    paths: sanitized.paths,
  };
  return {
    canonical,
    asset: {
      id: aid(`asset:sha256:${hash}`),
      kind: 'asset',
      type: 'sanitized-svg',
      schemaVersion: 1,
      props,
      meta: safeProvenance(provenance),
    },
  };
}

/** Rich HTML is deliberately reduced to plain text until a structured rich-text model exists. */
export function normalizeClipboardText(input: { html?: string; text?: string }): string {
  const html = input.html ?? '';
  const text = input.text ?? '';
  if (utf8Bytes(html) > MAX_PASTE_BYTES || utf8Bytes(text) > MAX_PASTE_BYTES) {
    throw new ContentIngressError('Clipboard content exceeds the byte limit');
  }
  if (!html) return text.replace(/\r\n?/g, '\n');
  if (typeof DOMParser === 'undefined') throw new ContentIngressError('HTML parsing is unavailable in this environment');
  const document = new DOMParser().parseFromString(html, 'text/html');
  for (const node of Array.from(document.querySelectorAll(
    'script,style,link,meta,iframe,object,embed,img,svg,math,video,audio,source,form',
  ))) node.remove();
  const blocks = new Set(['P', 'DIV', 'BR', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const output: string[] = [];
  let nodeCount = 0;
  const visit = (node: Node, depth: number): void => {
    nodeCount += 1;
    if (nodeCount > MAX_SVG_ELEMENTS) throw new ContentIngressError('Clipboard HTML exceeds the node limit');
    if (depth > MAX_SVG_DEPTH) throw new ContentIngressError('Clipboard HTML exceeds the nesting limit');
    if (node.nodeType === Node.TEXT_NODE) output.push(node.textContent ?? '');
    for (const child of Array.from(node.childNodes)) visit(child, depth + 1);
    if (node instanceof Element && blocks.has(node.tagName)) output.push('\n');
  };
  visit(document.body, 0);
  return output.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Inspect container/frame headers only; the storage host must fully decode before committing. */
function readWebpMetadata(bytes: Uint8Array, view: DataView): RasterMetadata {
  if (view.getUint32(4, true) + 8 !== bytes.length) {
    throw new ContentIngressError('WebP RIFF length is invalid or truncated');
  }
  let canvas: { width: number; height: number } | undefined;
  let frame: RasterMetadata | undefined;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new ContentIngressError('WebP chunk header is truncated');
    const type = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + length;
    const next = end + (length & 1);
    if (next > bytes.length) throw new ContentIngressError('WebP chunk is truncated');
    if ((length & 1) && bytes[end] !== 0) throw new ContentIngressError('WebP chunk padding is invalid');

    if (type === 'VP8X') {
      if (offset !== 12 || canvas || length !== 10) {
        throw new ContentIngressError('WebP extended header is invalid');
      }
      const flags = bytes[start]!;
      if (flags & 0x02) throw new ContentIngressError('Animated WebP images are not supported');
      if ((flags & 0xc1) || bytes[start + 1] || bytes[start + 2] || bytes[start + 3]) {
        throw new ContentIngressError('WebP extended header contains unsupported flags');
      }
      canvas = {
        width: 1 + bytes[start + 4]! + (bytes[start + 5]! << 8) + (bytes[start + 6]! << 16),
        height: 1 + bytes[start + 7]! + (bytes[start + 8]! << 8) + (bytes[start + 9]! << 16),
      };
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (frame) throw new ContentIngressError('WebP contains multiple image frames');
      let width: number;
      let height: number;
      if (type === 'VP8 ') {
        if (length < 10) throw new ContentIngressError('WebP lossy frame header is truncated');
        if ((bytes[start]! & 1) || bytes[start + 3] !== 0x9d
          || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) {
          throw new ContentIngressError('WebP lossy frame header is invalid');
        }
        width = view.getUint16(start + 6, true) & 0x3fff;
        height = view.getUint16(start + 8, true) & 0x3fff;
      } else {
        if (length < 5) throw new ContentIngressError('WebP lossless frame header is truncated');
        const header = view.getUint32(start + 1, true);
        if (bytes[start] !== 0x2f || header >>> 29 !== 0) {
          throw new ContentIngressError('WebP lossless frame header is invalid');
        }
        width = 1 + (header & 0x3fff);
        height = 1 + ((header >>> 14) & 0x3fff);
      }
      frame = { mimeType: 'image/webp', width, height };
    } else if (type === 'ANIM' || type === 'ANMF') {
      throw new ContentIngressError('Animated WebP images are not supported');
    }
    offset = next;
  }
  if (!frame) throw new ContentIngressError('WebP image frame is missing');
  if (canvas && (canvas.width !== frame.width || canvas.height !== frame.height)) {
    throw new ContentIngressError('WebP canvas and frame dimensions do not match');
  }
  return frame;
}

function readRasterMetadata(bytes: Uint8Array): RasterMetadata {
  if (bytes.length < 24) throw new ContentIngressError('Raster image is truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    && String.fromCharCode(...bytes.slice(12, 16)) === 'IHDR'
  ) {
    return { mimeType: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1]!;
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { mimeType: 'image/jpeg', height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  ) {
    return readWebpMetadata(bytes, view);
  }
  throw new ContentIngressError('Unsupported or mismatched raster image format');
}

export async function prepareRasterAsset(
  input: Uint8Array,
  declaredMimeType?: string,
  provenance: AssetProvenance = {},
): Promise<PreparedRasterAsset> {
  if (input.byteLength > MAX_RASTER_BYTES) throw new ContentIngressError('Raster image exceeds the encoded byte limit');
  const bytes = new Uint8Array(input);
  const metadata = readRasterMetadata(bytes);
  if (declaredMimeType && declaredMimeType !== metadata.mimeType) {
    throw new ContentIngressError('Raster MIME type does not match its encoded bytes');
  }
  if (
    metadata.width <= 0 || metadata.height <= 0
    || metadata.width > MAX_RASTER_DIMENSION || metadata.height > MAX_RASTER_DIMENSION
    || metadata.width * metadata.height > MAX_RASTER_PIXELS
  ) throw new ContentIngressError('Raster image exceeds decoded dimension or pixel limits');
  const hash = await sha256(bytes);
  return {
    bytes,
    asset: {
      id: aid(`asset:sha256:${hash}`),
      kind: 'asset',
      type: 'raster-image',
      schemaVersion: 1,
      props: {
        hash,
        mimeType: metadata.mimeType,
        byteLength: bytes.byteLength,
        width: metadata.width,
        height: metadata.height,
      },
      meta: safeProvenance(provenance),
    },
  };
}

const FORBIDDEN_ASSET_KEYS = /^(?:src|url|href|html|svg|data|bytes|sourceUrl)$/i;
const SANITIZED_SVG_PROP_KEYS = new Set([
  'hash', 'mimeType', 'sanitizerVersion', 'byteLength', 'width', 'height', 'viewBox', 'clipToViewBox', 'paths',
]);
const SANITIZED_PATH_KEYS = new Set([
  'd', 'fill', 'stroke', 'strokeWidth', 'opacity', 'fillOpacity', 'strokeOpacity',
  'fillRule', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'transform',
]);
const RASTER_PROP_KEYS = new Set(['hash', 'mimeType', 'byteLength', 'width', 'height']);

function assertOnlyKeys(value: AnyRecord, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new ContentIngressError(`${label} property "${key}" is not allowed`);
  }
}

function validateCanonicalPath(value: AnyRecord): void {
  assertOnlyKeys(value, SANITIZED_PATH_KEYS, 'sanitized SVG path');
  if (typeof value['d'] !== 'string') throw new ContentIngressError('sanitized SVG path is malformed');
  sanitizePathData(value['d']);
  for (const key of ['fill', 'stroke'] as const) {
    const paint = value[key];
    if (paint !== undefined && !isSafePaint(paint)) throw new ContentIngressError(`sanitized SVG ${key} is unsafe`);
  }
  for (const key of ['strokeWidth', 'opacity', 'fillOpacity', 'strokeOpacity'] as const) {
    const number = value[key];
    if (number === undefined) continue;
    if (typeof number !== 'number') throw new ContentIngressError(`sanitized SVG ${key} must be numeric`);
    assertFiniteRange(number, key);
    if (key !== 'strokeWidth' && (number < 0 || number > 1)) {
      throw new ContentIngressError(`sanitized SVG ${key} must be between 0 and 1`);
    }
  }
  const validNumberArray = (candidate: unknown, maxLength: number) =>
    Array.isArray(candidate) && candidate.length <= maxLength && Array.from(candidate)
      .every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= MAX_COORDINATE);
  const dasharray = value['strokeDasharray'];
  if (dasharray !== undefined && (!validNumberArray(dasharray, 64) || (dasharray as number[]).some(item => item < 0))) {
    throw new ContentIngressError('sanitized SVG strokeDasharray is invalid');
  }
  const transform = value['transform'];
  if (transform !== undefined && (!validNumberArray(transform, 6) || (transform as number[]).length !== 6)) {
    throw new ContentIngressError('sanitized SVG transform is invalid');
  }
  if (value['fillRule'] !== undefined && !['nonzero', 'evenodd'].includes(String(value['fillRule']))) {
    throw new ContentIngressError('sanitized SVG fillRule is invalid');
  }
  if (value['strokeLinecap'] !== undefined && !['butt', 'round', 'square'].includes(String(value['strokeLinecap']))) {
    throw new ContentIngressError('sanitized SVG strokeLinecap is invalid');
  }
  if (value['strokeLinejoin'] !== undefined && !['miter', 'round', 'bevel'].includes(String(value['strokeLinejoin']))) {
    throw new ContentIngressError('sanitized SVG strokeLinejoin is invalid');
  }
}

/** Store boundary: asset records may contain identity/metadata, never executable content or URLs. */
export function validateAssetRecord(record: AnyRecord): void {
  const rawProps = record['props'];
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) {
    throw new ContentIngressError('asset props must be a plain object');
  }
  const props = rawProps as AnyRecord;
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_ASSET_KEYS.test(key)) throw new ContentIngressError(`asset property "${key}" is not allowed`);
      visit(child);
    }
  };
  visit(props);
  if (record['type'] === 'sanitized-svg') {
    assertOnlyKeys(props, SANITIZED_SVG_PROP_KEYS, 'sanitized SVG asset');
    if (
      typeof props['hash'] !== 'string' || !/^[a-f0-9]{64}$/.test(props['hash'])
      || props['mimeType'] !== 'image/svg+xml'
      || props['sanitizerVersion'] !== 1
      || !Array.isArray(props['viewBox'])
      || (props['clipToViewBox'] !== undefined && props['clipToViewBox'] !== true
        && (!Array.isArray(props['clipToViewBox']) || props['clipToViewBox'].length !== 2
          || !Array.from(props['clipToViewBox']).every(value => typeof value === 'number' && value > 0 && value <= MAX_COORDINATE)))
      || !Array.isArray(props['paths'])
      || typeof props['width'] !== 'number' || typeof props['height'] !== 'number'
      || !Number.isInteger(props['byteLength'])
    ) throw new ContentIngressError('sanitized SVG asset is malformed');
    if (
      props['viewBox'].length !== 4
      || !(props['viewBox'] as unknown[]).every(value => typeof value === 'number' && Number.isFinite(value))
      || props['viewBox'][2] <= 0 || props['viewBox'][3] <= 0
      || props['width'] <= 0 || props['height'] <= 0
      || props['paths'].length > MAX_SVG_ELEMENTS
      || (props['byteLength'] as number) < 0 || (props['byteLength'] as number) > MAX_SVG_BYTES
    ) throw new ContentIngressError('sanitized SVG asset exceeds geometry or complexity limits');
    for (const path of props['paths']) {
      if (!path || typeof path !== 'object' || Array.isArray(path)) {
        throw new ContentIngressError('sanitized SVG path is malformed');
      }
      validateCanonicalPath(path as AnyRecord);
    }
  } else if (record['type'] === 'raster-image') {
    assertOnlyKeys(props, RASTER_PROP_KEYS, 'raster image asset');
    if (
      typeof props['hash'] !== 'string' || !/^[a-f0-9]{64}$/.test(props['hash'])
      || !['image/png', 'image/jpeg', 'image/webp'].includes(String(props['mimeType']))
      || !Number.isInteger(props['width']) || !Number.isInteger(props['height'])
      || !Number.isInteger(props['byteLength'])
    ) throw new ContentIngressError('raster image asset is malformed');
    if (
      (props['width'] as number) <= 0 || (props['height'] as number) <= 0
      || (props['width'] as number) > MAX_RASTER_DIMENSION
      || (props['height'] as number) > MAX_RASTER_DIMENSION
      || (props['width'] as number) * (props['height'] as number) > MAX_RASTER_PIXELS
      || (props['byteLength'] as number) < 0 || (props['byteLength'] as number) > MAX_RASTER_BYTES
    ) throw new ContentIngressError('raster image asset exceeds dimension or size limits');
  }
}
