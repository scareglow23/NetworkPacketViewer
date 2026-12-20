// Aufgaben: Startnetz, Aufgabentext, Prüfregeln, Sperren; Dateiformate für Aufgabe (.pva) und Abgabe (.pvr).
import { DEVICE_LABELS, migrateRouterGateway, type DeviceConfig, type DeviceType, type Topology } from './topology';
import { t, tDyn } from '../i18n';

export type ConfigField =
  | 'ip'
  | 'mask'
  | 'gateway'
  | 'dns'
  | 'dhcpClient'
  | 'nat'
  | 'defaultRoute'
  | 'dhcpServer'
  | 'leaseTime'
  | 'dnsServer'
  | 'httpServer'
  | 'dnsRecord'
  | 'dhcpRelay'
  | 'stpRoot'
  | 'stp'
  | 'rip'
  | 'portVlan'
  | 'ip6'
  | 'staticRoutes';

const CONFIG_FIELDS: ConfigField[] = ['ip', 'mask', 'gateway', 'dns', 'dhcpClient', 'nat', 'defaultRoute', 'dhcpServer', 'leaseTime', 'dnsServer', 'httpServer', 'dnsRecord', 'dhcpRelay', 'stpRoot', 'stp', 'rip', 'portVlan', 'ip6', 'staticRoutes'];

/** Anzeigenamen der Konfigurationsfelder (aktuelle Sprache) */
export const CONFIG_FIELD_LABELS: Readonly<Record<ConfigField, string>> = new Proxy({} as Record<ConfigField, string>, {
  get: (_, f) => tDyn(`task.field.${String(f)}`),
  has: (_, f) => (CONFIG_FIELDS as string[]).includes(String(f)),
  ownKeys: () => CONFIG_FIELDS,
  getOwnPropertyDescriptor: (_, f) => ({ enumerable: true, configurable: true, value: tDyn(`task.field.${String(f)}`) }),
});

/** Felder mit Ja/Nein-Wert */
export const BOOLEAN_FIELDS: ConfigField[] = ['dhcpClient', 'nat', 'dhcpServer', 'dnsServer', 'httpServer', 'stpRoot', 'stp', 'rip'];

interface CheckBase {
  id: string;
  points: number;
  /** Hinweis für Schüler, wenn die Regel nicht erfüllt ist */
  hint?: string;
  /** Eigener Anzeigetext statt der automatischen Beschreibung – z. B. damit die Checkliste die Lösung nicht verrät */
  label?: string;
  /** Nur diese Regel (Ping, Webseite, DNS): zählt erst, wenn die Schüler es selbst getestet haben */
  selfTest?: boolean;
}

/** Müssen die Schüler in dieser Aufgabe (ganz oder bei einzelnen Regeln) selbst testen? */
export function usesSelfTest(task: Task): boolean {
  return !!task.selfTest || task.checks.some((c) => c.selfTest || c.type === 'packet' || c.type === 'answer');
}

