import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { PresentationTheme } from '@shared/documentModel';

const parser = new DOMParser();
const serializer = new XMLSerializer();

export function parseXml(xmlString: string): Document {
  return parser.parseFromString(xmlString, 'text/xml');
}

export function serializeXml(docOrNode: Document | Node): string {
  return serializer.serializeToString(docOrNode);
}

export function getLocalName(node: Element | null | undefined): string {
  if (!node) return '';
  return node.localName || node.tagName.split(':').pop() || node.tagName;
}

export function getChildElements(parent: Element | Document | null | undefined, localName?: string): Element[] {
  if (!parent) return [];
  const res: Element[] = [];
  let child = parent.firstChild;
  while (child) {
    if (child.nodeType === 1) {
      const el = child as Element;
      if (!localName || getLocalName(el) === localName) {
        res.push(el);
      }
    }
    child = child.nextSibling;
  }
  return res;
}

export function getFirstChild(parent: Element | Document | null | undefined, localName: string): Element | null {
  if (!parent) return null;
  let child = parent.firstChild;
  while (child) {
    if (child.nodeType === 1) {
      const el = child as Element;
      if (getLocalName(el) === localName) return el;
    }
    child = child.nextSibling;
  }
  return null;
}

export function findDescendants(parent: Element | Document | null | undefined, localName: string): Element[] {
  const out: Element[] = [];
  if (!parent) return out;
  const walk = (node: Node) => {
    let child = node.firstChild;
    while (child) {
      if (child.nodeType === 1) {
        const el = child as Element;
        if (getLocalName(el) === localName) out.push(el);
        walk(el);
      }
      child = child.nextSibling;
    }
  };
  walk(parent);
  return out;
}

export function findFirstDescendant(parent: Element | Document | null | undefined, localName: string): Element | null {
  if (!parent) return null;
  const queue: Node[] = [parent];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    let child = curr.firstChild;
    while (child) {
      if (child.nodeType === 1) {
        const el = child as Element;
        if (getLocalName(el) === localName) return el;
        queue.push(el);
      }
      child = child.nextSibling;
    }
  }
  return null;
}

export function getAttr(el: Element | null | undefined, name: string): string | null {
  if (!el) return null;
  const direct = el.getAttribute(name);
  if (direct !== null && direct !== '') return direct;
  // Also match namespaced attributes by localName
  if (el.attributes) {
    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i];
      const local = attr.localName || attr.name.split(':').pop();
      if (local === name || attr.name === name) return attr.value;
    }
  }
  return null;
}

export function getIntAttr(el: Element | null | undefined, name: string, fallback = 0): number {
  const val = getAttr(el, name);
  if (val === null) return fallback;
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function getOptionalIntAttr(el: Element | null | undefined, name: string): number | undefined {
  const val = getAttr(el, name);
  if (val === null) return undefined;
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : undefined;
}

export function resolveZipPath(basePartPath: string, relativeTarget: string): string {
  if (relativeTarget.startsWith('/')) {
    return relativeTarget.replace(/^\/+/, '');
  }
  const baseParts = basePartPath.split('/');
  baseParts.pop(); // remove filename
  for (const seg of relativeTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join('/');
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 0, g: 0, b: 0 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

const PRESET_COLOR_MAP: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  green: '#008000',
  blue: '#0000FF',
  yellow: '#FFFF00',
  cyan: '#00FFFF',
  magenta: '#FF00FF',
  gray: '#808080',
  grey: '#808080',
  dkGray: '#404040',
  ltGray: '#C0C0C0',
  orange: '#FFA500',
  navy: '#000080',
  teal: '#008080',
  purple: '#800080',
};

const SCHEME_ALIAS_MAP: Record<string, keyof PresentationTheme['colors']> = {
  tx1: 'dk1',
  bg1: 'lt1',
  tx2: 'dk2',
  bg2: 'lt2',
  dk1: 'dk1',
  lt1: 'lt1',
  dk2: 'dk2',
  lt2: 'lt2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
};

const VALID_THEME_COLOR_KEYS = new Set<keyof PresentationTheme['colors']>([
  'dk1',
  'lt1',
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
]);

export type OoxmlColorMap = Record<string, keyof PresentationTheme['colors']>;

export function parseOoxmlColorMap(
  node: Element | null | undefined,
  baseMap?: OoxmlColorMap
): OoxmlColorMap {
  const map: OoxmlColorMap = { ...SCHEME_ALIAS_MAP, ...(baseMap ?? {}) };
  if (!node) return map;
  const keys = ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
  for (const k of keys) {
    const val = getAttr(node, k);
    if (val && VALID_THEME_COLOR_KEYS.has(val as keyof PresentationTheme['colors'])) {
      map[k] = val as keyof PresentationTheme['colors'];
    }
  }
  return map;
}

export function resolveOoxmlColor(
  colorContainer: Element | null | undefined,
  theme: PresentationTheme,
  fallback = '#0F172A',
  clrMap?: OoxmlColorMap
): { color: string; opacity: number } {
  if (!colorContainer) return { color: fallback, opacity: 1 };

  let baseHex = fallback;
  let opacity = 1;
  let colorNode: Element | null = null;

  const srgb = getFirstChild(colorContainer, 'srgbClr');
  const scheme = getFirstChild(colorContainer, 'schemeClr');
  const prst = getFirstChild(colorContainer, 'prstClr');
  const sys = getFirstChild(colorContainer, 'sysClr');

  if (srgb) {
    const val = getAttr(srgb, 'val');
    if (val) baseHex = `#${val.toUpperCase()}`;
    colorNode = srgb;
  } else if (scheme) {
    const val = getAttr(scheme, 'val') ?? 'dk1';
    const mapped = (clrMap && clrMap[val]) ?? SCHEME_ALIAS_MAP[val];
    baseHex = mapped ? theme.colors[mapped] : theme.colors.accent1;
    colorNode = scheme;
  } else if (prst) {
    const val = getAttr(prst, 'val') ?? 'black';
    baseHex = PRESET_COLOR_MAP[val] ?? fallback;
    colorNode = prst;
  } else if (sys) {
    const lastClr = getAttr(sys, 'lastClr');
    if (lastClr) baseHex = `#${lastClr.toUpperCase()}`;
    colorNode = sys;
  }

  if (colorNode) {
    let { r, g, b } = hexToRgb(baseHex);
    const alpha = getFirstChild(colorNode, 'alpha');
    if (alpha) {
      opacity = Math.max(0, Math.min(1, getIntAttr(alpha, 'val', 100000) / 100000));
    }
    const lumMod = getFirstChild(colorNode, 'lumMod');
    if (lumMod) {
      const m = getIntAttr(lumMod, 'val', 100000) / 100000;
      r *= m;
      g *= m;
      b *= m;
    }
    const lumOff = getFirstChild(colorNode, 'lumOff');
    if (lumOff) {
      const o = (getIntAttr(lumOff, 'val', 0) / 100000) * 255;
      r += o;
      g += o;
      b += o;
    }
    const tint = getFirstChild(colorNode, 'tint');
    if (tint) {
      const t = getIntAttr(tint, 'val', 100000) / 100000;
      r = r * t + 255 * (1 - t);
      g = g * t + 255 * (1 - t);
      b = b * t + 255 * (1 - t);
    }
    const shade = getFirstChild(colorNode, 'shade');
    if (shade) {
      const s = getIntAttr(shade, 'val', 100000) / 100000;
      r *= s;
      g *= s;
      b *= s;
    }
    baseHex = rgbToHex(r, g, b);
  }

  return { color: baseHex, opacity };
}
