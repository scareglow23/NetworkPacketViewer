// Zentrale Anwendung: Zustand, Persistenz, Animationsschleife und Verbindung der UI-Teile.
import { Engine, type Delivery, type Endpoint } from '../sim/engine';
import { PduWindow } from './pdu-view';
import { L3Device } from '../sim/l3';
import { HostDevice } from '../sim/devices/host';
import { SwitchDevice } from '../sim/devices/switch';
import { RouterDevice } from '../sim/devices/router';
import {
  cloneDevices,
  connect,
  createDevice,
  removeDevice,
  removeLink,
  DEVICE_LABELS,
  type DeviceConfig,
  type DeviceType,
  type LinkConfig,
  type LinkEnd,
  type Topology,
} from '../model/topology';
import { createExample, createHubVsSwitch, createStarter, createStormDemo } from '../model/example';
import { fromJson, toJson } from '../model/serialize';
import { FILTER_PROTOS, protoOf, type Frame, type Proto } from '../net/packets';
import { isValidIp } from '../net/addr';
import { Canvas } from './canvas';
import { Toolbar } from './toolbar';
import { SimPanel } from './sim-panel';
import { DeviceDialog } from './device-dialog';
import { executeCommand } from './terminal';
import { h, makeDraggable, storageGet, storageSet } from './dom';
import { TaskPanel } from './task-panel';
import { openModal } from './modal';
import {
  decodeFile,
  emptyTask,
  encodeResultFile,
  encodeTaskFile,
  normalizeTask,
  passwordHash,
  resultHash,
  type ResultFile,
  type Task,
} from '../model/task';
import { evaluate, score, summarizeResults } from '../task/checker';
import { EXAMPLE_TASKS } from '../task/examples';

const STORAGE_TOPO = 'packetviewer.topology.v1';
const STORAGE_VIEW = 'packetviewer.view.v1';
const STORAGE_TASK = 'packetviewer.task.v1';

export type TaskMode = 'student' | 'author';

/** Ein Paket, das noch am Gerät liegt (z. B. weil die MAC des nächsten Hops per ARP gesucht wird). */
export interface WaitingPacket {
  key: string;
  device: string;
  frame: Frame;
  nextHop: string;
}

export type Tool =
  | { kind: 'select' }
  | { kind: 'place'; type: DeviceType }
  | { kind: 'cable'; first?: LinkEnd & { auto?: boolean } }
  | { kind: 'delete' }
  | { kind: 'pdu'; from?: string };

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
}

