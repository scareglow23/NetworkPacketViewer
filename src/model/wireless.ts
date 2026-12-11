// WLAN-Zuordnung: Welches Endgerät ist mit welchem Access Point verbunden?
// Wird aus SSID, Passwort und Abstand berechnet – Funkverbindungen werden nicht gespeichert.
import { AP_RADIO, WLAN_RANGE, canUseWlan, type DeviceConfig, type LinkConfig, type Topology } from './topology';

export type WlanProblem = 'noSsid' | 'notFound' | 'range' | 'key';

/** Zustand eines WLAN-Endgeräts: verbunden mit ap, oder nicht verbunden (problem, ggf. nächster passender AP) */
export interface StationState {
  ap?: string;
  problem?: WlanProblem;
}

export interface WlanState {
  links: LinkConfig[];
  stations: Map<string, StationState>;
}

export function distance(a: DeviceConfig, b: DeviceConfig): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Funkverbindungen aller WLAN-Endgeräte: das nächste Gerät mit passender SSID und passendem Passwort in Reichweite */
export function computeWlan(topo: Topology): WlanState {
  const aps = topo.devices.filter((d) => d.type === 'ap' && d.wlan && d.wlan.ssid);
  const links: LinkConfig[] = [];
  const stations = new Map<string, StationState>();
  for (const sta of topo.devices) {
    if (!sta.wlan || !canUseWlan(sta.type)) continue;
    const ssid = sta.wlan.ssid.trim();
    if (!ssid) {
      stations.set(sta.id, { problem: 'noSsid' });
      continue;
    }
    const byDist = (list: DeviceConfig[]) => [...list].sort((a, b) => distance(sta, a) - distance(sta, b));
    const same = byDist(aps.filter((ap) => ap.wlan!.ssid.trim() === ssid));
    if (!same.length) {
      stations.set(sta.id, { problem: 'notFound' });
      continue;
    }
    const near = same.filter((ap) => distance(sta, ap) <= WLAN_RANGE);
    if (!near.length) {
      stations.set(sta.id, { problem: 'range', ap: undefined });
      continue;
    }
    const ap = near.find((a) => !a.wlan!.key || a.wlan!.key === sta.wlan!.key);
    if (!ap) {
      stations.set(sta.id, { problem: 'key' });
      continue;
    }
    stations.set(sta.id, { ap: ap.id });
    links.push({ id: `wlan:${sta.id}`, a: { device: sta.id, port: 0 }, b: { device: ap.id, port: AP_RADIO }, wireless: true });
  }
  return { links, stations };
}

/** Schlüssel, der sich ändert, sobald sich etwas an den Funkverbindungen ändern könnte */
export function wlanSignature(topo: Topology): string {
  return topo.devices
    .filter((d) => d.wlan && (d.type === 'ap' || canUseWlan(d.type)))
    .map((d) => `${d.id}@${Math.round(d.x)},${Math.round(d.y)}:${d.wlan!.ssid}\u0000${d.wlan!.key}`)
    .join('|');
}
