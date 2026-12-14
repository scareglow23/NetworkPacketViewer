import { describe, expect, it } from 'vitest';
import { specToTopology, type NetworkSpec } from '../src/model/spec';
import { Engine } from '../src/sim/engine';
import { SwitchDevice } from '../src/sim/devices/switch';
import type { HostDevice } from '../src/sim/devices/host';
import { removeLink } from '../src/model/topology';

/** Dreieck aus drei Switches (Schleife!) mit zwei PCs */
const triangle: NetworkSpec = {
  devices: [
    { name: 'S1', type: 'switch' },
    { name: 'S2', type: 'switch' },
    { name: 'S3', type: 'switch' },
    { name: 'PC1', type: 'pc', ip: '10.0.0.1' },
    { name: 'PC2', type: 'pc', ip: '10.0.0.2' },
  ],
  links: [['S1', 'S2'], ['S2', 'S3'], ['S3', 'S1'], ['PC1', 'S2'], ['PC2', 'S3']],
};

function setup(spec: NetworkSpec = triangle) {
  const { topo } = specToTopology(spec);
  const engine = new Engine(topo);
  engine.runUntilIdle(); // STP konvergieren lassen
  const dev = (n: string) => engine.device(topo.devices.find((d) => d.name === n)!.id)!;
  const sw = (n: string) => dev(n) as SwitchDevice;
  const switchPorts = () =>
    ['S1', 'S2', 'S3'].flatMap((n) => {
      const s = sw(n);
      return s.cfg.ports.map((_, i) => ({ sw: n, i, role: s.portRole(i), state: s.portState(i) })).filter((p) => p.role !== 'disabled' && p.role !== 'edge');
    });
  const ping = (from: string, to: string, n = 2) => {
    const lines: string[] = [];
    (dev(from) as HostDevice).ping(to, (l) => lines.push(l), () => {}, n);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  return { topo, engine, sw, switchPorts, ping };
}

describe('Spanning Tree', () => {
  it('wählt genau eine Root-Bridge und blockiert genau einen Port im Dreieck', () => {
    const { sw, switchPorts } = setup();
    const roots = ['S1', 'S2', 'S3'].filter((n) => sw(n).isRoot());
    expect(roots).toHaveLength(1);
    const ports = switchPorts();
    expect(ports.filter((p) => p.role === 'alternate')).toHaveLength(1);
    expect(ports.filter((p) => p.state === 'blocking')).toHaveLength(1);
    expect(ports.filter((p) => p.role === 'root')).toHaveLength(2);
    // alle Switches kennen dieselbe Root
    expect(new Set(['S1', 'S2', 'S3'].map((n) => sw(n).rootId)).size).toBe(1);
  });

  it('Root ist der Switch mit der kleinsten Bridge-ID – Priorität kann das steuern', () => {
    const spec: NetworkSpec = { ...triangle, devices: triangle.devices.map((d) => (d.name === 'S3' ? { ...d } : d)) };
    const { topo } = specToTopology(spec);
    topo.devices.find((d) => d.name === 'S3')!.stpPriority = 4096;
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const s3 = engine.device(topo.devices.find((d) => d.name === 'S3')!.id) as SwitchDevice;
    expect(s3.isRoot()).toBe(true);
  });

  it('Ping durch die Schleife funktioniert ohne Broadcast-Sturm', () => {
    const { engine, ping } = setup();
    const before = engine.log.length;
    expect(ping('PC1', '10.0.0.2')).toBe(2);
    const frames = engine.log.slice(before).filter((e) => e.frame).length;
    expect(frames).toBeLessThan(60);
    expect(engine.log.some((e) => e.info.includes('Broadcast-Sturm'))).toBe(false);
  });

  it('Kabel fällt aus → blockierter Port übernimmt, Ping geht weiter', () => {
    const { topo, engine, switchPorts, ping } = setup();
    const blocked = switchPorts().find((p) => p.state === 'blocking')!;
    // ein anderes Kabel zwischen Switches entfernen (nicht das blockierte)
    const swIds = new Set(topo.devices.filter((d) => d.type === 'switch').map((d) => d.id));
    const blockedDev = topo.devices.find((d) => d.name === blocked.sw)!.id;
    const victim = topo.links.find(
      (l) => swIds.has(l.a.device) && swIds.has(l.b.device) && !((l.a.device === blockedDev && l.a.port === blocked.i) || (l.b.device === blockedDev && l.b.port === blocked.i)),
    )!;
    removeLink(topo, victim.id);
    engine.sync();
    engine.runUntilIdle();
    expect(switchPorts().filter((p) => p.state === 'blocking')).toHaveLength(0);
    expect(ping('PC1', '10.0.0.2')).toBe(2);
  });

  it('ohne STP: Broadcast-Sturm wird erkannt und begrenzt', () => {
    const { topo } = specToTopology(triangle);
    for (const d of topo.devices) if (d.type === 'switch') d.stp = false;
    const engine = new Engine(topo);
    const pc1 = engine.device(topo.devices.find((d) => d.name === 'PC1')!.id) as HostDevice;
    pc1.ping('10.0.0.2', () => {}, () => {}, 1);
    engine.runUntilIdle();
    expect(engine.alerts.some((a) => a.text.includes('Broadcast-Sturm') && a.text.includes('STP aktivieren'))).toBe(true);
  });

  it('mit STP gibt es im Dreieck kein MAC-Flapping', () => {
    const { engine, ping } = setup();
    ping('PC1', '10.0.0.2', 4);
    ping('PC2', '10.0.0.1', 4);
    expect(engine.log.some((e) => e.info.includes('Schleife erkannt'))).toBe(false);
  });

  it('einzelner Switch sendet keine BPDUs an Endgeräte', () => {
    const { topo } = specToTopology({ devices: [{ name: 'S', type: 'switch' }, { name: 'A', type: 'pc' }], links: [['A', 'S']] });
    const engine = new Engine(topo);
    engine.runUntilIdle();
    expect(engine.log.filter((e) => e.proto === 'STP')).toHaveLength(0);
  });

  it('DHCP über zwei Switches klappt trotz STP-Learning beim Start', () => {
    const { topo } = specToTopology({
      devices: [
        { name: 'R', type: 'router', interfaces: { 'Gi0/0': { ip: '192.168.1.1' } }, dhcpPool: { start: '192.168.1.100', count: 10, gateway: '192.168.1.1' } },
        { name: 'S1', type: 'switch' },
        { name: 'S2', type: 'switch' },
        { name: 'L', type: 'laptop', dhcp: true },
      ],
      links: [['R', 'S1'], ['S1', 'S2'], ['S2', 'L']],
    });
    const engine = new Engine(topo);
    const l = engine.device(topo.devices.find((d) => d.name === 'L')!.id) as HostDevice;
    l.renew(() => {}, () => {});
    engine.runUntilIdle();
    expect(l.ip).toMatch(/^192\.168\.1\.1\d\d$/);
  });
});

describe('STP an einem einzelnen Switch aus', () => {
  it('reicht für einen Broadcast-Sturm (der Switch verwirft BPDUs)', () => {
    const { topo } = specToTopology(triangle);
    const sw = topo.devices.filter((d) => d.type === 'switch');
    sw[2].stp = false;
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const pc1 = engine.device(topo.devices.find((d) => d.name === 'PC1')!.id) as HostDevice;
    pc1.ping('10.0.0.2', () => {}, () => {}, 1);
    engine.runUntilIdle();
    expect(engine.alerts.some((a) => a.text.includes('Broadcast-Sturm'))).toBe(true);
  });
});

describe('Spanning Tree je VLAN (PVST+)', () => {
  /** Zwei Switches, zwei Kabel: eines als Access-Verbindung für VLAN 1, eines für VLAN 2 – keine Schleife */
  const twoVlans: NetworkSpec = {
    devices: [
      { name: 'S0', type: 'switch', ports: { 'Fa0/2': { vlan: 2 }, 'Fa0/5': { vlan: 2 } } },
      { name: 'S1', type: 'switch', ports: { 'Fa0/2': { vlan: 2 }, 'Fa0/3': { vlan: 2 } } },
      { name: 'A1', type: 'pc', ip: '192.168.1.1' },
      { name: 'A2', type: 'pc', ip: '192.168.1.2' },
      { name: 'B1', type: 'pc', ip: '192.168.1.11' },
      { name: 'B2', type: 'pc', ip: '192.168.1.12' },
    ],
    links: [
      ['A1', 'S0:Fa0/1'],
      ['B1', 'S0:Fa0/2'],
      ['A2', 'S1:Fa0/1'],
      ['B2', 'S1:Fa0/2'],
      ['S0:Fa0/5', 'S1:Fa0/3'],
      ['S0:Fa0/6', 'S1:Fa0/4'],
    ],
  };

  function run(spec: NetworkSpec) {
    const { topo } = specToTopology(spec);
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const dev = (n: string) => engine.device(topo.devices.find((d) => d.name === n)!.id)!;
    const ping = (from: string, to: string) => {
      const lines: string[] = [];
      (dev(from) as HostDevice).ping(to, (l) => lines.push(l), () => {}, 2);
      engine.runUntilIdle();
      return lines.filter((l) => l.includes('Bytes=')).length;
    };
    return { dev, ping };
  }

  it('zwei Access-Verbindungen in verschiedenen VLANs werden nicht blockiert', () => {
    const { dev, ping } = run(twoVlans);
    for (const n of ['S0', 'S1']) {
      const s = dev(n) as SwitchDevice;
      for (let i = 0; i < s.cfg.ports.length; i++) expect(s.portState(i)).not.toBe('blocking');
    }
    expect(ping('A1', '192.168.1.2')).toBe(2); // VLAN 1 über Fa0/6–Fa0/4
    expect(ping('B1', '192.168.1.12')).toBe(2); // VLAN 2 über Fa0/5–Fa0/3
    expect(ping('A1', '192.168.1.12')).toBe(0); // VLANs bleiben getrennt
  });

  it('zwei Kabel im selben VLAN sind weiterhin eine Schleife', () => {
    const same: NetworkSpec = {
      ...twoVlans,
      devices: twoVlans.devices.map((d) => (d.type === 'switch' ? { name: d.name, type: 'switch' } : d)),
    };
    const { dev } = run(same);
    const states = ['S0', 'S1'].flatMap((n) => {
      const s = dev(n) as SwitchDevice;
      return s.cfg.ports.map((_, i) => s.portState(i));
    });
    expect(states.filter((s) => s === 'blocking')).toHaveLength(1);
  });

  it('Trunk-Schleife: in jedem VLAN genau ein blockierter Port, BPDUs pro VLAN getaggt', () => {
    const tr = { mode: 'trunk' as const };
    const { topo } = specToTopology({
      devices: [
        { name: 'S1', type: 'switch', ports: { 'Fa0/1': tr, 'Fa0/2': tr, 'Fa0/3': { vlan: 10 } } },
        { name: 'S2', type: 'switch', ports: { 'Fa0/1': tr, 'Fa0/2': tr, 'Fa0/3': { vlan: 10 } } },
        { name: 'S3', type: 'switch', ports: { 'Fa0/1': tr, 'Fa0/2': tr, 'Fa0/3': { vlan: 10 } } },
        { name: 'P1', type: 'pc', ip: '10.0.0.1' },
        { name: 'P2', type: 'pc', ip: '10.0.0.2' },
      ],
      links: [['S1:Fa0/1', 'S2:Fa0/1'], ['S2:Fa0/2', 'S3:Fa0/1'], ['S3:Fa0/2', 'S1:Fa0/2'], ['P1', 'S2:Fa0/3'], ['P2', 'S3:Fa0/3']],
    });
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const sws = topo.devices.filter((d) => d.type === 'switch').map((d) => engine.device(d.id) as SwitchDevice);
    for (const vlan of [1, 10]) {
      const blocked = sws.flatMap((s) => s.cfg.ports.map((_, i) => s.portRole(i, vlan))).filter((r) => r === 'alternate');
      expect(blocked).toHaveLength(1);
    }
    expect(engine.log.some((e) => e.frame?.vlan === 10 && e.frame.payload.kind === 'BPDU')).toBe(true);
    const p1 = engine.device(topo.devices.find((d) => d.name === 'P1')!.id) as HostDevice;
    const lines: string[] = [];
    p1.ping('10.0.0.2', (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    expect(lines.filter((l) => l.includes('Bytes='))).toHaveLength(2);
    expect(engine.alerts.some((a) => a.text.includes('Broadcast-Sturm'))).toBe(false);
  });
});
