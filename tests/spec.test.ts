import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { buildTask } from '../src/task/build';
import { createExample } from '../src/model/example';

const office: NetworkSpec = {
  devices: [
    { name: 'Internet', type: 'internet' },
    { name: 'R1', type: 'router', interfaces: { 'Gi0/0': { ip: '192.168.10.1' }, WAN: { ip: '203.0.113.2' } }, defaultRoute: '203.0.113.1', nat: true, dhcpPool: { start: '192.168.10.100', count: 20, gateway: '192.168.10.1', dns: '8.8.8.8' } },
    { name: 'SW1', type: 'switch' },
    { name: 'PC1', type: 'pc', ip: '192.168.10.20', gateway: '192.168.10.1', dns: '8.8.8.8' },
    { name: 'Laptop1', type: 'laptop', dhcp: true },
  ],
  links: [['R1', 'Internet'], ['R1', 'SW1'], ['PC1', 'SW1'], ['Laptop1', 'SW1']],
};

describe('vereinfachtes Netz-Format', () => {
  it('baut Netz mit Auto-Ports (Router→Internet über WAN) und Auto-Layout', () => {
    const { topo, warnings } = specToTopology(office);
    expect(warnings).toEqual([]);
    const r1 = topo.devices.find((d) => d.name === 'R1')!;
    const inet = topo.devices.find((d) => d.name === 'Internet')!;
    const l = topo.links.find((x) => x.a.device === r1.id && x.b.device === inet.id)!;
    expect(r1.ports[l.a.port].name).toBe('WAN');
    expect(new Set(topo.devices.map((d) => `${d.x},${d.y}`)).size).toBe(topo.devices.length);
  });

  it('Simulation über das Format: DHCP, Internet, tracert', () => {
    const { topo } = specToTopology(office);
    const r = runCommands(topo, [
      { device: 'Laptop1', command: 'ipconfig' },
      { device: 'PC1', command: 'ping -n 2 www.example.com' },
      { device: 'Laptop1', command: 'browse www.example.com' },
      { device: 'R1', command: 'ping 1.1.1.1' },
    ]);
    expect(r.results[0].output.join('\n')).toMatch(/192\.168\.10\.1\d\d/);
    expect(r.results[1].output.filter((l) => l.includes('Bytes=')).length).toBe(2);
    expect(r.results[2].output[0]).toMatch(/^HTTP 200/);
    expect(r.results[3].output[0]).toContain('kein Endgerät');
  });

  it('"status" zeigt STP-Rollen eines Switches', () => {
    const { topo } = specToTopology({
      devices: [{ name: 'A', type: 'switch', stpPriority: 4096 }, { name: 'B', type: 'switch' }, { name: 'C', type: 'switch' }],
      links: [['A', 'B'], ['B', 'C'], ['C', 'A']],
    });
    const out = runCommands(topo, [{ device: 'A', command: 'status' }, { device: 'B', command: 'status' }]);
    expect(out.results[0].output.join('\n')).toContain('(dieser Switch)');
    expect(out.results.map((r) => r.output.join('\n')).join('\n')).toMatch(/Root-Port/);
  });

  it('Fehler werden verständlich gemeldet', () => {
    expect(() => specToTopology({ devices: [{ name: 'X', type: 'toaster' as never }] })).toThrow(/Gerätetyp/);
    expect(() => specToTopology({ devices: [{ name: 'A', type: 'pc' }], links: [['A', 'B']] })).toThrow(/„B“/);
    const w = specToTopology({ devices: [{ name: 'A', type: 'pc', ip: '300.1.1.1' }] }).warnings;
    expect(w.some((x) => x.includes('keine gültige'))).toBe(true);
  });

  it('Rundreise Topologie → Format → Topologie bleibt funktionsfähig', () => {
    const spec = topologyToSpec(createExample());
    const { topo } = specToTopology(spec);
    const r = runCommands(topo, [{ device: 'PC0', command: 'ping -n 1 www.example.com' }]);
    expect(r.results[0].output.some((l) => l.includes('Bytes='))).toBe(true);
  });
});

describe('Aufgaben aus dem Format (MCP)', () => {
  it('Startnetz ungelöst, Lösung vollständig, Vorschläge kommen dazu', () => {
    const start: NetworkSpec = {
      ...office,
      devices: office.devices.map((d) => (d.name === 'R1' ? { ...d, nat: false } : d)),
    };
    const b = buildTask({
      title: 'NAT',
      text: 'Aktiviere NAT',
      start,
      solution: office,
      checks: [{ type: 'ping', from: 'PC1', to: 'www.example.com', points: 3 }, { type: 'config', device: 'R1', field: 'nat', value: true }],
      suggest: true,
      locks: { readonly: ['Internet'], allowAdd: false },
    });
    expect(b.warnings).toEqual([]);
    expect(b.report[0]).toMatch(/^Startnetz: \d+ \/ \d+/);
    expect(b.report[0]).not.toContain('schon vollständig');
    expect(b.report[1]).toContain('✔');
    expect(b.task.checks.length).toBeGreaterThan(2);
    expect(b.task.locks.readonly).toHaveLength(1);
    // Regeln verweisen auf Geräte-IDs des Startnetzes
    expect(b.task.start.devices.some((d) => d.id === (b.task.checks[0] as { from: string }).from)).toBe(true);
  });
});
