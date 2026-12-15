import { describe, expect, it } from 'vitest';
import { createDevice, type DeviceType, type Topology } from '../src/model/topology';
import { assignQuickIps, hasNoIp } from '../src/model/quick-ip';

function net(...types: DeviceType[]) {
  const topo: Topology = { devices: [], links: [] };
  const devs = types.map((type, i) => {
    const d = createDevice(type, i * 100, 0, topo);
    topo.devices.push(d);
    return d;
  });
  return { topo, devs };
}

describe('Freie IP aus 192.168.1.0/24', () => {
  it('Endgeräte bekommen fortlaufende Adressen ab .10, statisch mit /24', () => {
    const { topo, devs } = net('pc', 'laptop', 'server');
    const res = assignQuickIps(topo, devs);
    expect(res.map((r) => r.ip)).toEqual(['192.168.1.10', '192.168.1.11', '192.168.1.12']);
    for (const d of devs) {
      expect(d.dhcpClient).toBe(false);
      expect(d.ports[0].mask).toBe('255.255.255.0');
    }
  });

  it('Belegte Adressen werden übersprungen', () => {
    const { topo, devs } = net('pc', 'pc');
    devs[0].ports[0].ip = '192.168.1.10';
    devs[0].dhcpClient = false;
    const res = assignQuickIps(topo, devs);
    expect(res[0].skipped).toBe('already');
    expect(devs[1].ports[0].ip).toBe('192.168.1.11');
  });

  it('Router bekommt .1 auf der ersten freien LAN-Schnittstelle und wird Gateway der Endgeräte', () => {
    const { topo, devs } = net('pc', 'router');
    const [pc, r] = devs;
    assignQuickIps(topo, devs);
    expect(r.ports[0].ip).toBe('192.168.1.1');
    expect(r.ports[2].ip).toBe(''); // WAN bleibt frei
    expect(pc.ports[0].ip).toBe('192.168.1.10');
    expect(pc.gateway).toBe('192.168.1.1');
  });

  it('Aktive DHCP-Bereiche im Netz werden nicht vergeben', () => {
    const { topo, devs } = net('router', 'pc');
    const [r, pc] = devs;
    r.ports[0].ip = '192.168.1.1';
    r.dhcpPool = { ...r.dhcpPool!, enabled: true, start: '192.168.1.10', count: 50 };
    assignQuickIps(topo, [pc]);
    expect(pc.ports[0].ip).toBe('192.168.1.60');
    expect(pc.gateway).toBe('192.168.1.1');
  });

  it('Switches werden ignoriert', () => {
    const { topo, devs } = net('switch');
    expect(assignQuickIps(topo, devs)).toEqual([]);
  });
});

describe('Endgeräte ohne IP-Adresse', () => {
  it('nur statisch eingestellte Endgeräte ohne Adresse zählen; DHCP, feste Adressen (auch aus anderem Netz), Router und Switches nie', () => {
    const { devs } = net('pc', 'pc', 'pc', 'phone', 'router', 'switch');
    const [leer, dhcp, fremd, handy, r0, sw] = devs;
    dhcp.dhcpClient = true;
    dhcp.ports[0].ip = '169.254.12.34'; // DHCP ohne Server: APIPA
    fremd.ports[0].ip = '10.0.0.5';
    handy.dhcpClient = true; // Handys holen ihre Adresse per DHCP
    expect([leer, dhcp, fremd, handy, r0, sw].map(hasNoIp)).toEqual([true, false, false, false, false, false]);
  });

  it('alle Endgeräte ohne Adresse auf einmal: ab .10, Gateway ist der Router im Netz, Router und andere bleiben unverändert', () => {
    const { topo, devs } = net('pc', 'pc', 'router', 'pc', 'router');
    devs[1].ports[0].ip = '10.0.0.5';
    devs[2].ports[0].ip = '192.168.1.1';
    assignQuickIps(topo, topo.devices.filter(hasNoIp));
    expect(devs[4].ports.every((p) => !p.ip)).toBe(true);
    expect(devs[0].ports[0].ip).toBe('192.168.1.10');
    expect(devs[3].ports[0].ip).toBe('192.168.1.11');
    expect(devs[3].gateway).toBe('192.168.1.1');
    expect(devs[1].ports[0].ip).toBe('10.0.0.5');
  });
});
