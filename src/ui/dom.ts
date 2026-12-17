// Kleine Helfer zum Erzeugen von DOM-Elementen.

type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'value' || k === 'checked' || k === 'disabled') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
  return el;
}

/** Auswahlliste aus [Wert, Beschriftung]-Paaren */
export function select(options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/**
 * Macht ein Fenster an seiner Titelleiste verschiebbar und an den Ecken größenveränderbar. Beim ersten
 * Ziehen wird es von der zentrierten Position auf eine feste Position umgestellt; es bleibt immer vollständig im Bild.
 */
export function makeDraggable(box: HTMLElement, handle: HTMLElement): void {
  makeResizable(box);
  handle.classList.add('drag-handle');
  let off: { x: number; y: number } | null = null;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button, input, select, textarea, a')) return;
    if (box.classList.contains('docked')) return; // angedockt: bleibt in der Leiste
    fixBox(box);
    const r = box.getBoundingClientRect();
    off ={ x: e.clientX - r.left, y: e.clientY - r.top };
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!off) return;
    placeInView(box, e.clientX - off.x, e.clientY - off.y);
  });
  const end = () => {
    off = null;
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

const VIEW_MARGIN = 8;
/** Kleinste Fenstergröße beim Ziehen an den Ecken (größere CSS-min-width/-height gelten vorrangig) */
const MIN_WIDTH = 280;
const MIN_HEIGHT = 160;

type Corner = 'nw' | 'ne' | 'sw' | 'se';

/**
 * Griffe an allen vier Ecken: Ziehen ändert die Fenstergröße, die gegenüberliegende Ecke bleibt stehen.
 * Das Fenster bleibt dabei vollständig im sichtbaren Bereich.
 */
export function makeResizable(box: HTMLElement): void {
  for (const corner of ['nw', 'ne', 'sw', 'se'] as Corner[]) {
    const grip = h('div', { class: `resize-grip ${corner}`, 'aria-hidden': 'true' });
    box.append(grip);
    let start: { x: number; y: number; r: DOMRect; minW: number; minH: number } | null = null;
    grip.addEventListener('pointerdown', (e) => {
      fixBox(box);
      const cs = getComputedStyle(box);
      const z = zoomOf(box);
      start = {
        x: e.clientX,
        y: e.clientY,
        r: box.getBoundingClientRect(),
        minW: Math.max(MIN_WIDTH, parseFloat(cs.minWidth) || 0) * z,
        minH: Math.max(MIN_HEIGHT, parseFloat(cs.minHeight) || 0) * z,
      };
      grip.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!start) return;
      const { r, minW, minH } = start;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      let { left, top, width, height } = r;
      if (corner[1] === 'w') {
        left = Math.max(VIEW_MARGIN, Math.min(r.right - minW, r.left + dx));
        width = r.right - left;
      } else {
        width = Math.max(minW, Math.min(window.innerWidth - VIEW_MARGIN - r.left, r.width + dx));
      }
      if (corner[0] === 'n') {
        top = Math.max(VIEW_MARGIN, Math.min(r.bottom - minH, r.top + dy));
        height = r.bottom - top;
      } else {
        height = Math.max(minH, Math.min(window.innerHeight - VIEW_MARGIN - r.top, r.height + dy));
      }
      // Bildschirmpixel → CSS-Pixel des (evtl. gezoomten) Fensters
      const z = zoomOf(box);
      Object.assign(box.style, { left: `${left / z}px`, top: `${top / z}px`, width: `${width / z}px`, height: `${height / z}px` });
    });
    const end = () => {
      start = null;
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }
}

/** Positioniert ein fest platziertes Fenster so, dass es vollständig im sichtbaren Bereich liegt. */
export function placeInView(box: HTMLElement, x: number, y: number): void {
  const z = zoomOf(box);
  const w = box.offsetWidth * z;
  const hgt = box.offsetHeight * z;
  const nx = Math.max(VIEW_MARGIN, Math.min(window.innerWidth - w - VIEW_MARGIN, x));
  const ny = Math.max(VIEW_MARGIN, Math.min(window.innerHeight - hgt - VIEW_MARGIN, y));
  box.style.left = `${nx / z}px`;
  box.style.top = `${ny / z}px`;
}

/**
 * Zoomfaktor eines Elements (CSS `zoom`, auch geerbter). Achtung: `zoom` vergrößert auch left/top/width
 * des Elements selbst – Bildschirmpixel (getBoundingClientRect, clientX) also durch den Faktor teilen.
 */
export function zoomOf(el: HTMLElement): number {
  return (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || parseFloat(getComputedStyle(el).zoom) || 1;
}

/** Fenster, die mit der Fenstergröße (--win-zoom) mitwachsen */
/** Freie Fenster mit eigener Fenstergröße (Strg+Mausrad); angedockte Geräte passen sich der Leiste an */
export const WINDOW_SELECTOR = '.dialog:not(.docked), .pdu-pop';
export const WIN_ZOOM_MIN = 0.8;
export const WIN_ZOOM_MAX = 2.5;

/**
 * Setzt die Vergrößerung aller Fenster (Gerätedialog, Paket-Informationen, Dialoge).
 * Offene Fenster behalten ihre linke obere Ecke und bleiben im sichtbaren Bereich.
 */
export function setWindowZoom(z: number): number {
  z = Math.round(Math.max(WIN_ZOOM_MIN, Math.min(WIN_ZOOM_MAX, z)) * 20) / 20;
  const open = [...document.querySelectorAll<HTMLElement>(WINDOW_SELECTOR)]
    .filter((b) => b.getClientRects().length > 0 && getComputedStyle(b).position === 'fixed')
    .map((b) => ({ b, r: b.getBoundingClientRect() }));
  document.documentElement.style.setProperty('--win-zoom', String(z));
  for (const { b, r } of open) placeInView(b, r.left, r.top);
  return z;
}

/** Stellt ein Fenster auf feste Positionierung um (ohne es zu verschieben). */
export function fixBox(box: HTMLElement): void {
  if (box.style.position === 'fixed') return;
  const r = box.getBoundingClientRect();
  box.style.position = 'fixed';
  box.style.margin = '0';
  box.style.maxWidth = `calc((100vw - ${2 * VIEW_MARGIN}px) / var(--win-zoom, 1))`;
  box.style.maxHeight = `calc((100vh - ${2 * VIEW_MARGIN}px) / var(--win-zoom, 1))`;
  const z = zoomOf(box);
  box.style.left = `${r.left / z}px`;
  box.style.top = `${r.top / z}px`;
}

/**
 * Platziert ein Fenster neben einem Bereich (z. B. einem Gerät), ohne ihn zu verdecken:
 * bevorzugt rechts, sonst links, unten, oben. Passt nirgends genug Platz, wird es
 * so gelegt, dass möglichst wenig überdeckt wird – in jedem Fall vollständig sichtbar.
 */
export function placeBeside(box: HTMLElement, a: DOMRect, gap = 16): void {
  fixBox(box);
  const z = zoomOf(box);
  const w = box.offsetWidth * z;
  const hgt = box.offsetHeight * z;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cy = a.top + a.height / 2 - hgt / 2;
  const cx = a.left + a.width / 2 - w / 2;
  const candidates: Array<[number, number]> = [
    [a.right + gap, cy],
    [a.left - gap - w, cy],
    [cx, a.bottom + gap],
    [cx, a.top - gap - hgt],
  ];
  const clampX = (x: number) => Math.max(VIEW_MARGIN, Math.min(vw - w - VIEW_MARGIN, x));
  const clampY = (y: number) => Math.max(VIEW_MARGIN, Math.min(vh - hgt - VIEW_MARGIN, y));
  const overlap = (x: number, y: number) =>
    Math.max(0, Math.min(x + w, a.right) - Math.max(x, a.left)) * Math.max(0, Math.min(y + hgt, a.bottom) - Math.max(y, a.top));
  let best: [number, number] | null = null;
  let bestOverlap = Infinity;
  for (const [x, y] of candidates) {
    const nx = clampX(x);
    const ny = clampY(y);
    const o = overlap(nx, ny);
    if (o < bestOverlap) {
      best = [nx, ny];
      bestOverlap = o;
      if (o === 0) break;
    }
  }
  if (best) {
    box.style.left = `${best[0] / z}px`;
    box.style.top = `${best[1] / z}px`;
  }
}

export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Speicher nicht verfügbar – ignorieren */
  }
}
