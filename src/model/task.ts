// Aufgaben: Startnetz, Aufgabentext, Prüfregeln, Sperren; Dateiformate für Aufgabe (.pva) und Abgabe (.pvr).
import { DEVICE_LABELS, type DeviceConfig, type DeviceType, type Topology } from './topology';

export type ConfigField =
  | 'ip'
  | 'mask'
  | 'gateway'
  | 'dns'
  | 'dhcpClient'
  | 'nat'
  | 'defaultRoute'
  | 'dhcpServer'
  | 'dnsServer'
  | 'httpServer'
  | 'dnsRecord'
  | 'dhcpRelay'
  | 'stpRoot'
  | 'stp'
  | 'portVlan'
  | 'ip6';

export const CONFIG_FIELD_LABELS: Record<ConfigField, string> = {
  ip: 'IP-Adresse',
  mask: 'Subnetzmaske',
  gateway: 'Standard-Gateway',
  dns: 'DNS-Server (Client)',
  dhcpClient: 'nutzt DHCP',
  nat: 'NAT aktiv (Router)',
  defaultRoute: 'Default-Route (Router)',
  dhcpServer: 'DHCP-Server aktiv',
  dnsServer: 'DNS-Server-Dienst aktiv',
  httpServer: 'Webserver aktiv',
  dnsRecord: 'DNS-Eintrag vorhanden („Name IP“)',
  dhcpRelay: 'DHCP-Relay aktiv → Server-IP (Router)',
  stpRoot: 'ist STP-Root-Bridge (Switch)',
  stp: 'Spanning Tree im Netz eingeschaltet',
  portVlan: 'Switch-Port: VLAN-Nummer oder „trunk“',
  ip6: 'IPv6-Adresse (z. B. 2001:db8:1::1/64)',
};

/** Felder mit Ja/Nein-Wert */
export const BOOLEAN_FIELDS: ConfigField[] = ['dhcpClient', 'nat', 'dhcpServer', 'dnsServer', 'httpServer', 'stpRoot', 'stp'];

interface CheckBase {
  id: string;
  points: number;
  /** Hinweis für Schüler, wenn die Regel nicht erfüllt ist */
  hint?: string;
}

/** Gerätereferenzen sind Geräte-IDs (Geräte aus dem Startnetz) oder Gerätenamen (neu hinzugefügte Geräte). */
export interface PingCheck extends CheckBase {
  type: 'ping';
  from: string;
  /** Gerätereferenz, IP-Adresse oder Hostname */
  to: string;
  expect: boolean;
}

export interface DhcpCheck extends CheckBase {
  type: 'dhcp';
  device: string;
  /** z. B. 192.168.1.0/24, leer = beliebig */
  network: string;
}

export interface DnsCheck extends CheckBase {
  type: 'dns';
  from: string;
  name: string;
  /** leer = beliebige Antwort */
  expectIp: string;
}

export interface HttpCheck extends CheckBase {
  type: 'http';
  from: string;
  url: string;
  /** Text, der in der Seite vorkommen muss (leer = egal) */
  contains: string;
  expect: boolean;
}

export interface ConfigCheck extends CheckBase {
  type: 'config';
  device: string;
  field: ConfigField;
  /** Port-Index für ip/mask */
  port: number;
  value: string;
}

export interface DeviceCountCheck extends CheckBase {
  type: 'devices';
  deviceType: DeviceType;
  min: number;
}

export interface LinkCheck extends CheckBase {
  type: 'link';
  a: string;
  b: string;
}

export type Check = PingCheck | DhcpCheck | DnsCheck | HttpCheck | ConfigCheck | DeviceCountCheck | LinkCheck;
export type CheckType = Check['type'];

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Regel ohne id (Omit verteilt sich über die Union) */
export type CheckDraft = DistOmit<Check, 'id'>;

export const CHECK_TYPE_LABELS: Record<CheckType, string> = {
  ping: 'Erreichbarkeit (Ping)',
  dhcp: 'DHCP funktioniert',
  dns: 'DNS-Auflösung',
  http: 'Webseite abrufbar (HTTP)',
  config: 'Konfigurationswert',
  devices: 'Anzahl Geräte',
  link: 'Kabelverbindung',
};

export interface TaskLocks {
  /** Geräte (IDs), deren Konfiguration Schüler nicht ändern und die sie nicht löschen dürfen */
  readonly: string[];
  /** Dürfen Schüler Geräte hinzufügen? */
  allowAdd: boolean;
  /** Dürfen Schüler Geräte des Startnetzes löschen? */
  allowDelete: boolean;
  /** Hash eines Lehrer-Passworts zum Bearbeiten (leer = kein Passwort) */
  passwordHash: string;
}

