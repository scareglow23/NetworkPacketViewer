// Beispiel Firmennetz mit Layer-3-Core: die fertige Konfiguration muss in der Simulation funktionieren.
import { describe, expect, it } from 'vitest';
import { createFirmennetzDemo } from '../src/model/example';
import { runCommands } from '../src/sim/headless';

const replies = (out: string[]) => out.filter((l) => l.includes('Bytes=')).length;

describe('Beispiel Firmennetz', () => {
  const topo = createFirmennetzDemo();
  const r = runCommands(topo, [
    { device: 'Verwaltung-EG', command: 'ipconfig' },
    { device: 'Forschung-1.OG', command: 'ipconfig' },
    { device: 'Labor-2.OG', command: 'ipconfig' },
    { device: 'Marketing-1.OG', command: 'ipconfig' },
    { device: 'IT-PC1', command: 'ipconfig' },
    { device: 'Verwaltung-EG', command: 'ping -n 1 10.0.0.10' },
    { device: 'Marketing-2.OG', command: 'tracert 8.8.8.8' },
    { device: 'Labor-EG', command: 'nslookup ftp.firma.example' },
    { device: 'Forschung-EG', command: 'ping -n 1 www.firma.example' },
    { device: 'Core-Switch', command: 'status' },
    { device: 'Marketing-2.OG', command: 'tracert -d 8.8.8.8' },
    { device: 'Marketing-2.OG', command: 'tracert www.example.com' },
  ]);
  const out = r.results.map((x) => x.output.join('\n'));

  it('alle VLANs bekommen per DHCP-Relay eine Adresse aus ihrem Netz', () => {
    expect(out[0]).toMatch(/172\.16\.0\.\d+/);
    expect(out[0]).toMatch(/172\.19\.255\.254/); // Gateway VLAN 10
    expect(out[1]).toMatch(/172\.20\.0\.\d+/);
    expect(out[2]).toMatch(/172\.24\.0\.\d+/);
    expect(out[3]).toMatch(/172\.28\.0\.\d+/);
    expect(out[4]).toMatch(/10\.0\.1\.\d+/);
  });

  it('routet zwischen den VLANs und über Core-Switch und Router (NAT) ins Internet', () => {
    expect(replies(r.results[5].output)).toBe(1);
    const hops = r.results[6].output.filter((l) => /^\s+\d+\s/.test(l)).map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""));
    expect(hops).toEqual(['172.31.255.254', '192.168.250.2', '8.8.8.8']);
    expect(replies(r.results[8].output)).toBe(1);
  });

  it('CNAME ftp.firma.example zeigt auf ftp1.firma.example', () => {
    expect(out[7]).toMatch(/Name:\s+ftp1\.firma\.example/);
    expect(out[7]).toMatch(/203\.0\.113\.21/);
    expect(out[7]).toMatch(/Aliases:\s+ftp\.firma\.example/);
  });

  it('Core-Switch: Default-Route zum Router, Trunks an Port 1–3', () => {
    expect(out[9]).toMatch(/S\* \| 0\.0\.0\.0\/0 \| 192\.168\.250\.2/);
    expect(out[9]).toMatch(/Gi0\/1 \(erlaubt/);
    expect(out[9]).toMatch(/Gi0\/3 \(erlaubt/);
  });

  it('tracert zeigt zu jedem Hop den Gerätenamen (wie die Namensauflösung bei Windows), -d nur Adressen', () => {
    expect(out[6]).toMatch(/Core-Switch \[172\.31\.255\.254\]/);
    expect(out[6]).toMatch(/Router0 \[192\.168\.250\.2\]/);
    expect(out[10]).not.toMatch(/Core-Switch/);
    expect(out[10]).toMatch(/ms\s+172\.31\.255\.254/);
    expect(out[11]).toMatch(/Routenverfolgung zu www\.example\.com \[93\.184\.216\.34\]/);
    expect(out[11]).toMatch(/www\.example\.com \[93\.184\.216\.34\]\s*$/m);
  });
});
