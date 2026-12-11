// DMZ-Beispiel: Webserver aus dem Internet erreichbar, LAN geschützt; NAT nur für private Adressen.
import { describe, expect, it } from 'vitest';
import { createDmzDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import { isPrivateIp } from '../src/net/addr';
import { t } from '../src/i18n';

function setup() {
  const topo = createDmzDemo();
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const dev = <T,>(name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as T;
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    dev<HostDevice>(from).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  const browse = (from: string, url: string) => {
    let r: { ok: boolean; html?: string } | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x as { ok: boolean; html?: string }));
    engine.runUntilIdle();
    return r as { ok: boolean; html?: string } | null;
  };
  return { topo, engine, dev, ping, browse };
}

const VISITOR = t('examples.dmzVisitor');
const WEB = t('examples.dmzServer');

describe('DMZ-Beispiel', () => {
  it('Besucher aus dem Internet erreicht den Webserver per HTTP, aber nicht per Ping', () => {
    const { browse, ping } = setup();
    expect(browse(VISITOR, '198.51.100.10')?.ok).toBe(true);
    expect(ping(VISITOR, '198.51.100.10')).toBe(0);
  });

  it('Besucher kommt nicht ins LAN', () => {
    const { ping, browse } = setup();
    expect(ping(VISITOR, '192.168.1.10')).toBe(0);
    expect(browse(VISITOR, '192.168.1.10')?.ok).not.toBe(true);
  });

  it('LAN erreicht Webserver und Internet (NAT)', () => {
    const { ping, browse } = setup();
    expect(ping('PC0', '198.51.100.10')).toBe(2);
    expect(browse('PC0', '198.51.100.10')?.ok).toBe(true);
    expect(ping('PC0', '8.8.8.8')).toBe(2);
    expect(browse('Notebook0', 'www.example.com')?.ok).toBe(true);
  });

  it('Webserver darf nicht ins LAN', () => {
    const { ping, dev } = setup();
    expect(ping(WEB, '192.168.1.10')).toBe(0);
    const hits = dev<RouterDevice>('Router0').fwHits;
    expect(hits.get(1)).toBeGreaterThan(0); // Regel 2 (DMZ → LAN sperren) hat gegriffen
  });

  it('NAT übersetzt nur private Adressen', () => {
    expect(isPrivateIp('192.168.1.10')).toBe(true);
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('172.31.255.1')).toBe(true);
    expect(isPrivateIp('172.32.0.1')).toBe(false);
    expect(isPrivateIp('198.51.100.10')).toBe(false);
    expect(isPrivateIp('203.0.113.50')).toBe(false);
  });
});
