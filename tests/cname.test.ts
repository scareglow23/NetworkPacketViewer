// DNS-CNAME: Alias-Namen werden über die Kette bis zur Adresse aufgelöst (lokal und per Weiterleitung).
import { describe, expect, it } from 'vitest';
import { specToTopology, topologyToSpec, type NetworkSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { lookupDns } from '../src/sim/services';

const net: NetworkSpec = {
  devices: [
    { name: 'R', type: 'router', interfaces: { 'Gi0/0': { ip: '192.168.1.1' }, WAN: { ip: '203.0.113.2' } }, defaultRoute: '203.0.113.1', nat: true },
    {
      name: 'Internet',
      type: 'internet',
      records: [
        { name: 'ftp1.firma.example', ip: '203.0.113.21' },
        { name: 'ftp.firma.example', ip: '', cname: 'ftp1.firma.example' },
        { name: 'www.example.com', ip: '93.184.216.34' },
      ],
    },
    { name: 'SW', type: 'switch' },
    {
      name: 'DNS',
      type: 'server',
      ip: '192.168.1.53',
      gateway: '192.168.1.1',
      dns: '8.8.8.8',
      services: {
        dns: [
          { name: 'intranet.schule.lan', ip: '192.168.1.80' },
          { name: 'wiki.schule.lan', ip: '', cname: 'intranet.schule.lan' },
          { name: 'extern.schule.lan', ip: '', cname: 'www.example.com' },
        ],
        http: false,
      },
    },
    { name: 'PC', type: 'pc', ip: '192.168.1.10', gateway: '192.168.1.1', dns: '192.168.1.53' },
  ],
  links: [['R:WAN', 'Internet'], ['R:Gi0/0', 'SW'], ['DNS', 'SW'], ['PC', 'SW']],
};

describe('DNS CNAME', () => {
  it('folgt Ketten und erkennt Schleifen', () => {
    const recs = [
      { name: 'a', ip: '', cname: 'b' },
      { name: 'b', ip: '', cname: 'c' },
      { name: 'c', ip: '10.0.0.1' },
      { name: 'x', ip: '', cname: 'y' },
      { name: 'y', ip: '', cname: 'x' },
    ];
    expect(lookupDns(recs, 'a')).toEqual({ answer: '10.0.0.1', chain: ['b', 'c'] });
    expect(lookupDns(recs, 'x').answer).toBeNull();
    expect(lookupDns([{ name: 'a', ip: '', cname: 'fremd.de' }], 'a')).toEqual({ answer: null, chain: ['fremd.de'], pending: 'fremd.de' });
  });

  it('nslookup zeigt kanonischen Namen und Alias – lokal, über Weiterleitung und im Internet', () => {
    const { topo, warnings } = specToTopology(net);
    expect(warnings).toEqual([]);
    const r = runCommands(topo, [
      { device: 'PC', command: 'nslookup wiki.schule.lan' },
      { device: 'PC', command: 'nslookup extern.schule.lan' },
      { device: 'PC', command: 'nslookup ftp.firma.example' },
      { device: 'PC', command: 'ping -n 1 ftp.firma.example' },
    ]);
    const out = r.results.map((x) => x.output.join('\n'));
    expect(out[0]).toMatch(/Name:\s+intranet\.schule\.lan/);
    expect(out[0]).toMatch(/Address:\s+192\.168\.1\.80/);
    expect(out[0]).toMatch(/Aliases:\s+wiki\.schule\.lan/);
    expect(out[1]).toMatch(/Name:\s+www\.example\.com/);
    expect(out[1]).toMatch(/93\.184\.216\.34/);
    expect(out[2]).toMatch(/Name:\s+ftp1\.firma\.example/);
    expect(out[2]).toMatch(/Aliases:\s+ftp\.firma\.example/);
    expect(out[3]).toMatch(/203\.0\.113\.21/);
  });

  it('bleibt beim Speichern im vereinfachten Format erhalten', () => {
    const { topo } = specToTopology(net);
    const again = specToTopology(topologyToSpec(topo)).topo;
    const dns = again.devices.find((d) => d.name === 'DNS')!;
    expect(dns.services?.dns.records.find((x) => x.name === 'wiki.schule.lan')?.cname).toBe('intranet.schule.lan');
  });
});
