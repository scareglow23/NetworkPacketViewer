// Schnell ein Netz aufbauen: Geräten eine freie statische Adresse aus 192.168.1.0/24 geben (Kontextmenü).
// Reine Logik (ohne DOM) – testbar.
import { isValidIp, parseIp, sameSubnet } from '../net/addr';
import { serverPools, type DeviceConfig, type Topology } from './topology';

export const QUICK_NET = '192.168.1.0';
export const QUICK_MASK = '255.255.255.0';
export const QUICK_PREFIX = '192.168.1.0/24';
/** Router bekommen Adressen ab .1, Endgeräte ab .10 (.1–.9 bleiben für Router/Infrastruktur) */
const ROUTER_FROM = 1;
const HOST_FROM = 10;
const WAN = 2;

const HOST_TYPES = new Set(['pc', 'laptop', 'phone', 'server']);

const inNet = (ip: string) => isValidIp(ip) && sameSubnet(ip, QUICK_NET, QUICK_MASK);

/** Kann das Gerät eine Adresse per Kontextmenü bekommen? */
export function canQuickIp(d: DeviceConfig): boolean {
  return HOST_TYPES.has(d.type) || d.type === 'router';
}

/**
 * Statisch eingestelltes Endgerät ohne IPv4-Adresse? Geräte mit DHCP zählen nicht (die holen ihre Adresse selbst),
 * Router, Switches usw. ebenfalls nicht.
 */
export function hasNoIp(d: DeviceConfig): boolean {
  if (!HOST_TYPES.has(d.type) || d.dhcpClient) return false;
  return !isValidIp(d.ports[0]?.ip ?? '');
}

/** Belegte Adressen im Netz: alle Schnittstellen und die Bereiche aktiver DHCP-Server */
function usedAddresses(topo: Topology): Set<number> {
  const used = new Set<number>();
  const add = (ip: string) => {
    if (inNet(ip)) used.add(parseIp(ip)! & 0xff);
  };
  for (const d of topo.devices) {
    for (const p of d.ports) add(p.ip);
    const pools = [...(d.dhcpPool ? [d.dhcpPool] : []), ...(d.type === 'server' ? serverPools(d.services) : [])];
    for (const pool of pools) {
      if (!pool.enabled || !inNet(pool.start)) continue;
      const first = parseIp(pool.start)! & 0xff;
      for (let i = 0; i < pool.count; i++) used.add(first + i);
    }
  }
  return used;
}

/** Router-Schnittstelle im Netz (als Gateway für Endgeräte) */
function routerInNet(topo: Topology): string {
  for (const d of topo.devices) {
    if (d.type !== 'router') continue;
    const p = d.ports.find((x) => inNet(x.ip));
    if (p) return p.ip;
  }
  return '';
}

export interface QuickIpResult {
  id: string;
  name: string;
  /** vergebene Adresse; leer = Gerät war schon im Netz bzw. nichts frei */
  ip: string;
  /** Hinweis, warum nichts vergeben wurde */
  skipped?: 'already' | 'full' | 'noPort';
}

/**
 * Vergibt freie Adressen an die Geräte (Router zuerst, damit Endgeräte sie gleich als Gateway bekommen).
 * Ändert die Topologie direkt.
 */
export function assignQuickIps(topo: Topology, devices: DeviceConfig[]): QuickIpResult[] {
  const used = usedAddresses(topo);
  const take = (from: number): string => {
    for (let n = from; n <= 254; n++) {
      if (!used.has(n)) {
        used.add(n);
        return `192.168.1.${n}`;
      }
    }
    return '';
  };
  const order = [...devices.filter((d) => d.type === 'router'), ...devices.filter((d) => d.type !== 'router')];
  const out: QuickIpResult[] = [];
  for (const d of order) {
    if (!canQuickIp(d)) continue;
    if (d.type === 'router') {
      if (d.ports.some((p) => inNet(p.ip))) {
        out.push({ id: d.id, name: d.name, ip: '', skipped: 'already' });
        continue;
      }
      const port = d.ports.find((p, i) => i !== WAN && p.parent === undefined && !p.ip);
      if (!port) {
        out.push({ id: d.id, name: d.name, ip: '', skipped: 'noPort' });
        continue;
      }
      const ip = take(ROUTER_FROM);
      if (!ip) {
        out.push({ id: d.id, name: d.name, ip: '', skipped: 'full' });
        continue;
      }
      port.ip = ip;
      port.mask = QUICK_MASK;
      out.push({ id: d.id, name: d.name, ip: `${port.name} ${ip}` });
      continue;
    }
    const port = d.ports[0];
    if (!d.dhcpClient && inNet(port.ip)) {
      out.push({ id: d.id, name: d.name, ip: '', skipped: 'already' });
      continue;
    }
    // Neue Adresse auch dann, wenn das Gerät bisher per DHCP eine aus dem Netz hatte (die liegt im DHCP-Bereich)
    const ip = take(HOST_FROM);
    if (!ip) {
      out.push({ id: d.id, name: d.name, ip: '', skipped: 'full' });
      continue;
    }
    port.ip = ip;
    port.mask = QUICK_MASK;
    d.dhcpClient = false;
    const gw = routerInNet(topo);
    if (gw && !inNet(d.gateway)) d.gateway = gw;
    out.push({ id: d.id, name: d.name, ip });
  }
  return out;
}
