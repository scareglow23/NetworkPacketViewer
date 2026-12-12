// Speichern/Laden der Topologie als JSON.
import { AREA_MIN, DEVICE_TYPES, INTERNET_IP6, NOTE_COLORS, isWirelessPort, type DeviceConfig, type LinkConfig, type NoteConfig, type Topology, migrateRouterGateway } from './topology';
import { t } from '../i18n';

export const FILE_FORMAT = 'packetviewer';
export const FILE_VERSION = 1;

export function toJson(topo: Topology): string {
  return JSON.stringify(
    { format: FILE_FORMAT, version: FILE_VERSION, ...(topo.ipv6 ? { ipv6: true } : {}), devices: topo.devices, links: topo.links, ...(topo.notes?.length ? { notes: topo.notes } : {}) },
    null,
    2,
  );
}

/** Notizen und Bereiche aus einer Datei prüfen; Unbrauchbares wird weggelassen */
export function parseNotes(raw: unknown): NoteConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteConfig[] = [];
  for (const n of raw as Partial<NoteConfig>[]) {
    if (!n || typeof n.id !== 'string' || (n.kind !== 'note' && n.kind !== 'area')) continue;
    const note: NoteConfig = { id: n.id, kind: n.kind, x: Number(n.x) || 0, y: Number(n.y) || 0, text: typeof n.text === 'string' ? n.text : '' };
    if (n.color && (NOTE_COLORS as readonly string[]).includes(n.color)) note.color = n.color;
    if (n.kind === 'area') {
      note.w = Math.max(AREA_MIN.w, Number(n.w) || 0);
      note.h = Math.max(AREA_MIN.h, Number(n.h) || 0);
    }
    out.push(note);
  }
  return out;
}

export function fromJson(text: string): Topology {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(t('file.invalidJson'));
  }
  const obj = data as { devices?: unknown; links?: unknown; ipv6?: unknown; stp?: unknown; notes?: unknown };
  if (!obj || !Array.isArray(obj.devices) || !Array.isArray(obj.links)) {
    throw new Error(t('file.notPv'));
  }
  const devices = obj.devices as DeviceConfig[];
  const ids = new Set<string>();
  for (const d of devices) {
    if (!d || typeof d.id !== 'string' || !DEVICE_TYPES.includes(d.type) || !Array.isArray(d.ports)) {
      throw new Error(t('file.badDevice'));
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
    if (d.wlan) d.wlan = { ssid: String(d.wlan.ssid ?? ''), key: String(d.wlan.key ?? '') };
  }
  const byId = new Map(devices.map((d) => [d.id, d]));
  const wired = (e: { device: string; port: number }) => !isWirelessPort(byId.get(e.device)!, e.port);
  const links = (obj.links as LinkConfig[]).filter(
    (l) => l && l.a && l.b && ids.has(l.a.device) && ids.has(l.b.device) && typeof l.id === 'string' && !l.wireless && wired(l.a) && wired(l.b),
  );
  // Kurzzeitig gab es STP fürs ganze Netz ("stp": false oben) → auf alle Switches übertragen
  if (obj.stp === false) for (const d of devices) if (d.type === 'switch') d.stp = false;
  const notes = parseNotes(obj.notes);
  const topo: Topology = { devices, links, ...(obj.ipv6 === true ? { ipv6: true } : {}), ...(notes.length ? { notes } : {}) };
  migrateRouterGateway(topo);
  return topo;
}
