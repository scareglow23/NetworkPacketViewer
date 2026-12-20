// Arbeitsfläche (SVG): Geräte, Kabel, Port-/IP-Beschriftungen, animierte Pakete, Maus-Interaktion.
import { linkLocal } from '../net/ipv6';
import type { App, WaitingPacket } from './app';
import { deviceIcon } from './icons';
import { esc, h, storageGet, storageSet } from './dom';
import { AREA_MIN, NOTE_COLORS, WLAN_RANGE, freePorts, isPhysical, isSwitching, type DeviceConfig, type NoteConfig, type Topology } from '../model/topology';
import { computeWlan } from '../model/wireless';
import { QUICK_PREFIX } from '../model/quick-ip';
import { frameColor, frameEsp, summarize, type Frame } from '../net/packets';
import { isValidMask, prefixLength } from '../net/addr';
import type { Delivery } from '../sim/engine';
import { ROLE_LABELS, STATE_LABELS, SwitchDevice } from '../sim/devices/switch';
import { RouterDevice } from '../sim/devices/router';
import { L3SwitchDevice } from '../sim/devices/l3switch';
import type { SimDevice } from '../sim/device';
import { HostDevice } from '../sim/devices/host';
import { t, tDyn } from '../i18n';

const NS = 'http://www.w3.org/2000/svg';

/** Diese berechneten Stile werden beim Export fest eingetragen (die Datei kennt style.css nicht) */
const EXPORT_STYLES = [
  'display', 'visibility', 'opacity', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray',
  'stroke-linecap', 'stroke-linejoin', 'paint-order', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline',
];

function group(cls: string): SVGGElement {
  const el = document.createElementNS(NS, 'g');
  el.setAttribute('class', cls);
  return el;
}

interface DragState {
  id: string;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  moved: boolean;
  /** Mehrere ausgewählte Geräte gemeinsam verschieben: Startpositionen */
  group?: { id: string; x: number; y: number }[];
}

/** Auswahlrahmen (Weltkoordinaten) */
interface BoxState {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Auswahl vor dem Aufziehen (bei Strg/Umschalt wird ergänzt) */
  base: string[];
}

/** Bereich an der Ecke unten rechts aufziehen */
interface ResizeState {
  id: string;
  sx: number;
  sy: number;
  w: number;
  h: number;
}

/** Zeilenhöhe und Innenabstand einer Notiz (Weltkoordinaten) */
const NOTE_LINE = 17;
const NOTE_PAD = 8;

interface PanState {
  sx: number;
  sy: number;
  ox: number;
  oy: number;
}

const STORAGE_ZOOM = 'packetviewer.zoom.v1';
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

export class Canvas {
  readonly svg: SVGSVGElement;
  /** Gruppe mit Zoom/Verschiebung; enthält alle Ebenen (Weltkoordinaten) */
  private readonly world = group('world');
  private readonly linkLayer = group('links');
  /** Port-Beschriftungen des Kabels unter der Maus – über den Geräten, damit Gerätetexte sie nicht verdecken */
  private readonly focusLayer = group('link-focus');
  private hoveredLink: string | null = null;
  private readonly overlay = group('overlay');
  private readonly devLayer = group('devices');
  /** Bereiche liegen ganz hinten (unter den Kabeln), Notizen über den Geräten */
  private readonly areaLayer = group('areas');
  private readonly noteLayer = group('notes');
  private resize: ResizeState | null = null;
  /** Notiz bzw. Bereich, dessen Text gerade bearbeitet wird */
  private editing: string | null = null;
  /** Beim Export: keine Auswahl-Hervorhebung zeichnen */
  private exporting = false;
  private readonly pktLayer = group('packets');
  private readonly zoomLabel: HTMLButtonElement;
  private drag: DragState | null = null;
  private box: BoxState | null = null;
  private pan: PanState | null = null;
  /**
   * Rechte Maustaste gedrückt: Ohne Bewegung öffnet das Loslassen das Kontextmenü, mit Bewegung wird die Ansicht
   * verschoben. Das contextmenu-Ereignis des Browsers kommt je nach System beim Drücken (macOS, Linux) oder Loslassen
   * (Windows) – es wird deshalb kurz nach einem Rechtsklick ignoriert.
   */
  private rightDown: { id: number; sx: number; sy: number; target: Element; panning: boolean } | null = null;
  private rightAt = -1e9;
  /** Aktive Zeiger (für Pinch-Zoom auf Touch-Geräten) */
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private mouse = { x: 0, y: 0 };
  private mouseInside = false;
  private menu: HTMLElement | null = null;
  private pktEmpty = true;
  /** Bildschirm = Welt · s + (x, y) */
  private zoom = { x: 0, y: 0, s: 1 };

  constructor(
    private readonly app: App,
    private readonly wrap: HTMLElement,
  ) {
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'net');
    this.world.append(this.areaLayer, this.linkLayer, this.overlay, this.devLayer, this.noteLayer, this.focusLayer, this.pktLayer);
    // Kabel unter der Maus nach vorn holen und seine Port-Beschriftungen über allem zeigen
    this.linkLayer.addEventListener('mouseover', (e) => {
      const g = (e.target as Element).closest('g.link');
      if (!g || g.parentNode !== this.linkLayer) return;
      if (g !== this.linkLayer.lastElementChild) this.linkLayer.append(g);
      this.hoveredLink = g.getAttribute('data-link');
      this.showFocus();
    });
    this.linkLayer.addEventListener('mouseout', (e) => {
      const to = e.relatedTarget as Element | null;
      if (to && to.closest('g.link')?.getAttribute('data-link') === this.hoveredLink) return;
      this.hoveredLink = null;
      this.showFocus();
    });
    this.svg.append(this.world);
    wrap.append(this.svg);

    this.zoomLabel = h('button', { class: 'zoom-level', title: t('canvas.zoom100'), onClick: () => this.resetZoom() });
    wrap.append(
      h(
        'div',
        { class: 'zoom-bar' },
        h('button', { title: t('canvas.zoomOut'), onClick: () => this.zoomBy(1 / 1.25) }, '−'),
        this.zoomLabel,
        h('button', { title: t('canvas.zoomIn'), onClick: () => this.zoomBy(1.25) }, '+'),
        h('button', { title: t('canvas.fitAll'), onClick: () => this.fit() }, '⤢'),
      ),
    );

