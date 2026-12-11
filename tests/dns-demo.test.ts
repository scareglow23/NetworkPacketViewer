// DNS-Beispiel: drei Clients mit unterschiedlichem DNS-Server.
import { describe, expect, it } from 'vitest';
import { createDnsDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import { t } from '../src/i18n';

function setup() {
  const topo = createDnsDemo();
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const dev = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
  const resolve = (from: string, name: string) => {
    let ip: string | null | undefined;
    dev(from).resolve(name, (x) => (ip = x), 'A');
    engine.runUntilIdle();
    return ip;
  };
  const browse = (from: string, url: string) => {
    let ok = false;
    dev(from).browse(url, (r) => (ok = r.ok));
    engine.runUntilIdle();
    return ok;
  };
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    dev(from).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  return { resolve, browse, ping };
}

describe('DNS-Beispiel', () => {
  it('PC0 (Schul-DNS) findet interne Namen und – per Weiterleitung – Internetnamen', () => {
    const { resolve, browse } = setup();
    expect(resolve('PC0', 'www.schule.lan')).toBe('192.168.1.80');
    expect(resolve('PC0', 'intranet.schule.lan')).toBe('192.168.1.80');
    expect(resolve('PC0', 'www.example.com')).toBe('93.184.216.34');
    expect(browse('PC0', 'www.schule.lan')).toBe(true);
    expect(browse('PC0', 'www.example.com')).toBe(true);
  });

  it('Notebook0 (8.8.8.8) findet Internetnamen, aber nicht www.schule.lan', () => {
    const { resolve, browse } = setup();
    expect(resolve('Notebook0', 'www.example.com')).toBe('93.184.216.34');
    expect(resolve('Notebook0', 'www.schule.lan')).toBeNull();
    expect(browse('Notebook0', 'www.schule.lan')).toBe(false);
    expect(browse('Notebook0', '192.168.1.80')).toBe(true); // per IP klappt es
  });

  it('PC1 (kein DNS-Server): Namen gehen nicht, IP-Adressen schon', () => {
    const { resolve, ping } = setup();
    expect(resolve('PC1', 'www.schule.lan')).toBeNull();
    expect(resolve('PC1', 'www.example.com')).toBeNull();
    expect(ping('PC1', '192.168.1.80')).toBe(2);
    expect(ping('PC1', '8.8.8.8')).toBe(2);
  });

  it('Gerätenamen', () => {
    const topo = createDnsDemo();
    expect(topo.devices.map((d) => d.name)).toEqual(expect.arrayContaining([t('examples.dnsServerName'), t('examples.schoolServer')]));
  });
});
