// Diskrete Ereignis-Simulation: Jede Übertragung über ein Kabel dauert genau einen Zeitschritt.
// Die Engine kennt keine Oberfläche; die UI animiert die anstehenden Übertragungen.
import { protoOf, summarize, type Frame, type Proto } from '../net/packets';
import type { DeviceConfig, LinkConfig, Topology } from '../model/topology';
import { computeWlan, wlanSignature, type WlanProblem, type WlanState } from '../model/wireless';
import type { SimDevice } from './device';
import { HubDevice } from './devices/hub';
import { SwitchDevice } from './devices/switch';
import { HostDevice } from './devices/host';
import { ServerDevice } from './devices/server';
import { RouterDevice } from './devices/router';
import { L3SwitchDevice } from './devices/l3switch';
import { InternetDevice } from './devices/internet';
import { AccessPointDevice } from './devices/ap';
import { t } from '../i18n';

export interface Endpoint {
  device: string;
  port: number;
}

export interface Delivery {
  id: number;
  sentAt: number;
  time: number;
  from: Endpoint;
  to: Endpoint;
  linkId: string;
  frame: Frame;
  /** Grund, falls der Empfänger den Frame verworfen/ignoriert hat */
  dropped?: string;
}

/** Färbung einer Meldung ohne Paket: good = grün, neutral = nur Erklärung; ohne = rot (Problem) */
export type NoteTone = 'good' | 'neutral';

export interface LogEntry {
  id: number;
  time: number;
  /** Gerät, bei dem das Ereignis stattfindet */
  at: string;
  /** Absender (bei Paketen) */
  from?: string;
  info: string;
  proto?: Proto;
  frame?: Frame;
  /** Nur bei Paketen: Absender/Empfänger mit Port */
  link?: { from: Endpoint; to: Endpoint };
  /** Meldung ohne Paket, die etwas Gutes berichtet (grün statt rot) */
  good?: boolean;
  /** Meldung ohne Paket, die nur erklärt, was passiert (neutral statt rot) */
  neutral?: boolean;
  /** Der Empfänger hat den Frame verworfen (Grund) */
  dropped?: string;
  /** Ergebnis für die einfache Ereignisliste (Ping erfolgreich, Adresse erhalten …) */
  result?: 'ok' | 'fail' | 'info';
}

interface ClockTimer {
  id: number;
  /** Uhrzeit in Sekunden */
  at: number;
  fn: () => void;
  label: string;
}

interface Timer {
  id: number;
  time: number;
  fn: () => void;
}

function createSimDevice(cfg: DeviceConfig, engine: Engine): SimDevice {
  switch (cfg.type) {
    case 'hub':
      return new HubDevice(cfg, engine);
    case 'ap':
      return new AccessPointDevice(cfg, engine);
    case 'switch':
      return new SwitchDevice(cfg, engine);
    case 'router':
      return new RouterDevice(cfg, engine);
    case 'l3switch':
      return new L3SwitchDevice(cfg, engine);
    case 'internet':
      return new InternetDevice(cfg, engine);
    case 'server':
      return new ServerDevice(cfg, engine);
    default:
      return new HostDevice(cfg, engine);
  }
}

/** Ein Test, den jemand selbst ausgeführt hat (ping, Browser, nslookup) – für Aufgaben mit „selbst testen“. */
export interface UserTest {
  /**
   * packet: Paket im Simulationsmodus angeklickt (from = Gerät am Kabel, target = Protokoll)
   * answer: Antwort in einem Antwortfeld (from = answerKey der Regel, target = Antwort)
   */
  kind: 'ping' | 'tracert' | 'http' | 'dns' | 'packet' | 'answer';
  /** ID des Geräts, von dem aus getestet wurde */
  from: string;
  /** eingegebenes Ziel (Adresse, Name bzw. Host der URL) */
  target: string;
  /** aufgelöste Adresse, falls bekannt */
  ip?: string;
  ok: boolean;
}

