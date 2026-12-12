import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { Engine } from '../src/sim/engine';
import { L3SwitchDevice } from '../src/sim/devices/l3switch';
import { createL3SwitchDemo } from '../src/model/example';
import { inbound } from '../src/ui/osi';
import type { HostDevice } from '../src/sim/devices/host';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

/**
 * Layer-3-Switch mit zwei VLANs (Gateways als SVIs), ein Access-Switch per Trunk,
 * DHCP-Server in VLAN 30 (per Relay), geroutete Schnittstelle zum Router ins Internet.
 */
const net: NetworkSpec = {
  devices: [
    {
      name: 'R1',
      type: 'router',
      interfaces: { 'Gi0/0': { ip: '10.0.0.1', mask: '255.255.255.252' }, WAN: { ip: '203.0.113.2' } },
      routes: [{ network: '192.168.0.0', mask: '255.255.0.0', nextHop: '10.0.0.2' }],
      defaultRoute: '203.0.113.1',
      nat: true,
    },
    { name: 'Internet', type: 'internet' },
    {
      name: 'MLS',
      type: 'l3switch',
      interfaces: {
        Vlan10: { ip: '192.168.10.1', relay: '192.168.30.10' },
        Vlan20: { ip: '192.168.20.1', relay: '192.168.30.10' },
        Vlan30: { ip: '192.168.30.1' },
        'Gi0/8': { ip: '10.0.0.2', mask: '255.255.255.252' },
      },
      ports: { 'Gi0/1': { vlan: 10 }, 'Gi0/2': { vlan: 20 }, 'Gi0/3': { vlan: 30 }, 'Gi0/4': { mode: 'trunk' } },
      defaultRoute: '10.0.0.1',
    },
    { name: 'SW', type: 'switch', ports: { 'Fa0/1': { mode: 'trunk' }, 'Fa0/2': { vlan: 10 }, 'Fa0/3': { vlan: 20 } } },
    {
      name: 'DHCP',
      type: 'server',
      ip: '192.168.30.10',
      gateway: '192.168.30.1',
      services: {
        dhcp: [
          { start: '192.168.10.100', count: 20, gateway: '192.168.10.1' },
          { start: '192.168.20.100', count: 20, gateway: '192.168.20.1' },
        ],
      },
    },
    { name: 'PC10', type: 'pc', ip: '192.168.10.10', gateway: '192.168.10.1' },
    { name: 'PC20', type: 'pc', ip: '192.168.20.10', gateway: '192.168.20.1' },
    { name: 'NB10', type: 'laptop', dhcp: true },
    { name: 'NB20', type: 'laptop', dhcp: true },
  ],
  links: [
    ['R1:WAN', 'Internet'],
    ['R1:Gi0/0', 'MLS:Gi0/8'],
    ['MLS:Gi0/4', 'SW:Fa0/1'],
    ['PC10', 'MLS:Gi0/1'],
    ['PC20', 'MLS:Gi0/2'],
    ['DHCP', 'MLS:Gi0/3'],
    ['NB10', 'SW:Fa0/2'],
    ['NB20', 'SW:Fa0/3'],
  ],
};

