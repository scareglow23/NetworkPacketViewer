// Vereinfachtes Netz-Format für KI/MCP: Geräte per Name, Ports und Positionen optional.
import {
  DEVICE_TYPES,
  createDevice,
  connect,
  defaultPool,
  defaultPool6,
  defaultFirewall,
  isEndDevice,
  isValidVlan,
  serverPools,
  WLAN_RANGE,
  canUseWlan,
  setWlanMode,
  type DeviceConfig,
  type DeviceType,
  type DhcpPoolConfig,
  type Dhcp6PoolConfig,
  type DnsRecord,
  type HttpFile,
  fileLine,
  parseFiles,
  type RouteConfig,
  type Topology,
  defaultRouteOf,
  setDefaultRoute,
  sviName,
} from './topology';
import { isValidIp, isValidMask, randomMac } from '../net/addr';
import { isValidIp6 } from '../net/ipv6';
import { computeWlan } from './wireless';

export interface InterfaceSpec {
  ip?: string;
  mask?: string;
  /** DHCP-Relay: IP des DHCP-Servers (schaltet das Relay ein) */
  relay?: string;
  /** IPv6-Adresse (statisch), optional "/64" angehängt */
  ip6?: string;
  prefix6?: number;
  /**
   * Router Advertisements senden: true/"slaac" = SLAAC, "slaac-dhcp6" = SLAAC + DNS per DHCPv6 (O-Flag),
   * "dhcp6" = Adresse per DHCPv6 (M-Flag)
   */
  ra?: boolean | 'slaac' | 'slaac-dhcp6' | 'dhcp6';
}

/** DHCPv6-Bereich in Kurzform: "prefix" z. B. "2001:db8:1::/64", "start" Hex hinter dem Präfix */
export interface Dhcp6PoolSpec {
  prefix: string;
  start?: string;
  count?: number;
  dns?: string;
}

function pool6FromSpec(p: Dhcp6PoolSpec): Dhcp6PoolConfig {
  const { ip, len } = splitPrefix6(p.prefix);
  return { ...defaultPool6(), enabled: true, prefix: ip, len, ...(p.start ? { start: p.start } : {}), ...(p.count ? { count: p.count } : {}), dns: p.dns ?? '' };
}

function pool6ToSpec(p: Dhcp6PoolConfig): Dhcp6PoolSpec {
  return { prefix: `${p.prefix}/${p.len}`, start: p.start, count: p.count, ...(p.dns ? { dns: p.dns } : {}) };
}

function raFromSpec(ra: InterfaceSpec['ra']): { ra: boolean; raMode?: 'slaac-dhcp6' | 'dhcp6' } {
  if (ra === 'slaac-dhcp6' || ra === 'dhcp6') return { ra: true, raMode: ra };
  return { ra: !!ra };
}

/** IPv6-Präfixangabe "2001:db8::/64" + Länge lesen */
function splitPrefix6(s: string | undefined, len?: number): { ip: string; len: number } {
  const [a, l] = (s ?? '').split('/');
  return { ip: a.trim(), len: len ?? (l ? Number(l) : 64) };
}