export class Engine {
  static readonly MAX_LOG = 1000;
  /** Höchstzahl gleichzeitig übertragener Frames (Schutz vor Broadcast-Stürmen) */
  static readonly MAX_IN_FLIGHT = 1500;
  /** Ab so vielen Frames gilt jede Leitung als ausgelastet: höchstens LINK_CAPACITY Frames pro Schritt und Richtung */
  static readonly BUSY_THRESHOLD = 300;
  static readonly LINK_CAPACITY = 16;
  private linkLoad = new Map<string, number>();
  private linkLoadTime = -1;
  private stormNotedAt = -1;
  time = 0;
  log: LogEntry[] = [];
  readonly devices = new Map<string, SimDevice>();
  private deliveries: Delivery[] = [];
  private timers = new Map<number, Timer>();
  private seq = 0;
  /**
   * Uhr in Sekunden für lange Zeiten wie DHCP-Leases. Sie läuft getrennt von den Paketschritten (time):
   * In Echtzeit treibt die Oberfläche sie mit der echten Zeit an, im Simulationsmodus wird vorgespult.
   * Ihre Termine zählen nicht als ausstehende Arbeit, runUntilIdle bleibt also endlich.
   */
  clock = 0;
  private clockTimers = new Map<number, ClockTimer>();
  private listeners = new Set<() => void>();

