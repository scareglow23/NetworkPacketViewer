// DMZ mit Destination NAT: Webserver mit privater Adresse, erreichbar nur über die WAN-Adresse des Routers (Portweiterleitung).
import { describe, expect, it } from 'vitest';
import { createDmzNatDemo, DNAT_HOST } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { t } from '../src/i18n';

function setup() {
  const topo = createDmzNatDemo();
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
    let r: { ok: boolean; body?: string; ip?: string } | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x as { ok: boolean; body?: string; ip?: string }));
    engine.runUntilIdle();
    return r as { ok: boolean; body?: string; ip?: string } | null;
  };
  return { topo, engine, dev, ping, browse };
}

const VISITOR = t('examples.dmzVisitor');
const WEB = t('examples.dmzServer');

describe('DMZ mit Destination NAT', () => {
  it('Besucher erreicht den Webserver über den öffentlichen Namen bzw. die WAN-Adresse', () => {
    const { browse } = setup();
    const byName = browse(VISITOR, DNAT_HOST);
    expect(byName?.ok).toBe(true);
    expect(byName?.ip).toBe('203.0.113.2');
    expect(byName?.body).toContain('172.16.0.10');
    expect(browse(VISITOR, '203.0.113.2')?.ok).toBe(true);
  });

  it('Die Antwort des Servers kommt mit der WAN-Adresse als Absender beim Besucher an', () => {
    const { browse, engine, topo } = setup();
    browse(VISITOR, '203.0.113.2');
    const visitorName = topo.devices.find((d) => d.name === VISITOR)!.name;
    const http = engine.log.filter((e) => e.at === visitorName && e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'TCP');
    expect(http.length).toBeGreaterThan(0);
    for (const e of http) {
      const p = e.frame!.payload as { src: string; payload: { srcPort: number } };
      expect(p.src).toBe('203.0.113.2');
      expect(p.payload.srcPort).toBe(80);
    }
  });

  it('Die private Adresse des Servers ist aus dem Internet nicht erreichbar, Ping an den Server auch nicht', () => {
    const { browse, ping } = setup();
    expect(browse(VISITOR, '172.16.0.10')?.ok).not.toBe(true);
    expect(ping(VISITOR, '172.16.0.10')).toBe(0);
  });

  it('Nur der weitergeleitete Port geht durch: kein Ping an die WAN-Adresse, andere Ports und das LAN gesperrt', () => {
    const { ping, browse } = setup();
    expect(ping(VISITOR, '203.0.113.2')).toBe(0); // Firewall: Standard „verwerfen“ gilt auch für den Router selbst
    expect(browse(VISITOR, '203.0.113.2:8080')?.ok).not.toBe(true);
    expect(ping(VISITOR, '192.168.1.10')).toBe(0);
  });

  it('NAT-Tabelle zeigt die statische Weiterleitung und die Verbindung des Besuchers', () => {
    const { browse, dev } = setup();
    browse(VISITOR, '203.0.113.2');
    const r = dev<RouterDevice>('Router0');
    const nat = r.status().find((s) => s.rows.some((row) => row[0].startsWith('TCP (')));
    expect(nat).toBeDefined();
    const rows = nat!.rows.map((row) => row.join(' | '));
    expect(rows.some((x) => x.includes('172.16.0.10:80') && x.includes('203.0.113.2:80') && x.includes('203.0.113.50:'))).toBe(true);
    const show = r.show('ip nat translations')!.join('\n');
    expect(show).toMatch(/tcp\s+203\.0\.113\.2:80\s+172\.16\.0\.10:80\s+---/);
  });

  it('LAN erreicht Webserver (intern) und Internet; der Webserver darf nicht ins LAN', () => {
    const { ping, browse } = setup();
    expect(browse('PC0', '172.16.0.10')?.ok).toBe(true);
    expect(ping('PC0', '8.8.8.8')).toBe(2);
    expect(ping(WEB, '192.168.1.10')).toBe(0);
  });

  it('Spec behält die Portweiterleitung', () => {
    const spec = topologyToSpec(createDmzNatDemo());
    const r = spec.devices.find((d: { name: string }) => d.name === 'Router0')!;
    expect(r.portForwards).toEqual([{ proto: 'tcp', port: 80, to: '172.16.0.10:80' }]);
    const back = specToTopology(spec).topo;
    expect(back.devices.find((d) => d.name === 'Router0')!.portForwards).toEqual([{ proto: 'tcp', port: 80, insideIp: '172.16.0.10', insidePort: 80 }]);
  });
});