export interface DeviceSpec {
  name: string;
  type: DeviceType;
  x?: number;
  y?: number;
  // Endgeräte, Server, Internet
  ip?: string;
  mask?: string;
  gateway?: string;
  dns?: string;
  dhcp?: boolean;
  /** Endgeräte: eingerichtete VPN-Einwahl, z. B. { "gateway": "203.0.113.2", "user": "anna", "password": "geheim" } */
  vpnClient?: { gateway: string; user: string; password: string };
  // IPv6 (nur wirksam, wenn das Netz "ipv6": true hat)
  /** Endgeräte: statische IPv6-Adresse, optional mit "/64" – ohne Angabe: SLAAC */
  ip6?: string;
  prefix6?: number;
  ip6Mode?: 'slaac' | 'static';
  gateway6?: string;
  /** Endgeräte/Server: DNS-Server über IPv6 */
  dns6?: string;
  /** Endgeräte: Adresse, die im Browser schon eingetragen ist, z. B. "dateien.schule.lan" */
  browser?: string;
  /** Router: DHCPv6-Server */
  dhcp6Pool?: Dhcp6PoolSpec;
  /**
   * Router: Firewall (IPv4). rules von oben nach unten, erste passende entscheidet; default = wenn keine passt.
   * z. B. { "rules": [{ "action": "allow", "proto": "tcp", "dst": "192.168.1.10", "port": 80 }], "default": "deny" }
   */
  firewall?: {
    rules?: { action: 'allow' | 'deny'; proto?: 'any' | 'icmp' | 'tcp' | 'udp'; src?: string; dst?: string; port?: number | string; iface?: string }[];
    default?: 'allow' | 'deny';
    stateful?: boolean;
  };
  /** Router: statische IPv6-Routen, z. B. [{ "prefix": "2001:db8:2::/64", "nextHop": "2001:db8:ff::2" }] */
  routes6?: { prefix: string; len?: number; nextHop: string }[];
  // Router
  interfaces?: Record<string, InterfaceSpec>;
  defaultRoute?: string;
  routes?: RouteConfig[];
  nat?: boolean;
  /** Router mit NAT: Portweiterleitungen (Destination NAT), z. B. [{ "proto": "tcp", "port": 80, "to": "172.16.0.10:80" }] */
  portForwards?: { proto?: 'tcp' | 'udp'; port: number; to: string }[];
  /** Router: VPN Site-to-Site (IKEv2/IPsec), z. B. { "peer": "203.0.113.3", "local": "192.168.1.0/24", "remote": "192.168.2.0/24", "psk": "geheim" } */
  vpn?: { peer: string; local: string; remote: string; psk?: string };
  /** Router: VPN-Einwahl (End-to-Site), z. B. { "pool": "10.10.10.0/24", "nets": "192.168.1.0/24", "users": [{ "user": "anna", "password": "geheim" }] } */
  remoteAccess?: { pool: string; nets: string; users: { user: string; password: string }[] };
  /** Router: dynamisches Routing mit RIP (meldet alle eigenen Netze an die Nachbarrouter) */
  rip?: boolean;
  /** Router mit RIP: eigene Default-Route per RIP an die anderen Router weitergeben */
  ripDefault?: boolean;
  dhcpPool?: Partial<DhcpPoolConfig>;
  // Server
  services?: {
    /** ein Bereich oder mehrere (z. B. eigenes Netz + Netz hinter einem Relay) */
    dhcp?: Partial<DhcpPoolConfig> | Partial<DhcpPoolConfig>[] | false;
    dns?: DnsRecord[] | false;
    /** DNS iterativ auflösen (über Root, TLD und autoritativen Server) statt weiterleiten */
    dnsMode?: 'forward' | 'iterative';
    /** Iterativ: Adresse des Root-Servers */
    rootHint?: string;
    http?: string | false;
    /** Dateien zum Herunterladen, z. B. [{ "name": "bericht.pdf", "size": 5000 }] → http://server/bericht.pdf */
    files?: HttpFile[];
    /** DHCPv6-Server (bei IPv6) */
    dhcp6?: Dhcp6PoolSpec | false;
  };
  // Internet
  records?: DnsRecord[];
  // WLAN: Access Point = eigenes Funknetz; PC/Notebook/Handy = per WLAN statt Kabel verbinden
  /** z. B. { "ssid": "Schule", "key": "geheim123" } – key leer/fehlend = offenes Netz */
  wlan?: { ssid: string; key?: string };
  // Switch
  stp?: boolean;
  stpPriority?: number;
  /**
   * Switch-Ports: {"Fa0/1": {"vlan": 10}, "Fa0/8": {"mode": "trunk", "allowed": "10,20", "native": 1}}.
   * Layer-3-Switch zusätzlich {"mode": "routed"} (geroutete Schnittstelle; IP dann unter "interfaces")
   */
  ports?: Record<string, { mode?: 'access' | 'trunk' | 'routed'; vlan?: number; allowed?: string; native?: number }>;
}

/** DNS-Eintrag: {"name","ip"} (A/AAAA), {"name","cname"} (Alias) oder {"name","ns"} (Delegation der Zone) */
function recordFromSpec(r: DnsRecord): DnsRecord {
  if (r.ns) return { name: r.name, ip: '', ns: r.ns };
  return r.cname ? { name: r.name, ip: '', cname: r.cname } : { name: r.name, ip: r.ip ?? '' };
}

/** Verbindung: ["PC1", "Switch1"] oder ["PC1:Fa0", "Router1:Gi0/1"] */
export type LinkSpec = [string, string] | { a: string; b: string };

export interface NetworkSpec {
  /** IPv6 im Netz einschalten (Standard: aus) */
  ipv6?: boolean;
  devices: DeviceSpec[];
  links?: LinkSpec[];
}

export interface BuildResult {
  topo: Topology;
  warnings: string[];
}

const LAYER_Y: Record<DeviceType, number> = { internet: 80, router: 230, l3switch: 300, switch: 380, hub: 380, ap: 460, pc: 540, laptop: 540, phone: 540, server: 540 };