describe('Layer-3-Switch', () => {
  it('baut SVIs und geroutete Ports aus dem Format', () => {
    const { topo, warnings } = specToTopology(net);
    expect(warnings).toEqual([]);
    const mls = topo.devices.find((d) => d.name === 'MLS')!;
    expect(mls.ports.filter((p) => p.svi).map((p) => p.name)).toEqual(['Vlan10', 'Vlan20', 'Vlan30']);
    expect(mls.ports.find((p) => p.name === 'Gi0/8')?.mode).toBe('routed');
    // Rückrichtung: gleiche Beschreibung
    const again = specToTopology(topologyToSpec(topo)).topo.devices.find((d) => d.name === 'MLS')!;
    expect(again.ports.map((p) => [p.name, p.ip, p.mode, p.vlan, !!p.svi])).toEqual(mls.ports.map((p) => [p.name, p.ip, p.mode, p.vlan, !!p.svi]));
  });

  it('routet zwischen VLANs (SVI als Gateway)', () => {
    const { topo } = specToTopology(net);
    const r = runCommands(topo, [
      { device: 'PC10', command: 'ping -n 2 192.168.20.10' },
      { device: 'PC10', command: 'tracert 192.168.20.10' },
    ]);
    expect(replies(r.results[0].output)).toBe(2);
    const hops = r.results[1].output.filter((l) => /^\s+\d+\s/.test(l));
    expect(hops.map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""))).toEqual(['192.168.10.1', '192.168.20.10']);
  });

  it('DHCP per Relay an der SVI, auch über den Trunk', () => {
    const { topo } = specToTopology(net);
    const r = runCommands(topo, [
      { device: 'NB10', command: 'ipconfig' },
      { device: 'NB20', command: 'ipconfig' },
      { device: 'NB10', command: 'ping -n 1 192.168.20.10' },
    ]);
    expect(r.results[0].output.join('\n')).toMatch(/192\.168\.10\.1\d\d/);
    expect(r.results[1].output.join('\n')).toMatch(/192\.168\.20\.1\d\d/);
    expect(replies(r.results[2].output)).toBe(1);
  });

  it('erreicht über den gerouteten Port und den Router das Internet', () => {
    const { topo } = specToTopology(net);
    const r = runCommands(topo, [{ device: 'PC20', command: 'ping -n 1 203.0.113.1' }]);
    expect(replies(r.results[0].output)).toBe(1);
  });

  it('Gleiches VLAN wird nur geswitcht (TTL bleibt), anderes VLAN geroutet', () => {
    const { topo } = specToTopology(net);
    const r = runCommands(topo, [
      { device: 'PC10', command: 'ping -n 1 192.168.10.1' },
      { device: 'MLS', command: 'status' },
    ]);
    expect(replies(r.results[0].output)).toBe(1);
    const status = r.results[1].output.join('\n');
    expect(status).toMatch(/Vlan10/);
    expect(status).toMatch(/192\.168\.10\.0\/24/);
  });

  it('SVI ist down, solange kein Port im VLAN verbunden ist', () => {
    const { topo } = specToTopology({
      devices: [{ name: 'MLS', type: 'l3switch', interfaces: { Vlan10: { ip: '192.168.10.1' }, Vlan20: { ip: '192.168.20.1' } }, ports: { 'Gi0/1': { vlan: 10 } } }, { name: 'PC', type: 'pc', ip: '192.168.10.2', gateway: '192.168.10.1' }],
      links: [['PC', 'MLS:Gi0/1']],
    });
    const engine = new Engine(topo);
    const mls = engine.device(topo.devices.find((d) => d.name === 'MLS')!.id) as L3SwitchDevice;
    const v10 = mls.sviIndex(10);
    const v20 = mls.sviIndex(20);
    expect(mls.portUp(v10)).toBe(true);
    expect(mls.portUp(v20)).toBe(false);
    expect(mls.show('ip interface brief')?.join('\n')).toMatch(/Vlan20\s+192\.168\.20\.1\s+YES manual down/);
  });

  it('Beispielnetz: DHCP per Relay, Routing zwischen VLANs und ins Internet', () => {
    const topo = createL3SwitchDemo();
    const r = runCommands(topo, [
      { device: 'PC0', command: 'ipconfig' },
      { device: 'PC1', command: 'ipconfig' },
      { device: 'Notebook0', command: 'ipconfig' },
      { device: 'PC0', command: 'ping -n 1 192.168.10.101' },
      { device: 'PC0', command: 'tracert 192.168.20.100' },
      { device: 'Notebook1', command: 'ping -n 1 93.184.216.34' },
    ]);
    expect(r.results[0].output.join('\n')).toMatch(/192\.168\.10\.10\d/);
    expect(r.results[1].output.join('\n')).toMatch(/192\.168\.10\.10\d/);
    expect(r.results[2].output.join('\n')).toMatch(/192\.168\.20\.10\d/);
    expect(replies(r.results[3].output)).toBe(1);
    const hops = r.results[4].output.filter((l) => /^\s+\d+\s/.test(l));
    expect(hops.map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""))).toEqual(['192.168.10.1', '192.168.20.100']);
    expect(replies(r.results[5].output)).toBe(1);
  });

  it('OSI-Ansicht: gleiches VLAN nur Schicht 2, Gateway-ARP und geroutete Pakete bis Schicht 3', () => {
    const { topo } = specToTopology({
      devices: [
        { name: 'MLS', type: 'l3switch', interfaces: { Vlan10: { ip: '192.168.10.1' }, Vlan20: { ip: '192.168.20.1' } }, ports: { 'Gi0/1': { vlan: 10 }, 'Gi0/2': { vlan: 20 }, 'Gi0/3': { vlan: 10 } } },
        { name: 'A', type: 'pc', ip: '192.168.10.10', gateway: '192.168.10.1' },
        { name: 'A2', type: 'pc', ip: '192.168.10.11', gateway: '192.168.10.1' },
        { name: 'B', type: 'pc', ip: '192.168.20.10', gateway: '192.168.20.1' },
      ],
      links: [['A', 'MLS:Gi0/1'], ['B', 'MLS:Gi0/2'], ['A2', 'MLS:Gi0/3']],
    });
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const a = engine.device(topo.devices.find((d) => d.name === 'A')!.id) as HostDevice;
    a.ping('192.168.20.10', () => {}, () => {}, 1);
    engine.runUntilIdle();
    a.ping('192.168.10.11', () => {}, () => {}, 1);
    engine.runUntilIdle();
    const atMls = engine.log.filter((e) => e.frame && e.link && engine.name(e.link.to.device) === 'MLS');
    const last = (pred: (info: string) => boolean) => {
      const e = atMls.find((x) => pred(x.info))!;
      const steps = inbound(topo, engine, e.frame!, e.link!.to);
      return steps[steps.length - 1];
    };
    // ARP nach dem Gateway: Broadcast wird geflutet UND von der SVI beantwortet
    expect(last((i) => i.includes('Wer hat 192.168.10.1?'))).toMatchObject({ layer: 3, verdict: 'deliver' });
    // ARP nach einem Gerät im selben VLAN: nur Schicht 2
    expect(last((i) => i.includes('Wer hat 192.168.10.11?'))).toMatchObject({ layer: 2, verdict: 'forward' });
    // Ping ins andere VLAN: geroutet (Schicht 3); im selben VLAN: geswitcht (Schicht 2)
    expect(last((i) => i.includes('192.168.10.10 → 192.168.20.10'))).toMatchObject({ layer: 3, verdict: 'forward' });
    expect(last((i) => i.includes('192.168.10.10 → 192.168.10.11'))).toMatchObject({ layer: 2, verdict: 'forward' });
  });
});
