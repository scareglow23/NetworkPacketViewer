// Datenmodell der Topologie (wird als JSON gespeichert).
import { randomMac } from '../net/addr';
import { t, tDyn } from '../i18n';

export type DeviceType = 'pc' | 'laptop' | 'phone' | 'server' | 'switch' | 'l3switch' | 'hub' | 'ap' | 'router' | 'internet';

export const DEVICE_TYPES: DeviceType[] = ['router', 'switch', 'l3switch', 'hub', 'ap', 'pc', 'laptop', 'phone', 'server', 'internet'];

/** Anzeigenamen der Gerätetypen in der aktuellen Sprache */
export const DEVICE_LABELS: Readonly<Record<DeviceType, string>> = new Proxy({} as Record<DeviceType, string>, {
  get: (_, type) => tDyn(`devices.label.${String(type)}`),
});

/** Grundname für neue Geräte (PC0, PC1, …) in der aktuellen Sprache */
const nameBase = (type: DeviceType): string => tDyn(`devices.nameBase.${type}`);

export interface PortConfig {
  name: string;
  mac: string;
  ip: string;
  mask: string;
  /** Router: DHCP-Relay (ip helper-address) an dieser Schnittstelle aktiv */
  relay?: boolean;
  /** Router: IP-Adresse des DHCP-Servers, an den weitergeleitet wird */
  helper?: string;
  // ---- VLANs (802.1Q) ----
  /**
   * Switch-Port: Access (ein VLAN, ungetaggt) oder Trunk (mehrere VLANs, getaggt).
   * Layer-3-Switch zusätzlich: "routed" = geroutete Schnittstelle mit eigener IP (Cisco: no switchport)
   */
  mode?: 'access' | 'trunk' | 'routed';
  /** Switch-Access-Port: VLAN-ID (Standard 1) */
  vlan?: number;
  /** Switch-Trunk: erlaubte VLANs, z. B. "all", "10,20", "10-20" (leer = alle) */
  allowed?: string;
  /** Switch-Trunk: Native VLAN (ungetaggt, Standard 1) */
  native?: number;
  /** Router-Subinterface: Index des physischen Ports (z. B. Gi0/0 für Gi0/0.10); VLAN steht in "vlan" */
  parent?: number;
  /**
   * Layer-3-Switch: virtuelle VLAN-Schnittstelle (SVI, Cisco: interface Vlan10) – das Gateway des VLANs in "vlan".
   * Sie hat kein Kabel; ihre Frames laufen über die Switch-Ports, die dieses VLAN transportieren.
   */
  svi?: boolean;
  // ---- IPv6 ----
  /** Globale IPv6-Adresse (statisch oder per SLAAC gebildet) */
  ip6?: string;
  /** Präfixlänge (Standard 64) */
  prefix6?: number;
  /** Router: Router Advertisements an dieser Schnittstelle senden (für SLAAC) */
  ra?: boolean;
  /**
   * Router: was das RA den Clients sagt –
   * "slaac" (nur SLAAC), "slaac-dhcp6" (SLAAC + DNS per DHCPv6, O-Flag), "dhcp6" (Adresse per DHCPv6, M-Flag)
   */
  raMode?: 'slaac' | 'slaac-dhcp6' | 'dhcp6';
}

/** DHCPv6-Bereich: Adressen = Präfix + (Start … Start+Anzahl-1), Start als Hex-Zahl (z. B. "100") */
export interface Dhcp6PoolConfig {
  enabled: boolean;
  prefix: string;
  len: number;
  start: string;
  count: number;
  dns: string;
}

export function defaultPool6(): Dhcp6PoolConfig {
  return { enabled: false, prefix: '2001:db8:1::', len: 64, start: '100', count: 50, dns: '' };
}

export interface Route6Config {
  /** Netz, z. B. "2001:db8:2::" */
  prefix: string;
  len: number;
  nextHop: string;
}

export interface DhcpPoolConfig {
  /** Bezeichnung des Bereichs (z. B. „Klassenzimmer“) */
  name?: string;
  enabled: boolean;
  start: string;
  count: number;
  mask: string;
  gateway: string;
  dns: string;
  /** Lease-Dauer in Sekunden (Standard DEFAULT_LEASE = 1 Tag) */
  leaseTime?: number;
}

