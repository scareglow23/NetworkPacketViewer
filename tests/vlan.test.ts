import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

/** Ein Switch, zwei VLANs im selben IP-Netz */
const twoVlans: NetworkSpec = {
  devices: [
    { name: 'SW', type: 'switch', ports: { 'Fa0/1': { vlan: 10 }, 'Fa0/2': { vlan: 10 }, 'Fa0/3': { vlan: 20 }, 'Fa0/4': { vlan: 20 } } },
    { name: 'A1', type: 'pc', ip: '192.168.1.1' },
    { name: 'A2', type: 'pc', ip: '192.168.1.2' },
    { name: 'B1', type: 'pc', ip: '192.168.1.3' },
    { name: 'B2', type: 'pc', ip: '192.168.1.4' },
  ],
  links: [['A1', 'SW:Fa0/1'], ['A2', 'SW:Fa0/2'], ['B1', 'SW:Fa0/3'], ['B2', 'SW:Fa0/4']],
};

/** Zwei Switches mit Trunk, Router-on-a-Stick */
const roas: NetworkSpec = {
  devices: [
    {
      name: 'R1',
      type: 'router',
      interfaces: { 'Gi0/0.10': { ip: '10.10.0.1' }, 'Gi0/0.20': { ip: '10.20.0.1' } },
      dhcpPool: { start: '10.20.0.100', count: 10, gateway: '10.20.0.1' },
    },
    { name: 'SW1', type: 'switch', ports: { 'Fa0/1': { mode: 'trunk' }, 'Fa0/2': { mode: 'trunk' }, 'Fa0/3': { vlan: 10 } } },
    { name: 'SW2', type: 'switch', ports: { 'Fa0/1': { mode: 'trunk' }, 'Fa0/2': { vlan: 10 }, 'Fa0/3': { vlan: 20 } } },
    { name: 'V10a', type: 'pc', ip: '10.10.0.10', gateway: '10.10.0.1' },
    { name: 'V10b', type: 'pc', ip: '10.10.0.11', gateway: '10.10.0.1' },
    { name: 'V20', type: 'laptop', dhcp: true },
  ],
  links: [['R1:Gi0/0', 'SW1:Fa0/1'], ['SW1:Fa0/2', 'SW2:Fa0/1'], ['V10a', 'SW1:Fa0/3'], ['V10b', 'SW2:Fa0/2'], ['V20', 'SW2:Fa0/3']],
};

