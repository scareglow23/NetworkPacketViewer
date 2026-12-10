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

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/**
 * Macht ein Fenster an seiner Titelleiste verschiebbar. Beim ersten Ziehen wird es von der
 * zentrierten Position auf eine feste Position umgestellt; es bleibt immer erreichbar im Bild.
 */
export function makeDraggable(box: HTMLElement, handle: HTMLElement): void {
  handle.classList.add('drag-handle');
  let off: { x: number; y: number } | null = null;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button, input, select, textarea, a')) return;
    const r = box.getBoundingClientRect();
    box.style.position = 'fixed';
    box.style.margin = '0';
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    off = { x: e.clientX - r.left, y: e.clientY - r.top };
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

/** Positioniert ein fest platziertes Fenster so, dass Titelleiste und ein Teil sichtbar bleiben. */
export function placeInView(box: HTMLElement, x: number, y: number): void {
  const w = box.offsetWidth;
  const nx = Math.max(80 - w, Math.min(window.innerWidth - 80, x));
  const ny = Math.max(0, Math.min(window.innerHeight - 48, y));
  box.style.left = `${nx}px`;
  box.style.top = `${ny}px`;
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