export interface Task {
  title: string;
  text: string;
  start: Topology;
  checks: Check[];
  locks: TaskLocks;
  /** Zufallswert für Prüfsummen */
  salt: string;
}

export interface TaskFile {
  format: 'packetviewer-task';
  version: 1;
  task: Task;
  /** Arbeitsstand (Schüler) bzw. Lösung (Entwurf der Lehrkraft) */
  work?: Topology;
  /** Entwurf der Lehrkraft → öffnet im Editor */
  draft?: boolean;
}

export interface ResultEntry {
  label: string;
  ok: boolean;
  points: number;
  max: number;
}

export interface ResultFile {
  format: 'packetviewer-result';
  version: 1;
  student: string;
  date: string;
  score: number;
  max: number;
  results: ResultEntry[];
  task: Task;
  work: Topology;
  hash: string;
}

// ---------- Hilfsfunktionen ----------

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function emptyTask(start: Topology): Task {
  return {
    title: 'Neue Aufgabe',
    text: 'Beschreibe hier, was die Schülerinnen und Schüler tun sollen.',
    start: structuredClone(start),
    checks: [],
    locks: { readonly: [], allowAdd: true, allowDelete: true, passwordHash: '' },
    salt: newId() + newId(),
  };
}

/** Normalisiert eine geladene Aufgabe (fehlende Felder ergänzen). */
export function normalizeTask(t: Task): Task {
  t.title ??= 'Aufgabe';
  t.text ??= '';
  t.checks ??= [];
  const l = (t.locks ?? {}) as Partial<TaskLocks>;
  t.locks = {
    readonly: Array.isArray(l.readonly) ? l.readonly : [],
    allowAdd: l.allowAdd ?? true,
    allowDelete: l.allowDelete ?? true,
    passwordHash: l.passwordHash ?? '',
  };
  t.salt ??= newId();
  t.start ??= { devices: [], links: [] };
  for (const c of t.checks) {
    c.id ??= newId();
    c.points = Number.isFinite(c.points) && c.points > 0 ? c.points : 1;
  }
  return t;
}

export function findRef(topo: Topology, ref: string): DeviceConfig | undefined {
  return topo.devices.find((d) => d.id === ref) ?? topo.devices.find((d) => d.name.toLowerCase() === ref.trim().toLowerCase());
}

/** Gerätereferenz für eine Regel: ID, wenn das Gerät im Startnetz ist, sonst der Name. */
export function refFor(task: Task, topo: Topology, idOrName: string): string {
  const d = findRef(topo, idOrName);
  if (!d) return idOrName;
  return task.start.devices.some((s) => s.id === d.id) ? d.id : d.name;
}

/** Alle Gerätereferenzen einer Regel normalisieren (siehe refFor). */
export function normalizeRefs(c: Check, task: Task, topo: Topology): Check {
  const r = (x: string) => refFor(task, topo, x);
  switch (c.type) {
    case 'ping':
      return { ...c, from: r(c.from), to: findRef(topo, c.to) ? r(c.to) : c.to.trim() };
    case 'dhcp':
    case 'config':
      return { ...c, device: r(c.device) };
    case 'dns':
    case 'http':
      return { ...c, from: r(c.from) };
    case 'link':
      return { ...c, a: r(c.a), b: r(c.b) };
    default:
      return c;
  }
}

export function refName(topo: Topology, ref: string): string {
  return findRef(topo, ref)?.name ?? ref;
}