function findPort(d: DeviceConfig, name: string): number {
  const n = name.trim().toLowerCase().replace(/\s+/g, '');
  const alias = (p: string) => p.toLowerCase().replace(/^gigabitethernet/, 'gi').replace(/^fastethernet/, 'fa').replace(/^ethernet/, 'eth');
  let i = d.ports.findIndex((p) => p.name.toLowerCase() === n || alias(p.name) === alias(n));
  if (i < 0 && /^\d+$/.test(n)) i = Number(n) < d.ports.length ? Number(n) : -1;
  if (i < 0 && /^g(i)?\d\/\d$/.test(n)) i = d.ports.findIndex((p) => p.name.toLowerCase() === n.replace(/^g(i)?/, 'gi'));
  return i;
}

/** Baut eine Topologie aus der vereinfachten Beschreibung. Wirft bei groben Fehlern, sammelt sonst Warnungen. */
export function specToTopology(spec: NetworkSpec): BuildResult {
  if (!spec || !Array.isArray(spec.devices)) throw new Error('"devices" fehlt oder ist keine Liste.');
  const usesV6 = spec.devices.some((d) => d.ip6 || d.routes6 || Object.values(d.interfaces ?? {}).some((i) => i.ip6 || i.ra));
  const topo: Topology = { devices: [], links: [], ...(spec.ipv6 ? { ipv6: true } : {}) };
  const warnings: string[] = [];
  const byName = new Map<string, DeviceConfig>();
  const ipCheck = (what: string, v: string | undefined) => {
    if (v && !isValidIp(v)) warnings.push(`${what}: „${v}“ ist keine gültige IPv4-Adresse.`);
  };
  const maskCheck = (what: string, v: string | undefined) => {
    if (v && !isValidMask(v)) warnings.push(`${what}: „${v}“ ist keine gültige Subnetzmaske.`);
  };

  // Automatische Positionen: pro Ebene gleichmäßig verteilt
  const perLayer = new Map<number, DeviceSpec[]>();
  for (const s of spec.devices) {
    if (!DEVICE_TYPES.includes(s.type)) throw new Error(`Unbekannter Gerätetyp „${s.type}“ bei „${s.name}“. Erlaubt: ${DEVICE_TYPES.join(', ')}.`);
    const y = LAYER_Y[s.type];
    if (s.x === undefined || s.y === undefined) perLayer.set(y, [...(perLayer.get(y) ?? []), s]);
  }
  const autoPos = new Map<DeviceSpec, { x: number; y: number }>();
  for (const [y, list] of perLayer) {
    const spacing = Math.max(150, Math.min(220, 1000 / list.length));
    const width = spacing * (list.length - 1);
    list.forEach((s, i) => autoPos.set(s, { x: Math.round(560 - width / 2 + i * spacing), y }));
  }

  for (const s of spec.devices) {
    if (!s.name || typeof s.name !== 'string') throw new Error('Jedes Gerät braucht einen Namen ("name").');
    if (byName.has(s.name.toLowerCase())) throw new Error(`Gerätename „${s.name}“ ist doppelt.`);
    const pos = autoPos.get(s) ?? { x: s.x ?? 100, y: s.y ?? 100 };
    const d = createDevice(s.type, s.x ?? pos.x, s.y ?? pos.y, topo);
    d.name = s.name;
    const w = (msg: string) => warnings.push(`${s.name}: ${msg}`);

    if (isEndDevice(s.type) || s.type === 'internet') {
      if (s.dhcp !== undefined) d.dhcpClient = !!s.dhcp && s.type !== 'internet';
      if (s.ip !== undefined) d.ports[0].ip = s.ip;
      if (s.mask !== undefined) d.ports[0].mask = s.mask;
      if (s.gateway !== undefined) d.gateway = s.gateway;
      if (s.dns !== undefined) d.dns = s.dns;
      if (s.browser && s.type !== 'internet') d.browserUrl = String(s.browser);
      if (s.vpnClient && s.type !== 'internet') {
        ipCheck(`${s.name} vpnClient.gateway`, s.vpnClient.gateway);
        d.vpnProfile = { gateway: s.vpnClient.gateway, user: String(s.vpnClient.user ?? ''), password: String(s.vpnClient.password ?? '') };
      }
      ipCheck(`${s.name} IP`, s.ip);
      maskCheck(`${s.name} Maske`, s.mask);
      ipCheck(`${s.name} Gateway`, s.gateway);
      ipCheck(`${s.name} DNS`, s.dns);
      if (d.dhcpClient && s.ip) w('steht auf DHCP – die angegebene IP wird beim Start durch DHCP ersetzt.');
      if (s.ip6) {
        const { ip, len } = splitPrefix6(s.ip6, s.prefix6);
        if (!isValidIp6(ip)) w(`„${s.ip6}“ ist keine gültige IPv6-Adresse.`);
        d.ports[0].ip6 = ip;
        d.ports[0].prefix6 = len;
        d.ip6Mode = 'static';
      }
      if (s.ip6Mode) d.ip6Mode = s.ip6Mode;
      if (s.gateway6) d.gateway6 = s.gateway6;
      if (s.dns6) {
        if (!isValidIp6(s.dns6)) w(`DNS (IPv6): „${s.dns6}“ ist keine gültige IPv6-Adresse.`);
        d.dns6 = s.dns6;
      }
    }
    if (s.type === 'l3switch' && (s.nat || s.vpn || s.remoteAccess || s.portForwards || s.firewall)) {
      w('NAT, VPN, Portweiterleitung und Firewall gibt es nur am Router – beim Layer-3-Switch ignoriert.');
    }
    if (s.type === 'router' || s.type === 'l3switch') {
      for (const [portName, cfg] of Object.entries(s.interfaces ?? {})) {
        // Layer-3-Switch: VLAN-Schnittstelle (SVI), z. B. "Vlan10" = Gateway für VLAN 10
        const svi = /^vlan\s*(\d+)$/i.exec(portName.trim());
        if (svi && s.type === 'l3switch') {
          const vlan = Number(svi[1]);
          if (!isValidVlan(vlan)) {
            w(`${portName}: VLAN ${vlan} ist ungültig (1–4094).`);
            continue;
          }
          const v6 = cfg.ip6 ? splitPrefix6(cfg.ip6, cfg.prefix6) : null;
          d.ports.push({
            name: sviName(vlan),
            mac: randomMac(),
            ip: cfg.ip ?? '',
            mask: cfg.mask ?? '255.255.255.0',
            svi: true,
            vlan,
            ...(cfg.relay ? { relay: true, helper: cfg.relay } : {}),
            ...(v6 ? { ip6: v6.ip, prefix6: v6.len } : {}),
            ...(cfg.ra ? raFromSpec(cfg.ra) : {}),
          });
          ipCheck(`${s.name} ${portName}`, cfg.ip);
          maskCheck(`${s.name} ${portName} Maske`, cfg.mask);
          continue;
        }
        // Subinterface (Router-on-a-Stick), z. B. "Gi0/0.10" → VLAN 10 auf Gi0/0
        const sub = /^(.+)\.(\d+)$/.exec(portName.trim());
        if (sub) {
          const parent = findPort(d, sub[1]);
          const vlan = Number((cfg as { vlan?: number }).vlan ?? sub[2]);
          if (parent < 0 || d.ports[parent].parent !== undefined) {
            w(`Subinterface „${portName}“: physischer Port „${sub[1]}“ gibt es nicht.`);
            continue;
          }
          const v6 = cfg.ip6 ? splitPrefix6(cfg.ip6, cfg.prefix6) : null;
          d.ports.push({
            name: `${d.ports[parent].name}.${sub[2]}`,
            mac: d.ports[parent].mac,
            ip: cfg.ip ?? '',
            mask: cfg.mask ?? '255.255.255.0',
            parent,
            vlan,
            ...(cfg.relay ? { relay: true, helper: cfg.relay } : {}),
            ...(v6 ? { ip6: v6.ip, prefix6: v6.len } : {}),
            ...(cfg.ra ? raFromSpec(cfg.ra) : {}),
          });
          ipCheck(`${s.name} ${portName}`, cfg.ip);
          continue;
        }
        const i = findPort(d, portName);
        if (i < 0) {
          w(`Schnittstelle „${portName}“ gibt es nicht (vorhanden: ${d.ports.map((p) => p.name).join(', ')}).`);
          continue;
        }
        const p = d.ports[i];
        if (s.type === 'l3switch') {
          // Physischer Port mit IP am Layer-3-Switch = geroutete Schnittstelle (no switchport)
          p.mode = 'routed';
          if (!p.mask) p.mask = '255.255.255.0';
        }
        if (cfg.ip !== undefined) p.ip = cfg.ip;
        if (cfg.mask !== undefined) p.mask = cfg.mask;
        if (cfg.relay) {
          p.relay = true;
          p.helper = cfg.relay;
        }
        if (cfg.ip6) {
          const { ip, len } = splitPrefix6(cfg.ip6, cfg.prefix6);
          if (!isValidIp6(ip)) w(`${p.name}: „${cfg.ip6}“ ist keine gültige IPv6-Adresse.`);
          p.ip6 = ip;
          p.prefix6 = len;
        }
        if (cfg.ra !== undefined) {
          const r = raFromSpec(cfg.ra);
          p.ra = r.ra;
          if (r.raMode) p.raMode = r.raMode;
          else delete p.raMode;
        }
        ipCheck(`${s.name} ${p.name}`, cfg.ip);
        maskCheck(`${s.name} ${p.name} Maske`, cfg.mask);
      }
      if (s.routes6) {
        d.routes6 = s.routes6.map((r) => {
          const { ip, len } = splitPrefix6(r.prefix, r.len);
          return { prefix: ip, len, nextHop: r.nextHop };
        });
      }
      if (s.routes) d.routes = s.routes.map((r) => ({ network: r.network, mask: r.mask, nextHop: r.nextHop }));
      // Kurzform im vereinfachten Format: "defaultRoute" = statische Route 0.0.0.0 0.0.0.0 <Next Hop>
      if (s.defaultRoute !== undefined) setDefaultRoute(d, s.defaultRoute);
      if (s.nat !== undefined) d.nat = !!s.nat;
      if (s.remoteAccess) {
        d.remoteAccess = {
          enabled: true,
          pool: s.remoteAccess.pool,
          nets: s.remoteAccess.nets,
          users: (s.remoteAccess.users ?? []).map((u) => ({ user: String(u.user ?? ''), password: String(u.password ?? '') })),
        };
      }
      if (s.vpn) {
        ipCheck(`${s.name} vpn.peer`, s.vpn.peer);
        d.vpn = { enabled: true, peer: s.vpn.peer, localNet: s.vpn.local, remoteNet: s.vpn.remote, psk: s.vpn.psk ?? '' };
      }
      if (s.portForwards) {
        d.portForwards = s.portForwards.map((f) => {
          const [ip, p] = String(f.to).split(':');
          ipCheck(`${s.name} portForwards`, ip);
          return { proto: f.proto === 'udp' ? 'udp' : 'tcp', port: Number(f.port), insideIp: ip, insidePort: p ? Number(p) : Number(f.port) };
        });
      }
      if (s.rip !== undefined || s.ripDefault !== undefined) d.rip = { enabled: !!s.rip, ...(s.ripDefault ? { defaultOriginate: true } : {}) };
      if (s.dhcpPool) d.dhcpPool = { ...defaultPool(), enabled: true, ...s.dhcpPool };
      if (s.dhcp6Pool) d.dhcp6Pool = pool6FromSpec(s.dhcp6Pool);
      if (s.firewall) {
        const fw = s.firewall;
        d.firewall = {
          ...defaultFirewall(),
          enabled: true,
          defaultAction: fw.default ?? 'allow',
          stateful: fw.stateful ?? true,
          rules: (fw.rules ?? []).map((r) => ({
            action: r.action === 'allow' ? 'allow' : 'deny',
            proto: r.proto ?? 'any',
            src: r.src ?? 'any',
            dst: r.dst ?? 'any',
            port: r.port !== undefined ? String(r.port) : '',
            iface: r.iface ?? 'any',
          })),
        };
        for (const r of d.firewall.rules) {
          if (r.iface !== 'any' && findPort(d, r.iface) < 0) w(`Firewall: Schnittstelle „${r.iface}“ gibt es nicht.`);
          else if (r.iface !== 'any') r.iface = d.ports[findPort(d, r.iface)].name;
        }
      }
    }
    if (s.type === 'server' && s.services && d.services) {
      const sv = s.services;
      if (sv.dhcp === false) d.services.dhcp.enabled = false;
      else if (Array.isArray(sv.dhcp)) {
        const pools = sv.dhcp.map((p) => ({ ...defaultPool(), enabled: true, ...p }));
        if (pools[0]) d.services.dhcp = pools[0];
        d.services.dhcpExtra = pools.slice(1);
      } else if (sv.dhcp) d.services.dhcp = { ...defaultPool(), enabled: true, ...sv.dhcp };
      if (sv.dns === false) d.services.dns.enabled = false;
      else if (sv.dns) d.services.dns = { enabled: true, records: sv.dns.map(recordFromSpec) };
      if (sv.dnsMode === 'iterative') d.services.dns.mode = 'iterative';
      if (sv.rootHint) d.services.dns.rootHint = sv.rootHint;
      if (sv.http === false) d.services.http.enabled = false;
      else if (typeof sv.http === 'string') d.services.http = { ...d.services.http, enabled: true, page: sv.http };
      if (sv.files?.length) d.services.http.files = parseFiles(sv.files.map(fileLine).join('\n'));
      if (sv.dhcp6) d.services.dhcp6 = pool6FromSpec(sv.dhcp6);
    }
    if (s.type === 'internet' && s.records && d.services) {
      d.services.dns.records = s.records.map(recordFromSpec);
    }
    if (s.wlan) {
      const wl = { ssid: String(s.wlan.ssid ?? ''), key: String(s.wlan.key ?? '') };
      if (s.type === 'ap') d.wlan = wl;
      else if (canUseWlan(s.type)) {
        setWlanMode(topo, d, true);
        d.wlan = wl;
      } else w('"wlan" gibt es nur bei ap, pc, laptop und phone.');
    }
    if (s.type === 'switch' || s.type === 'l3switch') {
      for (const [portName, pc] of Object.entries(s.ports ?? {})) {
        const i = findPort(d, portName);
        if (i < 0) {
          w(`Port „${portName}“ gibt es nicht (vorhanden: ${d.ports.map((p) => p.name).join(', ')}).`);
          continue;
        }
        const p = d.ports[i];
        if (pc.mode === 'routed' && s.type !== 'l3switch') w(`${p.name}: "routed" gibt es nur am Layer-3-Switch.`);
        else if (pc.mode) p.mode = pc.mode;
        if (p.mode === 'routed' && !p.mask) p.mask = '255.255.255.0';
        if (pc.vlan !== undefined) p.vlan = Number(pc.vlan);
        if (pc.allowed !== undefined) p.allowed = String(pc.allowed);
        if (pc.native !== undefined) p.native = Number(pc.native);
        if (pc.vlan !== undefined && !isValidVlan(Number(pc.vlan))) w(`${p.name}: VLAN ${pc.vlan} ist ungültig (1–4094).`);
      }

      if (s.stp !== undefined) d.stp = !!s.stp;
      if (s.stpPriority !== undefined) {
        const p = Math.round(Number(s.stpPriority) / 4096) * 4096;
        if (p !== Number(s.stpPriority)) w(`STP-Priorität muss ein Vielfaches von 4096 sein – auf ${p} gerundet.`);
        d.stpPriority = Math.max(0, Math.min(61440, p));
      }
    }
    topo.devices.push(d);
    byName.set(s.name.toLowerCase(), d);
  }

  const endpoint = (raw: string, other: string): { device: DeviceConfig; port: number | null } => {
    const [devName, portName] = raw.includes(':') ? [raw.slice(0, raw.indexOf(':')), raw.slice(raw.indexOf(':') + 1)] : [raw, ''];
    const device = byName.get(devName.trim().toLowerCase());
    if (!device) throw new Error(`Verbindung „${raw}“: Gerät „${devName}“ gibt es nicht.`);
    if (!portName) return { device, port: null };
    const port = findPort(device, portName);
    if (port < 0) throw new Error(`Verbindung „${raw}“ – „${other}“: Port „${portName}“ gibt es bei ${device.name} nicht (vorhanden: ${device.ports.map((p) => p.name).join(', ')}).`);
    return { device, port };
  };
  const isFree = (d: DeviceConfig, i: number) =>
    !topo.links.some((l) => (l.a.device === d.id && l.a.port === i) || (l.b.device === d.id && l.b.port === i));
  const autoPort = (d: DeviceConfig, other: DeviceConfig): number => {
    let order = d.ports.map((_, i) => i);
    if (d.type === 'router') order = other.type === 'internet' ? [2, 0, 1] : [0, 1, 2];
    const free = order.find((i) => isFree(d, i));
    if (free === undefined) throw new Error(`${d.name} hat keinen freien Port mehr.`);
    return free;
  };

  for (const l of spec.links ?? []) {
    const [ra, rb] = Array.isArray(l) ? l : [l.a, l.b];
    const a = endpoint(ra, rb);
    const b = endpoint(rb, ra);
    const pa = a.port ?? autoPort(a.device, b.device);
    const pb = b.port ?? autoPort(b.device, a.device);
    const err = connect(topo, { device: a.device.id, port: pa }, { device: b.device.id, port: pb });
    if (err) throw new Error(`Verbindung ${ra} – ${rb}: ${err}`);
    if (a.device.type === 'router' && pa === 2 && b.device.type !== 'internet' && b.device.type !== 'router') {
      warnings.push(`${a.device.name}: Der WAN-Port ist mit ${b.device.name} verbunden – gewollt?`);
    }
  }
  const wlan = computeWlan(topo);
  for (const d of topo.devices) {
    const st = wlan.stations.get(d.id);
    if (d.wlan && d.type !== 'ap') {
      if (!st?.ap) warnings.push(`${d.name}: WLAN nicht verbunden (${{ noSsid: 'keine SSID', notFound: 'kein Access Point mit dieser SSID', range: `außer Reichweite, max. ${WLAN_RANGE} Punkte Abstand`, key: 'falsches Passwort' }[st?.problem ?? 'noSsid']}).`);
      continue;
    }
    if (!topo.links.some((l) => l.a.device === d.id || l.b.device === d.id)) warnings.push(`${d.name} ist mit nichts verbunden.`);
  }
  if (usesV6 && !spec.ipv6) warnings.push('IPv6-Adressen angegeben, aber "ipv6": true fehlt – IPv6 ist im Netz ausgeschaltet.');
  return { topo, warnings };
}

