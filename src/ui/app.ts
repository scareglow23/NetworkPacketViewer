// Zentrale Anwendung: Zustand, Persistenz, Animationsschleife und Verbindung der UI-Teile.
import { Engine, type Delivery, type Endpoint, type UserTest } from '../sim/engine';
import { PduWindow } from './pdu-view';
import { L3Device } from '../sim/l3';
import { HostDevice } from '../sim/devices/host';
import { SwitchDevice } from '../sim/devices/switch';
import { RouterDevice } from '../sim/devices/router';
import { L3SwitchDevice } from '../sim/devices/l3switch';
import { freePorts,
  cloneDevices,
  connect,
  createDevice,
  removeDevice,
  removeNote,
  createNote,
  cloneNotes,
  type NoteColor,
  type NoteConfig,
  removeLink,
  DEVICE_LABELS,
  type DeviceConfig,
  type DeviceType,
  type LinkConfig,
  type LinkEnd,
  type Topology,
} from '../model/topology';
import { createStarter, type ExampleNetwork } from '../model/example';
import { fromJson, toJson } from '../model/serialize';
import { DEFAULT_FILTERS, FILTER_PROTOS, frameEsp, protoOf, shownBy, type Frame, type Proto } from '../net/packets';
import { isValidIp } from '../net/addr';
import { Canvas } from './canvas';
import { Toolbar } from './toolbar';
import { SimPanel } from './sim-panel';
import { DeviceDialog } from './device-dialog';
import { SideDock } from './dock';
import { executeCommand } from './terminal';
import { h, makeDraggable, setWindowZoom, storageGet, storageSet, WINDOW_SELECTOR } from './dom';
import { ORIGINAL_HTML } from '../snapshot';
import { localizeDefaults } from '../model/localize';
import { TaskPanel } from './task-panel';
import { openModal } from './modal';
import {
  decodeFile,
  emptyTask,
  encodeResultFile,
  encodeTaskFile,
  normalizeTask,
  retranslateTask,
  passwordHash,
  resultHash,
  type ResultFile,
  type Task,
  usesSelfTest,
} from '../model/task';
import { evaluate, score, summarizeResults } from '../task/checker';
import { CATALOG_FOLDERS, CATALOG_NETWORKS, CATALOG_ORDER, CATALOG_TASKS, UNIT } from '../task/catalog';
import { assignQuickIps, canQuickIp, hasNoIp } from '../model/quick-ip';
import { getLang, setLang, t, tn, type Lang } from '../i18n';

// Schülerversionen speichern getrennt (sonst sähe eine Einheit den Stand einer anderen Datei im selben Browser)
const UNIT_SUFFIX = UNIT ? `.${UNIT.id}` : '';
const STORAGE_TOPO = 'packetviewer.topology.v1' + UNIT_SUFFIX;
const STORAGE_VIEW = 'packetviewer.view.v1' + UNIT_SUFFIX;
const STORAGE_TASK = 'packetviewer.task.v1' + UNIT_SUFFIX;
/** Arbeitsstände der Teilaufgaben in Aufgabensammlungen (Zurückgehen setzt nicht zurück) */
const STORAGE_FOLDER_WORK = 'packetviewer.folderwork.v1' + UNIT_SUFFIX;

/** Gemerkter Stand einer Teilaufgabe. Die Aufgabe selbst wird mitgespeichert, weil die Geräte-IDs im Katalog bei jedem Start neu entstehen. */
interface FolderWork {
  task: Task;
  work: string;
  tests: UserTest[];
  done?: boolean;
}
type FolderPos = { folder: number; index: number };
/** Fenstergröße (zoom der Fenster), getrennt für normale Ansicht und Präsentationsmodus */
const STORAGE_WIN_ZOOM = 'packetviewer.winzoom.v1';
const STORAGE_WIN_ZOOM_PRESENT = 'packetviewer.winzoom.present.v1';
const WIN_ZOOM_PRESENT_DEFAULT = 1.5;

export type TaskMode = 'student' | 'author';

/** Ein Paket, das noch am Gerät liegt (z. B. weil die MAC des nächsten Hops per ARP gesucht wird). */
export interface WaitingPacket {
  key: string;
  device: string;
  frame: Frame;
  nextHop: string;
  /** Worauf das Paket wartet: ARP-Antwort (Standard) oder Aufbau des VPN-Tunnels */
  vpn?: boolean;
}

export type Tool =
  | { kind: 'select' }
  | { kind: 'place'; type: DeviceType }
  | { kind: 'cable'; first?: LinkEnd & { auto?: boolean } }
  | { kind: 'delete' }
  /** v6: Ping über IPv6 (nur wenn IPv6 im Netz eingeschaltet ist) */
  | { kind: 'pdu'; from?: string; v6?: boolean };

export interface TerminalState {
  lines: string[];
  busy: boolean;
  history: string[];
  /** Laufnummer des aktuellen Befehls (für Abbruch mit Strg+C) */
  runId: number;
}

export interface BrowserState {
  url: string;
  loading: boolean;
  html?: string;
  error?: string;
  status?: number;
  ip?: string;
  /** heruntergeladene Datei (statt einer Seite) */
  file?: { name: string; size: number; segments: number };
}

export interface ViewOptions {
  showIps: boolean;
  /** MAC-Adressen unter den IP-Adressen und im Tooltip (Standard: aus) */
  showMacs?: boolean;
  showPorts: boolean;
  /** Werkzeugleiste sichtbar */
  toolbar: boolean;
  /** Werkzeugleiste im Präsentationsmodus sichtbar (getrennt gemerkt, Standard: aus) */
  presentToolbar?: boolean;
  /** Simulations-Seitenleiste sichtbar */
  sidebar: boolean;
  logOpen: boolean;
  detailOpen: boolean;
  /** Ereignisliste: nur Ergebnisse (einfach) statt jedes Pakets */
  logSimple?: boolean;
  /** Detail-Ereignisliste: nur Pakete, die beim Empfänger ankommen (ohne Weiterleiten an Switch/Router), Absender = Erzeuger */
  logEnds?: boolean;
  /** Aufgabenbereich sichtbar (falls eine Aufgabe geladen ist) */
  taskPanel: boolean;
  /** Markierter Text wird sofort in die Zwischenablage kopiert (Standard: an) */
  copyOnSelect?: boolean;
  /** Farbschema; nicht gesetzt = wie im Betriebssystem eingestellt */
  theme?: 'light' | 'dark';
}

const systemDark = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** sessionStorage: offenes Gerät über das Neuladen beim Sprachwechsel retten */
const REOPEN_KEY = 'packetviewer.reopen';

export class App {
  topo: Topology;
  readonly engine: Engine;
  tool: Tool = { kind: 'select' };
  /** Start im Simulationsmodus: Nichts läuft los, bevor man ▶ oder ⏭ drückt */
  mode: 'realtime' | 'simulation' = 'simulation';
  playing = false;
  stepRequested = false;
  speed = 1;
  anim: { items: Delivery[]; start: number; dur: number } | null = null;
  readonly filters = new Set<Proto>(DEFAULT_FILTERS);
  selected: { title: string; frame: Frame; logId?: number; link?: { from: Endpoint; to: Endpoint }; sentAt?: number; phase?: 'sending' | 'arrived'; sender?: string } | null = null;
  view: ViewOptions = { showIps: true, showPorts: true, toolbar: true, sidebar: true, logOpen: false, detailOpen: true, taskPanel: true };
  task: Task | null = null;
  taskMode: TaskMode | null = null;
  /** Aufgabe aus einem Aufgabenordner: welcher Ordner, welche Aufgabe darin */
  folder: { folder: number; index: number } | null = null;
  /** Mitgelieferte Einzelaufgabe: Index in CATALOG_TASKS (damit die Texte beim Sprachwechsel neu kommen) */
  catalogTask: number | null = null;
  /** Selbst ausgeführte Tests der Schüler (für Aufgaben mit „selbst testen“) */
  userTests: UserTest[] = [];
  /** Arbeitsstände der Teilaufgaben, Schlüssel siehe folderWorkKey() */
  private folderWork: Record<string, FolderWork> = loadFolderWork();
  /** Mehrfachauswahl auf der Arbeitsfläche (Geräte-IDs) */
  selection = new Set<string>();
  /**
   * Geräte mit Breakpoint (Rechtsklick → „Breakpoint setzen“): Erreicht ein sichtbares Paket (Protokoll im Filter an)
   * ein solches Gerät, hält die Simulation an: Echtzeit wechselt in den Simulationsmodus, Abspielen pausiert.
   * Nur für diese Sitzung, wird nicht mit dem Netz gespeichert.
   */
  readonly breakpoints = new Set<string>();
  private clipboard: { devices: DeviceConfig[]; links: LinkConfig[]; notes: NoteConfig[] } | null = null;
  private pasteCount = 0;
  readonly terminals = new Map<string, TerminalState>();
  readonly browsers = new Map<string, BrowserState>();
  readonly canvas: Canvas;
  readonly toolbar: Toolbar;
  readonly sim: SimPanel;
  readonly dialog: DeviceDialog;
  /** Seiten der Arbeitsfläche, an die sich das Gerätefenster andocken lässt */
  readonly sides: { left: SideDock; right: SideDock };
  readonly pdu: PduWindow;
  readonly taskPanel: TaskPanel;
  private readonly statusEl: HTMLElement;
  private readonly floatLeft: HTMLElement;
  private readonly floatRight: HTMLElement;
  private uiPending = false;
  /** Präsentationsmodus (Beamer): Vollbild, ohne Werkzeugleiste, größere Darstellung – wird nicht gespeichert */
  present = false;
  private winZoomToast?: HTMLElement;
  /** Simulationsleiste vor dem Präsentationsmodus (wird beim Beenden wiederhergestellt) */
  private sidebarBeforePresent = true;