    this.svg.addEventListener('pointerdown', (e) => this.onDown(e));
    this.svg.addEventListener('pointermove', (e) => this.onMove(e));
    this.svg.addEventListener('pointerup', (e) => this.onUp(e));
    this.svg.addEventListener('pointerleave', () => (this.mouseInside = false));
    this.svg.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // Maus: Menü kommt beim Loslassen der rechten Taste (onUp). Tastatur (Menütaste) oder langes Drücken: sofort.
      if (this.rightDown || performance.now() - this.rightAt < 600) return;
      this.onContext(e);
    });
    this.svg.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.svg.addEventListener('pointerenter', () => (this.mouseInside = true));
    this.svg.addEventListener('pointercancel', (e) => {
      this.pointers.delete(e.pointerId);
      this.drag = null;
      this.pan = null;
      this.rightDown = null;
    });
    this.svg.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.loadZoom();
    this.applyZoom();
  }

  /** Bildschirmkoordinaten relativ zur Arbeitsfläche */
  private screen(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Bildschirmrechteck eines Geräts (Symbol samt Beschriftung) oder null, falls nicht gezeichnet */
  deviceRect(id: string): DOMRect | null {
    const el = this.svg.querySelector(`g.dev[data-id="${CSS.escape(id)}"]`);
    return el ? el.getBoundingClientRect() : null;
  }

  /** Weltkoordinaten (Gerätepositionen) unter dem Mauszeiger */
  private point(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const p = this.screen(e);
    return { x: (p.x - this.zoom.x) / this.zoom.s, y: (p.y - this.zoom.y) / this.zoom.s };
  }

  // ---------- Zoom & Verschieben ----------

  private applyZoom(): void {
    const { x, y, s } = this.zoom;
    this.world.setAttribute('transform', `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${s.toFixed(4)})`);
    this.wrap.style.backgroundSize = `${20 * s}px ${20 * s}px`;
    this.wrap.style.backgroundPosition = `${x}px ${y}px`;
    this.zoomLabel.textContent = `${Math.round(s * 100)} %`;
  }

  private saveZoom(): void {
    storageSet(STORAGE_ZOOM, JSON.stringify(this.zoom));
  }

  private loadZoom(): void {
    const raw = storageGet(STORAGE_ZOOM);
    if (!raw) return;
    try {
      const z = JSON.parse(raw) as { x?: unknown; y?: unknown; s?: unknown };
      if (typeof z.x === 'number' && typeof z.y === 'number' && typeof z.s === 'number') {
        this.zoom = { x: z.x, y: z.y, s: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z.s)) };
      }
    } catch {
      /* ignorieren */
    }
  }

  /** Zoomt so, dass der Punkt (cx, cy) auf dem Bildschirm an derselben Stelle bleibt. */
  zoomAt(cx: number, cy: number, factor: number): void {
    const { x, y, s } = this.zoom;
    const ns = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s * factor));
    const wx = (cx - x) / s;
    const wy = (cy - y) / s;
    this.zoom = { x: cx - wx * ns, y: cy - wy * ns, s: ns };
    this.applyZoom();
    this.saveZoom();
  }

  /** Zoom um die Mitte der Arbeitsfläche */
  zoomBy(factor: number): void {
    const r = this.svg.getBoundingClientRect();
    this.zoomAt(r.width / 2, r.height / 2, factor);
  }

  resetZoom(): void {
    this.zoomBy(1 / this.zoom.s);
  }

  /** Nach dem Laden: nur einpassen, wenn Geräte außerhalb des sichtbaren Bereichs liegen (nie vergrößern). */
  fitIfNeeded(): void {
    const r = this.svg.getBoundingClientRect();
    const { x, y, s } = this.zoom;
    const outside = this.app.topo.devices.some((d) => {
      const sx = d.x * s + x;
      const sy = d.y * s + y;
      return sx < 40 || sy < 40 || sx > r.width - 40 || sy > r.height - 70;
    });
    if (outside) this.fit(1);
  }

  /** Alle Geräte einpassen */
  fit(maxScale = 2): void {
    const devs = this.app.topo.devices;
    const notes = this.app.topo.notes ?? [];
    const r = this.svg.getBoundingClientRect();
    if ((!devs.length && !notes.length) || r.width === 0) {
      this.zoom = { x: 0, y: 0, s: 1 };
    } else {
      // Notizen und Bereiche mit ihrer gezeichneten Größe und etwas Rand, damit ihre Kante nicht an der Seitenleiste klebt
      const PAD = 30;
      const boxes = notes.map((n) => this.noteBox(n));
      const xs = [...devs.flatMap((d) => [d.x - 60, d.x + 60]), ...boxes.flatMap((b) => [b.x - PAD, b.x + b.w + PAD])];
      const ys = [...devs.flatMap((d) => [d.y - 50, d.y + 80]), ...boxes.flatMap((b) => [b.y - PAD, b.y + b.h + PAD])];
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const s = Math.min(maxScale, Math.max(MIN_ZOOM, Math.min(r.width / (maxX - minX), r.height / (maxY - minY))));
      this.zoom = {
        s,
        x: (r.width - (maxX - minX) * s) / 2 - minX * s,
        y: (r.height - (maxY - minY) * s) / 2 - minY * s,
      };
    }
    this.applyZoom();
    this.saveZoom();
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.screen(e);
    if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      // Mausrad bzw. Touchpad-Pinch (ctrlKey) → zoomen
      const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      this.zoomAt(p.x, p.y, Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)));
    } else {
      // Touchpad horizontal wischen → verschieben
      this.zoom.x -= e.deltaX;
      this.applyZoom();
      this.saveZoom();
    }
  }

  private device(id: string): DeviceConfig | undefined {
    return this.app.topo.devices.find((d) => d.id === id);
  }

  private note(id: string): NoteConfig | undefined {
    return this.app.topo.notes?.find((n) => n.id === id);
  }

  /** Gerät oder Notiz/Bereich – beide haben x/y und lassen sich gleich verschieben */
  private item(id: string): { x: number; y: number } | undefined {
    return this.device(id) ?? this.note(id);
  }

  /** Notizen und Bereiche zeichnen; Notizen bekommen danach ihren Hintergrund in passender Größe */
  private renderNotes(): void {
    const notes = this.app.topo.notes ?? [];
    const sel = (n: NoteConfig) => (!this.exporting && this.app.selectionVisible && this.app.selection.has(n.id) ? ' selected' : '');
    const cls = (n: NoteConfig) => `c-${n.color ?? (n.kind === 'note' ? 'yellow' : 'blue')}${sel(n)}${this.editing === n.id ? ' editing' : ''}`;
    let areas = '';
    let texts = '';
    for (const n of notes) {
      if (n.kind === 'area') {
        const w = n.w ?? 260;
        const hh = n.h ?? 180;
        const title = n.text.split('\n')[0];
        areas += `<g class="area ${cls(n)}" data-note="${esc(n.id)}" transform="translate(${n.x},${n.y})">
          <rect class="area-bg" width="${w}" height="${hh}" rx="10"/>
          <rect class="area-hit" width="${w}" height="${hh}" rx="10"><title>${esc(t('canvas.areaTitle'))}</title></rect>
          ${title ? `<text class="area-title" x="12" y="22">${esc(title)}<title>${esc(t('canvas.areaTitle'))}</title></text>` : ''}
          ${sel(n) && !this.exporting ? `<rect class="area-grip" data-resize="${esc(n.id)}" x="${w - 12}" y="${hh - 12}" width="16" height="16" rx="3"><title>${esc(t('canvas.areaResize'))}</title></rect>` : ''}
        </g>`;
      } else {
        const lines = n.text.split('\n');
        texts += `<g class="note ${cls(n)}" data-note="${esc(n.id)}" data-lines="${lines.length}" transform="translate(${n.x},${n.y})">
          <title>${esc(t('canvas.noteTitle'))}</title>
          <rect class="note-bg" rx="4" width="${NOTE_PAD * 2 + 10 * Math.max(...lines.map((l) => l.length), 1)}" height="${lines.length * NOTE_LINE + 9}"/>
          <text class="note-text">${lines.map((l, i) => `<tspan x="${NOTE_PAD}" y="${18 + i * NOTE_LINE}">${esc(l) || ' '}</tspan>`).join('')}</text>
        </g>`;
      }
    }
    this.areaLayer.innerHTML = areas;
    this.noteLayer.innerHTML = texts;
    // Hintergrund an die tatsächliche Textbreite anpassen (Schätzung oben nur als Rückfall)
    for (const g of this.noteLayer.querySelectorAll<SVGGElement>('g.note')) {
      const text = g.querySelector<SVGTextElement>('text');
      const rect = g.querySelector('rect');
      try {
        const bb = text?.getBBox();
        if (bb && bb.width > 0 && rect) rect.setAttribute('width', String(Math.ceil(bb.width + NOTE_PAD * 2)));
      } catch {
        /* nicht gezeichnet (z. B. ausgeblendet) – Schätzung bleibt */
      }
    }
  }

  /** Größe einer Notiz bzw. eines Bereichs in Weltkoordinaten */
  private noteBox(n: NoteConfig): { x: number; y: number; w: number; h: number } {
    if (n.kind === 'area') return { x: n.x, y: n.y, w: n.w ?? 260, h: n.h ?? 180 };
    const rect = this.noteLayer.querySelector(`g.note[data-note="${CSS.escape(n.id)}"] rect`);
    return { x: n.x, y: n.y, w: Number(rect?.getAttribute('width')) || 120, h: Number(rect?.getAttribute('height')) || 26 };
  }

  // ---------- Zeichnen ----------

  render(): void {
    const { topo, view, tool } = this.app;
    const byId = new Map(topo.devices.map((d) => [d.id, d]));
    this.svg.classList.toggle('mode-delete', tool.kind === 'delete');
    this.svg.classList.toggle('mode-place', tool.kind === 'place');

    let s = this.wlanSvg(byId) + this.tunnelSvg();
    for (const l of topo.links) {
      const a = byId.get(l.a.device);
      const b = byId.get(l.b.device);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const frac = Math.min(0.45, 62 / len);
      const portText = (d: DeviceConfig, port: number) => {
        const p = d.ports[port];
        // Switch-Ports: VLAN bzw. Trunk mit anzeigen (VLAN 1 nur, wenn es weitere VLANs gibt)
        let suffix = '';
        if (isSwitching(d.type) && p) {
          const usesVlans = d.type === 'l3switch' || d.ports.some((x) => x.mode === 'trunk' || (x.vlan ?? 1) !== 1);
          if (p.mode === 'routed') suffix = '';
          else if (p.mode === 'trunk') suffix = ` · ${t('devices.trunk')}`;
          else if (usesVlans) suffix = ` · V${p.vlan ?? 1}`;
        }
        return (p?.name ?? '') + suffix;
      };
      const label = (d: DeviceConfig, port: number, tt: number) =>
        view.showPorts ? `<text class="port" x="${(a.x + dx * tt).toFixed(1)}" y="${(a.y + dy * tt).toFixed(1)}">${esc(portText(d, port))}</text>` : '';
      // Tooltip: welches Kabel steckt in welchem Port (auch wenn sich Beschriftungen überlappen)
      const cableTitle = `${a.name} ${portText(a, l.a.port)}  ↔  ${b.name} ${portText(b, l.b.port)}`;
      s += `<g class="link" data-link="${esc(l.id)}">
        <title>${esc(cableTitle)}</title>
        <line class="hit" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>
        <line class="wire" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>
        <circle class="led ${this.ledClass(a.id, l.a.port)}" cx="${(a.x + dx * frac * 0.62).toFixed(1)}" cy="${(a.y + dy * frac * 0.62).toFixed(1)}" r="3.5"><title>${esc(this.ledTitle(a.id, l.a.port))}</title></circle>
        <circle class="led ${this.ledClass(b.id, l.b.port)}" cx="${(b.x - dx * frac * 0.62).toFixed(1)}" cy="${(b.y - dy * frac * 0.62).toFixed(1)}" r="3.5"><title>${esc(this.ledTitle(b.id, l.b.port))}</title></circle>
        ${label(a, l.a.port, frac)}${label(b, l.b.port, 1 - frac)}
      </g>`;
    }
    this.linkLayer.innerHTML = s;
    this.showFocus(); // nach dem Neuzeichnen wieder an der aktuellen Stelle

    let d = '';
    for (const dev of topo.devices) {
      const lines = view.showIps ? ipLines(dev, !!topo.ipv6) : [];
      const macs = view.showMacs ? macLines(dev) : [];
      const title = [
        dev.name,
        ...dev.ports.filter((p) => p.ip).map((p) => `${p.name}: ${p.ip}/${p.mask}`),
        ...(topo.ipv6 ? macPorts(dev).flatMap((p) => [...(p.ip6 ? [`${p.name}: ${p.ip6}/${p.prefix6 ?? 64}`] : []), `${p.name}: ${linkLocal(p.mac)} (Link-Local)`]) : []),
        ...(view.showMacs ? macPorts(dev).map((p) => `${p.name}: MAC ${p.mac}`) : []),
      ].join('\n');
      const source = tool.kind === 'pdu' && tool.from === dev.id;
      const first = tool.kind === 'cable' && tool.first?.device === dev.id;
      const selected = !this.exporting && this.app.selectionVisible && this.app.selection.has(dev.id);
      d += `<g class="dev${source || first ? ' active' : ''}${selected ? ' selected' : ''}" data-id="${esc(dev.id)}" transform="translate(${dev.x},${dev.y})">
        <title>${esc(title)}</title>
        <rect class="halo" x="-38" y="-32" width="76" height="${76 + (lines.length + macs.length) * 13}" rx="8"/>
        ${deviceIcon(dev.type)}
        ${!this.exporting && this.app.hasBreakpoint(dev.id) ? `<g class="bp-badge"><title>${esc(t('canvas.breakpointBadge'))}</title><circle cx="-26" cy="-22" r="8"/><rect x="-29" y="-26" width="2.2" height="8"/><rect x="-24.8" y="-26" width="2.2" height="8"/></g>` : ''}
        <text class="name" y="36">${esc(dev.name)}</text>
        ${ipPlate([...lines, ...macs])}
        ${lines.map((l, i) => `<text class="ip" y="${50 + i * 13}">${esc(l)}</text>`).join('')}
        ${macs.map((l, i) => `<text class="ip mac" y="${50 + (lines.length + i) * 13}">${esc(l)}</text>`).join('')}
      </g>`;
    }
    this.devLayer.innerHTML = d;
    this.renderNotes();
    for (const c of [...this.svg.classList]) if (c.startsWith('tool-')) this.svg.classList.remove(c);
    this.svg.classList.add(`tool-${tool.kind}`);
    this.renderOverlay();
  }

  /**
   * Funkverbindungen (gestrichelt) und Reichweite der Access Points.
   * Die Reichweite erscheint, wenn ein Access Point oder ein WLAN-Gerät ausgewählt ist oder verschoben wird.
   */
  private wlanSvg(byId: Map<string, DeviceConfig>): string {
    const { topo } = this.app;
    if (!topo.devices.some((d) => d.type === 'ap')) return '';
    // Beim Ziehen schon die künftigen Verbindungen zeigen (übernommen wird beim Loslassen)
    const links = this.drag?.moved ? computeWlan(topo).links : this.app.engine.wlan.links;
    const focus = new Set<string>(this.app.selection); // auch Einzelauswahl (ohne Rahmen)
    if (this.drag?.moved) for (const id of this.drag.group?.map((g) => g.id) ?? [this.drag.id]) focus.add(id);
    const ssids = new Set<string>();
    for (const id of focus) {
      const d = byId.get(id);
      if (d?.wlan && d.type !== 'ap') ssids.add(d.wlan.ssid.trim());
    }
    let s = '';
    for (const ap of topo.devices) {
      if (ap.type !== 'ap' || !(focus.has(ap.id) || ssids.has(ap.wlan?.ssid.trim() ?? ''))) continue;
      s += `<circle class="wlan-range" cx="${ap.x}" cy="${ap.y}" r="${WLAN_RANGE}"><title>${esc(t('canvas.wlanRange', { ssid: ap.wlan?.ssid ?? '' }))}</title></circle>`;
    }
    for (const l of links) {
      const a = byId.get(l.a.device);
      const b = byId.get(l.b.device);
      if (!a || !b) continue;
      s += `<g class="link wireless"><line class="wave" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"><title>${esc(t('canvas.wlanLink', { a: a.name, b: b.name, ssid: b.wlan?.ssid ?? '' }))}</title></line></g>`;
    }
    return s;
  }

  /**
   * VPN-Tunnel zwischen zwei Routern: gebogene „Röhre“ über den Kabeln, mit Schloss in der Mitte.
   * Grau gestrichelt = eingerichtet, Aufbau läuft bzw. noch kein Verkehr; farbig = steht; rot = fehlgeschlagen.
   */
  /** Port-Beschriftungen des Kabels unter der Maus in die oberste Ebene kopieren */
  private showFocus(): void {
    const g = this.hoveredLink ? [...this.linkLayer.querySelectorAll('g.link')].find((x) => x.getAttribute('data-link') === this.hoveredLink) : undefined;
    if (!g) {
      this.hoveredLink = null;
      this.focusLayer.replaceChildren();
      return;
    }
    if (g !== this.linkLayer.lastElementChild) this.linkLayer.append(g);
    this.focusLayer.replaceChildren(...[...g.querySelectorAll('text.port')].map((x) => x.cloneNode(true)));
  }

  private tunnelSvg(): string {
    const { topo, engine } = this.app;
    const wanOf = (d: DeviceConfig) => d.ports[2]?.ip ?? '';
    const routers = topo.devices.filter((d) => d.type === 'router');
    const done = new Set<string>();
    let s = '';
    // Site-to-Site: zwischen zwei Routern
    for (const a of routers) {
      if (!a.vpn?.enabled || !a.vpn.peer) continue;
      const b = routers.find((r) => r !== a && wanOf(r) === a.vpn!.peer);
      if (!b) continue;
      const key = [a.id, b.id].sort().join('|');
      if (done.has(key)) continue;
      done.add(key);
      const states = [engine.device(a.id), engine.device(b.id)].map((x) => (x instanceof RouterDevice ? x.tunnel.state : 'down'));
      const state = states.includes('up') && states.every((x) => x === 'up' || !b.vpn?.enabled) ? 'up' : states.includes('failed') ? 'failed' : states.some((x) => x === 'connecting' || x === 'authenticating') ? 'building' : 'down';
      s += tunnelTube(cablePath(topo, a, b), state, tDyn(`canvas.tunnel.${state}`, { a: a.name, b: b.name }));
    }
    // End-to-Site: vom eingewählten Gerät zum Gateway (nur solange verbunden, im Aufbau oder gescheitert)
    for (const h of topo.devices) {
      const dev = engine.device(h.id);
      if (!(dev instanceof HostDevice)) continue;
      const c = dev.vpnClient;
      // Eingerichtet, aber nicht verbunden: graue Röhre zum Gateway aus dem Profil
      const gwIp = c.state === 'down' ? (h.vpnProfile?.gateway ?? '') : c.gateway;
      // Ohne VPN-Profil keine Röhre (sonst passt die leere Adresse auf jeden Router ohne WAN-IP)
      if (!gwIp) continue;
      const gw = routers.find((r) => wanOf(r) === gwIp);
      if (!gw) continue;
      const state = c.state === 'up' ? 'up' : c.state === 'failed' ? 'failed' : c.state === 'down' ? 'down' : 'building';
      s += tunnelTube(cablePath(topo, h, gw), state, tDyn(`canvas.tunnelRa.${state}`, { a: h.name, b: gw.name, ip: c.virtIp }));
    }
    return s;
  }

  /** LED-Farbe am Kabelende: Switch-Ports zeigen den STP-Zustand. */
  private ledClass(deviceId: string, port: number): string {
    const sim = switchPart(this.app.engine.device(deviceId));
    if (!sim) return 'fwd';
    const st = sim.portState(port);
    return st === 'forwarding' ? 'fwd' : st === 'learning' ? 'learn' : 'block';
  }

  private ledTitle(deviceId: string, port: number): string {
    const name = this.app.engine.device(deviceId)?.cfg.ports[port]?.name ?? '';
    const sim = switchPart(this.app.engine.device(deviceId));
    if (!sim || !sim.isL2(port)) return t('canvas.portActive', { port: name });
    // Ein Spanning Tree je VLAN: Trunks (oder Ports mehrerer VLANs) zeigen Rolle und Zustand pro VLAN
    const per = sim.portVlanStates(port);
    if (per.length > 1) return `${name}:\n${per.map((x) => `VLAN ${x.vlan}: ${ROLE_LABELS[x.role]} – ${STATE_LABELS[x.state]}`).join('\n')}`;
    return `${name}: ${ROLE_LABELS[sim.portRole(port)]} – ${STATE_LABELS[sim.portState(port)]}`;
  }

  private renderOverlay(): void {
    const t = this.app.tool;
    let from: DeviceConfig | undefined;
    if (t.kind === 'cable' && t.first) from = this.device(t.first.device);
    if (t.kind === 'pdu' && t.from) from = this.device(t.from);
    const b = this.box;
    const boxSvg = b
      ? `<rect class="select-box" x="${Math.min(b.x0, b.x1)}" y="${Math.min(b.y0, b.y1)}" width="${Math.abs(b.x1 - b.x0)}" height="${Math.abs(b.y1 - b.y0)}"/>`
      : '';
    this.overlay.innerHTML =
      (from ? `<line class="rubber${t.kind === 'pdu' ? ' pdu' : ''}" x1="${from.x}" y1="${from.y}" x2="${this.mouse.x}" y2="${this.mouse.y}"/>` : '') + boxSvg;
  }

  /**
   * Netzplan als eigenständiges SVG (für Arbeitsblätter): nur Geräte, Kabel und Beschriftungen –
   * ohne Pakete, Auswahl und Hilfslinien, zugeschnitten auf das Netz. null, wenn das Netz leer ist.
   */
  exportSvg(): { svg: string; width: number; height: number } | null {
    if (!this.app.topo.devices.length && !this.app.topo.notes?.length) return null;
    // Ohne Auswahl-Hervorhebung zeichnen, danach wieder wie vorher
    this.exporting = true;
    this.render();
    try {
      return this.buildExport();
    } finally {
      this.exporting = false;
      this.render();
    }
  }

  private buildExport(): { svg: string; width: number; height: number } {
    const clone = this.world.cloneNode(true) as SVGGElement;
    const src = [this.world, ...this.world.querySelectorAll('*')];
    const dst = [clone, ...clone.querySelectorAll('*')];
    src.forEach((el, i) => {
      const cs = getComputedStyle(el);
      dst[i].setAttribute('style', EXPORT_STYLES.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'));
    });
    clone.querySelectorAll('.packets, .overlay, .hit, .halo, .wlan-range, .area-hit, .area-grip, title').forEach((el) => el.remove());
    clone.removeAttribute('transform');
    // Ausschnitt: alles, was zu Geräten und Kabeln gehört, plus Rand
    const boxes = [this.areaLayer.getBBox(), this.linkLayer.getBBox(), this.devLayer.getBBox(), this.noteLayer.getBBox()].filter((b) => b.width || b.height);
    const pad = 24;
    const x = Math.floor(Math.min(...boxes.map((b) => b.x)) - pad);
    const y = Math.floor(Math.min(...boxes.map((b) => b.y)) - pad);
    const width = Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) - x + pad);
    const height = Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) - y + pad);
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim() || '#fff';
    const body = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}"><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${bg}"/>${body}</svg>`;
    return { svg, width, height };
  }

  renderPackets(items: { d: Delivery; p: number; raw?: number }[], waiting: WaitingPacket[] = []): void {
    if (items.length === 0 && waiting.length === 0 && this.pulses.length === 0 && this.drops.length === 0 && this.arrivals.length === 0 && this.pktEmpty) return;
    this.pktEmpty = items.length === 0 && waiting.length === 0 && this.pulses.length === 0 && this.drops.length === 0 && this.arrivals.length === 0;
    let s = '';
    // Wartende Pakete: in der Gerätemitte (dort, wo sie später losfliegen), leicht gestapelt, mit Sanduhr
    const stack = new Map<string, number>();
    for (const w of waiting) {
      const dev = this.device(w.device);
      if (!dev) continue;
      const n = stack.get(w.device) ?? 0;
      stack.set(w.device, n + 1);
      const x = dev.x + n * 4;
      const y = dev.y - n * 4;
      s += `<g class="pkt waiting" data-wait="${esc(w.key)}" transform="translate(${x},${y})">
        <title>${esc(t(w.vpn ? 'canvas.waitingVpn' : 'canvas.waitingArp', { summary: summarize(w.frame), hop: w.nextHop }))}</title>
        ${envelope(w.frame)}
        <circle cx="12" cy="-8" r="7" class="wait-badge"/>
        <text x="12" y="-4.5" class="wait-icon" text-anchor="middle">⏳</text>
      </g>`;
    }
    // Bei einem Broadcast-Sturm nicht tausende Umschläge zeichnen
    for (const { d, p, raw } of items.slice(0, 300)) {
      const a = this.device(d.from.device);
      const b = this.device(d.to.device);
      if (!a || !b) continue;
      const x = a.x + (b.x - a.x) * p;
      const y = a.y + (b.y - a.y) * p;
      // Neues Paket „ploppt“ aus dem Gerät: am Anfang klein, wächst schnell auf volle Größe
      const age = raw ?? 1;
      const scale = age < 0.15 ? 0.45 + (age / 0.15) * 0.55 : 1;
      s += `<g class="pkt" data-pkt="${d.id}" transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${scale.toFixed(3)})">
        <title>${esc(summarize(d.frame))}</title>
        ${envelope(d.frame)}
      </g>`;
    }
    // Verworfene Pakete: durchgestrichen am Gerät
    const now = performance.now();
    this.drops = this.drops.filter((dr) => dr.sticky || now - dr.start < DROP_MS);
    const dropStack = new Map<string, number>();
    for (const dr of this.drops) {
      const dev = this.device(dr.device);
      if (!dev) continue;
      const n = dropStack.get(dr.device) ?? 0;
      dropStack.set(dr.device, n + 1);
      const fade = dr.sticky ? 1 : Math.max(0, 1 - (now - dr.start) / DROP_MS);
      s += `<g class="pkt dropped" data-drop="${dr.key}" opacity="${(0.9 * fade).toFixed(2)}" transform="translate(${dev.x + 18 + n * 5},${dev.y - 20 - n * 5}) scale(0.85)">
        <title>${esc(`${t('canvas.droppedAt', { device: dev.name, reason: dr.reason })}\n${summarize(dr.frame)}`)}</title>
        ${envelope(dr.frame)}
        <path d="M-14 -10 L14 10 M-14 10 L14 -10" stroke="#d32f2f" stroke-width="3" stroke-linecap="round"/>
      </g>`;
    }
    // Angekommene Pakete: bleiben eine Weile am Ziel liegen (Simulation: bis zum nächsten Schritt) und lassen sich anklicken
    this.arrivals = this.arrivals.filter((ar) => ar.sticky || now - ar.start < ARRIVE_MS);
    const arriveStack = new Map<string, number>();
    for (const ar of this.arrivals) {
      const dev = this.device(ar.device);
      if (!dev) continue;
      const stackKey = ar.right ? `${ar.device}|r` : ar.device;
      const n = arriveStack.get(stackKey) ?? 0;
      arriveStack.set(stackKey, n + 1);
      // erst voll sichtbar, im letzten Drittel ausblenden
      const age = (now - ar.start) / ARRIVE_MS;
      const fade = ar.sticky ? 1 : Math.min(1, Math.max(0, (1 - age) * 3));
      // VPN-Tunnelende: kein Haken (das innere Paket ist nicht am Ziel), sondern Schloss zu bzw. auf
      const badge =
        ar.kind === 'arrived'
          ? `<circle cx="12" cy="-8" r="6.5" class="arrive-badge"/>
        <path d="M8.8 -8 L11 -5.6 L15.2 -10.4" class="arrive-check"/>`
          : `<circle cx="12" cy="-8" r="7" class="vpn-badge"/>
        <text x="12" y="-4.6" class="vpn-icon" text-anchor="middle">${ar.kind === 'encrypt' ? '🔒' : '🔓'}</text>`;
      const what = ar.kind === 'arrived' ? t('canvas.arrivedAt', { device: dev.name }) : ar.kind === 'encrypt' ? t('canvas.encryptedAt', { device: dev.name }) : dev.type === 'router' ? t('canvas.decryptedAt', { device: dev.name }) : t('canvas.decryptedHost', { device: dev.name });
      s += `<g class="pkt arrived ${ar.kind}" data-arrive="${ar.key}" opacity="${(0.95 * fade).toFixed(2)}" transform="translate(${ar.right ? dev.x + 22 + n * 5 : dev.x - 20 - n * 5},${dev.y - 20 - n * 5}) scale(0.85)">
        <title>${esc(`${what}\n${summarize(ar.frame)}`)}</title>
        ${envelope(ar.frame)}
        ${badge}
      </g>`;
    }
    // Empfangs-Ringe
    this.pulses = this.pulses.filter((pl) => now - pl.start < PULSE_MS);
    for (const pl of this.pulses) {
      const dev = this.device(pl.device);
      if (!dev) continue;
      const k = (now - pl.start) / PULSE_MS;
      s += `<circle class="pulse" cx="${dev.x}" cy="${dev.y}" r="${(14 + k * 26).toFixed(1)}" stroke="${pl.color}" opacity="${(1 - k).toFixed(2)}"/>`;
    }
    this.pktLayer.innerHTML = s;
  }

  private pulses: { device: string; color: string; start: number }[] = [];
  private arrivals: { key: string; device: string; frame: Frame; logId?: number; start: number; sticky: boolean; kind: ArrivalKind; right?: boolean }[] = [];
  private arriveSeq = 0;

  /** Paket ist beim eigentlichen Ziel angekommen: noch eine Weile am Gerät zeigen. sticky = bis zum nächsten Schritt. */
  /** right: rechts neben dem Gerät (z. B. das ausgepackte innere Paket neben dem ESP-Umschlag am VPN-Client) */
  markArrived(device: string, frame: Frame, sticky: boolean, kind: ArrivalKind = 'arrived', right = false): void {
    this.arrivals.push({ key: `a${++this.arriveSeq}`, device, frame, start: performance.now(), sticky, kind, right });
    if (this.arrivals.length > 40) this.arrivals.splice(0, this.arrivals.length - 40);
    this.pktEmpty = false;
  }

  clearArrivals(): void {
    this.arrivals = [];
  }

  /** Entfernt die bis zum nächsten Schritt stehenden Markierungen (angekommen und verworfen); ausblendende bleiben. */
  clearSticky(): void {
    if (!this.drops.some((d) => d.sticky) && !this.arrivals.some((a) => a.sticky)) return;
    this.drops = this.drops.filter((d) => !d.sticky);
    this.arrivals = this.arrivals.filter((a) => !a.sticky);
    this.pktEmpty = false;
  }

  arrivalInfo(key: string): { device: string; frame: Frame } | undefined {
    return this.arrivals.find((a) => a.key === key);
  }
  private drops: { key: string; device: string; frame: Frame; reason: string; start: number; sticky: boolean }[] = [];
  private dropSeq = 0;

  /** Paket wurde beim Empfänger verworfen: durchgestrichen am Gerät zeigen. sticky = bis zum nächsten Schritt stehen lassen. */
  markDrop(device: string, frame: Frame, reason: string, sticky: boolean): void {
    this.drops.push({ key: `d${++this.dropSeq}`, device, frame, reason, start: performance.now(), sticky });
    if (this.drops.length > 60) this.drops.splice(0, this.drops.length - 60);
    this.pktEmpty = false;
  }

  clearDrops(): void {
    this.drops = [];
  }

  dropInfo(key: string): { device: string; frame: Frame; reason: string } | undefined {
    return this.drops.find((d) => d.key === key);
  }

  /** Kurzer Ring am Gerät: Paket ist angekommen und wurde verarbeitet. */
  pulse(device: string, frame: Frame): void {
    if (this.pulses.some((p) => p.device === device && performance.now() - p.start < 50)) return;
    this.pulses.push({ device, color: frameColor(frame), start: performance.now() });
    this.pktEmpty = false;
  }

  hasPulses(): boolean {
    return this.pulses.length > 0;
  }

  // ---------- Interaktion ----------

  private onDown(e: PointerEvent): void {
    this.closeMenu();
    this.pointers.set(e.pointerId, this.screen(e));
    if (this.pointers.size === 2) {
      // Zwei Finger: Pinch-Zoom starten, laufende Aktionen abbrechen
      this.drag = null;
      this.pan = null;
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      return;
    }
    // Rechte Maustaste: Klick = Kontextmenü (beim Loslassen), Ziehen = Ansicht verschieben (onMove)
    if (e.button === 2) {
      this.pointers.delete(e.pointerId);
      const p = this.screen(e);
      this.rightDown = { id: e.pointerId, sx: p.x, sy: p.y, target: e.target as Element, panning: false };
      this.rightAt = performance.now();
      this.svg.setPointerCapture(e.pointerId);
      return;
    }
    const pt = this.point(e);
    const target = e.target as Element;
    // Mittlere Maustaste: in jedem Werkzeug verschieben
    if (e.button === 1) {
      e.preventDefault();
      this.startPan(e);
      return;
    }
    const dropEl = target.closest('[data-drop]');
    if (dropEl) {
      const info = this.dropInfo(dropEl.getAttribute('data-drop') ?? '');
      if (info) this.app.showDropped(info, { x: e.clientX, y: e.clientY });
      return;
    }
    const arriveEl = target.closest('[data-arrive]');
    if (arriveEl) {
      const info = this.arrivalInfo(arriveEl.getAttribute('data-arrive') ?? '');
      if (info) this.app.showArrived(info, { x: e.clientX, y: e.clientY });
      return;
    }
    const waitEl = target.closest('[data-wait]');
    if (waitEl) {
      this.app.selectWaiting(waitEl.getAttribute('data-wait') ?? '', { x: e.clientX, y: e.clientY });
      return;
    }
    const pkt = target.closest('[data-pkt]');
    if (pkt) {
      this.app.selectPacket(Number(pkt.getAttribute('data-pkt')), { x: e.clientX, y: e.clientY });
      return;
    }
    const devId = target.closest('[data-id]')?.getAttribute('data-id') ?? null;
    const linkId = target.closest('[data-link]')?.getAttribute('data-link') ?? null;
    const noteId = target.closest('[data-note]')?.getAttribute('data-note') ?? null;
    const tool = this.app.tool;
    switch (tool.kind) {
      case 'place':
        if (!devId && !noteId) this.app.placeDevice(tool.type, pt.x, pt.y);
        return;
      case 'delete':
        if (devId) this.app.deleteDevice(devId);
        else if (noteId) this.app.deleteNote(noteId);
        else if (linkId) this.app.deleteLink(linkId);
        return;
      case 'cable':
        if (devId) this.cableClick(devId, e.clientX, e.clientY, e.shiftKey);
        else if (tool.first) this.app.setTool({ kind: 'cable' });
        return;
      case 'pdu':
        if (devId) this.app.pduClick(devId);
        else if (tool.from) this.app.setTool({ kind: 'pdu', v6: tool.v6 });
        return;
      case 'select': {
        // Bereich an der Ecke aufziehen
        const resizeId = target.closest('[data-resize]')?.getAttribute('data-resize');
        const area = resizeId ? this.note(resizeId) : undefined;
        if (area) {
          this.resize = { id: area.id, sx: pt.x, sy: pt.y, w: area.w ?? 260, h: area.h ?? 180 };
          this.svg.setPointerCapture(e.pointerId);
          return;
        }
        const itemId = devId ?? noteId;
        if (!itemId) {
          // Touch oder Alt + Ziehen: Ansicht verschieben
          if (e.pointerType === 'touch' || e.altKey) {
            this.startPan(e);
            return;
          }
          // Ziehen auf freier Fläche: Auswahlrahmen (Strg/Umschalt: zur Auswahl hinzufügen)
          const additive = e.shiftKey || e.ctrlKey || e.metaKey;
          this.box = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, base: additive ? [...this.app.selection] : [] };
          if (!additive && this.app.selection.size) this.app.setSelection([]);
          this.svg.setPointerCapture(e.pointerId);
          return;
        }
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          // Strg/Umschalt + Klick: Gerät bzw. Notiz zur Auswahl hinzufügen oder entfernen
          this.app.toggleSelected(itemId);
          return;
        }
        const d = this.item(itemId);
        if (!d) return;
        const sel = this.app.selection;
        const group =
          sel.has(itemId) && sel.size > 1
            ? [...this.app.topo.devices, ...(this.app.topo.notes ?? [])].filter((x) => sel.has(x.id)).map((x) => ({ id: x.id, x: x.x, y: x.y }))
            : undefined;
        if (!group && sel.size && !(noteId && sel.has(noteId))) this.app.setSelection([]);
        this.drag = { id: itemId, dx: pt.x - d.x, dy: pt.y - d.y, sx: pt.x, sy: pt.y, moved: false, group };
        this.svg.setPointerCapture(e.pointerId);
      }
    }
  }

  private startPan(e: PointerEvent): void {
    const p = this.screen(e);
    this.pan = { sx: p.x, sy: p.y, ox: this.zoom.x, oy: this.zoom.y };
    this.svg.classList.add('panning');
    this.svg.setPointerCapture(e.pointerId);
  }

  /** Geräte (Mittelpunkt) sowie Notizen und Bereiche (ganz) im Auswahlrahmen */
  private devicesInBox(b: BoxState): string[] {
    const [x0, x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
    const [y0, y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
    const devs = this.app.topo.devices.filter((d) => d.x >= x0 && d.x <= x1 && d.y >= y0 && d.y <= y1).map((d) => d.id);
    const notes = (this.app.topo.notes ?? [])
      .filter((n) => {
        const r = this.noteBox(n);
        return r.x >= x0 && r.x + r.w <= x1 && r.y >= y0 && r.y + r.h <= y1;
      })
      .map((n) => n.id);
    return [...devs, ...notes];
  }

  /** Mausposition in Weltkoordinaten, falls die Maus über der Arbeitsfläche ist (z. B. zum Einfügen) */
  pointerWorld(): { x: number; y: number } | null {
    return this.mouseInside ? { ...this.mouse } : null;
  }

  private onMove(e: PointerEvent): void {
    this.mouseInside = true;
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, this.screen(e));
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0 && dist > 0) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / this.pinchDist);
      this.pinchDist = dist;
      return;
    }
    const pt = this.point(e);
    this.mouse = pt;
    const rd = this.rightDown;
    if (rd && rd.id === e.pointerId && !rd.panning) {
      const p = this.screen(e);
      if (Math.hypot(p.x - rd.sx, p.y - rd.sy) > 4) {
        // Ab ein paar Pixeln Bewegung: verschieben statt Kontextmenü (Startpunkt = Drückpunkt, damit nichts springt)
        rd.panning = true;
        this.pan = { sx: rd.sx, sy: rd.sy, ox: this.zoom.x, oy: this.zoom.y };
        this.svg.classList.add('panning');
      }
    }
    if (this.pan) {
      const p = this.screen(e);
      this.zoom.x = this.pan.ox + (p.x - this.pan.sx);
      this.zoom.y = this.pan.oy + (p.y - this.pan.sy);
      this.applyZoom();
    } else if (this.resize) {
      const r = this.resize;
      const n = this.note(r.id);
      if (n) {
        n.w = Math.round(Math.max(AREA_MIN.w, r.w + pt.x - r.sx));
        n.h = Math.round(Math.max(AREA_MIN.h, r.h + pt.y - r.sy));
        this.renderNotes();
      }
    } else if (this.box) {
      this.box.x1 = pt.x;
      this.box.y1 = pt.y;
      // Schon beim Ziehen zeigen, was ausgewählt wird
      this.app.setSelection([...this.box.base, ...this.devicesInBox(this.box)]);
    } else if (this.drag) {
      const dr = this.drag;
      if (!dr.moved && Math.hypot(pt.x - dr.sx, pt.y - dr.sy) > 4 / this.zoom.s) dr.moved = true;
      if (dr.moved) {
        if (dr.group) {
          const ddx = Math.round(pt.x - dr.sx);
          const ddy = Math.round(pt.y - dr.sy);
          for (const g of dr.group) {
            const x = this.item(g.id);
            if (x) {
              x.x = g.x + ddx;
              x.y = g.y + ddy;
            }
          }
        } else {
          const d = this.item(dr.id);
          if (!d) return;
          d.x = Math.round(pt.x - dr.dx);
          d.y = Math.round(pt.y - dr.dy);
        }
        this.render();
      }
    } else if ((this.app.tool.kind === 'cable' && this.app.tool.first) || (this.app.tool.kind === 'pdu' && this.app.tool.from)) {
      this.renderOverlay();
    }
  }

  private onUp(e: PointerEvent): void {
    const rd = this.rightDown;
    if (rd && rd.id === e.pointerId) {
      this.rightDown = null;
      this.rightAt = performance.now();
      if (!rd.panning) {
        this.onContext({ target: rd.target, clientX: e.clientX, clientY: e.clientY, preventDefault: () => {} });
        return;
      }
    }
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinchDist = 0;
    if (this.pan) {
      this.pan = null;
      this.svg.classList.remove('panning');
      this.saveZoom();
      return;
    }
    if (this.resize) {
      this.resize = null;
      this.app.notesChanged();
      return;
    }
    const b = this.box;
    if (b) {
      this.box = null;
      this.app.setSelection([...b.base, ...this.devicesInBox(b)]);
      this.renderOverlay();
      return;
    }
    const dr = this.drag;
    if (!dr) return;
    this.drag = null;
    if (dr.moved) this.app.deviceMoved();
    else if (this.note(dr.id)) {
      // Klick auf eine Notiz: auswählen (Entf löscht sie, Doppelklick bearbeitet den Text)
      if (!(this.app.selection.has(dr.id) && this.app.selection.size === 1)) this.app.setSelection([dr.id]);
    } else {
      // Klick auf ein Gerät: auswählen (Entf löscht es) und Konfiguration öffnen
      this.app.setSelection([dr.id], false);
      this.app.dialog.open(dr.id);
    }
  }

  /** Automatische Portwahl: erster freier Port; Router → Internet über WAN, sonst zuerst die LAN-Ports */
  private autoPort(dev: DeviceConfig, other: DeviceConfig | undefined, free: number[]): number {
    if (dev.type === 'router') {
      const wan = dev.ports.findIndex((p) => p.name === 'WAN');
      if (other?.type === 'internet' && free.includes(wan)) return wan;
      const lan = free.find((i) => i !== wan);
      return lan ?? free[0];
    }
    return free[0];
  }

  private cableClick(id: string, clientX: number, clientY: number, manual = false): void {
    const dev = this.device(id);
    if (!dev) return;
    const free = freePorts(this.app.topo, dev);
    if (free.length === 0) {
      this.app.toast(t('canvas.noFreePort', { name: dev.name }));
      return;
    }
    const choose = (port: number) => {
      const tool = this.app.tool;
      if (tool.kind !== 'cable') return;
      if (!tool.first) {
        this.app.setTool({ kind: 'cable', first: { device: id, port } });
      } else {
        const err = this.app.connectPorts(tool.first, { device: id, port });
        if (err) this.app.toast(err);
        this.app.setTool({ kind: 'cable' });
      }
    };
    const tool = this.app.tool;
    const firstDev = tool.kind === 'cable' && tool.first ? this.device(tool.first.device) : undefined;
    if (manual && dev.ports.filter(isPhysical).length > 1) {
      this.showPortMenu(dev, free, clientX, clientY, choose);
      return;
    }
    if (tool.kind === 'cable' && tool.first && firstDev) {
      // Zweiter Klick: jetzt ist der Partner bekannt → für beide Seiten den passenden Port wählen
      const firstFree = freePorts(this.app.topo, firstDev);
      const p1 = tool.first.port >= 0 && firstFree.includes(tool.first.port) && !tool.first.auto ? tool.first.port : this.autoPort(firstDev, dev, firstFree);
      const err = this.app.connectPorts({ device: firstDev.id, port: p1 }, { device: id, port: this.autoPort(dev, firstDev, free) });
      if (err) this.app.toast(err);
      this.app.setTool({ kind: 'cable' });
      return;
    }
    this.app.setTool({ kind: 'cable', first: { device: id, port: this.autoPort(dev, undefined, free), auto: true } });
  }

  private showPortMenu(dev: DeviceConfig, free: number[], clientX: number, clientY: number, choose: (port: number) => void): void {
    this.closeMenu();
    const r = this.wrap.getBoundingClientRect();
    const menu = h(
      'div',
      { class: 'port-menu' },
      h('div', { class: 'menu-title' }, t('canvas.choosePort', { name: dev.name })),
      ...dev.ports.map((p, i) => {
        if (!isPhysical(p)) return null; // Subinterfaces und VLAN-Schnittstellen sind keine Steckplätze
        const used = !free.includes(i);
        return h(
          'button',
          {
            disabled: used,
            onClick: () => {
              this.closeMenu();
              choose(i);
            },
          },
          p.name + (used ? t('canvas.portUsed') : ''),
        );
      }),
    );
    const height = 34 + dev.ports.filter(isPhysical).length * 31;
    menu.style.left = `${Math.max(4, Math.min(clientX - r.left + 10, r.width - 170))}px`;
    menu.style.top = `${Math.max(4, Math.min(clientY - r.top + 10, r.height - height - 4))}px`;
    this.wrap.append(menu);
    this.menu = menu;
  }

  /**
   * „Anschluss ändern“: erst das Kabel wählen (bei mehreren), dann den neuen Port an diesem Gerät.
   * Das andere Ende des Kabels bleibt unverändert.
   */
  private changePortMenu(dev: DeviceConfig, clientX: number, clientY: number): void {
    const topo = this.app.topo;
    const links = topo.links.filter((l) => l.a.device === dev.id || l.b.device === dev.id);
    const pick = (linkId: string) => {
      const free = freePorts(topo, dev);
      if (!free.length) {
        this.app.toast(t('canvas.noFreePort', { name: dev.name }));
        return;
      }
      this.showPortMenu(dev, free, clientX, clientY, (port) => this.app.moveLinkPort(linkId, dev.id, port));
    };
    if (links.length === 1) {
      pick(links[0].id);
      return;
    }
    this.closeMenu();
    const r = this.wrap.getBoundingClientRect();
    const menu = h(
      'div',
      { class: 'port-menu ctx-menu' },
      h('div', { class: 'menu-title' }, t('canvas.whichCable', { name: dev.name })),
      ...links.map((l) => {
        const [mine, other] = l.a.device === dev.id ? [l.a, l.b] : [l.b, l.a];
        const peer = this.device(other.device);
        return h(
          'button',
          { onClick: () => (this.closeMenu(), pick(l.id)) },
          t('canvas.cableTo', { port: dev.ports[mine.port]?.name ?? '?', peer: peer?.name ?? '?', peerPort: peer?.ports[other.port]?.name ?? '?' }),
        );
      }),
    );
    const height = 34 + links.length * 31;
    menu.style.left = `${Math.max(4, Math.min(clientX - r.left + 10, r.width - 220))}px`;
    menu.style.top = `${Math.max(4, Math.min(clientY - r.top + 10, r.height - height - 4))}px`;
    this.wrap.append(menu);
    this.menu = menu;
  }

  /** Rechtsklick: Konfigurieren, Kopieren, Löschen (Gerät, Auswahl oder Verbindung), Einfügen */
  private onContext(e: Pick<MouseEvent, 'target' | 'clientX' | 'clientY' | 'preventDefault'>): void {
    e.preventDefault();
    this.closeMenu();
    // Gerät, Verbindung oder Paket „in der Hand“: Rechtsklick legt das Werkzeug ab und wechselt zur Auswahl
    if (this.app.tool.kind !== 'select') {
      this.app.setTool({ kind: 'select' });
      return;
    }
    const target = e.target as Element;
    const devId = target.closest('[data-id]')?.getAttribute('data-id') ?? null;
    const linkId = target.closest('[data-link]')?.getAttribute('data-link') ?? null;
    const noteId = target.closest('[data-note]')?.getAttribute('data-note') ?? null;
    const app = this.app;
    const btn = (label: string, run: () => void, cls = '') =>
      h('button', { class: cls, onClick: () => (this.closeMenu(), run()) }, label);
    const entries: HTMLElement[] = [];
    const note = noteId ? this.note(noteId) : undefined;
    if (note) {
      const multi = app.selection.has(note.id) && app.selection.size > 1;
      entries.push(h('div', { class: 'menu-title' }, multi ? t('canvas.selectedCount', { n: app.selection.size }) : t(note.kind === 'area' ? 'canvas.area' : 'canvas.note')));
      if (!multi) entries.push(btn(t('canvas.editText'), () => this.editNote(note.id)));
      entries.push(
        h(
          'div',
          { class: 'note-colors', role: 'group', 'aria-label': t('canvas.noteColor') },
          ...NOTE_COLORS.map((c) =>
            h('button', {
              class: `swatch c-${c}${(note.color ?? (note.kind === 'note' ? 'yellow' : 'blue')) === c ? ' active' : ''}`,
              title: t(`canvas.colors.${c}`),
              'aria-label': t(`canvas.colors.${c}`),
              onClick: () => (this.closeMenu(), app.setNoteColor(multi ? [...app.selection] : [note.id], c)),
            }),
          ),
        ),
      );
      entries.push(btn(multi ? t('canvas.deleteMany', { n: app.selection.size }) : t('canvas.delete'), () => (multi ? app.deleteSelection() : app.deleteNote(note.id)), 'danger'));
    } else if (devId) {
      const dev = this.device(devId);
      const multi = app.selection.has(devId) && app.selection.size > 1;
      entries.push(h('div', { class: 'menu-title' }, multi ? t('canvas.selectedCount', { n: app.selection.size }) : dev?.name ?? ''));
      if (!multi) entries.push(btn(t('canvas.configure'), () => app.dialog.open(devId)));
      // Kabel an diesem Gerät auf einen anderen Port umstecken
      if (!multi && dev && app.topo.links.some((l) => l.a.device === devId || l.b.device === devId)) {
        entries.push(btn(t('canvas.changePort'), () => this.changePortMenu(dev, e.clientX, e.clientY)));
      }
      // Einfaches Paket: Quelle wählen bzw. – wenn schon eine Quelle gewählt ist – dieses Gerät als Ziel
      const tool = app.tool;
      if (!multi && tool.kind === 'pdu' && tool.from && tool.from !== devId) {
        entries.push(btn(t('canvas.pingHere', { from: this.device(tool.from)?.name ?? '' }), () => app.pduClick(devId)));
      } else if (!multi && app.canSendPdu(devId)) {
        entries.push(btn(t('canvas.pingFrom'), () => app.startPduFrom(devId)));
      }
      // Schnell ein Netz aufbauen: freie statische Adresse(n) aus 192.168.1.0/24
      const ids = multi ? [...app.selection] : [devId];
      const quick = app.quickIpTargets(ids);
      if (quick.length) {
        entries.push(btn(quick.length > 1 ? t('canvas.quickIpMany', { n: quick.length, net: QUICK_PREFIX }) : t('canvas.quickIp', { net: QUICK_PREFIX }), () => app.quickIp(ids)));
      }
      // Alle Endgeräte im Netz ohne Adresse auf einmal (nur, wenn das mehr sind als die gewählten)
      const noIp = app.noIpTargets();
      if (noIp.length && noIp.some((d) => !ids.includes(d.id))) {
        entries.push(btn(t('canvas.quickIpAll', { n: noIp.length }), () => app.quickIp(noIp.map((d) => d.id))));
      }
      // Breakpoint: Simulation hält an, sobald ein sichtbares Paket dieses Gerät erreicht
      if (!multi) {
        entries.push(btn(app.hasBreakpoint(devId) ? t('canvas.breakpointRemove') : t('canvas.breakpointSet'), () => app.toggleBreakpoint(devId)));
        if (app.breakpoints.size > 1 || (app.breakpoints.size === 1 && !app.hasBreakpoint(devId))) {
          entries.push(btn(t('canvas.breakpointClearAll', { n: app.breakpoints.size }), () => app.clearBreakpoints()));
        }
      }
      entries.push(
        btn(t('canvas.copy'), () => {
          if (!multi) app.setSelection([devId], false);
          app.copySelection();
        }),
      );
      // Mehrere Geräte: Bereich drumherum (z. B. „Verwaltung“)
      if (multi) entries.push(btn(t('canvas.areaAround'), () => this.areaAround([...app.selection])));
      entries.push(
        btn(multi ? t('canvas.deleteMany', { n: app.selection.size }) : t('canvas.delete'), () => (multi ? app.deleteSelection() : app.deleteDevice(devId)), 'danger'),
      );
    } else if (linkId) {
      entries.push(h('div', { class: 'menu-title' }, t('canvas.link')), btn(t('canvas.deleteLink'), () => app.deleteLink(linkId), 'danger'));
    } else {
      // Freie Fläche: Notiz oder Bereich an dieser Stelle, ggf. Einfügen
      const pt = this.point(e);
      entries.push(btn(t('canvas.addNote'), () => app.addNote('note', pt.x, pt.y)));
      entries.push(btn(t('canvas.addArea'), () => app.addNote('area', pt.x, pt.y)));
      if (app.hasClipboard()) entries.push(btn(t('canvas.pasteHere'), () => app.paste()));
    }
    const r = this.wrap.getBoundingClientRect();
    const menu = h('div', { class: 'port-menu ctx-menu' }, ...entries);
    menu.style.left = `${Math.max(4, Math.min(e.clientX - r.left + 4, r.width - 200))}px`;
    menu.style.top = `${Math.max(4, Math.min(e.clientY - r.top + 4, r.height - 40 * entries.length - 8))}px`;
    this.wrap.append(menu);
    this.menu = menu;
  }

  closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  // ---------- Notizen und Bereiche ----------

  /** Doppelklick: Notiz/Bereich bearbeiten, auf freier Fläche eine neue Notiz anlegen */
  private onDblClick(e: MouseEvent): void {
    if (this.app.tool.kind !== 'select' || e.altKey) return;
    // Der erste Klick hat ggf. neu gezeichnet (Auswahl) – das Ziel des Doppelklicks ist dann veraltet
    const target = document.elementFromPoint(e.clientX, e.clientY) ?? (e.target as Element);
    if (!this.svg.contains(target)) return;
    const noteId = target.closest('[data-note]')?.getAttribute('data-note');
    if (noteId) {
      this.editNote(noteId);
      return;
    }
    if (target.closest('[data-id], [data-link], [data-pkt], [data-drop], [data-arrive], [data-wait], .link')) return;
    const pt = this.point(e);
    this.app.addNote('note', pt.x - NOTE_PAD, pt.y - 14);
  }

  /** Bereich um die Geräte (samt Beschriftung) mit Platz für den Titel */
  private areaAround(ids: string[]): void {
    let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
    for (const id of ids) {
      const d = this.device(id);
      const g = this.devLayer.querySelector<SVGGElement>(`g.dev[data-id="${CSS.escape(id)}"]`);
      if (!d) continue;
      let bb = { x: -40, y: -32, width: 80, height: 80 };
      try {
        if (g) bb = g.getBBox();
      } catch {
        /* Schätzung */
      }
      const r = { x0: d.x + bb.x, y0: d.y + bb.y, x1: d.x + bb.x + bb.width, y1: d.y + bb.y + bb.height };
      box = box ? { x0: Math.min(box.x0, r.x0), y0: Math.min(box.y0, r.y0), x1: Math.max(box.x1, r.x1), y1: Math.max(box.y1, r.y1) } : r;
    }
    if (!box) return;
    const pad = 16;
    const x = box.x0 - pad;
    const y = box.y0 - pad - 26; // Platz für den Titel
    this.app.addNote('area', x, y, { w: box.x1 - box.x0 + 2 * pad, h: box.y1 - y + pad });
  }

  /**
   * Text direkt im Netzplan bearbeiten: Notiz mehrzeilig (Umschalt+Enter = neue Zeile), Bereich einzeilig.
   * Enter oder Klick daneben übernimmt, Esc bricht ab. Eine neue, leer gelassene Notiz verschwindet wieder.
   */
  editNote(id: string, isNew = false): void {
    const n = this.note(id);
    if (!n) return;
    this.closeMenu();
    this.wrap.querySelector('.note-editor')?.dispatchEvent(new Event('blur'));
    const area = n.kind === 'area';
    const { x: zx, y: zy, s } = this.zoom;
    const el = area ? h('input', { class: 'note-editor area', type: 'text' }) : h('textarea', { class: 'note-editor', rows: 1, spellcheck: false });
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    input.value = n.text;
    input.placeholder = t(area ? 'canvas.areaPlaceholder' : 'canvas.notePlaceholder');
    input.style.fontSize = `${(area ? 14 : 13) * s}px`;
    input.style.left = `${(n.x + (area ? 6 : 0)) * s + zx}px`;
    input.style.top = `${(n.y + (area ? 5 : 0)) * s + zy}px`;
    if (area) input.style.width = `${Math.max(120, (n.w ?? 260) - 12) * s}px`;
    const grow = () => {
      if (area || !(input instanceof HTMLTextAreaElement)) return;
      const lines = input.value.split('\n');
      input.rows = lines.length;
      input.style.width = `${Math.max(12, ...lines.map((l) => l.length + 2))}ch`;
    };
    grow();
    this.editing = id;
    this.renderNotes();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      input.remove();
      this.editing = null;
      this.app.noteEdited(id, save ? input.value : null, isNew);
    };
    input.addEventListener('input', grow);
    input.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      ke.stopPropagation(); // keine Tastenkürzel der App (Entf, Leertaste …) beim Tippen
      if (ke.key === 'Escape') {
        ke.preventDefault();
        finish(false);
      } else if (ke.key === 'Enter' && (area || !ke.shiftKey)) {
        ke.preventDefault();
        finish(true);
      }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.wrap.append(input);
    input.focus();
    input.select();
  }
}

const PULSE_MS = 450;
const DROP_MS = 1200;
/** So lange bleibt ein angekommenes Paket im Echtzeitmodus am Ziel sichtbar */
const ARRIVE_MS = 2500;

/** Umschlag in der Protokollfarbe */
/** Weg über die Kabel von a nach b (Breitensuche); ohne Verbindung nur die beiden Endpunkte */
function cablePath(topo: Topology, a: DeviceConfig, b: DeviceConfig): DeviceConfig[] {
  const byId = new Map(topo.devices.map((d) => [d.id, d]));
  const prev = new Map<string, string>([[a.id, '']]);
  const queue = [a.id];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === b.id) break;
    for (const l of topo.links) {
      const next = l.a.device === cur ? l.b.device : l.b.device === cur ? l.a.device : null;
      if (next && !prev.has(next)) {
        prev.set(next, cur);
        queue.push(next);
      }
    }
  }
  if (!prev.has(b.id)) return [a, b];
  const path: DeviceConfig[] = [];
  for (let id = b.id; id; id = prev.get(id)!) path.unshift(byId.get(id)!);
  return path;
}

/**
 * VPN-Tunnel als „Röhre“ um die Kabel, über die er läuft – die Geräte dazwischen (Switch, NAT-Router, Internet)
 * reichen das verschlüsselte Paket nur weiter. Schloss in der Mitte des längsten Abschnitts.
 * Grau = eingerichtet, animiert = Aufbau, farbig = steht, rot = fehlgeschlagen.
 */
function tunnelTube(path: DeviceConfig[], state: string, title: string): string {
  const pts = path.map((d) => `${d.x},${d.y}`).join(' ');
  let best = 0;
  let mx = path[0].x;
  let my = path[0].y;
  for (let i = 1; i < path.length; i++) {
    const len = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    if (len > best + 1) {
      best = len;
      mx = (path[i].x + path[i - 1].x) / 2;
      my = (path[i].y + path[i - 1].y) / 2;
    }
  }
  const icon = state === 'up' ? '🔒' : state === 'failed' ? '⚠' : '🔓';
  return `<g class="tunnel ${state}">
        <title>${esc(title)}</title>
        <polyline class="tube" points="${pts}"/>
        <circle class="lock-bg" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="11"/>
        <text class="lock" x="${mx.toFixed(1)}" y="${(my + 4.5).toFixed(1)}">${icon}</text>
      </g>`;
}

/** Markierung am Gerät: angekommen (Haken) oder VPN-Tunnelende (verschlüsselt / entschlüsselt) */
export type ArrivalKind = 'arrived' | 'encrypt' | 'decrypt';

export function envelope(frame: Frame): string {
  const esp = frameEsp(frame);
  if (esp) {
    // ESP: Das innere Paket steckt (verschlüsselt) im äußeren Umschlag – kleiner Umschlag in seiner Farbe, dazu ein Schloss
    const inner = frameColor({ ...frame, payload: esp.inner });
    return `<rect x="-12" y="-8" width="24" height="16" rx="2" fill="${frameColor(frame)}"/>
    <rect x="-7.5" y="-4" width="15" height="10" rx="1.2" fill="${inner}" stroke="#fff" stroke-width="0.8"/>
    <path d="M-7.5 -4 L0 1.5 L7.5 -4" fill="none" stroke="#fff" stroke-width="1"/>
    <text class="pkt-lock" x="9" y="-6">🔒</text>`;
  }
  return `<rect x="-12" y="-8" width="24" height="16" rx="2" fill="${frameColor(frame)}"/>
    <path d="M-12 -8 L0 1 L12 -8" fill="none" stroke="#fff" stroke-width="1.5"/>`;
}

/**
 * Hinterlegtes Schild hinter den Adresszeilen, damit Kabel und Port-Beschriftungen nicht durch den Text
 * scheinen. Breite in em der Schriftgröße (Monospace ≈ 0,6 em pro Zeichen), passt sich so auch der
 * größeren Schrift im Präsentationsmodus an.
 */
function ipPlate(lines: string[]): string {
  if (!lines.length) return '';
  const chars = Math.max(...lines.map((l) => [...l].length));
  const w = chars * 0.6 + 1;
  return `<rect class="ip-plate" x="${(-w / 2).toFixed(2)}em" y="39" width="${w.toFixed(2)}em" height="${lines.length * 13 + 3}" rx="4"/>`;
}

/** Beschriftungszeilen unter einem Gerät (IP-Adressen). */
function ipLines(dev: DeviceConfig, v6: boolean): string[] {
  switch (dev.type) {
    case 'switch':
    case 'hub':
      return [];
    case 'ap':
      return dev.wlan?.ssid ? [`SSID ${dev.wlan.ssid}${dev.wlan.key ? ' 🔒' : ''}`] : [];
    case 'router':
    case 'l3switch': {
      const lines = dev.ports.filter((p) => p.ip).map((p) => `${p.name}: ${p.ip}/${maskBits(p.mask)}`);
      if (v6) lines.push(...dev.ports.filter((p) => p.ip6).map((p) => `${p.name}: ${p.ip6}/${p.prefix6 ?? 64}`));
      return lines;
    }
    default: {
      const p = dev.ports[0];
      const lines: string[] = [];
      if (p?.ip) lines.push(`${p.ip}/${maskBits(p.mask)}${p.ip.startsWith('169.254.') ? ' (APIPA)' : ''}`);
      else if (!v6 || dev.dhcpClient) lines.push(dev.dhcpClient ? 'DHCP …' : t('canvas.noIp'));
      // Ohne globale Adresse (noch kein RA, statisch leer) hat die Karte trotzdem ihre Link-Local-Adresse
      if (v6 && p) lines.push(p.ip6 ? `${p.ip6}/${p.prefix6 ?? 64}` : linkLocal(p.mac));
      return lines;
    }
  }
}

/** Ports, deren MAC-Adresse angezeigt wird: Endgeräte die Netzwerkkarte, Router die Schnittstellen mit IP. Switches arbeiten ohne eigene MAC. */
function macPorts(dev: DeviceConfig): DeviceConfig['ports'] {
  switch (dev.type) {
    case 'switch':
    case 'hub':
    case 'ap':
      return [];
    case 'router':
    case 'l3switch':
    case 'internet':
      return dev.ports.filter((p) => p.ip);
    default:
      return dev.ports.slice(0, 1);
  }
}

/** Zeilen unter den IP-Adressen: Router mit Schnittstellennamen, Endgeräte nur die MAC */
function macLines(dev: DeviceConfig): string[] {
  const ports = macPorts(dev);
  if (dev.type === 'router' || dev.type === 'l3switch' || dev.type === 'internet') return ports.map((p) => `${p.name}: ${p.mac}`);
  return ports.map((p) => p.mac);
}

function maskBits(mask: string): string {
  return isValidMask(mask) ? String(prefixLength(mask)) : '?';
}

/** Switch-Teil eines Geräts (Switch oder Layer-3-Switch) – für STP-LEDs an den Kabeln */
function switchPart(sim: SimDevice | undefined): SwitchDevice | null {
  if (sim instanceof SwitchDevice) return sim;
  if (sim instanceof L3SwitchDevice) return sim.fabric;
  return null;
}