/** Umgekehrte Richtung: Topologie → vereinfachte Beschreibung (z. B. um ein Netz mit KI weiterzubearbeiten). */
export function topologyToSpec(topo: Topology): NetworkSpec {
  const name = (id: string) => topo.devices.find((d) => d.id === id)?.name ?? id;
  const devices: DeviceSpec[] = topo.devices.map((d) => {
    const s: DeviceSpec = { name: d.name, type: d.type, x: d.x, y: d.y };
    if (isEndDevice(d.type)) {
      if (d.dhcpClient) s.dhcp = true;
      else {
        s.ip = d.ports[0].ip;
        s.mask = d.ports[0].mask;
        if (d.gateway) s.gateway = d.gateway;
        if (d.dns) s.dns = d.dns;
      }
      if (d.vpnProfile?.gateway) s.vpnClient = { ...d.vpnProfile };
      if (d.browserUrl) s.browser = d.browserUrl;
      if (topo.ipv6 && d.ip6Mode === 'static' && d.ports[0].ip6) {
        s.ip6 = `${d.ports[0].ip6}/${d.ports[0].prefix6 ?? 64}`;
        if (d.gateway6) s.gateway6 = d.gateway6;
        if (d.dns6) s.dns6 = d.dns6;
      }
    }
    if (d.wlan) s.wlan = { ssid: d.wlan.ssid, ...(d.wlan.key ? { key: d.wlan.key } : {}) };
    if (d.type === 'internet') {
      s.ip = d.ports[0].ip;
      s.mask = d.ports[0].mask;
      s.records = d.services?.dns.records ?? [];
    }
    if (d.type === 'router' || d.type === 'l3switch') {
      s.interfaces = {};
      for (const p of d.ports) {
        if (d.type === 'l3switch' && !p.svi && p.mode !== 'routed') continue;
        if (!p.ip && !p.relay && !p.ip6 && p.parent === undefined && !p.svi) continue;
        s.interfaces[p.name] = {
          ...(p.ip ? { ip: p.ip, mask: p.mask } : {}),
          ...(p.relay && p.helper ? { relay: p.helper } : {}),
          ...(p.ip6 ? { ip6: `${p.ip6}/${p.prefix6 ?? 64}` } : {}),
          ...(p.ra ? { ra: p.raMode ?? true } : {}),
        };
      }
      if (d.routes6?.length) s.routes6 = d.routes6.map((r) => ({ prefix: `${r.prefix}/${r.len}`, nextHop: r.nextHop }));
      const def = defaultRouteOf(d) || d.gateway;
      if (def) s.defaultRoute = def;
      const routes = (d.routes ?? []).filter((r) => !(r.network === '0.0.0.0' && r.mask === '0.0.0.0'));
      if (routes.length) s.routes = routes;
      if (d.nat) s.nat = true;
      if (d.remoteAccess?.enabled) s.remoteAccess = { pool: d.remoteAccess.pool, nets: d.remoteAccess.nets, users: d.remoteAccess.users.map((u) => ({ ...u })) };
      if (d.vpn?.enabled) s.vpn = { peer: d.vpn.peer, local: d.vpn.localNet, remote: d.vpn.remoteNet, psk: d.vpn.psk };
      if (d.portForwards?.length) s.portForwards = d.portForwards.map((f) => ({ proto: f.proto, port: f.port, to: `${f.insideIp}:${f.insidePort}` }));
      if (d.rip?.enabled) s.rip = true;
      if (d.rip?.enabled && d.rip.defaultOriginate) s.ripDefault = true;
      if (d.dhcpPool?.enabled) s.dhcpPool = d.dhcpPool;
      if (topo.ipv6 && d.dhcp6Pool?.enabled) s.dhcp6Pool = pool6ToSpec(d.dhcp6Pool);
      if (d.firewall?.enabled) {
        s.firewall = {
          rules: d.firewall.rules.map((r) => ({
            action: r.action,
            ...(r.proto !== 'any' ? { proto: r.proto } : {}),
            ...(r.src && r.src !== 'any' ? { src: r.src } : {}),
            ...(r.dst && r.dst !== 'any' ? { dst: r.dst } : {}),
            ...(r.port ? { port: Number(r.port) } : {}),
            ...(r.iface && r.iface !== 'any' ? { iface: r.iface } : {}),
          })),
          default: d.firewall.defaultAction,
          ...(d.firewall.stateful ? {} : { stateful: false }),
        };
      }
    }
    if (d.type === 'switch' || d.type === 'l3switch') {
      const ports: NonNullable<DeviceSpec['ports']> = {};
      for (const p of d.ports) {
        if (p.svi) continue;
        if (p.mode === 'routed') ports[p.name] = { mode: 'routed' };
        else if (p.mode === 'trunk') ports[p.name] = { mode: 'trunk', ...(p.allowed ? { allowed: p.allowed } : {}), ...(p.native && p.native !== 1 ? { native: p.native } : {}) };
        else if (p.vlan && p.vlan !== 1) ports[p.name] = { vlan: p.vlan };
      }
      if (Object.keys(ports).length) s.ports = ports;

      if (d.stp === false) s.stp = false;
      if (d.stpPriority !== undefined && d.stpPriority !== 32768) s.stpPriority = d.stpPriority;
    }
    if (d.type === 'server' && d.services) {
      const pools = serverPools(d.services).filter((p) => p.enabled);
      s.services = {
        dhcp: pools.length > 1 ? pools : pools.length === 1 ? pools[0] : false,
        dns: d.services.dns.enabled ? d.services.dns.records : false,
        ...(d.services.dns.enabled && d.services.dns.mode === 'iterative' ? { dnsMode: 'iterative' as const } : {}),
        ...(d.services.dns.enabled && d.services.dns.rootHint ? { rootHint: d.services.dns.rootHint } : {}),
        http: d.services.http.enabled ? d.services.http.page : false,
        ...(d.services.http.files?.length ? { files: d.services.http.files } : {}),
        ...(topo.ipv6 && d.services.dhcp6?.enabled ? { dhcp6: pool6ToSpec(d.services.dhcp6) } : {}),
      };
    }
    return s;
  });
  const portName = (id: string, i: number) => topo.devices.find((d) => d.id === id)?.ports[i]?.name ?? String(i);
  const links: LinkSpec[] = topo.links.map((l) => [`${name(l.a.device)}:${portName(l.a.device, l.a.port)}`, `${name(l.b.device)}:${portName(l.b.device, l.b.port)}`]);
  return { ...(topo.ipv6 ? { ipv6: true } : {}), devices, links };
}

