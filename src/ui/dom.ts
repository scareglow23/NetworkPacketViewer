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
 * Macht ein Fenster an seiner Titelleiste verschiebbar. Beim ersten Ziehen wird es von der
 * zentrierten Position auf eine feste Position umgestellt; es bleibt immer vollständig im Bild.
 */
export function makeDraggable(box: HTMLElement, handle: HTMLElement): void {
  handle.classList.add('drag-handle');
  let off: { x: number; y: number } | null = null;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button, input, select, textarea, a')) return;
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

/** Positioniert ein fest platziertes Fenster so, dass es vollständig im sichtbaren Bereich liegt. */
export function placeInView(box: HTMLElement, x: number, y: number): void {
  const w = box.offsetWidth;
  const hgt = box.offsetHeight;
  const nx = Math.max(VIEW_MARGIN, Math.min(window.innerWidth - w - VIEW_MARGIN, x));
  const ny = Math.max(VIEW_MARGIN, Math.min(window.innerHeight - hgt - VIEW_MARGIN, y));
  box.style.left = `${nx}px`;
  box.style.top = `${ny}px`;
}

/** Stellt ein Fenster auf feste Positionierung um (ohne es zu verschieben). */
export function fixBox(box: HTMLElement): void {
  if (box.style.position === 'fixed') return;
  const r = box.getBoundingClientRect();
  box.style.position = 'fixed';
  box.style.margin = '0';
  box.style.maxWidth = `calc(100vw - ${2 * VIEW_MARGIN}px)`;
  box.style.maxHeight = `calc(100vh - ${2 * VIEW_MARGIN}px)`;
  box.style.left = `${r.left}px`;
  box.style.top = `${r.top}px`;
}

/**
 * Platziert ein Fenster neben einem Bereich (z. B. einem Gerät), ohne ihn zu verdecken:
 * bevorzugt rechts, sonst links, unten, oben. Passt nirgends genug Platz, wird es
 * so gelegt, dass möglichst wenig überdeckt wird – in jedem Fall vollständig sichtbar.
 */
export function placeBeside(box: HTMLElement, a: DOMRect, gap = 16): void {
  fixBox(box);
  const w = box.offsetWidth;
  const hgt = box.offsetHeight;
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
    box.style.left = `${best[0]}px`;
    box.style.top = `${best[1]}px`;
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
