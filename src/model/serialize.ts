// Speichern/Laden der Topologie als JSON.
import { DEVICE_TYPES, INTERNET_IP6, type DeviceConfig, type LinkConfig, type Topology } from './topology';

export const FILE_FORMAT = 'packetviewer';
export const FILE_VERSION = 1;

export function toJson(topo: Topology): string {
  return JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, ...(topo.ipv6 ? { ipv6: true } : {}), ...(topo.stp === false ? { stp: false } : {}), devices: topo.devices, links: topo.links }, null, 2);
}

export function fromJson(text: string): Topology {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Die Datei ist kein gültiges JSON.');
  }
  const obj = data as { devices?: unknown; links?: unknown; ipv6?: unknown; stp?: unknown };
  if (!obj || !Array.isArray(obj.devices) || !Array.isArray(obj.links)) {
    throw new Error('Keine gültige PacketViewer-Datei.');
  }
  const devices = obj.devices as DeviceConfig[];
  const ids = new Set<string>();
  for (const d of devices) {
    if (!d || typeof d.id !== 'string' || !DEVICE_TYPES.includes(d.type) || !Array.isArray(d.ports)) {
      throw new Error('Die Datei enthält ein ungültiges Gerät.');
    }
    ids.add(d.id);
    d.name = typeof d.name === 'string' ? d.name : d.type;
    d.x = Number(d.x) || 100;
    d.y = Number(d.y) || 100;
    d.gateway ??= '';
    d.dns ??= '';
    d.dhcpClient ??= false;
    for (const p of d.ports) {
      p.ip ??= '';
      p.mask ??= '';
    }
    // ältere Dateien: Internet-Wolke ohne IPv6-Adresse
    if (d.type === 'internet' && d.ports[0] && !d.ports[0].ip6) {
      d.ports[0].ip6 = INTERNET_IP6;
      d.ports[0].prefix6 = 64;
    }
  }
  const links = (obj.links as LinkConfig[]).filter(
    (l) => l && l.a && l.b && ids.has(l.a.device) && ids.has(l.b.device) && typeof l.id === 'string',
  );
  // STP gilt fürs ganze Netz; ältere Dateien hatten es pro Switch → ein ausgeschalteter Switch schaltet es aus
  const stpOff = obj.stp === false || devices.some((d) => d.type === 'switch' && d.stp === false);
  for (const d of devices) delete d.stp;
  return { devices, links, ...(obj.ipv6 === true ? { ipv6: true } : {}), ...(stpOff ? { stp: false } : {}) };
}