/** Kurzbeschreibung für Ausgaben (Geräte mit Adressen, Kabel). */
export function describeTopology(topo: Topology): string {
  const name = (id: string) => topo.devices.find((d) => d.id === id)?.name ?? '?';
  const lines = topo.devices.map((d) => {
    const ips = d.ports
      .filter((p) => p.ip)
      .map((p) => `${p.name} ${p.ip}/${p.mask}`)
      .join(', ');
    const extra = [
      d.dhcpClient ? 'DHCP-Client' : '',
      d.type === 'router' ? (defaultRouteOf(d) ? `Default-Route ${defaultRouteOf(d)}` : '') : d.gateway ? `GW ${d.gateway}` : '',
      d.dns ? `DNS ${d.dns}` : '',
      d.nat ? 'NAT' : '',
      d.vpn?.enabled ? `VPN → ${d.vpn.peer} (${d.vpn.localNet} ↔ ${d.vpn.remoteNet})` : '',
      d.remoteAccess?.enabled ? `VPN-Einwahl (Pool ${d.remoteAccess.pool}, Netz ${d.remoteAccess.nets}, ${d.remoteAccess.users.length} Benutzer)` : '',
      d.portForwards?.length ? `Portweiterleitung ${d.portForwards.map((f) => `${f.proto} ${f.port}→${f.insideIp}:${f.insidePort}`).join(', ')}` : '',
      d.dhcpPool?.enabled ? `DHCP-Pool ab ${d.dhcpPool.start}` : '',
      d.type === 'server' && serverPools(d.services).some((p) => p.enabled)
        ? `DHCP-Server: ${serverPools(d.services).filter((p) => p.enabled).map((p) => `${p.name ? p.name + ' ' : ''}ab ${p.start}`).join(', ')}`
        : '',
      d.type === 'server' && d.services?.dns.enabled ? `DNS-Server (${d.services.dns.records.length} Einträge)` : '',
      d.ports.some((p) => p.relay) ? `Relay → ${d.ports.filter((p) => p.relay).map((p) => `${p.name}→${p.helper}`).join(', ')}` : '',
    ].filter(Boolean);
    return `- ${d.name} (${d.type})${ips ? `: ${ips}` : ''}${extra.length ? ` · ${extra.join(' · ')}` : ''}`;
  });
  const links = topo.links.map((l) => {
    const pa = topo.devices.find((d) => d.id === l.a.device)?.ports[l.a.port]?.name;
    const pb = topo.devices.find((d) => d.id === l.b.device)?.ports[l.b.port]?.name;
    return `- ${name(l.a.device)}:${pa} ↔ ${name(l.b.device)}:${pb}`;
  });
  return `Geräte:\n${lines.join('\n')}\nKabel:\n${links.join('\n') || '(keine)'}`;
}
