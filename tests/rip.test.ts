// Dynamisches Routing mit RIP: Lernen der Netze, Ausweichen bei Kabelausfall, Vorrang statischer Routen.
import { describe, expect, it } from 'vitest';
import { createRipDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import { RouterDevice } from '../src/sim/devices/router';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { removeLink, type Topology } from '../src/model/topology';
import { evaluate } from '../src/task/checker';

function setup(topo: Topology = createRipDemo()) {
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const id = (name: string) => topo.devices.find((d) => d.name === name)!.id;
  const router = (name: string) => engine.device(id(name)) as RouterDevice;
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    (engine.device(id(from)) as HostDevice).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  const tracert = (from: string, to: string) => {
    const lines: string[] = [];
    (engine.device(id(from)) as HostDevice).tracert(to, (l) => lines.push(l), () => {});
    engine.runUntilIdle();
    return lines.join('\n');
  };
  return { topo, engine, id, router, ping, tracert };
}

describe('RIP', () => {
  it('Router lernen alle Netze, Ping von LAN A nach LAN B klappt', () => {
    const { router, ping } = setup();
    const r0 = router('Router0');
    expect([...r0.ripTable.keys()]).toContain('192.168.2.0/255.255.255.0');
    expect(r0.ripTable.get('192.168.2.0/255.255.255.0')?.metric).toBe(2);
    expect(r0.ripNeighbors.size).toBe(2);
    expect(r0.status()[0].rows.some((r) => r[0] === 'R' && r[1] === '192.168.2.0/24')).toBe(true);
    expect(ping('PC0', '192.168.2.10')).toBe(2);
  });

  it('Kabel fällt aus: RIP findet den anderen Weg', () => {
    const { topo, engine, router, ping, tracert } = setup();
    const r0 = router('Router0');
    const via = r0.ripTable.get('192.168.2.0/255.255.255.0')!;
    // Kabel des aktuell genutzten Wegs (an Router0) entfernen
    const link = topo.links.find((l) => (l.a.device === r0.cfg.id && l.a.port === via.port) || (l.b.device === r0.cfg.id && l.b.port === via.port))!;
    const before = tracert('PC0', '192.168.2.10');
    removeLink(topo, link.id);
    engine.sync();
    engine.runUntilIdle();
    const now = r0.ripTable.get('192.168.2.0/255.255.255.0')!;
    expect(now.port).not.toBe(via.port);
    expect(ping('PC0', '192.168.2.10')).toBe(2);
    expect(tracert('PC0', '192.168.2.10')).not.toBe(before);
  });

  it('ohne RIP an einem Router auf beiden Wegen: keine Verbindung', () => {
    const topo = createRipDemo();
    for (const name of ['Router1', 'Router3']) topo.devices.find((d) => d.name === name)!.rip = { enabled: false };
    const { router, ping } = setup(topo);
    expect(router('Router0').ripTable.has('192.168.2.0/255.255.255.0')).toBe(false);
    expect(ping('PC0', '192.168.2.10')).toBe(0);
  });

  it('statische Route hat Vorrang vor RIP', () => {
    const topo = createRipDemo();
    const r0cfg = topo.devices.find((d) => d.name === 'Router0')!;
    // statisch über Router3 (10.0.0.10)
    r0cfg.routes = [{ network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.0.10' }];
    const { router } = setup(topo);
    expect(router('Router0').route('192.168.2.10')?.nextHop).toBe('10.0.0.10');
  });

  it('Spec kennt "rip", Prüfregel erkennt RIP', () => {
    const { topo } = setup();
    const spec = topologyToSpec(topo);
    expect(spec.devices.find((d) => d.name === 'Router0')?.rip).toBe(true);
    const again = specToTopology(spec).topo;
    const r = setup(again);
    expect(r.ping('PC0', '192.168.2.10')).toBe(2);
    const res = evaluate([{ id: 'c1', points: 1, type: 'config', device: 'Router2', field: 'rip', port: 0, value: 'true' }], topo);
    expect(res[0].ok).toBe(true);
  });

  it('kommt zur Ruhe (keine endlosen Updates)', () => {
    const { engine } = setup();
    expect(engine.nextTime()).toBeNull();
  });
});

describe('RIP: Default-Route weitergeben', () => {
  const DEF = '0.0.0.0/0.0.0.0';

  it('Router1 meldet seine Default-Route, die anderen lernen sie als R*', () => {
    const { router, ping } = setup();
    expect(router('Router1').ripTable.has(DEF)).toBe(false);
    for (const name of ['Router0', 'Router2', 'Router3']) {
      const r = router(name);
      expect(r.ripTable.has(DEF)).toBe(true);
      expect(r.status()[0].rows.some((row) => row[0] === 'R*' && row[1] === '0.0.0.0/0')).toBe(true);
    }
    expect(router('Router0').ripTable.get(DEF)?.metric).toBe(1);
    expect(router('Router3').ripTable.get(DEF)?.metric).toBe(2);
    // aus beiden LANs ins Internet (NAT an Router1)
    expect(ping('PC0', '8.8.8.8')).toBe(2);
    expect(ping('PC1', '8.8.8.8')).toBe(2);
  });

  it('ohne Weitergabe: keine Default-Route bei den anderen, kein Internet', () => {
    const topo = createRipDemo();
    topo.devices.find((d) => d.name === 'Router1')!.rip = { enabled: true };
    const { router, ping } = setup(topo);
    expect(router('Router0').ripTable.has(DEF)).toBe(false);
    expect(ping('PC0', '8.8.8.8')).toBe(0);
  });

  it('eigene Default-Route hat Vorrang vor der gelernten', () => {
    const topo = createRipDemo();
    topo.devices.find((d) => d.name === 'Router0')!.routes = [{ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '10.0.0.10' }];
    const { router } = setup(topo);
    expect(router('Router0').ripTable.has(DEF)).toBe(false);
    expect(router('Router0').route('8.8.8.8')?.nextHop).toBe('10.0.0.10');
  });

  it('Spec kennt "ripDefault"', () => {
    const spec = topologyToSpec(createRipDemo());
    expect(spec.devices.find((d) => d.name === 'Router1')?.ripDefault).toBe(true);
    expect(spec.devices.find((d) => d.name === 'Router0')?.ripDefault).toBeUndefined();
    const again = specToTopology(spec).topo;
    expect(again.devices.find((d) => d.name === 'Router1')?.rip).toEqual({ enabled: true, defaultOriginate: true });
  });
});