  constructor(public topo: Topology) {
    this.sync();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Wird bei selbst ausgeführten Tests aufgerufen (nur in der Oberfläche gesetzt, nicht bei der Prüfung). */
  onUserTest?: (test: UserTest) => void;

  userTest(test: UserTest): void {
    this.onUserTest?.(test);
  }

  /** Benachrichtigt die Oberfläche über Änderungen. */
  changed(): void {
    for (const fn of this.listeners) fn();
  }

  /** Gleicht die Laufzeitgeräte mit der Topologie ab (nach Hinzufügen/Löschen). */
  sync(): void {
    const ids = new Set(this.topo.devices.map((d) => d.id));
    for (const id of [...this.devices.keys()]) if (!ids.has(id)) this.devices.delete(id);
    for (const cfg of this.topo.devices) {
      const existing = this.devices.get(cfg.id);
      if (!existing || existing.cfg !== cfg) this.devices.set(cfg.id, createSimDevice(cfg, this));
    }
    this.updateWlan();
    const links = new Set(this.allLinks().map((l) => l.id));
    this.deliveries = this.deliveries.filter((d) => links.has(d.linkId));
    // Spanning Tree neu berechnen, wenn sich Kabel oder Geräte geändert haben
    const sig = this.topo.devices.map((d) => d.id).join() + '|' + this.topo.links.map((l) => `${l.a.device}:${l.a.port}-${l.b.device}:${l.b.port}`).join();
    if (sig !== this.stpSig) {
      this.stpSig = sig;
      this.restartStp();
      this.restartRip();
    }
    this.changed();
  }

  private stpSig = '';

  /** IPv6 starten: Router senden Router Advertisements, SLAAC-Geräte fragen nach einem Router. */
  startIpv6(): void {
    if (!this.topo.ipv6) return;
    for (const d of this.devices.values()) if (d instanceof RouterDevice) d.announceRA();
    for (const d of this.devices.values()) if (d instanceof HostDevice && d.ip6Mode === 'slaac') d.solicitRouter();
  }

  /**
   * RIP auf allen Routern neu starten (nach Änderungen an Kabeln, Adressen oder RIP-Einstellungen):
   * Erst vergessen alle Router ihre gelernten Routen, dann melden alle ihre Netze neu.
   */
  restartRip(): void {
    const routers = [...this.devices.values()].filter((d): d is RouterDevice => d instanceof RouterDevice);
    for (const r of routers) r.ripFlush();
    for (const r of routers) r.ripStart();
  }

  /** Startet Spanning Tree auf allen Switches neu (z. B. nach Änderung von Priorität oder STP an/aus). */
  restartStp(): void {
    for (const d of this.devices.values()) {
      if (d instanceof SwitchDevice) d.stpRestart();
      else if (d instanceof L3SwitchDevice) d.fabric.stpRestart();
    }
  }

  setTopology(topo: Topology): void {
    this.topo = topo;
    this.devices.clear();
    this.deliveries = [];
    this.timers.clear();
    this.clock = 0;
    this.clockTimers.clear();
    this.log = [];
    this.alerts.length = 0;
    this.time = 0;
    this.wlanSig = null;
    this.wlan = { links: [], stations: new Map() };
    this.sync();
  }

  device(id: string): SimDevice | undefined {
    return this.devices.get(id);
  }

  name(id: string): string {
    return this.topo.devices.find((d) => d.id === id)?.name ?? '?';
  }

  // ---------- WLAN ----------

  /** Aktuelle Funkverbindungen (aus SSID, Passwort und Abstand berechnet) */
  wlan: WlanState = { links: [], stations: new Map() };
  private wlanSig: string | null = null;
  private wlanListeners = new Set<(station: string, ap: string | null) => void>();

  /** Benachrichtigung, wenn sich ein Endgerät mit einem Access Point verbindet (ap) oder die Verbindung verliert (null) */
  onWlanChange(fn: (station: string, ap: string | null) => void): () => void {
    this.wlanListeners.add(fn);
    return () => this.wlanListeners.delete(fn);
  }

  /** Funkverbindungen neu berechnen (nach Verschieben oder Ändern von SSID/Passwort). true, wenn sich etwas geändert hat. */
  updateWlan(): boolean {
    const sig = wlanSignature(this.topo);
    if (sig === this.wlanSig) return false;
    this.wlanSig = sig;
    const before = this.wlan;
    this.wlan = computeWlan(this.topo);
    const changes: [string, string | null][] = [];
    const ids = new Set([...before.stations.keys(), ...this.wlan.stations.keys()]);
    for (const id of ids) {
      const old = before.stations.get(id);
      const now = this.wlan.stations.get(id);
      if (old?.ap === now?.ap && old?.problem === now?.problem) continue;
      if (now?.ap) {
        this.result(id, t('sim.wlan.connected', { ap: this.name(now.ap), ssid: this.findCfg(id)?.wlan?.ssid ?? '' }), 'ok');
        changes.push([id, now.ap]);
      } else if (now?.problem) {
        if (old?.ap || now.problem !== 'noSsid') this.result(id, this.wlanProblemText(now.problem), 'fail');
        if (old?.ap) changes.push([id, null]);
      } else if (old?.ap) changes.push([id, null]);
    }
    if (changes.length) {
      const links = new Set(this.allLinks().map((l) => l.id));
      this.deliveries = this.deliveries.filter((d) => links.has(d.linkId));
      for (const [sta, ap] of changes) for (const fn of this.wlanListeners) fn(sta, ap);
    }
    this.changed();
    return true;
  }

  wlanProblemText(p: WlanProblem): string {
    return t(`sim.wlan.problem.${p}`);
  }

  private findCfg(id: string): DeviceConfig | undefined {
    return this.topo.devices.find((d) => d.id === id);
  }

  /** Kabel und Funkverbindungen */
  allLinks(): LinkConfig[] {
    return this.wlan.links.length ? [...this.topo.links, ...this.wlan.links] : this.topo.links;
  }

  /** Alle Gegenstellen an einem Port (am Funkteil eines Access Points mehrere) */
  peersOf(device: string, port: number): (Endpoint & { linkId: string })[] {
    const out: (Endpoint & { linkId: string })[] = [];
    for (const l of this.allLinks()) {
      if (l.a.device === device && l.a.port === port) out.push({ ...l.b, linkId: l.id });
      else if (l.b.device === device && l.b.port === port) out.push({ ...l.a, linkId: l.id });
    }
    return out;
  }

  peerOf(device: string, port: number): (Endpoint & { linkId: string }) | null {
    for (const l of this.allLinks()) {
      if (l.a.device === device && l.a.port === port) return { ...l.b, linkId: l.id };
      if (l.b.device === device && l.b.port === port) return { ...l.a, linkId: l.id };
    }
    return null;
  }

  /**
   * Legt einen Frame auf das Kabel am angegebenen Port. false, wenn kein Kabel steckt.
   * to: nur an dieses Gerät (Funkteil eines Access Points mit mehreren verbundenen Geräten).
   */
  transmit(device: string, port: number, frame: Frame, to?: string): boolean {
    const peers = this.peersOf(device, port).filter((p) => to === undefined || p.device === to);
    if (!peers.length) return false;
    for (const peer of peers) this.transmitTo(device, port, peer, frame);
    return true;
  }

  private transmitTo(device: string, port: number, peer: Endpoint & { linkId: string }, frame: Frame): void {
    // Im Sturm: Jede Leitung transportiert pro Schritt und Richtung nur begrenzt viele Frames –
    // so sind alle Leitungen gleich ausgelastet, statt dass wahllos einzelne Sendungen wegfallen
    if (this.deliveries.length >= Engine.BUSY_THRESHOLD) {
      if (this.linkLoadTime !== this.time) {
        this.linkLoad.clear();
        this.linkLoadTime = this.time;
      }
      const key = `${peer.linkId}|${device}`;
      const load = this.linkLoad.get(key) ?? 0;
      if (load >= Engine.LINK_CAPACITY) return; // Leitung voll: Frame geht verloren
      this.linkLoad.set(key, load + 1);
    }
    if (this.deliveries.length >= Engine.MAX_IN_FLIGHT) {
      // Schutz vor Broadcast-Stürmen (Schleife ohne Spanning Tree)
      if (this.stormNotedAt !== this.time) {
        this.stormNotedAt = this.time;
        this.pushLog({
          time: this.time,
          at: this.name(device),
          info: t('l3.storm', { max: Engine.MAX_IN_FLIGHT }),
        });
      }
      return;
    }
    this.deliveries.push({
      id: ++this.seq,
      sentAt: this.time,
      time: this.time + 1,
      from: { device, port },
      to: { device: peer.device, port: peer.port },
      linkId: peer.linkId,
      frame: structuredClone(frame),
    });
    this.changed();
  }

  setTimer(delay: number, fn: () => void): number {
    const id = ++this.seq;
    this.timers.set(id, { id, time: this.time + Math.max(1, Math.round(delay)), fn });
    return id;
  }

  clearTimer(id: number): void {
    this.timers.delete(id);
  }

  /** Termin auf der Uhr (Sekunden), z. B. Lease erneuern; label erscheint als „nächstes Ereignis“ */
  setClockTimer(delaySec: number, fn: () => void, label = ''): number {
    const id = ++this.seq;
    this.clockTimers.set(id, { id, at: this.clock + Math.max(0, delaySec), fn, label });
    return id;
  }

  clearClockTimer(id: number | undefined): void {
    if (id !== undefined) this.clockTimers.delete(id);
  }

  /** Nächster Termin auf der Uhr (oder null) */
  nextClockEvent(): { at: number; label: string } | null {
    let next: ClockTimer | null = null;
    for (const c of this.clockTimers.values()) if (!next || c.at < next.at || (c.at === next.at && c.id < next.id)) next = c;
    return next ? { at: next.at, label: next.label } : null;
  }

  /** Uhr um sec Sekunden weiterdrehen; fällige Termine laufen der Reihe nach (ihre Pakete werden normal verschickt) */
  advanceClock(sec: number): void {
    const target = this.clock + Math.max(0, sec);
    let fired = false;
    for (;;) {
      let next: ClockTimer | null = null;
      for (const c of this.clockTimers.values()) if (c.at <= target && (!next || c.at < next.at || (c.at === next.at && c.id < next.id))) next = c;
      if (!next) break;
      this.clockTimers.delete(next.id);
      this.clock = Math.max(this.clock, next.at);
      next.fn();
      fired = true;
    }
    this.clock = target;
    // Nur bei ausgelösten Terminen: In Echtzeit läuft die Uhr in jedem Bild weiter
    if (fired) this.changed();
  }

  /** Bis zum nächsten Termin vorspulen (Simulationsmodus, Tests) */
  skipToNextClockEvent(): boolean {
    const next = this.nextClockEvent();
    if (!next) return false;
    this.advanceClock(next.at - this.clock);
    return true;
  }

  /** Meldung ohne Paket; tone: good = grün, neutral = erklärend, sonst rot (Problem) */
  note(device: string, info: string, proto?: Proto, tone?: NoteTone): void {
    this.pushLog({ time: this.time, at: this.name(device), info, ...(proto ? { proto } : {}), ...(tone === 'good' ? { good: true } : tone === 'neutral' ? { neutral: true } : {}) });
    this.changed();
  }

  /** Ergebnis für die einfache Ereignisliste (z. B. "Ping-Antwort von …") */
  result(device: string, info: string, kind: 'ok' | 'fail' | 'info', proto?: Proto): void {
    this.pushLog({ time: this.time, at: this.name(device), info, result: kind, ...(proto ? { proto } : {}) });
    this.changed();
  }

  /** Wichtige Warnungen (z. B. Broadcast-Sturm, IP-Konflikt) – bleiben erhalten, auch wenn die Ereignisliste überläuft. */
  readonly alerts: { seq: number; time: number; device: string; text: string }[] = [];
  private alertSeq = 0;

  alert(device: string, text: string): void {
    this.result(device, text, 'info');
    this.alerts.push({ seq: ++this.alertSeq, time: this.time, device: this.name(device), text });
    if (this.alerts.length > 50) this.alerts.shift();
  }

  nextTime(): number | null {
    let t: number | null = null;
    for (const d of this.deliveries) if (t === null || d.time < t) t = d.time;
    for (const tm of this.timers.values()) if (t === null || tm.time < t) t = tm.time;
    return t;
  }

  /** Übertragungen, die beim nächsten advance() ankommen. */
  upcoming(): Delivery[] {
    const t = this.nextTime();
    if (t === null) return [];
    return this.deliveries.filter((d) => d.time === t);
  }

  /** Ereignisliste leeren (Simulation läuft unverändert weiter) */
  clearLog(): void {
    this.log = [];
  }

  inFlight(): Delivery[] {
    return [...this.deliveries];
  }

  /** Springt zum nächsten Zeitpunkt und verarbeitet alle dort fälligen Ereignisse. */
  advance(): Delivery[] {
    const t = this.nextTime();
    if (t === null) return [];
    this.time = t;
    const due = this.deliveries.filter((d) => d.time === t);
    this.deliveries = this.deliveries.filter((d) => d.time !== t);
    const dueTimers = [...this.timers.values()].filter((x) => x.time === t).sort((a, b) => a.id - b.id);
    const links = new Set(this.allLinks().map((l) => l.id));
    for (const d of due) {
      const dev = this.devices.get(d.to.device);
      if (!dev || !links.has(d.linkId)) continue;
      const entry = this.pushLog({
        time: t,
        at: this.name(d.to.device),
        from: this.name(d.from.device),
        info: summarize(d.frame),
        proto: protoOf(d.frame),
        frame: d.frame,
        link: { from: d.from, to: d.to },
      });
      this.current = d;
      // Kopie übergeben: Router ändern TTL/NAT direkt am Paket – der protokollierte Frame soll so bleiben, wie er ankam
      dev.receive(structuredClone(d.frame), d.to.port, d.from);
      this.current = null;
      if (d.dropped) entry.dropped = d.dropped;
    }
    for (const tm of dueTimers) {
      if (this.timers.delete(tm.id)) tm.fn();
    }
    this.changed();
    return due;
  }

  /** Für Tests: Simulation bis zum Ende laufen lassen. */
  runUntilIdle(maxSteps = 5000): void {
    let n = 0;
    let frames = 0;
    // Abbruch auch bei sehr vielen Frames (Broadcast-Sturm läuft sonst endlos)
    while (this.nextTime() !== null && n++ < maxSteps && frames < 40000) frames += this.advance().length;
  }

  /** Leert Warteschlangen, Ereignisliste und alle Tabellen. */
  reset(): void {
    this.deliveries = [];
    this.timers.clear();
    this.clockTimers.clear();
    this.clock = 0;
    this.log = [];
    this.alerts.length = 0;
    this.time = 0;
    for (const d of this.devices.values()) d.reset();
    this.restartRip();
    this.changed();
  }

  private pushLog(e: Omit<LogEntry, 'id'>): LogEntry {
    const entry: LogEntry = { id: ++this.seq, ...e };
    this.log.push(entry);
    if (this.log.length > Engine.MAX_LOG) this.log.splice(0, this.log.length - Engine.MAX_LOG);
    return entry;
  }

  /** Frame, der gerade beim Empfänger verarbeitet wird */
  private current: Delivery | null = null;

  /** Vom Empfänger aufgerufen: Der gerade empfangene Frame wird verworfen/ignoriert. */
  /** Der gerade zugestellte Frame, so wie er in der Ereignisliste steht (nicht die Kopie, die das Gerät bekommt) */
  get loggedFrame(): Frame | undefined {
    return this.current?.frame;
  }

  markDropped(reason: string): void {
    if (this.current && !this.current.dropped) this.current.dropped = reason;
  }
}

/** Uhrzeit der Lease-Uhr als h:mm:ss */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Dauer kurz und lesbar: 45 s, 2 min, 1 min 30 s, 1 h, 1 Tag */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s % 86400 === 0 && s >= 86400) return s === 86400 ? '1 d' : `${s / 86400} d`;
  if (s % 3600 === 0 && s >= 3600) return `${s / 3600} h`;
  if (s >= 60) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  return `${s} s`;
}
