// IPv6 Stufe 2: DNS (AAAA), HTTP über IPv6, DHCPv6 (stateful/stateless), IPv6 ins Internet.
import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { Engine } from '../src/sim/engine';
import type { BrowseResult, HostDevice } from '../src/sim/devices/host';
import { PUBLIC_DNS6 } from '../src/sim/devices/internet';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

function setup(spec: NetworkSpec) {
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
  const nslookup = (h: HostDevice, name: string) => {
    const lines: string[] = [];
    h.nslookup(name, (l) => lines.push(l), () => {});
    engine.runUntilIdle();
    return lines.join('\n');
  };
  const browse = (h: HostDevice, url: string) => {
    let r: BrowseResult | null = null;
    h.browse(url, (x) => (r = x));
    engine.runUntilIdle();
    return r as BrowseResult | null;
  };
  return { topo, engine, host, ping, nslookup, browse, warnings };
}

/** Ein Netz, nur IPv6: Server mit DNS (AAAA) und Webseite, PC ohne IPv4 */
const lan6: NetworkSpec = {
  ipv6: true,
  devices: [
    { name: 'R1', type: 'router', interfaces: { 'Gi0/0': { ip6: '2001:db8:1::1/64', ra: true } } },
    { name: 'SW1', type: 'switch' },
    {
      name: 'S1',
      type: 'server',
      ip6: '2001:db8:1::10/64',
      gateway6: '2001:db8:1::1',
      services: { dhcp: false, dns: [{ name: 'www.schule.lan', ip: '2001:db8:1::10' }], http: '<h1>Schule</h1>' },
    },
    { name: 'PC1', type: 'pc', dns6: '2001:db8:1::10' },
  ],
  links: [['R1:Gi0/0', 'SW1'], ['S1', 'SW1'], ['PC1', 'SW1']],
};

describe('IPv6 – DNS und HTTP', () => {
  it('nslookup liefert den AAAA-Eintrag über einen IPv6-DNS-Server', () => {
    const { host, nslookup, engine, warnings } = setup(lan6);
    expect(warnings).toEqual([]);
    const start = engine.log.length;
    const out = nslookup(host('PC1'), 'www.schule.lan');
    expect(out).toContain('2001:db8:1::10');
    const dns = engine.log.slice(start).filter((e) => e.proto === 'DNS');
    expect(dns.some((e) => e.info.includes('AAAA'))).toBe(true);
    expect(dns.every((e) => e.frame?.payload.kind === 'IPv6')).toBe(true);
  });

  it('Ping per Name auf eine reine IPv6-Adresse', () => {
    const { host, ping } = setup(lan6);
    expect(replies(ping(host('PC1'), 'www.schule.lan'))).toBe(2);
  });

  it('Webseite über IPv6 (Name und [Adresse])', () => {
    const { host, browse } = setup(lan6);
    const r = browse(host('PC1'), 'www.schule.lan');
    expect(r?.ok).toBe(true);
    expect(r?.body).toContain('Schule');
    const r2 = browse(host('PC1'), 'http://[2001:db8:1::10]/');
    expect(r2?.ok).toBe(true);
  });

  it('Dual-Stack: nslookup zeigt A und AAAA', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(lan6));
    const s1 = spec.devices.find((d) => d.name === 'S1')!;
    s1.ip = '192.168.1.10';
    s1.services!.dns = [
      { name: 'www.schule.lan', ip: '192.168.1.10' },
      { name: 'www.schule.lan', ip: '2001:db8:1::10' },
    ];
    const pc = spec.devices.find((d) => d.name === 'PC1')!;
    pc.ip = '192.168.1.20';
    pc.dns = '192.168.1.10';
    const { host, nslookup } = setup(spec);
    const out = nslookup(host('PC1'), 'www.schule.lan');
    expect(out).toContain('192.168.1.10');
    expect(out).toContain('2001:db8:1::10');
  });
});

