// Kopieren/Einfügen von Geräten.
import { describe, expect, it } from 'vitest';
import { specToTopology } from '../src/model/spec';
import { cloneDevices } from '../src/model/topology';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';

describe('Geräte kopieren', () => {
  const { topo } = specToTopology({
    devices: [
      { name: 'Internet', type: 'internet' },
      { name: 'R1', type: 'router', interfaces: { 'Gi0/0.10': { ip: '192.168.10.1' }, WAN: { ip: '203.0.113.2' } } },
      { name: 'SW1', type: 'switch' },
      { name: 'PC1', type: 'pc', ip: '192.168.10.5', gateway: '192.168.10.1' },
    ],
    links: [['Internet', 'R1:WAN'], ['R1:Gi0/0', 'SW1'], ['PC1', 'SW1']],
  });

  it('neue IDs, Namen und MACs; Kabel nur innerhalb der Auswahl; keine Internet-Wolke', () => {
    const { devices, links } = cloneDevices(topo, topo.devices, topo.links, 40, 40);
    expect(devices.map((d) => d.type)).toEqual(['router', 'switch', 'pc']);
    const oldIds = new Set(topo.devices.map((d) => d.id));
    const oldNames = new Set(topo.devices.map((d) => d.name));
    const oldMacs = new Set(topo.devices.flatMap((d) => d.ports.map((p) => p.mac)));
    for (const d of devices) {
      expect(oldIds.has(d.id)).toBe(false);
      expect(oldNames.has(d.name)).toBe(false);
      for (const p of d.ports) expect(oldMacs.has(p.mac)).toBe(false);
    }
    expect(new Set(devices.map((d) => d.name)).size).toBe(3);
    // Kabel zum Internet entfällt, die beiden anderen werden kopiert
    expect(links.length).toBe(2);
    const ids = new Set(devices.map((d) => d.id));
    for (const l of links) expect(ids.has(l.a.device) && ids.has(l.b.device)).toBe(true);
    // Subinterface teilt die (neue) MAC seines physischen Ports
    const r = devices.find((d) => d.type === 'router')!;
    const sub = r.ports.find((p) => p.parent !== undefined)!;
    expect(sub.mac).toBe(r.ports[sub.parent!].mac);
    // Konfiguration bleibt, Position verschoben
    expect(devices.find((d) => d.type === 'pc')!.ports[0].ip).toBe('192.168.10.5');
    expect(devices[0].x).toBe(topo.devices[1].x + 40);
  });

  it('eingefügte Kopie ist funktionsfähig', () => {
    const t = structuredClone(topo);
    const pcs = t.devices.filter((d) => d.type === 'pc' || d.type === 'switch');
    const { devices, links } = cloneDevices(t, pcs, t.links, 0, 120);
    devices.find((d) => d.type === 'pc')!.ports[0].ip = '192.168.10.6';
    t.devices.push(...devices);
    t.links.push(...links);
    const engine = new Engine(t);
    const lines: string[] = [];
    const pc2 = engine.device(devices.find((d) => d.type === 'pc')!.id) as HostDevice;
    // Zweiter PC am kopierten Switch – der hängt an nichts → nur der eigene Switch, kein Gateway erreichbar
    pc2.ping('192.168.10.6', (l) => lines.push(l), () => {}, 1);
    engine.runUntilIdle();
    expect(lines.some((l) => l.includes('Bytes='))).toBe(true);
  });
});
