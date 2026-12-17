// DHCP-Beispielnetz: Alle drei Clients bekommen vom Router eine Adresse aus 192.168.1.100–149.
import { describe, expect, it } from 'vitest';
import { createDhcpDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { sameSubnet } from '../src/net/addr';

describe('DHCP-Beispiel', () => {
  it('PC, Notebook und Handy (per WLAN über den Access Point) bekommen eine Adresse vom Router', () => {
    const topo = createDhcpDemo();
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const hosts = topo.devices.map((d) => engine.device(d.id)).filter((d): d is HostDevice => d instanceof HostDevice);
    expect(hosts).toHaveLength(3);
    const phone = topo.devices.find((d) => d.type === 'phone')!;
    expect(phone.wlan?.ssid).toBe('Schule');
    expect(topo.devices.some((d) => d.type === 'ap')).toBe(true);
    for (const h of hosts) h.renew(() => {}, () => {});
    engine.runUntilIdle();
    const ips = hosts.map((h) => h.cfg.ports[0].ip);
    for (const ip of ips) {
      expect(sameSubnet(ip, '192.168.1.0', '255.255.255.0')).toBe(true);
      const last = Number(ip.split('.')[3]);
      expect(last).toBeGreaterThanOrEqual(100);
      expect(last).toBeLessThan(150);
    }
    expect(new Set(ips).size).toBe(3);
  });
});