  constructor(private readonly root: HTMLElement) {
    const saved = this.loadAutosave();
    this.loadTaskState();
    const localized = !!saved && localizeDefaults(saved);
    const firstVisit = !saved;
    // Schülerversion mit Start „leer“: leere Arbeitsfläche statt Startnetz
    const firstNetwork = UNIT?.start === 'example' && CATALOG_NETWORKS ? Object.values(CATALOG_NETWORKS)[0] : undefined;
    this.topo = saved ?? (UNIT?.start === 'empty' ? { devices: [], links: [] } : firstNetwork ? firstNetwork() : createStarter());
    if (localized) this.save();
    this.loadView();
    this.engine = new Engine(this.topo);
    // „Selbst testen“: eigene Tests der Schüler mitschreiben
    this.engine.onUserTest = (test) => {
      if (!this.task || !usesSelfTest(this.task) || this.taskMode !== 'student') return;
      this.userTests = [...this.userTests, test].slice(-500);
      this.saveTaskState();
      this.taskPanel.update();
    };

    this.installCopyOnSelect();

    const header = h('header', { class: 'toolbar' });
    const wrap = h('div', { class: 'canvas-wrap' });
    const aside = h('aside', { class: 'sim' });
    const taskAside = h('aside', { class: 'task-panel' });
    this.statusEl = h('footer', { class: 'statusbar' });
    this.floatLeft = h('div', { class: 'float-bar left' });
    this.floatRight = h('div', { class: 'float-bar right' });
    wrap.append(this.floatLeft, this.floatRight);
    // Gerätefenster lässt sich über die Aufgabenleiste (links) oder die Simulationsleiste (rechts) legen
    this.sides = { left: new SideDock('left', taskAside, t('dock.task'), () => this.renderLayout()), right: new SideDock('right', aside, t('dock.sim')) };
    root.append(header, h('main', { class: 'workspace' }, this.sides.left.el, wrap, this.sides.right.el), this.statusEl);

    this.canvas = new Canvas(this, wrap);
    this.toolbar = new Toolbar(this, header);
    this.sim = new SimPanel(this, aside);
    this.dialog = new DeviceDialog(this, root);
    this.pdu = new PduWindow(this, root);
    this.taskPanel = new TaskPanel(this, taskAside);

    this.engine.subscribe(() => this.scheduleUi());
    // WLAN: Sobald sich ein Gerät mit einem Access Point verbindet, holt es sich eine Adresse (wie nach dem Einstecken eines Kabels)
    this.engine.onWlanChange((sta, ap) => {
      if (!ap) return;
      queueMicrotask(() => {
        this.autoDhcp(sta);
        const dev = this.engine.device(sta);
        if (dev instanceof HostDevice && !dev.global6(0)) this.requestSlaac(sta);
      });
    });
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.canvas.render());
    // Strg+Mausrad über einem Fenster: nur die Fenster vergrößern (statt der ganzen Seite)
    document.addEventListener(
      'wheel',
      (e) => {
        if (!(e.ctrlKey || e.metaKey) || !(e.target as Element | null)?.closest?.(WINDOW_SELECTOR)) return;
        e.preventDefault();
        this.zoomWindows(e.deltaY < 0 ? 0.1 : -0.1);
      },
      { passive: false },
    );
    this.applyWindowZoom();
    // Vollbild mit Esc verlassen → Präsentationsmodus ebenfalls beenden
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.present) this.setPresent(false);
    });
    // Farbschema „wie System“: Umstellen im Betriebssystem sofort übernehmen
    if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());
    this.applyTheme();

    this.history = [toJson(this.topo)];
    this.renderAll();
    // Direktlink auf eine Beispielaufgabe, z. B. index.html#beispiel=2
    const m = /beispiel=(\d+)/.exec(location.hash);
    const ex = m ? CATALOG_TASKS[Number(m[1]) - 1] : undefined;
    // Ältere Einheiten haben noch den alten Standardtitel „PacketViewer“
    if (UNIT) document.title = UNIT.title === 'NetworkPacketViewer' || UNIT.title === 'PacketViewer' ? 'NetworkPacketViewer' : `${UNIT.title} – NetworkPacketViewer`;
    if (ex) this.loadTask(structuredClone(ex.task), 'student');
    else if (UNIT?.start === 'task' && firstVisit && !this.task && (CATALOG_FOLDERS[0] || CATALOG_TASKS[0])) {
      // Schülerversion: beim ersten Öffnen gleich mit der ersten Aufgabe beginnen (in der gewählten Reihenfolge)
      const first = CATALOG_ORDER?.[0];
      if (first?.kind === 'task' && CATALOG_TASKS[first.index]) this.loadTask(structuredClone(CATALOG_TASKS[first.index].task), 'student');
      else if (first?.kind === 'folder' && CATALOG_FOLDERS[first.index]) this.loadTask(structuredClone(CATALOG_FOLDERS[first.index].tasks[0].task), 'student', undefined, { folder: first.index, index: 0 });
      else if (CATALOG_FOLDERS[0]) this.loadTask(structuredClone(CATALOG_FOLDERS[0].tasks[0].task), 'student', undefined, { folder: 0, index: 0 });
      else this.loadTask(structuredClone(CATALOG_TASKS[0].task), 'student');
    } else this.startDhcpClients();
    // Beim ersten Besuch das Startnetz mittig zeigen
    if (firstVisit && !ex) requestAnimationFrame(() => this.canvas.fit(1));
    this.reopenAfterReload();
    requestAnimationFrame(this.loop);
  }

  /** Nach dem Sprachwechsel (Neuladen): vorher offenes Gerät mit Reiter und Auswahl wiederherstellen */
  private reopenAfterReload(): void {
    try {
      const raw = sessionStorage.getItem(REOPEN_KEY);
      if (!raw) return;
      sessionStorage.removeItem(REOPEN_KEY);
      const s = JSON.parse(raw) as { id: string; tab: string; sel?: string[] };
      if (s.sel?.length) this.setSelection(s.sel, false);
      this.dialog.restore(s.id, s.tab);
    } catch {
      /* nichts wiederherzustellen */
    }
  }

  // ---------- Darstellung ----------

  scheduleUi(): void {
    if (this.uiPending) return;
    this.uiPending = true;
    requestAnimationFrame(() => {
      this.uiPending = false;
      this.renderAll();
    });
  }

  renderAll(): void {
    this.renderLayout();
    this.canvas.render();
    this.sim.render();
    this.dialog.refresh();
    this.taskPanel.update();
    this.statusEl.textContent = this.hint();
    this.showNewAlerts();
  }

  private seenAlert = 0;

  /** Neue Warnungen der Simulation (Broadcast-Sturm, IP-Konflikt) als Einblendung zeigen. */
  private showNewAlerts(): void {
    const alerts = this.engine.alerts;
    const last = alerts[alerts.length - 1];
    if (!last) {
      this.seenAlert = 0;
      return;
    }
    if (last.seq <= this.seenAlert) return;
    const fresh = alerts.filter((a) => a.seq > this.seenAlert);
    this.seenAlert = last.seq;
    const a = fresh[fresh.length - 1];
    this.toast(`⚠ ${a.device}: ${a.text}`, 'warn');
  }

  /** Dunkler Modus an? (eigene Einstellung, sonst wie im Betriebssystem) */
  get darkMode(): boolean {
    return this.view.theme ? this.view.theme === 'dark' : systemDark();
  }

  private applyTheme(): void {
    document.documentElement.dataset.theme = this.darkMode ? 'dark' : 'light';
  }

  setDarkMode(on: boolean): void {
    this.setView({ theme: on ? 'dark' : 'light' });
    this.applyTheme();
  }

  /**
   * Präsentationsmodus: Vollbild, Werkzeugleiste aus (per T oder Knopf einblendbar), Simulationsleiste eingeklappt (per S oder Knopf
   * wieder einblendbar, die Simulation lässt sich auch über die schwebenden Knöpfe bedienen), Netz bildfüllend.
   */
  setPresent(on: boolean): void {
    if (on === this.present) return;
    this.present = on;
    this.root.classList.toggle('present', on);
    this.applyWindowZoom();
    // Offenes Gerät neu öffnen: in der Präsentation als freies Fenster, danach wieder in der gewählten Ansicht
    const open = this.dialog.openState();
    if (open) queueMicrotask(() => this.dialog.restore(open.id, open.tab));
    if (on) {
      this.sidebarBeforePresent = this.view.sidebar;
      this.view.sidebar = false;
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      this.view.sidebar = this.sidebarBeforePresent;
      storageSet(STORAGE_VIEW, JSON.stringify(this.view));
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
    this.toolbar.render();
    this.renderAll();
    // Nach dem Umbau (und dem Wechsel ins Vollbild) das ganze Netz einpassen
    setTimeout(() => this.canvas.fit(), on ? 250 : 50);
  }

  /** Ein-/Ausklappen von Werkzeugleiste und Seitenleiste inkl. schwebender Bedienknöpfe. */
  private renderLayout(): void {
    const v = this.view;
    // Werkzeugleiste: nur im Präsentationsmodus ausblendbar (eigene Einstellung), sonst immer sichtbar
    const toolbarOn = this.present ? !!v.presentToolbar : true;
    this.root.classList.toggle('no-toolbar', !toolbarOn);
    this.root.classList.toggle('no-sidebar', !v.sidebar);
    this.root.classList.toggle('no-taskpanel', !v.taskPanel);

    // Linke Leiste: Knopf in der Ecke des Netzes, wie rechts die Seitenleiste (Aufgabe bzw. links angedocktes Gerät)
    const leftContent = !!this.task || this.sides.left.isDocked();
    const leftLabel = this.task ? (v.taskPanel ? t('app.taskOpen') : t('app.taskClosed')) : v.taskPanel ? t('app.leftOpen') : t('app.leftClosed');
    this.floatLeft.replaceChildren(
      ...[
        this.present ? h('button', { class: 'active', title: t('app.presentEndTitle'), onClick: () => this.setPresent(false) }, t('app.presentEnd')) : null,
        this.present ? h('button', { title: toolbarOn ? t('app.hideToolbar') : t('app.showToolbar'), onClick: () => this.toggleToolbar() }, toolbarOn ? t('app.toolbarOpen') : t('app.toolbarClosed')) : null,
        leftContent
          ? h('button', { title: v.taskPanel ? t('app.hideLeft') : t('app.showLeft'), onClick: () => this.setView({ taskPanel: !v.taskPanel }) }, leftLabel)
          : null,
      ].filter((x): x is HTMLButtonElement => x !== null),
    );

    const sim = this.mode === 'simulation';
    const extra: HTMLElement[] = [];
    if (!v.sidebar) {
      extra.push(
        h('button', { class: sim ? '' : 'active', title: t('app.realtime'), onClick: () => this.setMode('realtime') }, '⏱'),
        h('button', { class: sim ? 'active' : '', title: t('app.simulation'), onClick: () => this.setMode('simulation') }, '🔍'),
      );
      if (sim) {
        extra.push(
          h('button', { title: this.playing ? t('app.pause') : t('app.play'), onClick: () => this.togglePlay() }, this.playing ? '⏸' : '▶'),
          h('button', { title: t('app.step'), onClick: () => this.step() }, '⏭'),
        );
      }
      extra.push(h('button', { title: t('app.resetTitle'), onClick: () => this.resetSim() }, '↺'));
    }
    this.floatRight.replaceChildren(
      ...extra,
      h(
        'button',
        { title: v.sidebar ? t('app.hideSidebar') : t('app.showSidebar'), onClick: () => this.setView({ sidebar: !v.sidebar }) },
        v.sidebar ? t('app.sidebarOpen') : t('app.sidebarClosed'),
      ),
    );
  }

  private hint(): string {
    const tool = this.tool;
    switch (tool.kind) {
      case 'place':
        return t('toolbar.place', { device: DEVICE_LABELS[tool.type] });
      case 'cable':
        return tool.first ? t('app.hintCableSecond') : t('app.hintCableFirst');
      case 'delete':
        return t('app.hintDelete');
      default:
        return '';
    }
  }

  toast(msg: string, kind: 'info' | 'warn' = 'info'): HTMLElement {
    const el = h('div', { class: `toast ${kind}` }, msg);
    this.root.append(el);
    const ms = kind === 'warn' ? 6000 : 2600;
    setTimeout(() => el.classList.add('hide'), ms);
    setTimeout(() => el.remove(), ms + 600);
    return el;
  }

  /** Gespeicherte Fenstergröße für die aktuelle Ansicht (normal / Präsentation) */
  private windowZoom(): number {
    const v = parseFloat(storageGet(this.present ? STORAGE_WIN_ZOOM_PRESENT : STORAGE_WIN_ZOOM) ?? '');
    return Number.isFinite(v) ? v : this.present ? WIN_ZOOM_PRESENT_DEFAULT : 1;
  }

  private applyWindowZoom(): void {
    setWindowZoom(this.windowZoom());
  }

  /** Fenster vergrößern/verkleinern (delta) oder mit 0 auf den Standard zurücksetzen */
  zoomWindows(delta: number): void {
    const z = setWindowZoom(delta === 0 ? (this.present ? WIN_ZOOM_PRESENT_DEFAULT : 1) : this.windowZoom() + delta);
    storageSet(this.present ? STORAGE_WIN_ZOOM_PRESENT : STORAGE_WIN_ZOOM, String(z));
    this.winZoomToast?.remove(); // beim Drehen am Mausrad nur eine Meldung
    this.winZoomToast = this.toast(t('app.winZoom', { n: Math.round(z * 100) }));
  }

  private onKey(e: KeyboardEvent): void {
    // Strg + / − / 0, während die Maus über einem Fenster steht: Fenstergröße statt Browser-Zoom
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['+', '=', '-', '0'].includes(e.key) && document.querySelector(`:is(${WINDOW_SELECTOR}):hover`)) {
      e.preventDefault();
      this.zoomWindows(e.key === '0' ? 0 : e.key === '-' ? -0.1 : 0.1);
      return;
    }
    if (e.key === 'Escape') {
      if (this.pdu.isOpen()) this.pdu.close();
      // Unsichtbares Gerät (Spalte eingeklappt) überspringen, sonst bliebe der erste Druck auf Esc scheinbar ohne Wirkung
      else if (this.dialog.isVisible()) this.dialog.close();
      else if (this.selection.size) this.setSelection([]);
      else if (this.present) this.setPresent(false);
      else this.setTool({ kind: 'select' });
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    // Strg+Z / Strg+Y / Strg+Umschalt+Z (in Eingabefeldern gilt das normale Rückgängig des Browsers)
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.undo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        this.redo();
      } else if (k === 'a') {
        e.preventDefault();
        this.setSelection([...this.topo.devices.map((d) => d.id), ...(this.topo.notes ?? []).map((n) => n.id)]);
      } else if (k === 'c') {
        if (this.copySelection()) e.preventDefault();
      } else if (k === 'v') {
        e.preventDefault();
        this.paste();
      } else if (k === 'd') {
        e.preventDefault();
        if (this.copySelection()) this.paste();
      }
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selection.size) {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    // Der Gerätedialog ist nicht modal: Tastenkürzel gelten weiter, solange kein Eingabefeld aktiv ist
    if (e.altKey) return;
    if (e.key === ' ' && this.mode === 'simulation') {
      e.preventDefault();
      this.step();
    } else if (e.key === '+') {
      this.canvas.zoomBy(1.25);
    } else if (e.key === '-') {
      this.canvas.zoomBy(1 / 1.25);
    } else if (e.key === '0') {
      this.canvas.resetZoom();
    } else if (e.key === 'f' || e.key === 'F') {
      this.canvas.fit();
    } else if (e.key === 'p' || e.key === 'P') {
      this.setPresent(!this.present);
    } else if ((e.key === 't' || e.key === 'T') && this.present) {
      this.toggleToolbar();
    } else if (e.key === 's' || e.key === 'S') {
      this.setView({ sidebar: !this.view.sidebar });
    } else if ((e.key === 'a' || e.key === 'A') && (this.task || this.sides.left.isDocked())) {
      this.setView({ taskPanel: !this.view.taskPanel });
    }
  }

  // ---------- Werkzeuge & Bearbeitung ----------

  setTool(tool: Tool): void {
    this.tool = tool;
    this.canvas.closeMenu();
    this.toolbar.render();
    this.renderAll();
  }

  /** Werkzeugleiste ein-/ausblenden – nur im Präsentationsmodus (sonst ist sie immer sichtbar) */
  toggleToolbar(): void {
    if (this.present) this.setView({ presentToolbar: !this.view.presentToolbar });
  }

  /** Markieren = Kopieren (wie in vielen Terminals): nach dem Loslassen der Maus die Markierung kopieren */
  private installCopyOnSelect(): void {
    let last = '';
    document.addEventListener('mouseup', (e) => {
      if (this.view.copyOnSelect === false || e.button !== 0) return;
      // Erst nach dem Klick auswerten: Ein einfacher Klick hebt die alte Markierung auf
      setTimeout(() => {
        const el = document.activeElement;
        const field = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|search|url)$/.test(el.type)) ? el : null;
        // Markierung im Text der Seite; sonst die im Eingabefeld (die zählt nicht zu getSelection)
        let text = window.getSelection()?.toString() ?? '';
        if (!text && field && field.selectionStart !== null && field.selectionEnd !== null && field.selectionEnd > field.selectionStart) {
          text = field.value.slice(field.selectionStart, field.selectionEnd);
        }
        if (!text.trim()) {
          last = '';
          return;
        }
        if (text === last) return; // dieselbe Markierung nicht bei jedem Klick erneut melden
        last = text;
        const ok = () => this.toast(t('app.selCopied'));
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(ok, () => document.execCommand('copy') && ok());
        else if (document.execCommand('copy')) ok();
      }, 0);
    });
  }

  setView(v: Partial<ViewOptions>): void {
    const sidebarChanged = (v.sidebar !== undefined && v.sidebar !== this.view.sidebar) || (v.presentToolbar !== undefined && v.presentToolbar !== this.view.presentToolbar);
    this.view = { ...this.view, ...v };
    storageSet(STORAGE_VIEW, JSON.stringify(this.view));
    this.toolbar.render();
    this.renderAll();
    // Präsentation: Simulations- oder Werkzeugleiste ein-/ausgeblendet → Netz wieder bildfüllend einpassen
    if (this.present && sidebarChanged) setTimeout(() => this.canvas.fit(), 50);
  }

  /** IPv6 im Netz ein-/ausschalten. Aus = keine IPv6-Felder, keine NDP/RA-Pakete. */
  setIpv6(on: boolean): void {
    if (on) this.topo.ipv6 = true;
    else delete this.topo.ipv6;
    this.structureChanged();
    if (on) this.engine.startIpv6();
    this.toolbar.render();
    this.renderAll();
    this.toast(on ? t('app.ipv6On') : t('app.ipv6Off'));
  }

  /** Sprache umstellen: Netz und Aufgabe sind gespeichert, die Oberfläche wird neu geladen. */
  setLanguage(lang: Lang): void {
    this.save();
    this.saveTaskState();
    setLang(lang);
    // Nach dem Neuladen dasselbe Gerät wieder öffnen (sonst verschwindet das Gerätefenster)
    const open = this.dialog.openState();
    try {
      if (open) sessionStorage.setItem(REOPEN_KEY, JSON.stringify({ ...open, sel: [...this.selection] }));
    } catch {
      /* ohne Speicher: Gerät bleibt eben zu */
    }
    location.reload();
  }

  /** SLAAC anstoßen (Router Solicitation), z. B. nach Kabel anstecken oder Umschalten auf "automatisch" */
  requestSlaac(id: string): void {
    const dev = this.engine.device(id);
    if (dev instanceof HostDevice && this.topo.ipv6 && dev.ip6Mode === 'slaac') dev.solicitRouter();
  }

  /** Protokoll im Filter ein-/ausschalten (betrifft Ereignisliste und Animation). */
  setFilter(p: Proto, on: boolean): void {
    if (on) this.filters.add(p);
    else this.filters.delete(p);
    this.renderAll();
  }

  setAllFilters(on: boolean): void {
    if (on) FILTER_PROTOS.forEach((p) => this.filters.add(p));
    else this.filters.clear();
    this.renderAll();
  }

  /** Wird das Paket angezeigt (Protokollfilter)? */
  visible(d: Delivery): boolean {
    return shownBy(this.filters, d.frame);
  }

  placeDevice(type: DeviceType, x: number, y: number): void {
    if (!this.canAdd()) {
      this.toast(t('app.noAdd'));
      this.setTool({ kind: 'select' });
      return;
    }
    const d = createDevice(type, x, y, this.topo);
    this.topo.devices.push(d);
    this.structureChanged();
    // Werkzeug bleibt aktiv (mehrere Geräte nacheinander); Rechtsklick wechselt zur Auswahl
  }

  deleteDevice(id: string): void {
    const why = this.deleteBlocked(id);
    if (why) {
      this.toast(why);
      return;
    }
    removeDevice(this.topo, id);
    this.terminals.delete(id);
    this.browsers.delete(id);
    if (this.dialog.isOpen()) this.dialog.refresh();
    this.structureChanged();
  }

  deleteLink(id: string): void {
    removeLink(this.topo, id);
    this.structureChanged();
  }

  /** Kabel an einem Gerät auf einen anderen (freien) Port umstecken; das andere Ende bleibt, wo es ist */
  moveLinkPort(linkId: string, deviceId: string, port: number): void {
    const link = this.topo.links.find((l) => l.id === linkId);
    const end = link && [link.a, link.b].find((e) => e.device === deviceId);
    const dev = this.topo.devices.find((d) => d.id === deviceId);
    if (!link || !end || !dev || end.port === port || !freePorts(this.topo, dev).includes(port)) return;
    end.port = port;
    this.structureChanged();
    this.autoDhcp(link.a.device);
    this.autoDhcp(link.b.device);
  }

  connectPorts(a: LinkEnd, b: LinkEnd): string | null {
    const err = connect(this.topo, a, b);
    if (!err) {
      this.structureChanged();
      this.autoDhcp(a.device);
      this.autoDhcp(b.device);
      for (const id of [a.device, b.device]) {
        const dev = this.engine.device(id);
        if (dev instanceof HostDevice && !dev.global6(0)) this.requestSlaac(id);
        if (dev instanceof RouterDevice) dev.announceRA();
      }
    }
    return err;
  }

  // ---------- Sperren (nur in der Schüleransicht einer Aufgabe) ----------

  private get studentLocks() {
    return this.task && this.taskMode === 'student' ? this.task.locks : null;
  }

  isReadonly(id: string): boolean {
    return !!this.studentLocks?.readonly.includes(id);
  }

  // ---------- Mehrfachauswahl, Kopieren, Einfügen ----------

  /** Auswahl hervorheben? (Einzelklick wählt nur still aus – Rahmen nur bei Rahmen- bzw. Mehrfachauswahl) */
  selectionVisible = true;

  /** Einstellungen → Leisten zurücksetzen: Gerät rechts geteilt, Ereignisliste eingeklappt, beide Leisten sichtbar */
  resetLayout(): void {
    this.dialog.resetMode();
    this.sides.right.resetSplit();
    this.setView({ logOpen: false, sidebar: true, taskPanel: true });
  }

  setSelection(ids: Iterable<string>, visible = true): void {
    this.selection = new Set([...ids].filter((id) => this.topo.devices.some((d) => d.id === id) || this.topo.notes?.some((n) => n.id === id)));
    this.selectionVisible = visible;
    this.canvas.render();
  }

  toggleSelected(id: string): void {
    const next = new Set(this.selection);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.setSelection(next);
  }

  hasClipboard(): boolean {
    return !!this.clipboard;
  }

  /** Auswahl in die (interne) Zwischenablage – inkl. der Kabel zwischen den ausgewählten Geräten */
  copySelection(): boolean {
    const devs = this.topo.devices.filter((d) => this.selection.has(d.id) && d.type !== 'internet');
    const notes = (this.topo.notes ?? []).filter((n) => this.selection.has(n.id));
    if (!devs.length && !notes.length) {
      if (this.selection.size) this.toast(t('app.noCopyInternet'));
      return false;
    }
    const ids = new Set(devs.map((d) => d.id));
    this.clipboard = {
      devices: structuredClone(devs),
      links: structuredClone(this.topo.links.filter((l) => ids.has(l.a.device) && ids.has(l.b.device))),
      notes: structuredClone(notes),
    };
    this.pasteCount = 0;
    this.toast(devs.length ? tn('app.copied', devs.length) : tn('app.copiedNotes', notes.length));
    return true;
  }

  paste(): void {
    const cb = this.clipboard;
    if (!cb) return;
    // Notizen dürfen immer eingefügt werden, Geräte nur, wenn die Aufgabe das erlaubt
    if (cb.devices.length && !this.canAdd()) {
      this.toast(t('app.noAdd'));
      return;
    }
    this.pasteCount++;
    // An der Mausposition einfügen (Mitte der kopierten Geräte und Notizen); sonst versetzt neben das Original
    const xs = [...cb.devices.map((d) => d.x), ...cb.notes.flatMap((n) => [n.x, n.x + (n.w ?? 0)])];
    const ys = [...cb.devices.map((d) => d.y), ...cb.notes.flatMap((n) => [n.y, n.y + (n.h ?? 0)])];
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const at = this.canvas.pointerWorld();
    const [dx, dy] = at ? [at.x - cx, at.y - cy] : [(Math.max(...xs) - Math.min(...xs) + 120) * this.pasteCount, 0];
    const { devices, links } = cloneDevices(this.topo, cb.devices, cb.links, dx, dy);
    const notes = cloneNotes(cb.notes, dx, dy);
    this.topo.devices.push(...devices);
    this.topo.links.push(...links);
    if (notes.length) (this.topo.notes ??= []).push(...notes);
    this.structureChanged();
    this.setSelection([...devices.map((d) => d.id), ...notes.map((n) => n.id)]);
    if (devices.some((d) => d.ports.some((p) => p.ip) && !d.dhcpClient && d.type !== 'switch')) {
      this.toast(t('app.pastedIps'));
    }
  }

  deleteSelection(): void {
    // Notizen und Bereiche zuerst (ohne Sperren)
    const noteIds = [...this.selection].filter((id) => this.topo.notes?.some((n) => n.id === id));
    for (const id of noteIds) removeNote(this.topo, id);
    const ids = [...this.selection].filter((id) => !noteIds.includes(id));
    const blocked = ids.map((id) => this.deleteBlocked(id)).find(Boolean);
    const ok = ids.filter((id) => !this.deleteBlocked(id));
    for (const id of ok) {
      removeDevice(this.topo, id);
      this.terminals.delete(id);
      this.browsers.delete(id);
    }
    this.selection = new Set(ids.filter((id) => !ok.includes(id)));
    if (blocked) this.toast(blocked);
    if (!ok.length) {
      if (noteIds.length) this.notesChanged();
      return;
    }
    if (this.dialog.isOpen()) this.dialog.refresh();
    this.structureChanged();
  }

  // ---------- Notizen und Bereiche (nur Beschriftung, ohne Einfluss auf das Netz) ----------

  /** Neue Notiz bzw. neuen Bereich anlegen und gleich den Text bearbeiten */
  addNote(kind: NoteConfig['kind'], x: number, y: number, size?: { w: number; h: number }): void {
    const n = createNote(kind, x, y, kind === 'area' ? t('canvas.areaDefault') : '', size);
    (this.topo.notes ??= []).push(n);
    this.setSelection([n.id]);
    this.canvas.editNote(n.id, true);
  }

  /** Ende der Textbearbeitung: text = null → abgebrochen */
  noteEdited(id: string, text: string | null, isNew: boolean): void {
    const n = this.topo.notes?.find((x) => x.id === id);
    if (!n) return;
    if (text === null) {
      if (isNew && n.kind === 'note') removeNote(this.topo, id);
      if (isNew) this.notesChanged();
      else this.canvas.render();
      return;
    }
    const v = text.replace(/\s+$/, '');
    // Leere Notiz entfernen; ein Bereich darf ohne Titel bleiben
    if (!v && n.kind === 'note') removeNote(this.topo, id);
    else n.text = v;
    this.notesChanged();
  }

  setNoteColor(ids: string[], color: NoteColor): void {
    for (const n of this.topo.notes ?? []) if (ids.includes(n.id)) n.color = color;
    this.notesChanged();
  }

  deleteNote(id: string): void {
    removeNote(this.topo, id);
    this.selection.delete(id);
    this.notesChanged();
  }

  /** Nach jeder Änderung an Notizen: speichern, Rückgängig-Schritt, neu zeichnen */
  notesChanged(): void {
    if (this.topo.notes && !this.topo.notes.length) delete this.topo.notes;
    this.save();
    this.commitHistory();
    this.canvas.render();
  }

  canAdd(): boolean {
    return this.studentLocks?.allowAdd ?? true;
  }

  private deleteBlocked(id: string): string | null {
    const l = this.studentLocks;
    if (!l || !this.task) return null;
    if (l.readonly.includes(id)) return t('app.readonlyDevice');
    if (!l.allowDelete && this.task.start.devices.some((d) => d.id === id)) return t('app.noDeleteStart');
    return null;
  }

  // ---------- Aufgaben ----------

  saveTaskState(): void {
    storageSet(
      STORAGE_TASK,
      this.task ? JSON.stringify({ task: this.task, mode: this.taskMode, folder: this.folder, catalog: this.catalogTask, tests: this.userTests }) : '',
    );
  }

  private loadTaskState(): void {
    const raw = storageGet(STORAGE_TASK);
    if (!raw) return;
    try {
      const s = JSON.parse(raw) as { task?: Task; mode?: TaskMode; folder?: { folder: number; index: number } | null; catalog?: number | null; tests?: UserTest[] };
      if (s.task && (s.mode === 'student' || s.mode === 'author')) {
        this.task = normalizeTask(s.task);
        this.taskMode = s.mode;
        this.folder = s.folder && CATALOG_FOLDERS[s.folder.folder]?.tasks[s.folder.index] ? s.folder : null;
        this.catalogTask = !this.folder && typeof s.catalog === 'number' && CATALOG_TASKS[s.catalog] ? s.catalog : null;
        this.userTests = Array.isArray(s.tests) ? s.tests : [];
        // Auch nach dem Neuladen geht eine Aufgabe in Echtzeit weiter
        if (s.mode === 'student') this.mode = 'realtime';
        // Mitgelieferte Aufgabe: Texte in der aktuellen Sprache (z. B. nach dem Sprachwechsel)
        if (s.mode === 'student') {
          const fresh = this.folder ? CATALOG_FOLDERS[this.folder.folder].tasks[this.folder.index].task : this.catalogTask !== null ? CATALOG_TASKS[this.catalogTask].task : null;
          if (fresh) retranslateTask(this.task, fresh);
        }
      }
    } catch {
      /* ignorieren */
    }
  }

  /** Netzplan als Bild speichern: PNG (doppelte Auflösung, gut für Arbeitsblätter) oder SVG (verlustfrei skalierbar) */
  exportImage(format: 'png' | 'svg'): void {
    // Immer im hellen Farbschema und in normaler Schriftgröße exportieren (für Arbeitsblätter)
    const html = document.documentElement;
    const theme = html.dataset.theme;
    html.dataset.theme = 'light';
    this.root.classList.remove('present');
    const res = this.canvas.exportSvg();
    html.dataset.theme = theme;
    this.root.classList.toggle('present', this.present);
    if (!res) {
      this.toast(t('app.exportEmpty'));
      return;
    }
    const name = t('app.exportFileBase');
    if (format === 'svg') {
      void this.download(`${name}.svg`, res.svg, 'image/svg+xml');
      return;
    }
    const scale = 2;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = res.width * scale;
      c.height = res.height * scale;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, res.width, res.height);
      c.toBlob((b) => b && void this.download(`${name}.png`, b));
    };
    img.onerror = () => this.toast(t('app.exportFailed'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(res.svg);
  }

  /** NetworkPacketViewer selbst als eine HTML-Datei speichern (läuft offline per Doppelklick) */
  downloadApp(): void {
    void this.download('NetworkPacketViewer.html', ORIGINAL_HTML, 'text/html');
  }

  /**
   * Datei speichern. Wo der Browser es kann (Chrome, Edge), öffnet sich „Speichern unter“ mit Ordner- und
   * Namenswahl; der zuletzt gewählte Ordner wird gemerkt. Sonst (Firefox, Safari) normaler Download.
   * Ergebnis: false, wenn der Dialog abgebrochen wurde.
   */
  private async download(name: string, data: string | Blob, mime = 'application/octet-stream'): Promise<boolean> {
    const blob = typeof data === 'string' ? new Blob([data], { type: mime }) : data;
    const safe = name.replace(/[\\/:*?"<>|]/g, '_');
    const picker = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
    if (picker) {
      const ext = /\.[a-z0-9]+$/i.exec(safe)?.[0].toLowerCase() ?? '';
      try {
        const handle = await picker.call(window, {
          id: 'packetviewer',
          suggestedName: safe,
          types: ext ? [{ description: `${ext.slice(1).toUpperCase()}`, accept: { [blob.type || mime]: [ext] } }] : undefined,
        });
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        return true;
      } catch (err) {
        if ((err as DOMException).name === 'AbortError') return false;
        // z. B. kein Nutzerklick mehr „frisch“ (nach einer Rückfrage) – dann normal herunterladen
      }
    }
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: safe });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  }

  /** Kann der Browser „Speichern unter“ mit Ordnerwahl? */
  private get canPickFile(): boolean {
    return 'showSaveFilePicker' in window;
  }

  /** Lädt eine Aufgabe (Schüler: Startnetz bzw. Arbeitsstand; Lehrkraft: Entwurf). */
  loadTask(task: Task, mode: TaskMode, work?: Topology, folder: { folder: number; index: number } | null = null): void {
    // Teilaufgabe einer Sammlung verlassen: Stand merken (nicht beim Neustart derselben Teilaufgabe)
    if (!(folder && this.folder && folder.folder === this.folder.folder && folder.index === this.folder.index)) this.stashFolderWork();
    this.task = normalizeTask(task);
    this.folder = folder;
    // Stammt die Aufgabe aus dem Menü (gleiche Prüfsummen-Basis), merken welche
    const idx = folder || mode !== 'student' ? -1 : CATALOG_TASKS.findIndex((ex) => ex.task.salt === task.salt);
    this.catalogTask = idx >= 0 ? idx : null;
    this.taskMode = mode;
    this.userTests = [];
    this.view.taskPanel = true;
    // Jede Aufgabe beginnt in Echtzeit: DHCP und Uhr laufen sofort, ohne dass man erst umschalten muss
    this.mode = 'realtime';
    this.playing = false;
    this.stepRequested = false;
    // Neue Aufgabe: Abschnitte in den Gerätefenstern starten eingeklappt
    this.dialog.collapseAll();
    this.replaceTopology(work ?? structuredClone(task.start));
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.renderAll();
  }

  startAuthoring(): void {
    if (this.task && !confirm(t('app.confirmNewTask'))) return;
    this.task = emptyTask(this.topo);
    this.taskMode = 'author';
    this.view.taskPanel = true;
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toolbar.render();
    this.renderAll();
    this.toast(t('app.authoringStarted'));
  }

  loadExampleTask(i: number): void {
    const ex = CATALOG_TASKS[i];
    if (!ex) return;
    if (this.topo.devices.length && !confirm(t('app.confirmExampleTask', { title: ex.task.title }))) return;
    this.loadTask(structuredClone(ex.task), 'student');
  }

  /**
   * Sammlung aus dem Menü (neu) starten: Alles beginnt wieder wie beim ersten Mal. Gespeicherte Stände und Haken
   * der Teilaufgaben gibt es nur, solange man in der Sammlung zwischen den Aufgaben wechselt.
   */
  startFolder(folder: number): void {
    const ex = CATALOG_FOLDERS[folder]?.tasks[0];
    if (!ex) return;
    if (this.topo.devices.length && !confirm(t('app.confirmExampleTask', { title: ex.task.title }))) return;
    for (const key of Object.keys(this.folderWork)) if (key.startsWith(`${folder}:`)) delete this.folderWork[key];
    this.saveFolderWork();
    this.loadTask(structuredClone(ex.task), 'student', undefined, { folder, index: 0 });
  }

  /** Aufgabe aus einem Aufgabenordner laden (startet mit dem gelösten Stand der vorigen Aufgabe) */
  loadFolderTask(folder: number, index: number): void {
    const ex = CATALOG_FOLDERS[folder]?.tasks[index];
    if (!ex) return;
    const inFolder = this.folder?.folder === folder && this.task !== null;
    if (this.topo.devices.length && !inFolder && !confirm(t('app.confirmExampleTask', { title: ex.task.title }))) return;
    const pos = { folder, index };
    // Schon einmal bearbeitet: dort weitermachen, wo man aufgehört hat
    const saved = this.folderWork[folderWorkKey(pos)];
    let work: Topology | null = null;
    if (saved) {
      try {
        work = fromJson(saved.work);
      } catch {
        work = null;
      }
    }
    if (saved && work) {
      // Text und Prüfregeln immer aus der aktuellen Version (sie können sich seit dem Speichern geändert haben);
      // gespeichert bleibt nur das Netz, an dem gearbeitet wurde
      this.loadTask(structuredClone(ex.task), 'student', work, pos);
      this.userTests = Array.isArray(saved.tests) ? saved.tests : [];
      this.saveTaskState();
      this.taskPanel.invalidate();
      this.renderAll();
      this.toast(t('app.folderWorkRestored'));
      return;
    }
    this.loadTask(structuredClone(ex.task), 'student', undefined, pos);
  }

  /** Stand der offenen Teilaufgabe einer Sammlung merken */
  private stashFolderWork(): void {
    if (!this.folder || !this.task || this.taskMode !== 'student') return;
    const key = folderWorkKey(this.folder);
    this.folderWork[key] = { task: this.task, work: toJson(this.topo), tests: this.userTests, done: this.folderWork[key]?.done };
    this.saveFolderWork();
  }

  private saveFolderWork(): void {
    storageSet(STORAGE_FOLDER_WORK, JSON.stringify(this.folderWork));
  }

  /** Ist die Teilaufgabe (zuletzt) vollständig gelöst? Für die Haken in der Sammlungsliste */
  folderTaskDone(pos: FolderPos): boolean {
    return !!this.folderWork[folderWorkKey(pos)]?.done;
  }

  /** Vom Aufgabenbereich gemeldet: Die offene Teilaufgabe ist gelöst bzw. nicht (mehr) gelöst */
  setFolderTaskDone(done: boolean): boolean {
    if (!this.folder || !this.task || this.taskMode !== 'student') return false;
    if (this.folderTaskDone(this.folder) === done) return false;
    const key = folderWorkKey(this.folder);
    this.folderWork[key] = { task: this.task, work: toJson(this.topo), tests: this.userTests, done };
    this.saveFolderWork();
    return true;
  }

  editTask(): void {
    const task = this.task;
    if (!task) return;
    if (task.locks.passwordHash) {
      const pw = prompt(t('app.teacherPassword'));
      if (pw === null) return;
      if (passwordHash(pw, task.salt) !== task.locks.passwordHash) {
        this.toast(t('app.wrongPassword'));
        return;
      }
    }
    this.taskMode = 'author';
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toolbar.render();
    this.renderAll();
  }

  testAsStudent(): void {
    if (!this.task) return;
    this.taskMode = 'student';
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toolbar.render();
    this.renderAll();
    this.toast(t('app.studentView'));
  }

  closeTask(): void {
    if (!this.task) return;
    // Schüler: Das Aufgabennetz verschwindet mit der Aufgabe. Lehrkraft im Editor: Netz bleibt (z. B. zum Speichern)
    const clear = this.taskMode !== 'author';
    if (!confirm(t(clear ? 'app.confirmCloseTaskClear' : 'app.confirmCloseTask'))) return;
    this.stashFolderWork();
    this.task = null;
    this.taskMode = null;
    this.folder = null;
    this.catalogTask = null;
    this.saveTaskState();
    this.taskPanel.invalidate();
    if (clear) {
      // Aufgabe ist zu Ende: weder das Aufgabennetz noch frühere Schritte lassen sich zurückholen
      this.replaceTopology({ devices: [], links: [] });
      this.clearHistory();
    }
    this.toolbar.render();
    this.renderAll();
  }

  setTaskStart(): void {
    if (!this.task) return;
    this.task.start = structuredClone(this.topo);
    this.task.locks.readonly = this.task.locks.readonly.filter((id) => this.topo.devices.some((d) => d.id === id));
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toast(t('app.startTaken'));
  }

  loadTaskStart(): void {
    if (!this.task) return;
    if (!confirm(t('app.confirmLoadStart'))) return;
    const mode = this.taskMode ?? 'author';
    this.loadTask(this.task, mode, undefined, this.folder);
  }

  restartTask(): void {
    if (!this.task) return;
    if (!confirm(t('app.confirmRestart'))) return;
    if (this.folder) {
      delete this.folderWork[folderWorkKey(this.folder)];
      this.saveFolderWork();
    }
    this.loadTask(this.task, 'student', undefined, this.folder);
  }

  exportTask(): void {
    const task = this.task;
    if (!task) return;
    if (!task.checks.length && !confirm(t('app.confirmExportNoChecks'))) return;
    void this.download(`${task.title || t('app.taskFileBase')}.pva`, encodeTaskFile({ format: 'packetviewer-task', version: 1, task })).then((ok) => ok && this.toast(t('app.exported')));
  }

  submitResult(): void {
    const task = this.task;
    if (!task) return;
    const student = prompt(t('app.studentNamePrompt'), '')?.trim();
    if (!student) return;
    const results = this.taskPanel.evaluateNow();
    const { points, max } = score(results);
    const base: Omit<ResultFile, 'hash'> = {
      format: 'packetviewer-result',
      version: 1,
      student,
      date: new Date().toISOString(),
      score: points,
      max,
      results: summarizeResults(results),
      task,
      work: structuredClone(this.topo),
    };
    const file: ResultFile = { ...base, hash: resultHash(base) };
    void this.download(`${task.title || t('app.taskFileBase')} - ${student}.pvr`, encodeResultFile(file)).then((ok) => ok && this.toast(t('app.submitted', { points, max })));
  }

  /** Lehrkraft öffnet eine Abgabe: Prüfsumme kontrollieren und alles neu nachprüfen. */
  private reviewResult(f: ResultFile): void {
    const { hash, ...rest } = f;
    const hashOk = resultHash(rest) === hash;
    const results = evaluate(f.task.checks, f.work);
    const { points, max } = score(results);
    const date = new Date(f.date);
    openModal(
      t('app.reviewTitle', { student: f.student }),
      [
        h(
          'table',
          { class: 'tbl' },
          h('tbody', {},
            h('tr', {}, h('th', {}, t('app.reviewTask')), h('td', {}, f.task.title)),
            h('tr', {}, h('th', {}, t('app.reviewSubmitted')), h('td', {}, Number.isNaN(date.getTime()) ? f.date : date.toLocaleString(getLang()))),
            h('tr', {}, h('th', {}, t('app.reviewClaimed')), h('td', {}, t('app.points', { points: f.score, max: f.max }))),
            h('tr', {}, h('th', {}, t('app.reviewChecked')), h('td', {}, h('b', {}, t('app.points', { points, max })))),
            h('tr', {}, h('th', {}, t('app.reviewHash')), h('td', { class: hashOk ? 'ok' : 'fail' }, hashOk ? t('app.hashOk') : t('app.hashBad'))),
          ),
        ),
        h('ol', { class: 'checklist' }, ...results.map((r) => h('li', { class: r.ok ? 'ok' : 'fail' }, h('span', { class: 'mark' }, r.ok ? '✔' : '✘'), h('div', { class: 'check-body' }, h('div', {}, r.label), h('div', { class: 'muted' }, r.detail)), h('span', { class: 'pts' }, t('app.pointsShort', { n: r.check.points }))))),
        h('p', { class: 'muted' }, t('app.reviewAfterClose')),
      ],
      [{ label: t('app.viewNetwork'), primary: true, onClick: () => this.loadTask(f.task, 'student', f.work) }],
      true,
    );
  }

  /** Nach Hinzufügen/Löschen von Geräten oder Kabeln. */
  structureChanged(): void {
    this.engine.sync();
    this.save();
    this.commitHistory();
    this.scheduleUi();
  }

  /** Nach dem Verschieben eines Geräts (Ende des Ziehens). */
  deviceMoved(): void {
    if (this.engine.updateWlan()) this.scheduleUi();
    this.save();
    this.commitHistory();
  }

  // ---------- Rückgängig / Wiederholen ----------

  private history: string[] = [];
  private future: string[] = [];
  private static readonly MAX_HISTORY = 100;

  /** Merkt sich den aktuellen Stand als Schritt (nur wenn sich etwas geändert hat). */
  commitHistory(): void {
    const snap = toJson(this.topo);
    if (this.history[this.history.length - 1] === snap) return;
    this.history.push(snap);
    if (this.history.length > App.MAX_HISTORY) this.history.shift();
    this.future = [];
    this.toolbar?.render();
  }

  /** Verlauf leeren: Nur der aktuelle Stand bleibt, Rückgängig/Wiederholen sind danach leer */
  clearHistory(): void {
    this.history = [toJson(this.topo)];
    this.future = [];
    this.toolbar?.render();
  }

  canUndo(): boolean {
    return this.history.length > 1;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(): void {
    if (!this.canUndo()) return;
    const cur = this.history.pop();
    if (cur) this.future.push(cur);
    this.restoreSnapshot(this.history[this.history.length - 1]);
  }

  redo(): void {
    const next = this.future.pop();
    if (!next) return;
    this.history.push(next);
    this.restoreSnapshot(next);
  }

  private restoreSnapshot(snap: string): void {
    this.replaceTopology(fromJson(snap), false);
    this.toolbar.render();
  }

  /** Nach Änderung der Konfiguration eines Geräts. */
  configChanged(id: string): void {
    const dev = this.engine.device(id);
    if (dev instanceof L3Device) dev.configUpdated();
    else if (dev instanceof SwitchDevice) this.engine.restartStp();
    if (dev instanceof L3SwitchDevice && dev.l2Changed()) this.engine.restartStp();
    if (dev instanceof RouterDevice) this.engine.restartRip();
    this.engine.updateWlan();
    this.save();
    this.commitHistory();
    this.scheduleUi();
  }

  // ---------- Einfaches Paket (PDU) ----------

  /** Kann dieses Gerät Quelle eines einfachen Pakets sein? (für das Kontextmenü) */
  canSendPdu(id: string): boolean {
    const dev = this.engine.device(id);
    return dev instanceof HostDevice || dev instanceof RouterDevice;
  }

  /** Geräte, die per Kontextmenü eine freie Adresse aus 192.168.1.0/24 bekommen können (gesperrte ausgenommen) */
  quickIpTargets(ids: string[]): DeviceConfig[] {
    return ids
      .map((id) => this.topo.devices.find((d) => d.id === id))
      .filter((d): d is DeviceConfig => !!d && canQuickIp(d) && !this.isReadonly(d.id));
  }

  /** Alle statisch eingestellten Endgeräte im Netz ohne IP-Adresse (kein DHCP, keine Router, gesperrte ausgenommen) */
  noIpTargets(): DeviceConfig[] {
    return this.quickIpTargets(this.topo.devices.map((d) => d.id)).filter(hasNoIp);
  }

  /** Kontextmenü: freie statische Adressen aus 192.168.1.0/24 vergeben (ein Rückgängig-Schritt) */
  quickIp(ids: string[]): void {
    // Von links nach rechts, oben nach unten nummerieren – so wie man das Netz sieht
    const devs = this.quickIpTargets(ids).sort((a, b) => a.y - b.y || a.x - b.x);
    const res = assignQuickIps(this.topo, devs);
    const done = res.filter((r) => r.ip);
    for (const r of done) {
      const dev = this.engine.device(r.id);
      if (dev instanceof L3Device) dev.configUpdated();
    }
    if (done.some((r) => this.topo.devices.find((d) => d.id === r.id)?.type === 'router')) this.engine.restartRip();
    this.save();
    this.commitHistory();
    this.scheduleUi();
    const full = res.some((r) => r.skipped === 'full');
    if (done.length) this.toast(done.map((r) => `${r.name}: ${r.ip}`).join(' · ') + (full ? ` · ${t('app.quickIpFull')}` : ''), full ? 'warn' : 'info');
    else this.toast(full ? t('app.quickIpFull') : t('app.quickIpNothing'), full ? 'warn' : 'info');
  }

  /** Kontextmenü: Ping von diesem Gerät starten – danach das Ziel anklicken */
  startPduFrom(id: string): void {
    this.setTool({ kind: 'pdu' });
    this.pduClick(id);
  }

  pduClick(id: string): void {
    const tool = this.tool;
    if (tool.kind !== 'pdu') return;
    const dev = this.engine.device(id);
    const v6 = !!tool.v6 && !!this.topo.ipv6;
    /** Erste globale IPv6-Adresse eines Geräts; Endgeräte ohne globale Adresse: ihre Link-Local-Adresse */
    const ip6Of = (x: unknown) =>
      x instanceof L3Device ? (x.cfg.ports.map((_, i) => x.global6(i)).find((a): a is string => !!a) ?? (x instanceof HostDevice ? x.linkLocalOf(0) : null)) : null;
    if (!tool.from) {
      if (!(dev instanceof HostDevice || dev instanceof RouterDevice)) {
        this.toast(t('app.pduSourceHost'));
        return;
      }
      const noIp = v6 ? !ip6Of(dev) : dev instanceof HostDevice ? !dev.hasIp() : !dev.cfg.ports.some((p) => isValidIp(p.ip));
      if (noIp) {
        this.toast(t(v6 ? 'app.noIp6' : 'app.noIp', { name: dev.cfg.name }));
        return;
      }
      this.setTool({ kind: 'pdu', from: id, v6: tool.v6 });
      return;
    }
    if (id === tool.from) return;
    const target = this.topo.devices.find((d) => d.id === id);
    const ip = v6 ? ip6Of(this.engine.device(id)) : target?.ports.find((p) => isValidIp(p.ip))?.ip;
    if (!target || !ip) {
      this.toast(t(v6 ? 'app.noIp6' : 'app.noIp', { name: target?.name ?? t('app.target') }));
      return;
    }
    const from = tool.from;
    const fromName = this.engine.name(from);
    this.setTool({ kind: 'select' }); // Paket ist unterwegs: zurück zur Auswahl, damit man den Umschlag gleich anklicken kann
    if (this.terminal(from).busy) {
      this.toast(t('app.busy', { name: fromName }));
      return;
    }
    executeCommand(this, from, `ping -n 1 ${ip}`, (lines) => {
      // Endgerät (Windows-Ausgabe) oder Router (Cisco-Ausgabe)
      const ok = lines.some((l) => (l.startsWith('Antwort von') && l.includes('Bytes=')) || l.startsWith('Success rate is 100'));
      this.toast(t(ok ? 'app.pingOk' : 'app.pingFail', { from: fromName, to: target.name, ip }));
    });
  }

  // ---------- Simulation ----------

  hasBreakpoint(id: string): boolean {
    return this.breakpoints.has(id);
  }

  toggleBreakpoint(id: string): void {
    if (this.breakpoints.has(id)) this.breakpoints.delete(id);
    else this.breakpoints.add(id);
    this.renderAll();
  }

  /** Alle Breakpoints entfernen */
  clearBreakpoints(): void {
    this.breakpoints.clear();
    this.renderAll();
  }

  /**
   * Hat eine der gerade angekommenen Übertragungen ein Gerät mit Breakpoint erreicht? Dann anhalten:
   * aus Echtzeit in den Simulationsmodus wechseln bzw. das Abspielen pausieren.
   */
  private checkBreakpoint(due: Delivery[]): void {
    if (!this.breakpoints.size || (this.mode !== 'realtime' && !this.playing)) return;
    const hit = due.find((d) => this.visible(d) && this.breakpoints.has(d.to.device) && this.topo.devices.some((x) => x.id === d.to.device));
    if (!hit) return;
    this.mode = 'simulation';
    this.playing = false;
    this.stepRequested = false;
    this.toast(t('app.breakpointHit', { device: this.engine.name(hit.to.device), proto: protoOf(hit.frame) }));
    this.renderAll();
  }

  setMode(m: 'realtime' | 'simulation'): void {
    this.mode = m;
    this.playing = false;
    this.stepRequested = false;
    this.renderAll();
  }

  togglePlay(): void {
    this.playing = !this.playing;
    this.renderAll();
  }

  step(): void {
    if (this.mode !== 'simulation') return;
    this.playing = false;
    this.stepRequested = true;
    this.renderAll();
  }

  /** „Alles zurücksetzen“ wirkt wie ein Neustart aller Geräte: DHCP-Clients holen sich ihre Adresse neu */
  /** Darf die Ereignisliste geleert werden? Nur, wenn gerade kein Paket unterwegs ist. */
  canClearLog(): boolean {
    return this.engine.inFlight().length === 0 && this.engine.log.length > 0;
  }

  /** Ereignisliste leeren – das Netz (ARP-Tabellen, Leases, Verbindungen) bleibt, wie es ist */
  clearLog(): void {
    if (!this.canClearLog()) return;
    this.engine.clearLog();
    this.selected = null;
    this.renderAll();
  }

  /** Lease-Uhr bis zum nächsten Termin vorspulen (z. B. T1 eines Clients) */
  skipClock(): void {
    if (!this.engine.skipToNextClockEvent()) return;
    this.sim.renderClock();
    this.scheduleUi();
  }

  resetSim(): void {
    this.engine.reset();
    for (const d of this.topo.devices) {
      const dev = this.engine.device(d.id);
      if (dev instanceof HostDevice) dev.forgetLease();
    }
    this.canvas.clearDrops();
    this.canvas.clearArrivals();
    this.anim = null;
    this.selected = null;
    for (const term of this.terminals.values()) {
      if (term.busy) {
        term.busy = false;
        term.lines.push('(abgebrochen)', '');
      }
    }
    for (const b of this.browsers.values()) {
      if (b.loading) {
        b.loading = false;
        b.error = t('app.aborted');
      }
    }
    this.save();
    this.renderAll();
    this.startDhcpClients();
    this.toast(t('app.resetDone'));
  }

  /**
   * Paket-Popup wurde geöffnet: für Beobachtungsregeln („Paket angesehen“) merken, welches Protokoll
   * an welchen Geräten angesehen wurde (beide Enden des Kabels bzw. der Absender).
   */
  notePacketView(info: { frame: Frame; link?: { from: Endpoint; to: Endpoint }; sender?: string }): void {
    if (!this.task?.checks.some((c) => c.type === 'packet')) return;
    const proto = frameEsp(info.frame) ? 'ESP' : protoOf(info.frame);
    const devs = info.link ? [info.link.from.device, info.link.to.device] : info.sender ? [info.sender] : [];
    for (const from of devs) {
      if (this.userTests.some((x) => x.kind === 'packet' && x.from === from && x.target === proto)) continue;
      this.engine.userTest({ kind: 'packet', from, target: proto, ok: true });
    }
  }

  /** Klick auf einen Umschlag: PDU-Popup neben dem Paket öffnen (Simulation pausiert). */
  selectPacket(deliveryId: number, at?: { x: number; y: number }): void {
    const d = [...(this.anim?.items ?? []), ...this.engine.inFlight()].find((x) => x.id === deliveryId);
    if (!d) return;
    const title = `${this.engine.name(d.from.device)} → ${this.engine.name(d.to.device)}`;
    const link = { from: d.from, to: d.to };
    this.selected = { title: t('app.inTransit', { title }), frame: d.frame, link, sentAt: d.sentAt, phase: 'sending' };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: d.frame, title, link, sentAt: d.sentAt, phase: 'sending' }, at);
  }

  /** Hat der Router das gerade empfangene LAN-Paket verschlüsselt in den VPN-Tunnel geschickt? */
  private entersTunnel(d: Delivery): boolean {
    const dev = this.engine.device(d.to.device);
    const p = d.frame.payload;
    if (!(dev instanceof RouterDevice) || p.kind !== 'IPv4' || frameEsp(d.frame)) return false;
    // Einwahl: Ziel ist ein eingewählter Client (auch Antworten aus dem Internet bei Full Tunnel)
    if (dev.ra.sessionFor(p.dst)) return true;
    if (d.to.port === 2) return false;
    // Auch das erste Paket, das auf den Tunnelaufbau wartet: es geht danach verschlüsselt weiter
    return dev.tunnel.state !== 'failed' && dev.tunnel.matches(p);
  }

  /** Entschlüsselt der Empfänger das ESP-Paket (Tunnelende)? Ein NAT-Router dazwischen übersetzt es nur. */
  private decryptsHere(d: Delivery): boolean {
    const p = d.frame.payload;
    if (p.kind !== 'IPv4' || !frameEsp(d.frame)) return false;
    const dev = this.engine.device(d.to.device);
    if (dev instanceof RouterDevice) return dev.vpnOwner(p) !== null;
    return dev instanceof HostDevice && dev.vpnClient.state === 'up';
  }

  /** Ist der Empfänger das Ziel des Pakets (statt nur Zwischenstation)? */
  private isFinalRecipient(d: Delivery): boolean {
    const dev = this.engine.device(d.to.device);
    if (!(dev instanceof L3Device)) return false; // Switch: leitet nur weiter
    const p = d.frame.payload;
    if (p.kind === 'ARP') return dev.cfg.ports[d.to.port]?.ip === p.targetIp;
    if (p.kind === 'IPv4') {
      // NAT-Router: Antwort an die WAN-Adresse geht übersetzt weiter ins LAN – er ist nicht das Ziel
      if (dev instanceof RouterDevice && dev.natForwards(p, d.to.port)) return false;
      return p.dst === '255.255.255.255' || dev.isLocalIp(p.dst);
    }
    if (p.kind === 'IPv6') return dev.isLocalIp6(p.dst);
    return false;
  }

  /** Klick auf ein durchgestrichenes (verworfenes) Paket */
  showDropped(info: { device: string; frame: Frame; reason: string }, at?: { x: number; y: number }): void {
    const title = t('app.droppedTitle', { device: this.engine.name(info.device), reason: info.reason });
    // Den zugehörigen Empfang im Protokoll suchen: Damit zeigt die OSI-Ansicht die Entkapselung bis zum Verwerfen
    const entry = this.engine.log.find((e) => e.frame === info.frame);
    const link = entry?.link;
    const sentAt = entry ? entry.time - 1 : undefined;
    this.selected = { title, frame: info.frame, link, sentAt, phase: 'arrived' };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: info.frame, title, link, sentAt, phase: 'arrived' }, at);
  }

  /** Klick auf ein angekommenes Paket am Ziel: Entkapselung beim Empfänger zeigen */
  showArrived(info: { device: string; frame: Frame }, at?: { x: number; y: number }): void {
    const entry = this.engine.log.find((e) => e.frame === info.frame);
    const link = entry?.link;
    const sentAt = entry ? entry.time - 1 : undefined;
    const title = link ? `${this.engine.name(link.from.device)} → ${this.engine.name(link.to.device)}` : this.engine.name(info.device);
    this.selected = { title: t('app.arrivedTitle', { title }), frame: info.frame, link, sentAt, phase: 'arrived' };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: info.frame, title, link, sentAt, phase: 'arrived' }, at);
  }

  /** Klick auf ein Ereignis in der Liste: Details nur in der Seitenleiste. */
  selectFrame(title: string, frame: Frame, logId?: number, link?: { from: Endpoint; to: Endpoint }): void {
    const entry = logId !== undefined ? this.engine.log.find((e) => e.id === logId) : undefined;
    const sentAt = entry ? entry.time - 1 : undefined;
    this.selected = { title, frame, logId, link, sentAt, phase: 'arrived' };
    this.sim.render();
    // Paket-Details gibt es nur noch als Popup
    this.pdu.open({ frame, title, link, sentAt, phase: 'arrived' }); // offenes Popup mitführen
  }

  /** Die aktuelle Auswahl als PDU-Popup öffnen. */
  openSelectedPdu(): void {
    const s = this.selected;
    if (s) this.pdu.open({ frame: s.frame, title: s.title, link: s.link, sentAt: s.sentAt, phase: s.phase, sender: s.sender });
  }

  private lastFrame = 0;

  private loop = (now: number): void => {
    const e = this.engine;
    // Lease-Uhr: läuft in Echtzeit mit der echten Zeit (Hintergrund-Tab: höchstens 1 s je Bild), im Simulationsmodus steht sie
    const dt = this.lastFrame ? Math.min(1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    if (this.mode === 'realtime' && dt > 0) {
      const sec = Math.floor(e.clock);
      e.advanceClock(dt);
      if (Math.floor(e.clock) !== sec) this.sim.renderClock();
    }
    if (!this.anim) {
      const run = this.mode === 'realtime' || this.playing || this.stepRequested;
      // Nächster Schritt, Abspielen oder Echtzeit: stehen gebliebene Markierungen (angekommen/verworfen) entfernen
      if (run) this.canvas.clearSticky();
      if (run && e.nextTime() !== null) {
        // Ausgefilterte Protokolle werden nicht animiert: Solche Schritte laufen sofort durch,
        // ein "Schritt" endet erst beim nächsten sichtbaren Paket.
        let guard = 0;
        let ups = e.upcoming().filter((d) => this.visible(d));
        while (ups.length === 0 && e.nextTime() !== null && guard++ < 500) {
          e.advance();
          ups = e.upcoming().filter((d) => this.visible(d));
        }
        if (ups.length > 0) this.anim = { items: ups, start: now, dur: this.mode === 'realtime' ? 140 : 900 / this.speed };
        else if (e.nextTime() === null) this.stepRequested = false;
      } else {
        this.stepRequested = false;
      }
    }
    let items: { d: Delivery; p: number; raw?: number }[] = [];
    if (this.anim) {
      const p = Math.min(1, (now - this.anim.start) / this.anim.dur);
      // Ease-in-out: sanft aus dem Gerät heraus, sanft am nächsten Gerät ankommen
      const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      items = this.anim.items.map((d) => ({ d, p: eased, raw: p }));
      if (p >= 1) {
        this.anim = null;
        this.stepRequested = false;
        const due = e.advance();
        // Breakpoint erreicht: anhalten, bevor die Markierungen gesetzt werden (die bleiben dann stehen)
        this.checkBreakpoint(due);
        // Einzelschritt: Markierungen bleiben bis zum nächsten Schritt stehen; beim Abspielen und in Echtzeit blenden sie aus
        const sticky = this.mode === 'simulation' && !this.playing;
        this.pdu.delivered(due); // offenes Popup: angekommenes Paket → Entkapselung zeigen
        for (const d of due) {
          if (!this.visible(d)) continue;
          if (d.dropped) {
            // Empfänger hat das Paket verworfen → durchgestrichen am Gerät
            this.canvas.markDrop(d.to.device, d.frame, d.dropped, sticky);
          } else if (this.isFinalRecipient(d)) {
            // Empfangs-Ring nur beim eigentlichen Ziel – nicht an Switches/Routern, die nur weiterleiten.
            // ESP am VPN-Router: Tunnelende, das innere Paket geht weiter → „entschlüsselt“ statt Haken
            const esp = this.decryptsHere(d);
            if (!esp) this.canvas.pulse(d.to.device, d.frame);
            this.canvas.markArrived(d.to.device, d.frame, sticky, esp ? 'decrypt' : 'arrived');
            // VPN-Client: Das ausgepackte innere Paket ist hier am Ziel – daneben mit Haken und Empfangs-Ring zeigen
            const inner = esp && this.engine.device(d.to.device) instanceof HostDevice ? frameEsp(d.frame)?.inner : undefined;
            if (inner) {
              const innerFrame: Frame = { ...d.frame, payload: inner };
              this.canvas.pulse(d.to.device, innerFrame);
              this.canvas.markArrived(d.to.device, innerFrame, sticky, 'arrived', true);
            }
          } else if (this.entersTunnel(d)) {
            this.canvas.markArrived(d.to.device, d.frame, sticky, 'encrypt');
          }
        }
      }
    } else if (this.mode === 'simulation') {
      this.skipHidden();
      items = e
        .upcoming()
        .filter((d) => this.visible(d))
        .map((d) => ({ d, p: 0 })); // gleiche Stelle, an der die Animation startet und die vorige endete
    }
    this.canvas.renderPackets(items, this.waitingPackets());
    requestAnimationFrame(this.loop);
  };

  /**
   * Simulation in Ruhe: Ausgefilterte Pakete sofort durchlaufen lassen, damit das nächste sichtbare Paket
   * schon beim Absender liegt (sonst sieht man z. B. nach einer Webanfrage mit ausgeblendetem ARP/TCP nichts,
   * bis man „Weiter“ klickt). Timer werden nicht ausgelöst – die Simulation läuft also nicht von selbst weiter.
   */
  private skipHidden(): void {
    const e = this.engine;
    for (let guard = 0; guard < 200; guard++) {
      const ups = e.upcoming();
      // Nächstes Ereignis ist nur ein Timer, ein sichtbares Paket steht an, oder Sturm: anhalten
      if (ups.length === 0 || ups.some((d) => this.visible(d)) || e.inFlight().length > 100) return;
      e.advance();
    }
  }

  /** Pakete, die an einem Gerät auf die ARP-Auflösung warten (werden am Gerät als Umschlag gezeigt). */
  waitingPackets(): WaitingPacket[] {
    const out: WaitingPacket[] = [];
    for (const dev of this.engine.devices.values()) {
      if (!(dev instanceof L3Device)) continue;
      dev.waiting().forEach((w, i) => {
        const port = dev.cfg.ports[w.port];
        const frame: Frame = { src: port?.mac ?? '?', dst: t('app.arpPendingDst'), payload: w.packet };
        if (!shownBy(this.filters, frame)) return;
        out.push({ key: `${dev.cfg.id}|${i}`, device: dev.cfg.id, frame, nextHop: w.nextHop });
      });
      if (dev instanceof RouterDevice) {
        dev.tunnel.queued().forEach((packet, i) => {
          const frame: Frame = { src: dev.cfg.ports[2]?.mac ?? '?', dst: t('app.vpnPendingDst'), payload: packet };
          if (!shownBy(this.filters, frame)) return;
          out.push({ key: `${dev.cfg.id}|vpn${i}`, device: dev.cfg.id, frame, nextHop: dev.cfg.vpn?.peer ?? '', vpn: true });
        });
      }
    }
    return out;
  }

  /** Klick auf ein wartendes Paket am Gerät */
  selectWaiting(key: string, at?: { x: number; y: number }): void {
    const w = this.waitingPackets().find((x) => x.key === key);
    if (!w) return;
    const title = t(w.vpn ? 'app.waitingVpn' : 'app.waitingArp', { device: this.engine.name(w.device), hop: w.nextHop });
    this.selected = { title, frame: w.frame, phase: 'sending', sender: w.device };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: w.frame, title, phase: 'sending', sender: w.device }, at);
  }

  // ---------- Endgeräte: Terminal, Browser, DHCP ----------

  terminal(id: string): TerminalState {
    let term = this.terminals.get(id);
    if (!term) {
      term = { lines: [], busy: false, history: [], runId: 0 };
      this.terminals.set(id, term);
    }
    return term;
  }

  browser(id: string): BrowserState {
    let b = this.browsers.get(id);
    if (!b) {
      b = { url: this.topo.devices.find((d) => d.id === id)?.browserUrl || 'www.example.com', loading: false };
      this.browsers.set(id, b);
    }
    return b;
  }

  browse(id: string, url: string): void {
    const dev = this.engine.device(id);
    if (!(dev instanceof HostDevice)) return;
    const st = this.browser(id);
    st.url = url;
    st.loading = true;
    st.error = undefined;
    st.html = undefined;
    st.status = undefined;
    st.file = undefined;
    dev.browse(url, (r) => {
      st.loading = false;
      if (r.file) {
        st.file = r.file;
        st.status = r.status;
        st.ip = r.ip;
      } else if (r.body !== undefined) {
        st.html = r.body;
        st.status = r.status;
        st.ip = r.ip;
      } else {
        st.error = r.error ?? t('app.unknownError');
      }
      this.scheduleUi();
    });
    this.scheduleUi();
  }

  private startDhcpClients(): void {
    for (const d of this.topo.devices) this.autoDhcp(d.id);
    this.engine.startIpv6();
  }

  /** Holt automatisch eine Adresse per DHCP, wenn das Gerät auf DHCP steht und verbunden ist. */
  autoDhcp(id: string): void {
    const dev = this.engine.device(id);
    if (!(dev instanceof HostDevice) || !dev.cfg.dhcpClient || dev.dhcpRunning) return;
    if (!this.engine.peerOf(id, 0) || this.terminal(id).busy) return;
    // Adresse noch da (z. B. nach dem Neuladen), aber keine Lease bekannt: beim Server bestätigen lassen
    if (dev.hasIp()) {
      if (!dev.leaseInfo()) dev.rebootLease();
      return;
    }
    executeCommand(this, id, 'ipconfig /renew');
  }

  // ---------- Dateien & Persistenz ----------

  save(): void {
    storageSet(STORAGE_TOPO, toJson(this.topo));
  }

  private loadAutosave(): Topology | null {
    const s = storageGet(STORAGE_TOPO);
    if (!s) return null;
    try {
      return fromJson(s);
    } catch {
      return null;
    }
  }

  private loadView(): void {
    const s = storageGet(STORAGE_VIEW);
    if (!s) return;
    try {
      this.view = { ...this.view, ...(JSON.parse(s) as Partial<ViewOptions>) };
    } catch {
      /* ignorieren */
    }
  }

  /** Ersetzt das ganze Netz. record = als Schritt für Rückgängig merken. */
  replaceTopology(topo: Topology, record = true): void {
    localizeDefaults(topo);
    this.topo = topo;
    this.selection = new Set();
    this.engine.setTopology(topo);
    this.terminals.clear();
    this.browsers.clear();
    this.dialog.close();
    this.anim = null;
    this.selected = null;
    this.save();
    this.setTool({ kind: 'select' });
    if (record) this.commitHistory();
    this.startDhcpClients();
    requestAnimationFrame(() => this.canvas.fitIfNeeded());
  }

  newTopology(): void {
    // In einer Aufgabe: Aufgabe schließen und leer beginnen („Neu beginnen“ im Aufgabenbereich startet sie neu)
    if (this.task && this.taskMode === 'student') {
      if (!confirm(t('app.confirmNewCloseTask'))) return;
      this.stashFolderWork();
      this.task = null;
      this.taskMode = null;
      this.folder = null;
      this.catalogTask = null;
      this.saveTaskState();
      this.taskPanel.invalidate();
      this.replaceTopology({ devices: [], links: [] });
      this.clearHistory();
      this.toolbar.render();
      this.renderAll();
      return;
    }
    if (this.topo.devices.length && !confirm(t('app.confirmNew'))) return;
    this.replaceTopology({ devices: [], links: [] });
  }

  /** Beispielnetz laden: "klein" = Switch + 3 Endgeräte, "schule" = Schulnetz mit Router, Server und Internet, "routing" = statisches Routing über 3 Router */
  loadExample(kind: ExampleNetwork = 'schule'): void {
    const build = CATALOG_NETWORKS?.[kind];
    if (!build) return;
    if (this.task && this.taskMode === 'student') {
      if (!confirm(t('app.confirmExampleCloseTask'))) return;
      this.stashFolderWork();
      this.task = null;
      this.taskMode = null;
      this.folder = null;
      this.catalogTask = null;
      this.saveTaskState();
      this.taskPanel.invalidate();
    } else if (this.topo.devices.length && !confirm(t('app.confirmReplaceExample'))) {
      return;
    }
    this.replaceTopology(build());
    // Beispiel mittig zeigen (nie größer als 100 %)
    requestAnimationFrame(() => this.canvas.fit(1));
  }

  /** Öffnet Netzwerk (.json), Aufgabe (.pva) oder Abgabe (.pvr) – der Typ wird am Inhalt erkannt. */
  openFile(): void {
    const input = h('input', { type: 'file', accept: '.json,.pva,.pvr,application/json' });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        const decoded = decodeFile(text);
        if (decoded.kind === 'task') {
          const tf = decoded.file;
          this.loadTask(tf.task, tf.draft ? 'author' : 'student', tf.work);
          this.toast(t(tf.draft ? 'app.draftOpened' : 'app.taskOpened', { title: tf.task.title }));
        } else if (decoded.kind === 'result') {
          this.reviewResult(decoded.file);
        } else {
          const topo = fromJson(text);
          if (this.task) {
            this.stashFolderWork();
            this.task = null;
            this.taskMode = null;
            this.folder = null;
            this.catalogTask = null;
            this.saveTaskState();
            this.taskPanel.invalidate();
          }
          this.replaceTopology(topo);
          this.toast(t('app.fileLoaded', { name: f.name }));
        }
      } catch (err) {
        this.toast(t('app.loadError', { msg: (err as Error).message }));
      }
    });
    input.click();
  }

  /** Speichern: normales Netz als .json; in einer Aufgabe der Arbeitsstand bzw. der Entwurf als .pva. */
  saveFile(): void {
    const task = this.task;
    const title = task?.title || t('app.taskFileBase');
    if (task && this.taskMode === 'student') {
      void this.download(t('app.workFile', { title }), encodeTaskFile({ format: 'packetviewer-task', version: 1, task, work: this.topo })).then((ok) => ok && this.toast(t('app.workSaved')));
      return;
    }
    if (task && this.taskMode === 'author') {
      void this.download(t('app.draftFile', { title }), encodeTaskFile({ format: 'packetviewer-task', version: 1, task, work: this.topo, draft: true })).then((ok) => ok && this.toast(t('app.draftSaved')));
      return;
    }
    // Mit „Speichern unter“ gibt man den Namen dort ein – keine eigene Rückfrage
    if (this.canPickFile) {
      void this.download(`${t('app.fileNameDefault')}.json`, toJson(this.topo), 'application/json');
      return;
    }
    const name = prompt(t('app.fileNamePrompt'), t('app.fileNameDefault'));
    if (name === null) return;
    const file = name.trim() || t('app.fileNameDefault');
    void this.download(file.endsWith('.json') ? file : `${file}.json`, toJson(this.topo), 'application/json');
  }

  showHelp(): void {
    const close = () => overlay.remove();
    const overlay = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'dialog help' },
        h('div', { class: 'dlg-head' }, h('h2', {}, t('app.help.title')), h('button', { class: 'icon-btn', onClick: close }, '✕')),
        h(
          'div',
          { class: 'dlg-body' },
          h(
            'ol',
            {},
            h('li', {}, t('app.help.devices')),
            h('li', {}, t('app.help.cable')),
            h('li', {}, t('app.help.config')),
            h('li', {}, t('app.help.test')),
            h('li', {}, t('app.help.pdu')),
            h('li', {}, t('app.help.sim')),
            h('li', {}, t('app.help.notes')),
            h('li', {}, t('app.help.save')),
            h('li', {}, t('app.help.tasks')),
            h('li', {}, t('app.help.teachers')),
            h('li', {}, t('app.help.switches')),
            h('li', {}, t('app.help.router')),
            h('li', {}, t('app.help.language')),
            h('li', {}, t('app.help.keys')),
          ),
          h('p', { class: 'muted' }, t('app.help.internet')),
        ),
      ),
    );
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close();
    });
    const box = overlay.querySelector<HTMLElement>('.dialog');
    const head = overlay.querySelector<HTMLElement>('.dlg-head');
    if (box && head) makeDraggable(box, head);
    this.root.append(overlay);
  }
}

/** Schlüssel einer Teilaufgabe; die Anzahl der Aufgaben verwirft alte Stände, falls sich die Sammlung geändert hat */
function folderWorkKey(pos: FolderPos): string {
  return `${pos.folder}:${pos.index}:${CATALOG_FOLDERS[pos.folder]?.tasks.length ?? 0}`;
}

function loadFolderWork(): Record<string, FolderWork> {
  try {
    const v = JSON.parse(storageGet(STORAGE_FOLDER_WORK) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, FolderWork>) : {};
  } catch {
    return {};
  }
}
