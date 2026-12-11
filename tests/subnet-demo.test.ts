// Beispiel „Drei Subnetze“: 192.168.1.0/24 in /26 aufgeteilt, ein Router verbindet sie.
import { describe, expect, it } from 'vitest';
import { createSubnetDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';

function setup() {
  const topo = createSubnetDemo();
  const engine = new Engine(topo);
  const hosts = topo.devices.map((d) => engine.device(d.id)).filter((d): d is HostDevice => d instanceof HostDevice);
  const byIp = (ip: string) => hosts.find((h) => h.cfg.ports[0].ip === ip)!;
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    byIp(from).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return lines.filter((l) => l.startsWith(`Antwort von ${to}:`) && l.includes('Bytes=')).length;
  };
  return { topo, hosts, ping };
}

describe('Beispiel Drei Subnetze', () => {
  it('besteht aus einem Router, drei Switches und sechs Endgeräten mit /26-Maske', () => {
    const { topo, hosts } = setup();
    expect(topo.devices.filter((d) => d.type === 'router')).toHaveLength(1);
    expect(topo.devices.filter((d) => d.type === 'switch')).toHaveLength(3);
    expect(hosts).toHaveLength(6);
    for (const h of hosts) expect(h.cfg.ports[0].mask).toBe('255.255.255.192');
  });

  it('Ping im selben Subnetz und über den Router in die anderen Subnetze', () => {
    const { ping } = setup();
    expect(ping('192.168.1.10', '192.168.1.11')).toBe(2);
    expect(ping('192.168.1.10', '192.168.1.70')).toBe(2);
    expect(ping('192.168.1.71', '192.168.1.141')).toBe(2);
    expect(ping('192.168.1.140', '192.168.1.11')).toBe(2);
  });
});