/** Standard-Lease-Dauer eines DHCP-Bereichs: 1 Tag (wie bei vielen Routern) */
export const DEFAULT_LEASE = 86400;
/** Kürzeste einstellbare Lease-Dauer in Sekunden (kürzer wäre im Echtzeitmodus kaum zu verfolgen) */
export const MIN_LEASE = 20;

export interface DnsRecord {
  name: string;
  /** IPv4 (A) oder IPv6 (AAAA); bei einem CNAME leer */
  ip: string;
  /** CNAME (Alias): der Name zeigt auf diesen anderen Namen, z. B. ftp.firma.example → ftp1.firma.example */
  cname?: string;
  /**
   * NS (Delegation): die Zone (name) wird von diesem Nameserver verwaltet, z. B. de NS a.nic.de.
   * Ziel ist ein Name (seine Adresse steht als A/AAAA-Eintrag daneben, „Glue“) oder direkt eine IP.
   */
  ns?: string;
}

/** Datei zum Herunterladen am Webserver: http://server/<name>, Größe in Byte */
export interface HttpFile {
  name: string;
  size: number;
}

/** Größte Datei, die sich herunterladen lässt (sonst werden es zu viele Segmente für die Simulation) */
export const MAX_FILE_SIZE = 20000;

/** Dateien als Text: eine Zeile je Datei, „Name Größe“ (z. B. „bericht.pdf 5000“) */
export function fileLine(f: HttpFile): string {
  return `${f.name} ${f.size}`;
}

export function parseFiles(text: string): HttpFile[] {
  const out: HttpFile[] = [];
  for (const line of text.split('\n')) {
    const [name, size] = line.trim().replace(/^\/+/, '').split(/\s+/);
    const n = parseInt(size ?? '', 10);
    if (name && !name.includes('/') && Number.isFinite(n) && n > 0) out.push({ name, size: Math.min(MAX_FILE_SIZE, n) });
  }
  return out;
}

export interface ServicesConfig {
  /** Erster DHCP-Bereich (meist das eigene Netz) */
  dhcp: DhcpPoolConfig;
  /** Weitere DHCP-Bereiche, z. B. für Netze hinter einem DHCP-Relay */
  dhcpExtra?: DhcpPoolConfig[];
  dns: {
    enabled: boolean;
    records: DnsRecord[];
    /** forward (Standard): unbekannte Namen beim eigenen DNS-Server nachfragen; iterative: selbst über Root, TLD und Auth auflösen */
    mode?: 'forward' | 'iterative';
    /** Iterativ: Adresse des Root-Servers (Root Hint) */
    rootHint?: string;
  };
  http: { enabled: boolean; page: string; files?: HttpFile[] };
  /** DHCPv6-Server (nur bei eingeschaltetem IPv6 wirksam) */
  dhcp6?: Dhcp6PoolConfig;
}

/**
 * Portweiterleitung (Destination NAT, Cisco: ip nat inside source static tcp 172.16.0.10 80 interface WAN 80):
 * Pakete an WAN-Adresse:port gehen an insideIp:insidePort, die Antworten bekommen wieder die WAN-Adresse.
 */
export interface PortForward {
  proto: 'tcp' | 'udp';
  /** Port an der WAN-Adresse */
  port: number;
  insideIp: string;
  insidePort: number;
}

/**
 * IPsec-VPN Site-to-Site (IKEv2, PSK, Tunnelmodus): Pakete aus localNet nach remoteNet gehen verschlüsselt
 * über die WAN-Adressen zur Gegenstelle. Cisco: crypto ikev2 profile … / crypto map … match address …
 */
export interface VpnConfig {
  enabled: boolean;
  /** WAN-Adresse der Gegenstelle */
  peer: string;
  /** Eigenes Netz, z. B. 192.168.1.0/24 */
  localNet: string;
  /** Netz hinter der Gegenstelle, z. B. 192.168.2.0/24 */
  remoteNet: string;
  /** Gemeinsamer Schlüssel (Pre-Shared Key) */
  psk: string;
}

/** Ein Benutzer, der sich per VPN einwählen darf (End-to-Site) */
export interface VpnUser {
  user: string;
  password: string;
}

/** VPN-Einwahl (End-to-Site, „Remote Access“): Clients wählen sich mit Benutzer und Passwort ein */
export interface RemoteAccessConfig {
  enabled: boolean;
  /** Adressbereich für die Clients, z. B. 10.10.10.0/24 (jeder bekommt daraus eine eigene Adresse) */
  pool: string;
  /** Netz, das die Clients durch den Tunnel erreichen, z. B. 192.168.1.0/24 – 0.0.0.0/0 = alles (Full Tunnel) */
  nets: string;
  users: VpnUser[];
}