describe('VLANs', () => {
  it('trennen Broadcast-Domänen: nur gleiches VLAN erreichbar', () => {
    const { topo } = specToTopology(twoVlans);
    const r = runCommands(topo, [
      { device: 'A1', command: 'ping -n 1 192.168.1.2' },
      { device: 'B1', command: 'ping -n 1 192.168.1.4' },
      { device: 'A1', command: 'ping -n 1 192.168.1.3' },
    ]);
    expect(replies(r.results[0].output)).toBe(1);
    expect(replies(r.results[1].output)).toBe(1);
    expect(replies(r.results[2].output)).toBe(0); // anderes VLAN
  });

  it('ARP-Broadcast bleibt im VLAN', () => {
    const { topo } = specToTopology(twoVlans);
    const engine = new Engine(topo);
    const a1 = engine.device(topo.devices.find((d) => d.name === 'A1')!.id) as HostDevice;
    a1.ping('192.168.1.2', () => {}, () => {}, 1);
    engine.runUntilIdle();
    const arpTo = engine.log.filter((e) => e.proto === 'ARP' && e.from === 'SW').map((e) => e.at);
    expect(arpTo).toContain('A2');
    expect(arpTo).not.toContain('B1');
    expect(arpTo).not.toContain('B2');
  });

  it('Trunk transportiert getaggte Frames, Router-on-a-Stick routet zwischen VLANs', () => {
    const { topo, warnings } = specToTopology(roas);
    expect(warnings).toEqual([]);
    const r = runCommands(topo, [
      { device: 'V10a', command: 'ping -n 1 10.10.0.11' }, // gleiches VLAN über Trunk
      { device: 'V20', command: 'ipconfig' }, // DHCP auf Subinterface
      { device: 'V10a', command: 'tracert 10.20.0.100' }, // über den Router ins andere VLAN
    ]);
    expect(replies(r.results[0].output)).toBe(1);
    expect(r.results[1].output.join('\n')).toMatch(/10\.20\.0\.10\d/);
    const hops = r.results[2].output.filter((l) => /^\s+\d+\s/.test(l));
    expect(hops.map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""))).toEqual(['10.10.0.1', '10.20.0.100']);
  });

  it('auf dem Trunk sieht man den 802.1Q-Tag, am Access-Port nicht', () => {
    const { topo } = specToTopology(roas);
    const r = runCommands(topo, [{ device: 'V10a', command: 'ping -n 1 10.10.0.11' }]);
    expect(replies(r.results[0].output)).toBe(1);
    const { topo: t2 } = specToTopology(roas);
    const engine = new Engine(t2);
    engine.runUntilIdle();
    const pc = engine.device(t2.devices.find((d) => d.name === 'V10a')!.id) as HostDevice;
    pc.ping('10.10.0.11', () => {}, () => {}, 1);
    engine.runUntilIdle();
    const icmp = engine.log.filter((e) => e.proto === 'ICMP' && e.frame);
    expect(icmp.some((e) => e.from === 'SW1' && e.at === 'SW2' && e.frame!.vlan === 10)).toBe(true);
    expect(icmp.filter((e) => e.at === 'V10b').every((e) => e.frame!.vlan === undefined)).toBe(true);
  });

  it('VLAN auf dem Trunk nicht erlaubt → kein Durchgang', () => {
    const spec = structuredClone(roas);
    spec.devices.find((d) => d.name === 'SW2')!.ports!['Fa0/1'] = { mode: 'trunk', allowed: '20' };
    const { topo } = specToTopology(spec);
    const r = runCommands(topo, [{ device: 'V10a', command: 'ping -n 1 10.10.0.11' }]);
    expect(replies(r.results[0].output)).toBe(0);
  });

  it('ohne Subinterface kein Routing zwischen den VLANs', () => {
    const spec = structuredClone(roas);
    spec.devices.find((d) => d.name === 'R1')!.interfaces = { 'Gi0/0.10': { ip: '10.10.0.1' } };
    const { topo } = specToTopology(spec);
    const r = runCommands(topo, [{ device: 'V10a', command: 'ping -n 1 10.20.0.1' }]);
    expect(replies(r.results[0].output)).toBe(0);
  });

  it('Format-Rundreise behält VLANs und Subinterfaces', () => {
    const { topo } = specToTopology(roas);
    const back = topologyToSpec(topo);
    expect(back.devices.find((d) => d.name === 'SW2')!.ports).toMatchObject({ 'Fa0/1': { mode: 'trunk' }, 'Fa0/2': { vlan: 10 } });
    expect(Object.keys(back.devices.find((d) => d.name === 'R1')!.interfaces!)).toEqual(expect.arrayContaining(['Gi0/0.10', 'Gi0/0.20']));
    const { topo: again } = specToTopology(back);
    const r = runCommands(again, [{ device: 'V10a', command: 'ping -n 1 10.10.0.1' }]);
    expect(replies(r.results[0].output)).toBe(1);
  });
});

describe('Beispielnetz „VLANs über drei Switches“', () => {
  it('gleiche VLANs über Trunks, Routing per Router-on-a-Stick, Internet per NAT, kein Port blockiert', async () => {
    const { createVlanDemo } = await import('../src/model/example');
    const { Engine } = await import('../src/sim/engine');
    const { SwitchDevice } = await import('../src/sim/devices/switch');
    const topo = createVlanDemo();
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const byIp = (ip: string) => engine.device(topo.devices.find((d) => d.ports[0]?.ip === ip)!.id) as import('../src/sim/devices/host').HostDevice;
    const ping = (from: string, to: string) => {
      const lines: string[] = [];
      byIp(from).ping(to, (l) => lines.push(l), () => {}, 2);
      engine.runUntilIdle();
      return lines.filter((l) => l.includes('Bytes=')).length;
    };
    expect(ping('192.168.3.10', '192.168.3.21')).toBe(2); // Sekretariat oben → unten (VLAN 30 über zwei Trunks)
    expect(ping('192.168.2.20', '192.168.2.100')).toBe(2); // Entwicklung unten → Server am Core-Switch
    expect(ping('192.168.1.10', '192.168.2.10')).toBe(2); // Management → Entwicklung (geroutet)
    expect(ping('192.168.3.20', '8.8.8.8')).toBe(2); // ins Internet (NAT)
    for (const d of topo.devices) {
      const s = engine.device(d.id);
      if (s instanceof SwitchDevice) s.cfg.ports.forEach((_, i) => expect(s.portState(i)).toBe('forwarding'));
    }
  });
});
