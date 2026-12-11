// Router-Konsole: ping, traceroute und show-Befehle im Cisco-Stil
import { describe, expect, it } from 'vitest';
import { createExample, createStaticRouting } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { RouterDevice } from '../src/sim/devices/router';
import type { Topology } from '../src/model/topology';

function routerOf(topo: Topology, engine: Engine, name: string): RouterDevice {
  return engine.device(topo.devices.find((d) => d.name === name)!.id) as RouterDevice;
}

function run(engine: Engine, start: (print: (l: string) => void, done: () => void) => void) {
  const lines: string[] = [];
  let finished = false;
  start((l) => lines.push(l), () => (finished = true));
  engine.runUntilIdle();
  return { lines, finished };
}

describe('Router-Konsole', () => {
  it('ping ins entfernte LAN: Absender ist die Ausgangsschnittstelle – mit „source“ klappt es', () => {
    const topo = createStaticRouting();
    const engine = new Engine(topo);
    const r0 = routerOf(topo, engine, 'Router0');
    // Router2 kennt das Transfernetz 10.0.0.0/30 zwischen Router0 und Router1 nicht → Antwort geht verloren
    let r = run(engine, (p, d) => r0.ping('192.168.2.10', p, d));
    expect(r.finished).toBe(true);
    expect(r.lines).toContain('.....');
    r = run(engine, (p, d) => r0.ping('192.168.2.10', p, d, 5, 'Gi0/0'));
    expect(r.lines).toContain('Packet sent with a source address of 192.168.1.1');
    expect(r.lines).toContain('!!!!!');
    expect(r.lines.some((l) => l.startsWith('Success rate is 100 percent (5/5)'))).toBe(true);
    // direkt benachbarter Router antwortet ohne „source“
    r = run(engine, (p, d) => r0.ping('10.0.0.2', p, d, 2));
    expect(r.lines).toContain('!!');
    r = run(engine, (p, d) => r0.ping('10.0.0.2', p, d, 2, 'Gi9/9'));
    expect(r.lines[0]).toContain('Invalid source');
  });

  it('ping ohne Route schlägt fehl, Namen werden nicht aufgelöst', () => {
    const topo = createStaticRouting();
    const engine = new Engine(topo);
    const r0 = routerOf(topo, engine, 'Router0');
    let r = run(engine, (p, d) => r0.ping('172.16.0.1', p, d, 2));
    expect(r.lines.some((l) => l.startsWith('Success rate is 0 percent (0/2)'))).toBe(true);
    r = run(engine, (p, d) => r0.ping('www.example.com', p, d));
    expect(r.lines[0]).toContain('Unrecognized host');
  });

  it('traceroute zeigt die Router auf dem Weg', () => {
    const topo = createStaticRouting();
    const engine = new Engine(topo);
    const r0 = routerOf(topo, engine, 'Router0');
    const r = run(engine, (p, d) => r0.traceroute('192.168.2.10', p, d, '192.168.1.1'));
    const hops = r.lines.filter((l) => /^\s+\d+ /.test(l));
    expect(hops.map((l) => l.trim().split(/\s+/)[1])).toEqual(['10.0.0.2', '10.0.0.6', '192.168.2.10']);
  });

  it('ping vom Router ins Internet (Absender = WAN-Adresse, ohne NAT-Eintrag)', () => {
    const topo = createExample();
    const engine = new Engine(topo);
    const r = routerOf(topo, engine, 'Router0');
    const res = run(engine, (p, d) => r.ping('93.184.216.34', p, d, 2));
    expect(res.lines).toContain('!!');
    expect(r.show('ip nat translations')).toHaveLength(1); // nur Kopfzeile
  });

  it('show ip route, show arp', () => {
    const topo = createExample();
    const engine = new Engine(topo);
    const r = routerOf(topo, engine, 'Router0');
    const route = r.show('ip route')!;
    expect(route).toContain('Gateway of last resort is 203.0.113.1 to network 0.0.0.0');
    expect(route.some((l) => l.startsWith('C    192.168.1.0/24 is directly connected'))).toBe(true);
    expect(route.some((l) => l.startsWith('S*   0.0.0.0/0 [1/0] via 203.0.113.1'))).toBe(true);
    expect(r.show('arp')![0]).toContain('Hardware Addr');
    expect(r.show('foo')).toBeNull();
  });
});