/** VPN-Profil am Endgerät: Gateway (WAN-Adresse der Zentrale) und Zugangsdaten */
export interface VpnProfile {
  gateway: string;
  user: string;
  password: string;
}

export function defaultRemoteAccess(): RemoteAccessConfig {
  return { enabled: false, pool: '10.10.10.0/24', nets: '', users: [{ user: 'anna', password: '' }] };
}

export function defaultVpn(): VpnConfig {
  return { enabled: false, peer: '', localNet: '', remoteNet: '', psk: '' };
}

export interface RouteConfig {
  network: string;
  mask: string;
  nextHop: string;
}

/**
 * WLAN: Am Access Point das eigene Funknetz, an PC/Notebook/Handy das Netz, mit dem sich das Gerät verbinden soll.
 * Leeres Passwort = offenes Netz (ohne Verschlüsselung), sonst WPA2.
 */
export interface WlanConfig {
  ssid: string;
  key: string;
}

/** Reichweite eines Access Points (in Koordinaten der Arbeitsfläche) */
export const WLAN_RANGE = 250;

export interface DeviceConfig {
  id: string;
  type: DeviceType;
  name: string;
  x: number;
  y: number;
  ports: PortConfig[];
  /** Endgeräte: Standard-Gateway; Router: Default-Route (Next Hop) */
  gateway: string;
  dns: string;
  dhcpClient: boolean;
  services?: ServicesConfig;
  routes?: RouteConfig[];
  /** Router: dynamisches Routing mit RIP (Version 2, vereinfacht) */
  rip?: { enabled: boolean; /** eigene Default-Route an die Nachbarn weitergeben (default-information originate) */ defaultOriginate?: boolean };
  nat?: boolean;
  /** Router mit NAT: Portweiterleitungen (Destination NAT) von der WAN-Adresse zu inneren Servern */
  portForwards?: PortForward[];
  /** Router: VPN-Tunnel (IPsec Site-to-Site mit IKEv2) zur Gegenstelle */
  vpn?: VpnConfig;
  /** Router: VPN-Einwahl für einzelne Geräte (End-to-Site) */
  remoteAccess?: RemoteAccessConfig;
  /** Endgerät: eingerichtete VPN-Verbindung (wie unter Windows „VPN-Verbindung hinzufügen“) */
  vpnProfile?: VpnProfile;
  dhcpPool?: DhcpPoolConfig;
  /** Switch: Spanning Tree aktiv (Standard: an) */
  stp?: boolean;
  /** Switch: STP-Bridge-Priorität (Standard 32768, Vielfache von 4096) */
  stpPriority?: number;
  // ---- IPv6 ----
  /** Endgeräte: Adresse per SLAAC (Standard) oder statisch */
  ip6Mode?: 'slaac' | 'static';
  /** Endgeräte: IPv6-Standard-Gateway (bei SLAAC die Link-Local-Adresse des Routers) */
  gateway6?: string;
  /** Router: statische IPv6-Routen (Präfixlänge 0 = Default-Route) */
  routes6?: Route6Config[];
  /** Endgeräte: DNS-Server über IPv6 (statisch oder per DHCPv6) */
  dns6?: string;
  /** Endgeräte: Adresse, die im Browser schon eingetragen ist (sonst www.example.com) */
  browserUrl?: string;
  /** Router: DHCPv6-Server */
  dhcp6Pool?: Dhcp6PoolConfig;
  /** Router: Firewall (Paketfilter für IPv4) */
  firewall?: FirewallConfig;
  /** Access Point: eigenes Funknetz; Endgeräte: vorhanden = Verbindung per WLAN statt Kabel */
  wlan?: WlanConfig;
}

export type FirewallAction = 'allow' | 'deny';
export type FirewallProto = 'any' | 'icmp' | 'tcp' | 'udp';

/** Eine Firewall-Regel. Adressen: "any", eine IP oder ein Netz "192.168.1.0/24"; port = Zielport (leer = alle) */
export interface FirewallRule {
  action: FirewallAction;
  proto: FirewallProto;
  src: string;
  dst: string;
  port: string;
  /** eingehende Schnittstelle (Portname) oder "any" */
  iface: string;
}

