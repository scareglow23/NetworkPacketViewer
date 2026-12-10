// Firewall am Router: Regeln, Standardaktion, stateful, Schnittstelle, NAT.
import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { Engine } from '../src/sim/engine';
import type { BrowseResult, HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import { addrMatches, isValidAddrSpec } from '../src/sim/firewall';
import { inbound } from '../src/ui/osi';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

function net(firewall?: NetworkSpec['devices'][number]['firewall']): NetworkSpec {
  return {
    devices: [
      { name: 'Internet', type: 'internet' },
      {
        name: 'R1',
        type: 'router',
        interfaces: { 'Gi0/0': { ip: '192.168.1.1' }, 'Gi0/1': { ip: '192.168.2.1' }, WAN: { ip: '203.0.113.2' } },
        defaultRoute: '203.0.113.1',
        nat: true,
        firewall,
      },
      { name: 'A', type: 'pc', ip: '192.168.1.10', gateway: '192.168.1.1', dns: '8.8.8.8' },
      { name: 'S', type: 'server', ip: '192.168.2.10', gateway: '192.168.2.1', services: { dhcp: false, dns: false, http: '<h1>Intern</h1>' } },
    ],
    links: [['Internet', 'R1:WAN'], ['R1:Gi0/0', 'A'], ['R1:Gi0/1', 'S']],
  };
}

function setup(spec: NetworkSpec) {
  const { topo, warnings } = specToTopology(spec);
  const engine = new Engine(topo);
  const dev = <T,>(n: string) => engine.device(topo.devices.find((d) => d.name === n)!.id) as T;
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    dev<HostDevice>(from).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return replies(lines);
  };
  const browse = (from: string, url: string) => {
    let r: BrowseResult | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x));
    engine.runUntilIdle();
    return r as BrowseResult | null;
  };
  return { topo, engine, dev, ping, browse, warnings };
}

describe('Firewall', () => {
  it('Adressangaben', () => {
    expect(addrMatches('any', '1.2.3.4')).toBe(true);
    expect(addrMatches('192.168.1.0/24', '192.168.1.77')).toBe(true);
    expect(addrMatches('192.168.1.0/24', '192.168.2.1')).toBe(false);
    expect(addrMatches('10.0.0.5', '10.0.0.5')).toBe(true);
    expect(isValidAddrSpec('192.168.1.0/33')).toBe(false);
  });

  it('ohne Firewall geht alles', () => {
    const { ping, browse } = setup(net());
    expect(ping('A', '192.168.2.10')).toBe(2);
    expect(browse('A', '192.168.2.10')?.ok).toBe(true);
  });

  it('ICMP sperren, HTTP erlauben – erste passende Regel entscheidet', () => {
    const { ping, browse, engine, dev } = setup(
      net({ rules: [{ action: 'deny', proto: 'icmp', dst: '192.168.2.0/24' }, { action: 'allow', proto: 'any' }] }),
    );
    expect(ping('A', '192.168.2.10')).toBe(0);
    expect(browse('A', '192.168.2.10')?.ok).toBe(true);
    expect(engine.log.some((e) => e.dropped?.startsWith('Firewall'))).toBe(true);
    expect(dev<RouterDevice>('R1').fwHits.get(0)).toBeGreaterThan(0);
  });

  it('Standardaktion sperren: nur der Webserver ist erreichbar', () => {
    const { ping, browse } = setup(net({ rules: [{ action: 'allow', proto: 'tcp', dst: '192.168.2.10', port: 80 }], default: 'deny' }));
    expect(browse('A', '192.168.2.10')?.ok).toBe(true); // Antworten kommen dank stateful zurück
    expect(ping('A', '192.168.2.10')).toBe(0);
  });

  it('ohne stateful kommen die Antworten nicht durch', () => {
    const { browse } = setup(net({ rules: [{ action: 'allow', proto: 'tcp', dst: '192.168.2.10', port: 80 }], default: 'deny', stateful: false }));
    expect(browse('A', '192.168.2.10')?.ok).toBe(false);
  });

  it('Eingang WAN sperren – Surfen von innen klappt trotzdem (stateful + NAT)', () => {
    const { ping, browse } = setup(net({ rules: [{ action: 'deny', iface: 'WAN' }] }));
    expect(browse('A', 'www.example.com')?.ok).toBe(true);
    expect(ping('A', '203.0.113.1')).toBe(2);
  });

  it('OSI-Ansicht zeigt das Verwerfen durch die Firewall', () => {
    const { ping, engine, topo } = setup(net({ rules: [{ action: 'deny', proto: 'icmp' }] }));
    ping('A', '192.168.2.10');
    const e = engine.log.find((x) => x.dropped?.startsWith('Firewall'))!;
    const steps = inbound(topo, engine, e.frame!, e.link!.to);
    expect(steps[steps.length - 1]).toMatchObject({ layer: 3, verdict: 'drop' });
    expect(steps[steps.length - 1].text).toContain('Firewall');
  });

  it('Spec-Rundreise', () => {
    const spec = net({ rules: [{ action: 'allow', proto: 'tcp', dst: '192.168.2.10', port: 80, iface: 'Gi0/0' }], default: 'deny' });
    const { warnings, topo } = setup(spec);
    expect(warnings).toEqual([]);
    const back = topologyToSpec(topo).devices.find((d) => d.name === 'R1')!;
    expect(back.firewall).toEqual({ rules: [{ action: 'allow', proto: 'tcp', dst: '192.168.2.10', port: 80, iface: 'Gi0/0' }], default: 'deny' });
  });
});