export interface ViewOptions {
  showIps: boolean;
  showPorts: boolean;
  /** Werkzeugleiste sichtbar */
  toolbar: boolean;
  /** Simulations-Seitenleiste sichtbar */
  sidebar: boolean;
  logOpen: boolean;
  detailOpen: boolean;
  /** Ereignisliste: nur Ergebnisse (einfach) statt jedes Pakets */
  logSimple?: boolean;
  /** Aufgabenbereich sichtbar (falls eine Aufgabe geladen ist) */
  taskPanel: boolean;
}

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
  readonly filters = new Set<Proto>(FILTER_PROTOS);
  selected: { title: string; frame: Frame; logId?: number; link?: { from: Endpoint; to: Endpoint }; sentAt?: number; phase?: 'sending' | 'arrived'; sender?: string } | null = null;
  view: ViewOptions = { showIps: true, showPorts: true, toolbar: true, sidebar: true, logOpen: true, detailOpen: true, taskPanel: true };
  task: Task | null = null;
  taskMode: TaskMode | null = null;
  /** Mehrfachauswahl auf der Arbeitsfläche (Geräte-IDs) */
  selection = new Set<string>();
  private clipboard: { devices: DeviceConfig[]; links: LinkConfig[] } | null = null;
  private pasteCount = 0;
  readonly terminals = new Map<string, TerminalState>();
  readonly browsers = new Map<string, BrowserState>();
  readonly canvas: Canvas;
  readonly toolbar: Toolbar;
  readonly sim: SimPanel;
  readonly dialog: DeviceDialog;
  readonly pdu: PduWindow;
  readonly taskPanel: TaskPanel;
  private readonly statusEl: HTMLElement;
  private readonly floatLeft: HTMLElement;
  private readonly floatRight: HTMLElement;
  private uiPending = false;

  constructor(private readonly root: HTMLElement) {
    const saved = this.loadAutosave();
    const firstVisit = !saved;
    this.topo = saved ?? createStarter();
    this.loadView();
    this.loadTaskState();
    this.engine = new Engine(this.topo);

    const header = h('header', { class: 'toolbar' });
    const wrap = h('div', { class: 'canvas-wrap' });
    const aside = h('aside', { class: 'sim' });
    const taskAside = h('aside', { class: 'task-panel' });
    this.statusEl = h('footer', { class: 'statusbar' });
    this.floatLeft = h('div', { class: 'float-bar left' });
    this.floatRight = h('div', { class: 'float-bar right' });
    wrap.append(this.floatLeft, this.floatRight);
    root.append(header, h('main', { class: 'workspace' }, taskAside, wrap, aside), this.statusEl);

    this.canvas = new Canvas(this, wrap);
    this.toolbar = new Toolbar(this, header);
    this.sim = new SimPanel(this, aside);
    this.dialog = new DeviceDialog(this, root);
    this.pdu = new PduWindow(this, root);
    this.taskPanel = new TaskPanel(this, taskAside);

    this.engine.subscribe(() => this.scheduleUi());
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.canvas.render());

    this.history = [toJson(this.topo)];
    this.renderAll();
    // Direktlink auf eine Beispielaufgabe, z. B. index.html#beispiel=2
    const m = /beispiel=(\d+)/.exec(location.hash);
    const ex = m ? EXAMPLE_TASKS[Number(m[1]) - 1] : undefined;
    if (ex) this.loadTask(structuredClone(ex.task), 'student');
    else this.startDhcpClients();
    // Beim ersten Besuch das Startnetz mittig zeigen
    if (firstVisit && !ex) requestAnimationFrame(() => this.canvas.fit(1));
    requestAnimationFrame(this.loop);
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

  /** Ein-/Ausklappen von Werkzeugleiste und Seitenleiste inkl. schwebender Bedienknöpfe. */
  private renderLayout(): void {
    const v = this.view;
    this.root.classList.toggle('no-toolbar', !v.toolbar);
    this.root.classList.toggle('no-sidebar', !v.sidebar);

    this.floatLeft.replaceChildren(
      ...[
        h(
        'button',
        { title: v.toolbar ? 'Werkzeugleiste ausblenden (T)' : 'Werkzeugleiste einblenden (T)', onClick: () => this.setView({ toolbar: !v.toolbar }) },
        v.toolbar ? '▲ Leiste' : '▼ Werkzeuge',
      ),
      this.task && !v.taskPanel
        ? h('button', { class: 'active', title: 'Aufgabenbereich einblenden (A)', onClick: () => this.setView({ taskPanel: true }) }, '📋 Aufgabe ⟩')
        : null,
      ].filter((x): x is HTMLButtonElement => x !== null),
    );

    const sim = this.mode === 'simulation';
    const extra: HTMLElement[] = [];
    if (!v.sidebar) {
      extra.push(
        h('button', { class: sim ? '' : 'active', title: 'Echtzeit', onClick: () => this.setMode('realtime') }, '⏱'),
        h('button', { class: sim ? 'active' : '', title: 'Simulation', onClick: () => this.setMode('simulation') }, '🔍'),
      );
      if (sim) {
        extra.push(
          h('button', { title: this.playing ? 'Pause' : 'Abspielen', onClick: () => this.togglePlay() }, this.playing ? '⏸' : '▶'),
          h('button', { title: 'Schritt (Leertaste)', onClick: () => this.step() }, '⏭'),
        );
      }
      extra.push(h('button', { title: 'Zurücksetzen (ARP-, MAC-, NAT-, DHCP-Tabellen leeren)', onClick: () => this.resetSim() }, '↺'));
    }
    this.floatRight.replaceChildren(
      ...extra,
      h(
        'button',
        { title: v.sidebar ? 'Seitenleiste ausblenden (S)' : 'Seitenleiste einblenden (S)', onClick: () => this.setView({ sidebar: !v.sidebar }) },
        v.sidebar ? 'Simulation ⟩' : '⟨ Simulation',
      ),
    );
  }

  private hint(): string {
    const t = this.tool;
    switch (t.kind) {
      case 'place':
        return `${DEVICE_LABELS[t.type]} platzieren`;
      case 'cable':
        return t.first ? 'Verbindung: zweites Gerät' : 'Verbindung: erstes Gerät';
      case 'delete':
        return 'Löschen';
      case 'pdu':
        return t.from ? 'Paket: Ziel' : 'Paket: Quelle';
      default:
        return '';
    }
  }

  toast(msg: string, kind: 'info' | 'warn' = 'info'): void {
    const t = h('div', { class: `toast ${kind}` }, msg);
    this.root.append(t);
    const ms = kind === 'warn' ? 6000 : 2600;
    setTimeout(() => t.classList.add('hide'), ms);
    setTimeout(() => t.remove(), ms + 600);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.pdu.isOpen()) this.pdu.close();
      else if (this.dialog.isOpen()) this.dialog.close();
      else if (this.selection.size) this.setSelection([]);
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
        this.setSelection(this.topo.devices.map((d) => d.id));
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
    } else if (e.key === 't' || e.key === 'T') {
      this.setView({ toolbar: !this.view.toolbar });
    } else if (e.key === 's' || e.key === 'S') {
      this.setView({ sidebar: !this.view.sidebar });
    } else if ((e.key === 'a' || e.key === 'A') && this.task) {
      this.setView({ taskPanel: !this.view.taskPanel });
    }
  }

  // ---------- Werkzeuge & Bearbeitung ----------

  setTool(t: Tool): void {
    this.tool = t;
    this.canvas.closeMenu();
    this.toolbar.render();
    this.renderAll();
  }

  setView(v: Partial<ViewOptions>): void {
    this.view = { ...this.view, ...v };
    storageSet(STORAGE_VIEW, JSON.stringify(this.view));
    this.toolbar.render();
    this.renderAll();
  }

  /** IPv6 im Netz ein-/ausschalten. Aus = keine IPv6-Felder, keine NDP/RA-Pakete. */
  setIpv6(on: boolean): void {
    if (on) this.topo.ipv6 = true;
    else delete this.topo.ipv6;
    this.structureChanged();
    if (on) this.engine.startIpv6();
    this.toolbar.render();
    this.renderAll();
    this.toast(on ? 'IPv6 eingeschaltet: Router mit RA verteilen Präfixe, Endgeräte bilden ihre Adressen per SLAAC.' : 'IPv6 ausgeschaltet.');
  }

  /** Spanning Tree für das ganze Netz ein-/ausschalten */
  setStp(on: boolean): void {
    if (on) delete this.topo.stp;
    else this.topo.stp = false;
    this.engine.restartStp();
    this.structureChanged();
    this.toolbar.render();
    this.renderAll();
    this.toast(on ? 'Spanning Tree eingeschaltet: Redundante Verbindungen zwischen Switches werden blockiert.' : 'Spanning Tree ausgeschaltet: Schleifen zwischen Switches führen zum Broadcast-Sturm.');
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
    return this.filters.has(protoOf(d.frame));
  }

  placeDevice(type: DeviceType, x: number, y: number): void {
    if (!this.canAdd()) {
      this.toast('In dieser Aufgabe dürfen keine Geräte hinzugefügt werden.');
      this.setTool({ kind: 'select' });
      return;
    }
    const d = createDevice(type, x, y, this.topo);
    this.topo.devices.push(d);
    this.structureChanged();
    this.setTool({ kind: 'select' });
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

  setSelection(ids: Iterable<string>): void {
    this.selection = new Set([...ids].filter((id) => this.topo.devices.some((d) => d.id === id)));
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
    if (!devs.length) {
      if (this.selection.size) this.toast('Die Internet-Wolke kann nicht kopiert werden.');
      return false;
    }
    const ids = new Set(devs.map((d) => d.id));
    this.clipboard = {
      devices: structuredClone(devs),
      links: structuredClone(this.topo.links.filter((l) => ids.has(l.a.device) && ids.has(l.b.device))),
    };
    this.pasteCount = 0;
    this.toast(`${devs.length} Gerät${devs.length > 1 ? 'e' : ''} kopiert – Einfügen mit Strg+V`);
    return true;
  }

  paste(): void {
    const cb = this.clipboard;
    if (!cb) return;
    if (!this.canAdd()) {
      this.toast('In dieser Aufgabe dürfen keine Geräte hinzugefügt werden.');
      return;
    }
    this.pasteCount++;
    // An der Mausposition einfügen (Mitte der kopierten Geräte); sonst versetzt neben das Original
    const xs = cb.devices.map((d) => d.x);
    const ys = cb.devices.map((d) => d.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const at = this.canvas.pointerWorld();
    const { devices, links } = at
      ? cloneDevices(this.topo, cb.devices, cb.links, at.x - cx, at.y - cy)
      : cloneDevices(this.topo, cb.devices, cb.links, (Math.max(...xs) - Math.min(...xs) + 120) * this.pasteCount, 0);
    this.topo.devices.push(...devices);
    this.topo.links.push(...links);
    this.structureChanged();
    this.setSelection(devices.map((d) => d.id));
    if (devices.some((d) => d.ports.some((p) => p.ip) && !d.dhcpClient && d.type !== 'switch')) {
      this.toast('Eingefügt – die IP-Adressen wurden mitkopiert. Bitte anpassen, sonst gibt es Adresskonflikte.');
    }
  }

  deleteSelection(): void {
    const ids = [...this.selection];
    const blocked = ids.map((id) => this.deleteBlocked(id)).find(Boolean);
    const ok = ids.filter((id) => !this.deleteBlocked(id));
    for (const id of ok) {
      removeDevice(this.topo, id);
      this.terminals.delete(id);
      this.browsers.delete(id);
    }
    this.selection = new Set(ids.filter((id) => !ok.includes(id)));
    if (blocked) this.toast(blocked);
    if (!ok.length) return;
    if (this.dialog.isOpen()) this.dialog.refresh();
    this.structureChanged();
  }

  canAdd(): boolean {
    return this.studentLocks?.allowAdd ?? true;
  }

  private deleteBlocked(id: string): string | null {
    const l = this.studentLocks;
    if (!l || !this.task) return null;
    if (l.readonly.includes(id)) return 'Dieses Gerät ist in der Aufgabe schreibgeschützt.';
    if (!l.allowDelete && this.task.start.devices.some((d) => d.id === id)) return 'Geräte aus dem Startnetz dürfen in dieser Aufgabe nicht gelöscht werden.';
    return null;
  }

  // ---------- Aufgaben ----------

  saveTaskState(): void {
    storageSet(STORAGE_TASK, this.task ? JSON.stringify({ task: this.task, mode: this.taskMode }) : '');
  }

  private loadTaskState(): void {
    const raw = storageGet(STORAGE_TASK);
    if (!raw) return;
    try {
      const s = JSON.parse(raw) as { task?: Task; mode?: TaskMode };
      if (s.task && (s.mode === 'student' || s.mode === 'author')) {
        this.task = normalizeTask(s.task);
        this.taskMode = s.mode;
      }
    } catch {
      /* ignorieren */
    }
  }

  private download(name: string, text: string, mime = 'application/octet-stream'): void {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name.replace(/[\\/:*?"<>|]/g, '_') });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /** Lädt eine Aufgabe (Schüler: Startnetz bzw. Arbeitsstand; Lehrkraft: Entwurf). */
  loadTask(task: Task, mode: TaskMode, work?: Topology): void {
    this.task = normalizeTask(task);
    this.taskMode = mode;
    this.view.taskPanel = true;
    this.replaceTopology(work ?? structuredClone(task.start));
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.renderAll();
  }

  startAuthoring(): void {
    if (this.task && !confirm('Die aktuelle Aufgabe schließen und eine neue erstellen?')) return;
    this.task = emptyTask(this.topo);
    this.taskMode = 'author';
    this.view.taskPanel = true;
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toolbar.render();
    this.renderAll();
    this.toast('Aufgaben-Editor: Das aktuelle Netz ist das Startnetz. Baue jetzt die Lösung und lege Prüfregeln an.');
  }

  loadExampleTask(i: number): void {
    const ex = EXAMPLE_TASKS[i];
    if (!ex) return;
    if (this.topo.devices.length && !confirm(`Beispielaufgabe „${ex.task.title}“ laden? Das aktuelle Netz wird ersetzt.`)) return;
    this.loadTask(structuredClone(ex.task), 'student');
  }

  editTask(): void {
    const t = this.task;
    if (!t) return;
    if (t.locks.passwordHash) {
      const pw = prompt('Lehrer-Passwort:');
      if (pw === null) return;
      if (passwordHash(pw, t.salt) !== t.locks.passwordHash) {
        this.toast('Falsches Passwort.');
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
    this.toast('Schüleransicht (Sperren aktiv). Zurück: Aufgabe-Menü → „Aufgabe bearbeiten“.');
  }

  closeTask(): void {
    if (!this.task) return;
    if (!confirm('Aufgabe schließen? Das Netz bleibt auf der Arbeitsfläche.')) return;
    this.task = null;
    this.taskMode = null;
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toolbar.render();
    this.renderAll();
  }

  setTaskStart(): void {
    if (!this.task) return;
    this.task.start = structuredClone(this.topo);
    this.task.locks.readonly = this.task.locks.readonly.filter((id) => this.topo.devices.some((d) => d.id === id));
    this.saveTaskState();
    this.taskPanel.invalidate();
    this.toast('Startnetz übernommen.');
  }

  loadTaskStart(): void {
    if (!this.task) return;
    if (!confirm('Startnetz auf die Arbeitsfläche laden? Nicht gespeicherte Änderungen an der Lösung gehen verloren.')) return;
    const t = this.task;
    const mode = this.taskMode ?? 'author';
    this.loadTask(t, mode);
  }

  restartTask(): void {
    if (!this.task) return;
    if (!confirm('Mit dem Startnetz von vorn beginnen? Dein bisheriger Stand geht verloren.')) return;
    this.loadTask(this.task, 'student');
  }

  exportTask(): void {
    const t = this.task;
    if (!t) return;
    if (!t.checks.length && !confirm('Die Aufgabe hat noch keine Prüfregeln. Trotzdem exportieren?')) return;
    this.download(`${t.title || 'aufgabe'}.pva`, encodeTaskFile({ format: 'packetviewer-task', version: 1, task: t }));
    this.toast('Aufgabe exportiert – diese Datei können die Schüler öffnen.');
  }

  submitResult(): void {
    const t = this.task;
    if (!t) return;
    const student = prompt('Dein Name für die Abgabe:', '')?.trim();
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
      task: t,
      work: structuredClone(this.topo),
    };
    const file: ResultFile = { ...base, hash: resultHash(base) };
    this.download(`${t.title || 'aufgabe'} - ${student}.pvr`, encodeResultFile(file));
    this.toast(`Abgabe gespeichert: ${points} / ${max} Punkte. Gib die .pvr-Datei bei deiner Lehrkraft ab.`);
  }

  /** Lehrkraft öffnet eine Abgabe: Prüfsumme kontrollieren und alles neu nachprüfen. */
  private reviewResult(f: ResultFile): void {
    const { hash, ...rest } = f;
    const hashOk = resultHash(rest) === hash;
    const results = evaluate(f.task.checks, f.work);
    const { points, max } = score(results);
    const date = new Date(f.date);
    openModal(
      `Abgabe von ${f.student}`,
      [
        h(
          'table',
          { class: 'tbl' },
          h('tbody', {},
            h('tr', {}, h('th', {}, 'Aufgabe'), h('td', {}, f.task.title)),
            h('tr', {}, h('th', {}, 'Abgegeben'), h('td', {}, Number.isNaN(date.getTime()) ? f.date : date.toLocaleString('de-DE'))),
            h('tr', {}, h('th', {}, 'Angegebenes Ergebnis'), h('td', {}, `${f.score} / ${f.max} Punkte`)),
            h('tr', {}, h('th', {}, 'Nachgeprüft'), h('td', {}, h('b', {}, `${points} / ${max} Punkte`))),
            h('tr', {}, h('th', {}, 'Prüfsumme'), h('td', { class: hashOk ? 'ok' : 'fail' }, hashOk ? '✔ unverändert' : '✘ Datei wurde verändert!')),
          ),
        ),
        h('ol', { class: 'checklist' }, ...results.map((r) => h('li', { class: r.ok ? 'ok' : 'fail' }, h('span', { class: 'mark' }, r.ok ? '✔' : '✘'), h('div', { class: 'check-body' }, h('div', {}, r.label), h('div', { class: 'muted' }, r.detail)), h('span', { class: 'pts' }, `${r.check.points} P.`)))),
        h('p', { class: 'muted' }, 'Nach dem Schließen wird das Netz der Abgabe auf der Arbeitsfläche angezeigt.'),
      ],
      [{ label: 'Netz ansehen', primary: true, onClick: () => this.loadTask(f.task, 'student', f.work) }],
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
    this.save();
    this.commitHistory();
    this.scheduleUi();
  }

  // ---------- Einfaches Paket (PDU) ----------

  pduClick(id: string): void {
    const t = this.tool;
    if (t.kind !== 'pdu') return;
    const dev = this.engine.device(id);
    if (!t.from) {
      if (!(dev instanceof HostDevice)) {
        this.toast('Quelle muss ein Endgerät oder Server sein.');
        return;
      }
      if (!dev.hasIp()) {
        this.toast(`${dev.cfg.name} hat keine IP-Adresse.`);
        return;
      }
      this.setTool({ kind: 'pdu', from: id });
      return;
    }
    if (id === t.from) return;
    const target = this.topo.devices.find((d) => d.id === id);
    const ip = target?.ports.find((p) => isValidIp(p.ip))?.ip;
    if (!target || !ip) {
      this.toast(`${target?.name ?? 'Ziel'} hat keine IP-Adresse.`);
      return;
    }
    const from = t.from;
    const fromName = this.engine.name(from);
    this.setTool({ kind: 'select' }); // nach dem Senden wieder Auswahl
    if (this.terminal(from).busy) {
      this.toast(`${fromName} ist noch beschäftigt.`);
      return;
    }
    executeCommand(this, from, `ping -n 1 ${ip}`, (lines) => {
      const ok = lines.some((l) => l.startsWith('Antwort von') && l.includes('Bytes='));
      this.toast(`${ok ? '✔ Erfolgreich' : '✘ Fehlgeschlagen'}: ${fromName} → ${target.name} (${ip})`);
    });
  }

  // ---------- Simulation ----------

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

  resetSim(): void {
    this.engine.reset();
    this.canvas.clearDrops();
    this.anim = null;
    this.selected = null;
    for (const t of this.terminals.values()) {
      if (t.busy) {
        t.busy = false;
        t.lines.push('(abgebrochen)', '');
      }
    }
    for (const b of this.browsers.values()) {
      if (b.loading) {
        b.loading = false;
        b.error = 'Abgebrochen.';
      }
    }
    this.renderAll();
    this.toast('Zurückgesetzt: ARP-, MAC-, NAT- und DHCP-Tabellen sowie Ereignisliste sind leer.');
  }

  /** Klick auf einen Umschlag: PDU-Popup neben dem Paket öffnen (Simulation pausiert). */
  selectPacket(deliveryId: number, at?: { x: number; y: number }): void {
    const d = [...(this.anim?.items ?? []), ...this.engine.inFlight()].find((x) => x.id === deliveryId);
    if (!d) return;
    const title = `${this.engine.name(d.from.device)} → ${this.engine.name(d.to.device)}`;
    const link = { from: d.from, to: d.to };
    this.selected = { title: `Unterwegs: ${title}`, frame: d.frame, link, sentAt: d.sentAt, phase: 'sending' };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: d.frame, title, link, sentAt: d.sentAt, phase: 'sending' }, at);
  }

  /** Ist der Empfänger das Ziel des Pakets (statt nur Zwischenstation)? */
  private isFinalRecipient(d: Delivery): boolean {
    const dev = this.engine.device(d.to.device);
    if (!(dev instanceof L3Device)) return false; // Switch: leitet nur weiter
    const p = d.frame.payload;
    if (p.kind === 'ARP') return dev.cfg.ports[d.to.port]?.ip === p.targetIp;
    if (p.kind === 'IPv4') return p.dst === '255.255.255.255' || dev.isLocalIp(p.dst);
    if (p.kind === 'IPv6') return dev.isLocalIp6(p.dst);
    return false;
  }

  /** Klick auf ein durchgestrichenes (verworfenes) Paket */
  showDropped(info: { device: string; frame: Frame; reason: string }, at?: { x: number; y: number }): void {
    const title = `${this.engine.name(info.device)} – verworfen: ${info.reason}`;
    // Den zugehörigen Empfang im Protokoll suchen: Damit zeigt die OSI-Ansicht die Entkapselung bis zum Verwerfen
    const entry = this.engine.log.find((e) => e.frame === info.frame);
    const link = entry?.link;
    const sentAt = entry ? entry.time - 1 : undefined;
    this.selected = { title, frame: info.frame, link, sentAt, phase: 'arrived' };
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

  private loop = (now: number): void => {
    const e = this.engine;
    if (!this.anim) {
      const run = this.mode === 'realtime' || this.playing || this.stepRequested;
      if (run && e.nextTime() !== null) {
        // Ausgefilterte Protokolle werden nicht animiert: Solche Schritte laufen sofort durch,
        // ein "Schritt" endet erst beim nächsten sichtbaren Paket (wie in Packet Tracer).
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
        const sticky = this.mode === 'simulation';
        if (sticky) this.canvas.clearDrops(); // Markierungen des vorigen Schritts entfernen
        const due = e.advance();
        this.pdu.delivered(due); // offenes Popup: angekommenes Paket → Entkapselung zeigen
        for (const d of due) {
          if (!this.visible(d)) continue;
          if (d.dropped) {
            // Empfänger hat das Paket verworfen → durchgestrichen am Gerät
            this.canvas.markDrop(d.to.device, d.frame, d.dropped, sticky);
          } else if (this.isFinalRecipient(d)) {
            // Empfangs-Ring nur beim eigentlichen Ziel – nicht an Switches/Routern, die nur weiterleiten
            this.canvas.pulse(d.to.device, d.frame);
          }
        }
      }
    } else if (this.mode === 'simulation') {
      items = e
        .upcoming()
        .filter((d) => this.visible(d))
        .map((d) => ({ d, p: 0 })); // gleiche Stelle, an der die Animation startet und die vorige endete
    }
    this.canvas.renderPackets(items, this.waitingPackets());
    requestAnimationFrame(this.loop);
  };

  /** Pakete, die an einem Gerät auf die ARP-Auflösung warten (werden am Gerät als Umschlag gezeigt). */
  waitingPackets(): WaitingPacket[] {
    const out: WaitingPacket[] = [];
    for (const dev of this.engine.devices.values()) {
      if (!(dev instanceof L3Device)) continue;
      dev.waiting().forEach((w, i) => {
        const port = dev.cfg.ports[w.port];
        const frame: Frame = { src: port?.mac ?? '?', dst: '(noch unbekannt – ARP läuft)', payload: w.packet };
        if (!this.filters.has(protoOf(frame))) return;
        out.push({ key: `${dev.cfg.id}|${i}`, device: dev.cfg.id, frame, nextHop: w.nextHop });
      });
    }
    return out;
  }

  /** Klick auf ein wartendes Paket am Gerät */
  selectWaiting(key: string, at?: { x: number; y: number }): void {
    const w = this.waitingPackets().find((x) => x.key === key);
    if (!w) return;
    const title = `${this.engine.name(w.device)} – wartet auf ARP für ${w.nextHop}`;
    this.selected = { title, frame: w.frame, phase: 'sending', sender: w.device };
    this.playing = false;
    this.renderAll();
    this.pdu.open({ frame: w.frame, title, phase: 'sending', sender: w.device }, at);
  }

  // ---------- Endgeräte: Terminal, Browser, DHCP ----------

  terminal(id: string): TerminalState {
    let t = this.terminals.get(id);
    if (!t) {
      t = { lines: [], busy: false, history: [], runId: 0 };
      this.terminals.set(id, t);
    }
    return t;
  }

  browser(id: string): BrowserState {
    let b = this.browsers.get(id);
    if (!b) {
      b = { url: 'www.example.com', loading: false };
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
    dev.browse(url, (r) => {
      st.loading = false;
      if (r.body !== undefined) {
        st.html = r.body;
        st.status = r.status;
        st.ip = r.ip;
      } else {
        st.error = r.error ?? 'Unbekannter Fehler';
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
    if (!(dev instanceof HostDevice) || !dev.cfg.dhcpClient || dev.hasIp() || dev.dhcpRunning) return;
    if (!this.engine.peerOf(id, 0) || this.terminal(id).busy) return;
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
    if (this.task && this.taskMode === 'student') {
      this.restartTask();
      return;
    }
    if (this.topo.devices.length && !confirm('Das aktuelle Netzwerk verwerfen und neu beginnen?')) return;
    this.replaceTopology({ devices: [], links: [] });
  }

  /** Beispielnetz laden: "klein" = Switch + 3 Endgeräte, "schule" = Schulnetz mit Router, Server und Internet */
  loadExample(kind: 'klein' | 'schule' | 'hub' | 'sturm' = 'schule'): void {
    if (this.task && this.taskMode === 'student') {
      if (!confirm('Die Aufgabe schließen und das Beispielnetz laden?')) return;
      this.task = null;
      this.taskMode = null;
      this.saveTaskState();
      this.taskPanel.invalidate();
    } else if (this.topo.devices.length && !confirm('Das aktuelle Netzwerk durch das Beispielnetz ersetzen?')) {
      return;
    }
    const build = { klein: createStarter, schule: createExample, hub: createHubVsSwitch, sturm: createStormDemo }[kind];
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
          this.toast(tf.draft ? `Aufgaben-Entwurf „${tf.task.title}“ geöffnet.` : `Aufgabe „${tf.task.title}“ geöffnet.`);
        } else if (decoded.kind === 'result') {
          this.reviewResult(decoded.file);
        } else {
          const topo = fromJson(text);
          if (this.task) {
            this.task = null;
            this.taskMode = null;
            this.saveTaskState();
            this.taskPanel.invalidate();
          }
          this.replaceTopology(topo);
          this.toast(`„${f.name}“ wurde geladen.`);
        }
      } catch (err) {
        this.toast(`Fehler beim Laden: ${(err as Error).message}`);
      }
    });
    input.click();
  }

  /** Speichern: normales Netz als .json; in einer Aufgabe der Arbeitsstand bzw. der Entwurf als .pva. */
  saveFile(): void {
    const t = this.task;
    if (t && this.taskMode === 'student') {
      this.download(`${t.title || 'aufgabe'} - Stand.pva`, encodeTaskFile({ format: 'packetviewer-task', version: 1, task: t, work: this.topo }));
      this.toast('Arbeitsstand gespeichert. Später einfach wieder öffnen.');
      return;
    }
    if (t && this.taskMode === 'author') {
      this.download(
        `${t.title || 'aufgabe'} - Entwurf.pva`,
        encodeTaskFile({ format: 'packetviewer-task', version: 1, task: t, work: this.topo, draft: true }),
      );
      this.toast('Entwurf (mit Lösung) gespeichert – nicht an Schüler geben! Zum Verteilen „Für Schüler exportieren“.');
      return;
    }
    const name = prompt('Dateiname:', 'netzwerk');
    if (name === null) return;
    const file = name.trim() || 'netzwerk';
    this.download(file.endsWith('.json') ? file : `${file}.json`, toJson(this.topo), 'application/json');
  }

  showHelp(): void {
    const close = () => overlay.remove();
    const overlay = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'dialog help' },
        h('div', { class: 'dlg-head' }, h('h2', {}, 'Kurzanleitung'), h('button', { class: 'icon-btn', onClick: close }, '✕')),
        h(
          'div',
          { class: 'dlg-body' },
          h(
            'ol',
            {},
            h('li', {}, 'Geräte: Symbol in der Leiste anklicken, dann auf die Arbeitsfläche klicken.'),
            h('li', {}, 'Verbindung: Werkzeug „Verbindung“, dann beide Geräte anklicken – der erste freie Port wird automatisch gewählt (mit Umschalt+Klick selbst wählen). Löschen: Rechtsklick auf Gerät oder Verbindung, oder Entf.'),
            h('li', {}, 'Konfiguration: Gerät anklicken. Endgeräte statisch oder per DHCP, Router mit IP pro Schnittstelle, Default-Route, NAT und DHCP-Server.'),
            h('li', {}, 'Testen: Reiter „Eingabeaufforderung“ (ping, tracert, nslookup, ipconfig, arp -a) oder „Browser“.'),
            h('li', {}, 'Einfaches Paket (Briefumschlag): Quelle und Ziel anklicken – es wird ein einzelner Ping gesendet.'),
            h('li', {}, 'Simulationsmodus: Pakete werden angehalten. Mit ⏭ Schritt (oder Leertaste) Hop für Hop weiter; Pakete oder Ereignisse anklicken zeigt den Aufbau nach Schichten.'),
            h('li', {}, 'Speichern/Öffnen: Das Netz wird als .json-Datei gespeichert. Zusätzlich wird automatisch im Browser zwischengespeichert.'),
            h('li', {}, 'Aufgaben (Knopf „Aufgabe“): Beispielaufgaben öffnen oder eine .pva-Datei laden. Links erscheinen Aufgabentext und eine Checkliste, die live prüft. „Ergebnis abgeben“ erzeugt eine .pvr-Datei für die Lehrkraft.'),
            h('li', {}, 'Lehrkräfte: „Neue Aufgabe aus aktuellem Netz“ → Startnetz festlegen, Lösung bauen, „💡 Vorschläge“ oder „+ Regel“, dann „Für Schüler exportieren“. Abgaben (.pvr) einfach öffnen – sie werden nachgeprüft.'),
            h('li', {}, 'Switches: Spanning Tree verhindert Schleifen – LEDs grün = Forwarding, gelb = Learning, orange = blockiert. Priorität und STP an/aus in der Switch-Konfiguration.'),
            h('li', {}, 'Router: DHCP-Relay (ip helper-address) unten in der Router-Konfiguration einschalten, wenn der DHCP-Server in einem anderen Netz steht.'),
            h('li', {}, 'Tasten: Strg+Z / Strg+Y = Rückgängig/Wiederholen, Ziehen auf freier Fläche = Auswahlrahmen, Alt+Ziehen oder mittlere Maustaste = Ansicht verschieben, Strg/Umschalt+Klick = Gerät zur Auswahl, Strg+A = alles auswählen, Strg+C / Strg+V = kopieren/einfügen, Strg+D = duplizieren, Entf = Auswahl löschen, Leertaste = Schritt, + − 0 F = Zoom, T/S/A = Werkzeugleiste/Simulation/Aufgabe ein- und ausblenden, Esc = abbrechen.'),
          ),
          h('p', { class: 'muted' }, 'Internet: 203.0.113.1 ist das Gateway des Providers, 8.8.8.8 ein öffentlicher DNS-Server. Öffentliche Webseiten: siehe Internet-Wolke → Konfiguration.'),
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