/** Gerätereferenzen sind Geräte-IDs (Geräte aus dem Startnetz) oder Gerätenamen (neu hinzugefügte Geräte). */
export interface PingCheck extends CheckBase {
  type: 'ping';
  from: string;
  /** Gerätereferenz, IP-Adresse oder Hostname */
  to: string;
  expect: boolean;
  /** „Selbst testen“: als eigener Test zählt nur ein tracert (statt ping) zum Ziel */
  tool?: 'tracert';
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

/**
 * Saubere Lösung (für Challenges): Das Netz muss genau der Musterlösung entsprechen.
 * Verglichen werden die Einstellungen aller Geräte (ohne Name und Position) und die Verkabelung.
 * So zählt eine Lösung nur, wenn nichts Unnötiges verstellt wurde.
 */
export interface CleanCheck extends CheckBase {
  type: 'clean';
  /** Geräte-ID → Einstellungen der Musterlösung (vereinheitlicht, siehe cleanSnapshot) */
  devices: Record<string, string>;
  /** Kabel der Musterlösung als „ID:Port|ID:Port“, sortiert */
  links: string[];
  /** Geräte, an denen die Musterlösung etwas gegenüber dem Startnetz ändert (werden in Meldungen nicht genannt) */
  fix: string[];
}

/**
 * Paket angesehen (Beobachtungsaufgabe): Die Schüler müssen im Simulationsmodus ein Paket dieses Protokolls
 * an diesem Gerät angeklickt haben (z. B. das verschlüsselte ESP-Paket am Internet-Switch).
 * Zählt nur im Schülermodus; das Netz selbst prüft die Regel nicht.
 */
export interface PacketCheck extends CheckBase {
  type: 'packet';
  device: string;
  /** Protokoll wie im Filter (ICMP, ARP, DNS …) oder ESP für verschlüsselte VPN-Pakete */
  proto: string;
}

/**
 * Antwortfeld (Wissens-Check): Die Schüler tippen eine Antwort in die Checkliste, z. B. eine IP-Adresse,
 * die sie im Simulationsmodus abgelesen haben. Groß-/Kleinschreibung und Leerzeichen zählen nicht.
 */
export interface AnswerCheck extends CheckBase {
  type: 'answer';
  question: string;
  /** Richtige Antworten, mehrere durch ; getrennt */
  answers: string;
}

/** Schlüssel, unter dem die Antwort der Schüler gespeichert wird (unabhängig von Sprache und Regel-ID) */
export const answerKey = (c: AnswerCheck): string => `answer:${c.answers.trim().toLowerCase()}`;

/** Antwort vergleichbar machen: ohne Leerzeichen, klein geschrieben */
export const normAnswer = (s: string): string => s.replace(/\s+/g, '').toLowerCase();

/** Stimmt die Antwort mit einer der richtigen Antworten überein? */
export function answerOk(c: AnswerCheck, given: string): boolean {
  const g = normAnswer(given);
  return !!g && c.answers.split(';').some((a) => normAnswer(a) === g);
}

export type Check = PingCheck | DhcpCheck | DnsCheck | HttpCheck | ConfigCheck | DeviceCountCheck | LinkCheck | CleanCheck | PacketCheck | AnswerCheck;
export type CheckType = Check['type'];

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Regel ohne id (Omit verteilt sich über die Union) */
export type CheckDraft = DistOmit<Check, 'id'>;

const CHECK_TYPES: CheckType[] = ['ping', 'dhcp', 'dns', 'http', 'config', 'devices', 'link', 'clean', 'packet', 'answer'];

/** Anzeigenamen der Regeltypen (aktuelle Sprache) */
export const CHECK_TYPE_LABELS: Readonly<Record<CheckType, string>> = new Proxy({} as Record<CheckType, string>, {
  get: (_, type) => tDyn(`task.type.${String(type)}`),
  has: (_, type) => (CHECK_TYPES as string[]).includes(String(type)),
  ownKeys: () => CHECK_TYPES,
  getOwnPropertyDescriptor: (_, type) => ({ enumerable: true, configurable: true, value: tDyn(`task.type.${String(type)}`) }),
});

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
  /** Verbindungsregeln (Ping, Webseite, DNS) zählen erst, wenn die Schüler sie selbst getestet haben */
  selfTest?: boolean;
  /** Kurze Erklärung, die erscheint, sobald alle Regeln erfüllt sind (z. B. warum der Fehler auftrat) */
  solvedText?: string;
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
    title: t('task.newTitle'),
    text: t('task.newText'),
    start: structuredClone(start),
    checks: [],
    locks: { readonly: [], allowAdd: true, allowDelete: true, passwordHash: '' },
    salt: newId() + newId(),
  };
}