/** Lesbare Beschreibung einer Regel (für Checkliste und Editor). */
export function describeCheck(c: Check, topo: Topology): string {
  const n = (ref: string) => refName(topo, ref);
  switch (c.type) {
    case 'ping':
      return `${n(c.from)} erreicht ${n(c.to)}${c.expect ? '' : ' NICHT'} (Ping)`;
    case 'dhcp':
      return `${n(c.device)} erhält per DHCP eine Adresse${c.network ? ` aus ${c.network}` : ''}`;
    case 'dns':
      return `${n(c.from)} löst „${c.name}“ per DNS auf${c.expectIp ? ` (→ ${c.expectIp})` : ''}`;
    case 'http':
      return `${n(c.from)} ${c.expect ? 'kann' : 'kann NICHT'} http://${c.url} öffnen${c.contains && c.expect ? ` (Inhalt „${c.contains}“)` : ''}`;
    case 'devices':
      return `Mindestens ${c.min} × ${DEVICE_LABELS[c.deviceType]} vorhanden`;
    case 'link':
      return `Kabel zwischen ${n(c.a)} und ${n(c.b)}`;
    case 'config': {
      const dev = findRef(topo, c.device);
      const dn = n(c.device);
      const yes = c.value === 'true';
      switch (c.field) {
        case 'ip':
        case 'mask':
          return `${dn} ${dev?.ports[c.port]?.name ?? ''}: ${CONFIG_FIELD_LABELS[c.field]} = ${c.value}`;
        case 'gateway':
          return `${dn}: Standard-Gateway = ${c.value}`;
        case 'dns':
          return `${dn}: DNS-Server = ${c.value}`;
        case 'defaultRoute':
          return `${dn}: Default-Route = ${c.value}`;
        case 'dhcpClient':
          return `${dn} ${yes ? 'bezieht seine Adresse per DHCP' : 'ist statisch konfiguriert'}`;
        case 'nat':
          return `${dn}: NAT ist ${yes ? 'aktiviert' : 'deaktiviert'}`;
        case 'dhcpServer':
          return `${dn}: DHCP-Server ist ${yes ? 'aktiv' : 'aus'}`;
        case 'dnsServer':
          return `${dn}: DNS-Server ist ${yes ? 'aktiv' : 'aus'}`;
        case 'httpServer':
          return `${dn}: Webserver ist ${yes ? 'aktiv' : 'aus'}`;
        case 'dnsRecord':
          return `${dn}: DNS-Eintrag ${c.value.trim().replace(/\s+/, ' → ')}`;
        case 'dhcpRelay':
          return `${dn} ${dev?.ports[c.port]?.name ?? ''}: DHCP-Relay aktiv → ${c.value}`;
        case 'stpRoot':
          return `${dn} ${yes ? 'ist' : 'ist NICHT'} die Root-Bridge (STP)`;
        case 'stp':
          return `Spanning Tree ist im Netz ${yes ? 'eingeschaltet' : 'ausgeschaltet'}`;
        case 'ip6':
          return `${dn} ${dev?.ports[c.port]?.name ?? ''}: IPv6-Adresse = ${c.value}`;
        case 'portVlan': {
          const pn = dev?.ports[c.port]?.name ?? `Port ${c.port + 1}`;
          return c.value.trim().toLowerCase() === 'trunk' ? `${dn} ${pn} ist ein Trunk` : `${dn} ${pn} ist Access-Port in VLAN ${c.value.trim()}`;
        }
      }
    }
  }
  return 'Regel';
}

// ---------- Prüfsumme & Verschleierung ----------

/** FNV-1a (32 Bit), als Hex – genügt, um Manipulationen an Abgaben zu erkennen. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function passwordHash(password: string, salt: string): string {
  return password ? fnv1a(`${salt}|pw|${password}`) + fnv1a(`${password}|${salt}`) : '';
}

export function resultHash(r: Omit<ResultFile, 'hash'>): string {
  return fnv1a(`${r.task.salt}|${r.student}|${r.date}|${r.score}|${r.max}|${JSON.stringify(r.work)}`);
}

const KEY = 'PacketViewer-Aufgabe';
const TASK_PREFIX = 'PVTASK1';
const RESULT_PREFIX = 'PVRESULT1';

function scramble(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ KEY.charCodeAt(i % KEY.length) ^ (i * 31) & 0xff;
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encode(prefix: string, obj: unknown): string {
  const b64 = toBase64(scramble(new TextEncoder().encode(JSON.stringify(obj))));
  return `${prefix}\n${b64.replace(/(.{76})/g, '$1\n')}\n`;
}

export function encodeTaskFile(f: TaskFile): string {
  return encode(TASK_PREFIX, f);
}

export function encodeResultFile(f: ResultFile): string {
  return encode(RESULT_PREFIX, f);
}

export type DecodedFile = { kind: 'task'; file: TaskFile } | { kind: 'result'; file: ResultFile } | { kind: 'other' };

/** Erkennt Aufgaben- und Abgabedateien (verschleiert oder als JSON). */
export function decodeFile(text: string): DecodedFile {
  const trimmed = text.trimStart();
  let obj: unknown = null;
  for (const prefix of [TASK_PREFIX, RESULT_PREFIX]) {
    if (trimmed.startsWith(prefix)) {
      try {
        const bytes = scramble(fromBase64(trimmed.slice(prefix.length).replace(/\s+/g, '')));
        obj = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new Error('Die Aufgaben-/Abgabedatei ist beschädigt.');
      }
    }
  }
  if (!obj) {
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return { kind: 'other' };
    }
  }
  const o = obj as { format?: string };
  if (o.format === 'packetviewer-task') {
    const f = obj as TaskFile;
    normalizeTask(f.task);
    return { kind: 'task', file: f };
  }
  if (o.format === 'packetviewer-result') {
    const f = obj as ResultFile;
    normalizeTask(f.task);
    return { kind: 'result', file: f };
  }
  return { kind: 'other' };
}
