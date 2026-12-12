import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import { linkLocal } from '../src/net/ipv6';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

/** Zwei IPv6-Netze an einem Router, links SLAAC, rechts statisch; IPv4 parallel (Dual-Stack) */
const net6: NetworkSpec = {
  ipv6: true,
  devices: [
    {
      name: 'R1',
      type: 'router',
      interfaces: {
        'Gi0/0': { ip: '192.168.1.1', ip6: '2001:db8:1::1/64', ra: true },
        'Gi0/1': { ip: '192.168.2.1', ip6: '2001:db8:2::1/64' },
      },
    },
    { name: 'SW1', type: 'switch' },
    { name: 'SW2', type: 'switch' },
    { name: 'A', type: 'pc', ip: '192.168.1.10', gateway: '192.168.1.1' }, // SLAAC
    { name: 'B', type: 'laptop', ip: '192.168.1.11', gateway: '192.168.1.1' }, // SLAAC
    { name: 'C', type: 'pc', ip: '192.168.2.10', gateway: '192.168.2.1', ip6: '2001:db8:2::10/64', gateway6: '2001:db8:2::1' },
  ],
  links: [['R1:Gi0/0', 'SW1'], ['R1:Gi0/1', 'SW2'], ['A', 'SW1'], ['B', 'SW1'], ['C', 'SW2']],
};

function setup(spec: NetworkSpec = net6) {
  const { topo, warnings } = specToTopology(spec);
  const engine = new Engine(topo);
  engine.startIpv6();
  engine.runUntilIdle();
  const host = (n: string) => engine.device(topo.devices.find((d) => d.name === n)!.id) as HostDevice;
  const ping = (h: HostDevice, target: string, n = 2) => {
    const lines: string[] = [];
    h.ping(target, (l) => lines.push(l), () => {}, n);
    engine.runUntilIdle();
    return lines;
  };
  return { topo, engine, host, ping, warnings };
}

describe('IPv6', () => {
  it('SLAAC: Adresse aus Präfix + EUI-64, Gateway = Link-Local des Routers', () => {
    const { topo, host, warnings } = setup();
    expect(warnings).toEqual([]);
    const a = host('A');
    expect(a.cfg.ports[0].ip6).toMatch(/^2001:db8:1:0:/);
    const r1 = topo.devices.find((d) => d.name === 'R1')!;
    expect(a.cfg.gateway6).toBe(linkLocal(r1.ports[0].mac));
  });

  it('Ping im selben Netz nutzt NDP statt ARP', () => {
    const { engine, host, ping } = setup();
    const start = engine.log.length;
    const b6 = host('B').cfg.ports[0].ip6!;
    expect(replies(ping(host('A'), b6))).toBe(2);
    const protos = engine.log.slice(start).map((e) => e.proto);
    expect(protos).toContain('NDP');
    expect(protos).toContain('ICMPv6');
    expect(protos).not.toContain('ARP');
    // NS geht an die Solicited-Node-Multicast-Adresse, nicht an alle als Broadcast
    const ns = engine.log.slice(start).find((e) => e.info.includes('Neighbor Solicitation'));
    expect(ns?.frame?.dst.startsWith('33:33:FF')).toBe(true);
  });

  it('Routing über den Router (SLAAC-Netz ↔ statisches Netz), tracert zeigt den Router', () => {
    const { host, ping } = setup();
    expect(replies(ping(host('A'), '2001:db8:2::10'))).toBe(2);
    const lines: string[] = [];
    const { engine: e2, host: h2 } = setup();
    h2('C').tracert(h2('A').cfg.ports[0].ip6!, (l) => lines.push(l), () => {});
    e2.runUntilIdle();
    const hops = lines.filter((l) => /^\s+\d+\s/.test(l)).map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""));
    expect(hops).toEqual(['2001:db8:2::1', h2('A').cfg.ports[0].ip6]);
  });

  it('Link-Local-Ping zum Router funktioniert, wird aber nicht geroutet', () => {
    const { topo, host, ping } = setup();
    const r1 = topo.devices.find((d) => d.name === 'R1')!;
    expect(replies(ping(host('A'), linkLocal(r1.ports[0].mac), 1))).toBe(1);
    // Link-Local des anderen Netzes ist von A nicht erreichbar
    const c = topo.devices.find((d) => d.name === 'C')!;
    expect(replies(ping(host('A'), linkLocal(c.ports[0].mac), 1))).toBe(0);
  });

  it('ohne RA keine SLAAC-Adresse', () => {
    const spec = structuredClone(net6);
    spec.devices[0].interfaces!['Gi0/0'].ra = false;
    const { host } = setup(spec);
    expect(host('A').cfg.ports[0].ip6 ?? '').toBe('');
  });

  it('Dual-Stack: IPv4 funktioniert unverändert daneben', () => {
    const { host, ping } = setup();
    expect(replies(ping(host('A'), '192.168.2.10'))).toBe(2);
  });

  it('IPv6 ausgeschaltet: keine NDP/ICMPv6-Pakete, ping6 meldet Fehler', () => {
    const spec = { ...structuredClone(net6), ipv6: false };
    const { engine, host, ping } = setup(spec);
    expect(engine.log.some((e) => e.proto === 'NDP' || e.proto === 'ICMPv6')).toBe(false);
    expect(ping(host('C'), '2001:db8:2::1', 1)[0]).toContain('IPv6 ist in diesem Netz ausgeschaltet');
  });

  it('Hop Limit läuft ab → ICMPv6 Time Exceeded', () => {
    const { host, engine } = setup();
    const lines: string[] = [];
    host('A').tracert('2001:db8:2::10', (l) => lines.push(l), () => {});
    engine.runUntilIdle();
    expect(lines.some((l) => l.includes('2001:db8:1::1'))).toBe(true); // erster Hop antwortet mit Time Exceeded
  });

  it('Format-Rundreise und headless-Simulation mit IPv6', () => {
    const { topo } = specToTopology(net6);
    const back = topologyToSpec(topo);
    expect(back.ipv6).toBe(true);
    const { topo: again } = specToTopology(back);
    const r = runCommands(again, [
      { device: 'C', command: 'ping -n 1 2001:db8:2::1' },
      { device: 'A', command: 'ipconfig' },
    ]);
    expect(replies(r.results[0].output)).toBe(1);
    expect(r.results[1].output.join('\n')).toMatch(/IPv6-Adresse.*2001:db8:1:/);
  });
});