/** Normalisiert eine geladene Aufgabe (fehlende Felder ergänzen). */
export function normalizeTask(task: Task): Task {
  const t0 = task;
  t0.title ??= t('task.defaultTitle');
  t0.text ??= '';
  t0.checks ??= [];
  const l = (t0.locks ?? {}) as Partial<TaskLocks>;
  t0.locks = {
    readonly: Array.isArray(l.readonly) ? l.readonly : [],
    allowAdd: l.allowAdd ?? true,
    allowDelete: l.allowDelete ?? true,
    passwordHash: l.passwordHash ?? '',
  };
  t0.salt ??= newId();
  t0.start ??= { devices: [], links: [] };
  migrateRouterGateway(t0.start);
  for (const c of t0.checks) {
    c.id ??= newId();
    c.points = Number.isFinite(c.points) && c.points > 0 ? c.points : 1;
  }
  return t0;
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
    case 'packet':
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
      if (c.tool === 'tracert') return t(c.expect ? 'task.d.tracert' : 'task.d.tracertNot', { from: n(c.from), to: n(c.to) });
      return t(c.expect ? 'task.d.ping' : 'task.d.pingNot', { from: n(c.from), to: n(c.to) });
    case 'dhcp':
      return c.network ? t('task.d.dhcpFrom', { device: n(c.device), network: c.network }) : t('task.d.dhcp', { device: n(c.device) });
    case 'dns':
      return t('task.d.dns', { from: n(c.from), name: c.name }) + (c.expectIp ? t('task.d.dnsExpect', { ip: c.expectIp }) : '');
    case 'http':
      return t(c.expect ? 'task.d.http' : 'task.d.httpNot', { from: n(c.from), url: c.url }) + (c.contains && c.expect ? t('task.d.httpContains', { text: c.contains }) : '');
    case 'devices':
      return t('task.d.devices', { min: c.min, type: DEVICE_LABELS[c.deviceType] });
    case 'link':
      return t('task.d.link', { a: n(c.a), b: n(c.b) });
    case 'clean':
      return t('task.d.clean');
    case 'packet':
      return t('task.d.packet', { proto: c.proto, dev: n(c.device) });
    case 'answer':
      return c.question || t('task.d.answer');
    case 'config': {
      const dev = findRef(topo, c.device);
      const dn = n(c.device);
      const yes = c.value === 'true';
      switch (c.field) {
        case 'ip':
        case 'mask':
          // „192.168.1.0/25“ bei der IP-Adresse: beliebige Host-Adresse aus diesem Netz mit passender Maske
          if (c.field === 'ip' && c.value.includes('/')) return `${dn} ${dev?.ports[c.port]?.name ?? ''}: ${t('task.ipInNet', { net: c.value.trim() })}`;
          return `${dn} ${dev?.ports[c.port]?.name ?? ''}: ${CONFIG_FIELD_LABELS[c.field]} = ${c.value}`;
        case 'gateway':
          return t('task.d.gateway', { dev: dn, value: c.value });
        case 'dns':
          return t('task.d.dns2', { dev: dn, value: c.value });
        case 'defaultRoute':
          return t('task.d.defaultRoute', { dev: dn, value: c.value });
        case 'dhcpClient':
          return t(yes ? 'task.d.dhcpYes' : 'task.d.dhcpNo', { dev: dn });
        case 'nat':
          return t(yes ? 'task.d.natYes' : 'task.d.natNo', { dev: dn });
        case 'dhcpServer':
          return t(yes ? 'task.d.dhcpSrvYes' : 'task.d.dhcpSrvNo', { dev: dn });
        case 'leaseTime':
          return t('task.d.leaseTime', { dev: dn, value: c.value });
        case 'dnsServer':
          return t(yes ? 'task.d.dnsSrvYes' : 'task.d.dnsSrvNo', { dev: dn });
        case 'httpServer':
          return t(yes ? 'task.d.httpYes' : 'task.d.httpNo', { dev: dn });
        case 'dnsRecord':
          return t('task.d.dnsRecord', { dev: dn, value: c.value.trim().replace(/\s+/, ' → ') });
        case 'dhcpRelay':
          return t('task.d.relay', { dev: dn, port: dev?.ports[c.port]?.name ?? '', value: c.value });
        case 'stpRoot':
          return t(yes ? 'task.d.rootYes' : 'task.d.rootNo', { dev: dn });
        case 'stp':
          return t(yes ? 'task.d.stpYes' : 'task.d.stpNo', { dev: dn });
        case 'rip':
          return t(yes ? 'task.d.ripYes' : 'task.d.ripNo', { dev: dn });
        case 'staticRoutes':
          return c.value.trim() ? t('task.d.staticRoutes', { dev: dn, value: c.value.trim() }) : t('task.d.staticRoutesNone', { dev: dn });
        case 'ip6':
          return t('task.d.ip6', { dev: dn, port: dev?.ports[c.port]?.name ?? '', value: c.value });
        case 'portVlan': {
          const pn = dev?.ports[c.port]?.name ?? t('task.d.portN', { n: c.port + 1 });
          const v = c.value.trim();
          const list = /^trunk\s+(\S.*)$/i.exec(v);
          if (list) return t('task.d.trunkAllowed', { dev: dn, port: pn, list: list[1] });
          return v.toLowerCase() === 'trunk' ? t('task.d.trunk', { dev: dn, port: pn }) : t('task.d.access', { dev: dn, port: pn, vlan: v });
        }
      }
    }
  }
  return t('task.d.rule');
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
        throw new Error(t('task.corrupt'));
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

/**
 * Texte einer gespeicherten Aufgabe aus der mitgelieferten Fassung übernehmen (aktuelle Sprache).
 * Nur wenn die Regeln noch zusammenpassen (gleiche Anzahl und Art), sonst bleibt alles, wie es ist.
 */
export function retranslateTask(saved: Task, fresh: Task): void {
  if (saved.checks.length !== fresh.checks.length || saved.checks.some((c, i) => c.type !== fresh.checks[i].type)) return;
  saved.title = fresh.title;
  saved.text = fresh.text;
  if (fresh.solvedText === undefined) delete saved.solvedText;
  else saved.solvedText = fresh.solvedText;
  saved.checks.forEach((c, i) => {
    const f = fresh.checks[i];
    if (f.hint === undefined) delete c.hint;
    else c.hint = f.hint;
    if (f.label === undefined) delete c.label;
    else c.label = f.label;
  });
}
