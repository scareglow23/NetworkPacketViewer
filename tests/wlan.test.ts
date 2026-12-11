// WLAN: Access Point, Zuordnung über SSID/Passwort/Reichweite, DHCP und Ping über Funk.
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { connect, freePorts, WLAN_RANGE, type Topology } from '../src/model/topology';
import { fromJson, toJson } from '../src/model/serialize';
import { runCommands } from '../src/sim/headless';

function build(phone: { x?: number; key?: string; ssid?: string } = {}): Topology {
  return specToTopology({
    devices: [
      { name: 'R1', type: 'router', x: 300, y: 100, interfaces: { 'Gi0/0': { ip: '192.168.1.1', mask: '255.255.255.0' } }, dhcpPool: { start: '192.168.1.100', count: 20, mask: '255.255.255.0', gateway: '192.168.1.1' } },
      { name: 'SW1', type: 'switch', x: 300, y: 250 },
      { name: 'AP1', type: 'ap', x: 300, y: 400, wlan: { ssid: 'Schule', key: 'geheim123' } },
      { name: 'PC1', type: 'pc', x: 150, y: 250, ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' },
      { name: 'Handy1', type: 'phone', x: phone.x ?? 400, y: 450, dhcp: true, wlan: { ssid: phone.ssid ?? 'Schule', key: phone.key ?? 'geheim123' } },
      { name: 'Notebook1', type: 'laptop', x: 200, y: 450, ip: '192.168.1.20', mask: '255.255.255.0', gateway: '192.168.1.1', wlan: { ssid: 'Schule', key: 'geheim123' } },
    ],
    links: [['R1', 'SW1'], ['PC1', 'SW1'], ['AP1', 'SW1']],
  }).topo;
}

function dev(e: Engine, topo: Topology, name: string): HostDevice {
  return e.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
}

describe('WLAN', () => {
  it('verbindet Geräte mit passender SSID und Passwort, Ping über Funk und Kabel', () => {
    const topo = build();
    const e = new Engine(topo);
    expect(e.wlan.links).toHaveLength(2);
    const lines: string[] = [];
    dev(e, topo, 'Notebook1').ping('192.168.1.10', (l) => lines.push(l), () => {}, 2);
    e.runUntilIdle();
    expect(lines.filter((l) => l.includes('Bytes=')).length).toBe(2);
  });

  it('DHCP über WLAN, Ping zwischen zwei WLAN-Geräten', () => {
    const topo = build();
    const r = runCommands(topo, [
      { device: 'Handy1', command: 'ipconfig' },
      { device: 'Handy1', command: 'ping -n 2 192.168.1.20' },
    ]);
    expect(r.results[0].output.join('\n')).toMatch(/Drahtlos-LAN-Adapter Wlan0/);
    expect(r.results[0].output.join('\n')).toMatch(/192\.168\.1\.10\d/);
    expect(r.results[1].output.filter((l) => l.includes('Bytes=')).length).toBe(2);
  });

  it('falsches Passwort, falsche SSID oder außer Reichweite: keine Verbindung', () => {
    for (const [opts, problem] of [
      [{ key: 'falsch' }, 'key'],
      [{ ssid: 'Anders' }, 'notFound'],
      [{ x: 300 + WLAN_RANGE + 200 }, 'range'],
    ] as const) {
      const topo = build(opts);
      const e = new Engine(topo);
      const id = topo.devices.find((d) => d.name === 'Handy1')!.id;
      expect(e.wlan.stations.get(id)).toEqual({ problem });
      expect(e.peerOf(id, 0)).toBeNull();
    }
  });

  it('Verschieben aus der Reichweite trennt die Verbindung, zurück verbindet wieder', () => {
    const topo = build();
    const e = new Engine(topo);
    const phone = topo.devices.find((d) => d.name === 'Handy1')!;
    const events: (string | null)[] = [];
    e.onWlanChange((_, ap) => events.push(ap));
    phone.x += 1000;
    expect(e.updateWlan()).toBe(true);
    expect(e.wlan.stations.get(phone.id)?.problem).toBe('range');
    phone.x -= 1000;
    e.updateWlan();
    expect(e.wlan.stations.get(phone.id)?.ap).toBeDefined();
    expect(events).toEqual([null, expect.any(String)]);
  });

  it('offenes Netz: jedes Gerät mit der SSID darf sich verbinden', () => {
    const topo = build({ key: 'egal' });
    topo.devices.find((d) => d.name === 'AP1')!.wlan!.key = '';
    const e = new Engine(topo);
    expect(e.wlan.links).toHaveLength(2);
  });

  it('WLAN-Schnittstellen nehmen kein Kabel', () => {
    const topo = build();
    const ap = topo.devices.find((d) => d.name === 'AP1')!;
    const nb = topo.devices.find((d) => d.name === 'Notebook1')!;
    expect(freePorts(topo, ap)).toEqual([]);
    expect(freePorts(topo, nb)).toEqual([]);
    expect(connect(topo, { device: nb.id, port: 0 }, { device: ap.id, port: 1 })).not.toBeNull();
  });

  it('Speichern/Laden und Spec behalten die WLAN-Einstellungen', () => {
    const topo = fromJson(toJson(build()));
    expect(new Engine(topo).wlan.links).toHaveLength(2);
    const spec = topologyToSpec(topo);
    expect(spec.devices.find((d) => d.name === 'AP1')?.wlan).toEqual({ ssid: 'Schule', key: 'geheim123' });
    const again = specToTopology(spec);
    expect(again.warnings).toEqual([]);
    expect(new Engine(again.topo).wlan.links).toHaveLength(2);
  });
});

describe('WLAN-Beispielnetz', () => {
  it('Notebook und Handy bekommen per DHCP eine Adresse, das Handy mit falschem Passwort nicht', async () => {
    const { createWlanDemo } = await import('../src/model/example');
    const topo = createWlanDemo();
    const e = new Engine(topo);
    const stations = topo.devices.filter((d) => d.wlan && d.type !== 'ap');
    expect(stations.map((d) => e.wlan.stations.get(d.id))).toEqual([
      { ap: expect.any(String) },
      { ap: expect.any(String) },
      { problem: 'key' },
    ]);
    const [nb, ph] = stations;
    const r = runCommands(topo, [
      { device: nb.name, command: 'ping -n 1 192.168.1.10' },
      { device: ph.name, command: 'ping -n 1 192.168.1.1' },
    ]);
    for (const res of r.results) expect(res.output.some((l) => l.includes('Bytes='))).toBe(true);
  });
});