export interface FirewallConfig {
  enabled: boolean;
  rules: FirewallRule[];
  /** wenn keine Regel passt */
  defaultAction: FirewallAction;
  /** Antworten auf erlaubte Verbindungen immer durchlassen */
  stateful: boolean;
}

export function defaultFirewall(): FirewallConfig {
  return { enabled: false, rules: [], defaultAction: 'allow', stateful: true };
}

export function newFirewallRule(): FirewallRule {
  return { action: 'deny', proto: 'any', src: 'any', dst: 'any', port: '', iface: 'any' };
}

export interface LinkEnd {
  device: string;
  port: number;
}

export interface LinkConfig {
  id: string;
  a: LinkEnd;
  b: LinkEnd;
  /** Funkverbindung (wird aus SSID, Passwort und Abstand berechnet, nie gespeichert) */
  wireless?: boolean;
}

export interface Topology {
  devices: DeviceConfig[];
  links: LinkConfig[];
  /** IPv6 in diesem Netz eingeschaltet (Standard: aus) */
  ipv6?: boolean;
  /** Notizen und Bereiche auf der Arbeitsfläche (ohne Einfluss auf das Netz) */
  notes?: NoteConfig[];
}

export const NOTE_COLORS = ['yellow', 'blue', 'green', 'red', 'purple', 'gray'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

/**
 * Beschriftung im Netzplan: „note“ = Notiz (Textzettel, x/y = linke obere Ecke),
 * „area“ = Bereich (Rahmen mit Titel, z. B. „Verwaltung“ oder „DMZ“, Größe w × h).
 */
export interface NoteConfig {
  id: string;
  kind: 'note' | 'area';
  x: number;
  y: number;
  w?: number;
  h?: number;
  text: string;
  color?: NoteColor;
}

export const AREA_MIN = { w: 80, h: 50 };

export function createNote(kind: NoteConfig['kind'], x: number, y: number, text = '', size?: { w: number; h: number }): NoteConfig {
  const n: NoteConfig = { id: uid('note'), kind, x: Math.round(x), y: Math.round(y), text, color: kind === 'note' ? 'yellow' : 'blue' };
  if (kind === 'area') {
    n.w = Math.round(Math.max(AREA_MIN.w, size?.w ?? 260));
    n.h = Math.round(Math.max(AREA_MIN.h, size?.h ?? 180));
  }
  return n;
}

/**
 * Bereich (Rahmen mit kurzem Titel) um Geräte – für mitgelieferte Netze. Die Größe ist geschätzt wie im Netzplan:
 * Symbol, Name und darunter eine Zeile je Schnittstelle mit IP-Adresse (Router zeigen mehrere).
 */
export function areaAround(devices: DeviceConfig[], text: string, color: NoteColor = 'blue', padX = 90): NoteConfig {
  const lines = (d: DeviceConfig) => Math.max(1, d.ports.filter((p) => p.ip).length);
  const x0 = Math.min(...devices.map((d) => d.x)) - padX;
  const x1 = Math.max(...devices.map((d) => d.x)) + padX;
  const y0 = Math.min(...devices.map((d) => d.y)) - 70;
  const y1 = Math.max(...devices.map((d) => d.y + 50 + 13 * lines(d))) + 15;
  const n = createNote('area', x0, y0, text, { w: x1 - x0, h: y1 - y0 });
  n.color = color;
  return n;
}

/** Notizen kopieren (Kopieren/Einfügen): neue IDs, verschoben um dx/dy */
export function cloneNotes(notes: NoteConfig[], dx: number, dy: number): NoteConfig[] {
  return notes.map((n) => ({ ...structuredClone(n), id: uid('note'), x: Math.round(n.x + dx), y: Math.round(n.y + dy) }));
}

export function removeNote(topo: Topology, id: string): void {
  if (topo.notes) topo.notes = topo.notes.filter((n) => n.id !== id);
}

/** Startseite eines neuen Webservers (in der aktuellen Sprache) */
export function defaultPage(): string {
  return `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('devices.defaultPageTitle')}</h1>
  <p>${t('devices.defaultPageText')}</p>
</body>
</html>`;
}

export const DEFAULT_INTERNET_RECORDS: DnsRecord[] = [
  { name: 'www.example.com', ip: '93.184.216.34' },
  { name: 'www.example.org', ip: '93.184.216.35' },
  { name: 'www.beispiel.de', ip: '198.51.100.20' },
  // AAAA-Einträge (IPv6) – nur bei eingeschaltetem IPv6 nutzbar
  { name: 'www.example.com', ip: '2001:db8:cafe::34' },
  { name: 'www.beispiel.de', ip: '2001:db8:cafe::20' },
];

/** IPv6-Adresse der Internet-Wolke (Provider-Gateway) */
export const INTERNET_IP6 = '2001:db8:ffff::1';

/** Alle DHCP-Bereiche eines Servers (erster + weitere) */
export function serverPools(s: ServicesConfig | undefined): DhcpPoolConfig[] {
  return s ? [s.dhcp, ...(s.dhcpExtra ?? [])] : [];
}

export function isEndDevice(t: DeviceType): boolean {
  return t === 'pc' || t === 'laptop' || t === 'phone' || t === 'server';
}

/** Geräte, die wahlweise per WLAN verbunden werden können */
export function canUseWlan(t: DeviceType): boolean {
  return t === 'pc' || t === 'laptop' || t === 'phone';
}

/** Index der Funkschnittstelle am Access Point */
export const AP_RADIO = 1;

/** Funkschnittstelle (hier steckt kein Kabel): Funkteil des Access Points oder WLAN-Karte eines Endgeräts */
export function isWirelessPort(d: DeviceConfig, i: number): boolean {
  if (d.type === 'ap') return i === AP_RADIO;
  return !!d.wlan && canUseWlan(d.type) && i === 0;
}

/** Endgerät zwischen Kabel und WLAN umschalten (ein vorhandenes Kabel wird dabei entfernt). */
export function setWlanMode(topo: Topology, d: DeviceConfig, on: boolean): void {
  if (!canUseWlan(d.type) || on === !!d.wlan) return;
  if (on) {
    topo.links = topo.links.filter((l) => !((l.a.device === d.id && l.a.port === 0) || (l.b.device === d.id && l.b.port === 0)));
    d.wlan = { ssid: '', key: '' };
    d.ports[0].name = 'Wlan0';
  } else {
    delete d.wlan;
    d.ports[0].name = 'Fa0';
  }
}

export function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function port(name: string, ip = '', mask = '255.255.255.0'): PortConfig {
  return { name, mac: randomMac(), ip, mask };
}

/** Router: so viele physische Schnittstellen höchstens (5 ab Werk, weitere über „+ Schnittstelle“) */
export const MAX_ROUTER_PORTS = 8;
/** Router: Anzahl der Schnittstellen ab Werk (Gi0/0, Gi0/1, WAN, Gi0/2, Gi0/3) */
export const ROUTER_BASE_PORTS = 5;

/**
 * Router: weitere physische Schnittstelle anhängen (Gi0/2, Gi0/3 …, erster freier Name). Sie kommt ans Ende
 * der Liste, damit sich die Nummern der vorhandenen Ports (Kabel, Subinterfaces, Prüfregeln) nicht ändern.
 */
export function addRouterPort(d: DeviceConfig, name?: string): PortConfig | null {
  if (d.ports.filter(isPhysical).length >= MAX_ROUTER_PORTS) return null;
  const used = new Set(d.ports.map((p) => p.name.toLowerCase()));
  let n = 2;
  while (!name && used.has(`gi0/${n}`)) n++;
  const p = port(name ?? `Gi0/${n}`, '', '255.255.255.0');
  d.ports.push(p);
  return p;
}

/**
 * Schnittstelle aus der Liste nehmen (Subinterface oder angehängter Router-Port). Kabel und Subinterfaces
 * hinter ihr verweisen auf Port-Nummern – die rücken um eins nach.
 */
export function removePortAt(topo: Topology, d: DeviceConfig, i: number): void {
  d.ports.splice(i, 1);
  for (const p of d.ports) if (p.parent !== undefined && p.parent > i) p.parent--;
  for (const l of topo.links) for (const e of [l.a, l.b]) if (e.device === d.id && e.port > i) e.port--;
}

export function defaultPool(): DhcpPoolConfig {
  return { enabled: false, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '' };
}

function uniqueName(topo: Topology, base: string, bare: boolean): string {
  const names = new Set(topo.devices.map((d) => d.name));
  if (bare && !names.has(base)) return base;
  let i = bare ? 1 : 0;
  while (names.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/**
 * Geräte kopieren (Kopieren/Einfügen): neue IDs, Namen und MAC-Adressen, Konfiguration bleibt erhalten.
 * Kabel zwischen den kopierten Geräten werden mitkopiert. Die Internet-Wolke wird nicht kopiert.
 */
export function cloneDevices(
  topo: Topology,
  devices: DeviceConfig[],
  links: LinkConfig[],
  dx: number,
  dy: number,
): { devices: DeviceConfig[]; links: LinkConfig[] } {
  const idMap = new Map<string, string>();
  const scratch: Topology = { devices: [...topo.devices], links: [] };
  const out: DeviceConfig[] = [];
  for (const src of devices) {
    if (src.type === 'internet') continue;
    const d: DeviceConfig = structuredClone(src);
    d.id = uid(d.type);
    d.name = uniqueName(scratch, nameBase(d.type), false);
    d.x = Math.round(src.x + dx);
    d.y = Math.round(src.y + dy);
    // Subinterfaces teilen die MAC ihres physischen Ports
    const macMap = new Map<string, string>();
    for (const p of d.ports) {
      if (p.parent !== undefined) continue;
      const m = randomMac();
      macMap.set(p.mac, m);
      p.mac = m;
    }
    for (const p of d.ports) if (p.parent !== undefined) p.mac = macMap.get(p.mac) ?? randomMac();
    idMap.set(src.id, d.id);
    scratch.devices.push(d);
    out.push(d);
  }
  const newLinks = links
    .filter((l) => idMap.has(l.a.device) && idMap.has(l.b.device))
    .map((l) => ({ id: uid('link'), a: { device: idMap.get(l.a.device)!, port: l.a.port }, b: { device: idMap.get(l.b.device)!, port: l.b.port } }));
  return { devices: out, links: newLinks };
}

export function createDevice(type: DeviceType, x: number, y: number, topo: Topology): DeviceConfig {
  const d: DeviceConfig = {
    id: uid(type),
    type,
    name: uniqueName(topo, nameBase(type), type === 'internet'),
    x: Math.round(x),
    y: Math.round(y),
    ports: [],
    gateway: '',
    dns: '',
    dhcpClient: false,
  };
  switch (type) {
    case 'pc':
    case 'laptop':
      d.ports = [port('Fa0')];
      break;
    case 'phone':
      d.ports = [port('Fa0')];
      d.dhcpClient = true;
      break;
    case 'server':
      d.ports = [port('Eth0')];
      d.services = {
        dhcp: defaultPool(),
        dns: { enabled: false, records: [] },
        http: { enabled: true, page: defaultPage() },
      };
      break;
    case 'switch':
      d.ports = Array.from({ length: 8 }, (_, i) => port(`Fa0/${i + 1}`, '', ''));
      break;
    case 'l3switch':
      // Switch-Ports ohne IP; die Gateways der VLANs (SVIs, z. B. Vlan10) kommen im Gerätedialog dazu
      d.ports = Array.from({ length: 8 }, (_, i) => port(`Gi0/${i + 1}`, '', ''));
      d.routes = [];
      d.dhcpPool = defaultPool();
      break;
    case 'hub':
      d.ports = Array.from({ length: 8 }, (_, i) => port(`Port${i + 1}`, '', ''));
      break;
    case 'ap':
      // Fa0 = Kabel zum Switch/Router, Wlan0 = Funk (Index AP_RADIO)
      d.ports = [port('Fa0', '', ''), port('Wlan0', '', '')];
      d.wlan = { ssid: d.name, key: '' };
      break;
    case 'router':
      // WAN bleibt Port 2 (NAT, VPN); Gi0/2 und Gi0/3 sind weitere Schnittstellen für mehrere Leitungen
      d.ports = [port('Gi0/0'), port('Gi0/1'), port('WAN'), port('Gi0/2'), port('Gi0/3')];
      d.routes = [];
      d.nat = false;
      d.dhcpPool = defaultPool();
      break;
    case 'internet':
      d.ports = [{ ...port('Eth0', '203.0.113.1'), ip6: INTERNET_IP6, prefix6: 64 }];
      d.services = {
        dhcp: defaultPool(),
        dns: { enabled: true, records: DEFAULT_INTERNET_RECORDS.map((r) => ({ ...r })) },
        http: { enabled: true, page: '' },
      };
      break;
  }
  return d;
}

export function findDevice(topo: Topology, id: string): DeviceConfig | undefined {
  return topo.devices.find((d) => d.id === id);
}

export function linkAt(topo: Topology, end: LinkEnd): LinkConfig | undefined {
  return topo.links.find(
    (l) =>
      (l.a.device === end.device && l.a.port === end.port) || (l.b.device === end.device && l.b.port === end.port),
  );
}

/** Physische Ports (ohne Router-Subinterfaces und ohne VLAN-Schnittstellen eines Layer-3-Switches) */
export function isPhysical(p: PortConfig): boolean {
  return p.parent === undefined && !p.svi;
}

/** Name einer VLAN-Schnittstelle (SVI) */
export function sviName(vlan: number): string {
  return `Vlan${vlan}`;
}

/** Layer-3-Switch: Schnittstellen mit IP-Adresse (VLAN-Schnittstellen und geroutete Ports) */
export function isL3Port(p: PortConfig): boolean {
  return !!p.svi || p.mode === 'routed';
}

/** Geräte mit Routing-Funktion (Router und Layer-3-Switch) */
export function isRouting(t: DeviceType): boolean {
  return t === 'router' || t === 'l3switch';
}

/** Geräte, die Frames anhand von MAC-Adressen und VLANs weiterleiten */
export function isSwitching(t: DeviceType): boolean {
  return t === 'switch' || t === 'l3switch';
}

export function freePorts(topo: Topology, d: DeviceConfig): number[] {
  return d.ports.map((_, i) => i).filter((i) => isPhysical(d.ports[i]) && !isWirelessPort(d, i) && !linkAt(topo, { device: d.id, port: i }));
}

/** VLAN-Liste wie "10,20,30-35" oder "all" → Menge (null = alle) */
export function parseVlanList(s: string | undefined): Set<number> | null {
  const t = (s ?? '').trim().toLowerCase();
  if (!t || t === 'all' || t === 'alle') return null;
  const out = new Set<number>();
  for (const part of t.split(/[,\s]+/)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let v = Math.min(a, b); v <= Math.max(a, b) && v <= 4094; v++) out.add(v);
  }
  return out;
}

/** Default-Route eines Routers = Next Hop der statischen Route 0.0.0.0/0 ('' = keine) */
export function defaultRouteOf(d: DeviceConfig): string {
  return d.routes?.find((r) => r.network.trim() === '0.0.0.0' && r.mask.trim() === '0.0.0.0')?.nextHop ?? '';
}

/** Default-Route eines Routers setzen (ersetzt eine vorhandene 0.0.0.0/0; leer = entfernen) */
export function setDefaultRoute(d: DeviceConfig, nextHop: string): void {
  const rest = (d.routes ?? []).filter((r) => !(r.network.trim() === '0.0.0.0' && r.mask.trim() === '0.0.0.0'));
  d.routes = nextHop ? [...rest, { network: '0.0.0.0', mask: '0.0.0.0', nextHop }] : rest;
}

/** Ältere Netze: Router hatten ein eigenes Feld „Default-Route“ (gateway) → in die statische Route 0.0.0.0/0 übernehmen */
export function migrateRouterGateway(topo: Topology): void {
  for (const d of topo.devices) {
    if (d.type !== 'router' || !d.gateway) continue;
    if (!defaultRouteOf(d)) setDefaultRoute(d, d.gateway);
    d.gateway = '';
  }
}

export function isValidVlan(v: number): boolean {
  return Number.isInteger(v) && v >= 1 && v <= 4094;
}

/** Verbindet zwei Ports. Gibt eine Fehlermeldung zurück oder null bei Erfolg. */
export function connect(topo: Topology, a: LinkEnd, b: LinkEnd): string | null {
  if (a.device === b.device) return t('devices.errSelf');
  for (const e of [a, b]) {
    const d = findDevice(topo, e.device);
    if (d && isWirelessPort(d, e.port)) return t('devices.errWireless', { name: d.name });
  }
  if (linkAt(topo, a) || linkAt(topo, b)) return t('devices.errPortUsed');
  topo.links.push({ id: uid('link'), a: { ...a }, b: { ...b } });
  return null;
}

export function removeDevice(topo: Topology, id: string): void {
  topo.devices = topo.devices.filter((d) => d.id !== id);
  topo.links = topo.links.filter((l) => l.a.device !== id && l.b.device !== id);
}

export function removeLink(topo: Topology, id: string): void {
  topo.links = topo.links.filter((l) => l.id !== id);
}