describe('DHCPv6', () => {
  it('stateful: RA mit M-Flag → Adresse und DNS vom DHCPv6-Server des Routers', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(lan6));
    const r1 = spec.devices.find((d) => d.name === 'R1')!;
    r1.interfaces!['Gi0/0'].ra = 'dhcp6';
    r1.dhcp6Pool = { prefix: '2001:db8:1::/64', start: '100', count: 10, dns: '2001:db8:1::10' };
    delete spec.devices.find((d) => d.name === 'PC1')!.dns6;
    const { host, engine, nslookup } = setup(spec);
    const pc = host('PC1');
    expect(pc.cfg.ports[0].ip6).toBe('2001:db8:1::100');
    expect(pc.cfg.dns6).toBe('2001:db8:1::10');
    const ops = engine.log.filter((e) => e.proto === 'DHCPv6').map((e) => e.info);
    for (const op of ['SOLICIT', 'ADVERTISE', 'REQUEST', 'REPLY']) expect(ops.some((i) => i.includes(op))).toBe(true);
    expect(nslookup(pc, 'www.schule.lan')).toContain('2001:db8:1::10');
  });

  it('stateless: RA mit O-Flag → SLAAC-Adresse, DNS vom DHCPv6-Server (Server)', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(lan6));
    spec.devices.find((d) => d.name === 'R1')!.interfaces!['Gi0/0'].ra = 'slaac-dhcp6';
    spec.devices.find((d) => d.name === 'S1')!.services!.dhcp6 = { prefix: '2001:db8:1::/64', dns: '2001:db8:1::10' };
    delete spec.devices.find((d) => d.name === 'PC1')!.dns6;
    const { host, engine } = setup(spec);
    const pc = host('PC1');
    expect(pc.cfg.ports[0].ip6).toMatch(/^2001:db8:1:0:/);
    expect(pc.cfg.dns6).toBe('2001:db8:1::10');
    const ops = engine.log.filter((e) => e.proto === 'DHCPv6').map((e) => e.info);
    expect(ops.some((i) => i.includes('INFORMATION-REQUEST'))).toBe(true);
    expect(ops.some((i) => i.includes('SOLICIT'))).toBe(false);
  });

  it('zwei Clients bekommen verschiedene Adressen', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(lan6));
    const r1 = spec.devices.find((d) => d.name === 'R1')!;
    r1.interfaces!['Gi0/0'].ra = 'dhcp6';
    r1.dhcp6Pool = { prefix: '2001:db8:1::/64', start: '100', count: 10 };
    spec.devices.push({ name: 'PC2', type: 'laptop' });
    spec.links!.push(['PC2', 'SW1']);
    const { host } = setup(spec);
    const a = host('PC1').cfg.ports[0].ip6;
    const b = host('PC2').cfg.ports[0].ip6;
    expect(a).toMatch(/^2001:db8:1::10[0-9]$/);
    expect(b).toMatch(/^2001:db8:1::10[0-9]$/);
    expect(a).not.toBe(b);
  });

  it('Spec-Rundreise behält RA-Modus und DHCPv6-Bereich', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(lan6));
    const r1 = spec.devices.find((d) => d.name === 'R1')!;
    r1.interfaces!['Gi0/0'].ra = 'dhcp6';
    r1.dhcp6Pool = { prefix: '2001:db8:1::/64', start: '200', count: 5, dns: '2001:db8:1::10' };
    const back = topologyToSpec(specToTopology(spec).topo);
    const r = back.devices.find((d) => d.name === 'R1')!;
    expect(r.interfaces!['Gi0/0'].ra).toBe('dhcp6');
    expect(r.dhcp6Pool).toMatchObject({ prefix: '2001:db8:1::/64', start: '200', count: 5 });
  });
});

describe('IPv6 ins Internet', () => {
  const inet6: NetworkSpec = {
    ipv6: true,
    devices: [
      { name: 'Internet', type: 'internet' },
      {
        name: 'R1',
        type: 'router',
        interfaces: { 'Gi0/0': { ip6: '2001:db8:1::1/64', ra: true }, WAN: { ip6: '2001:db8:ffff::2/64' } },
        routes6: [{ prefix: '::/0', nextHop: '2001:db8:ffff::1' }],
      },
      { name: 'SW1', type: 'switch' },
      { name: 'PC1', type: 'pc', dns6: PUBLIC_DNS6 },
    ],
    links: [['Internet', 'R1:WAN'], ['R1:Gi0/0', 'SW1'], ['PC1', 'SW1']],
  };

  it('Ping und Webseite ohne NAT, Name per AAAA aufgelöst', () => {
    const { host, ping, browse, warnings } = setup(inet6);
    expect(warnings).toEqual([]);
    expect(replies(ping(host('PC1'), '2001:db8:ffff::1'))).toBe(2);
    expect(replies(ping(host('PC1'), 'www.example.com'))).toBe(2);
    const r = browse(host('PC1'), 'www.example.com');
    expect(r?.ok).toBe(true);
    expect(r?.body).toContain('IPv6');
  });

  it('ohne Default-Route geht nichts raus', () => {
    const spec: NetworkSpec = JSON.parse(JSON.stringify(inet6));
    delete spec.devices.find((d) => d.name === 'R1')!.routes6;
    const { host, ping } = setup(spec);
    expect(replies(ping(host('PC1'), '2001:db8:cafe::34'))).toBe(0);
  });
});
