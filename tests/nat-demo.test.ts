// Beispielnetz „NAT und PAT nachvollziehen“: drei Clients teilen sich eine öffentliche Adresse;
// der Server im Internet zeigt, mit welcher Adresse und welchem Port die Anfrage ankommt.
import { describe, expect, it } from 'vitest';
import { createNatDemo, NAT_SERVER_HOST } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import { t } from '../src/i18n';

function setup(nat = true) {
  const topo = createNatDemo();
  topo.devices.find((d) => d.type === 'router')!.nat = nat;
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const dev = <T,>(name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as T;
  const browse = (from: string, url: string) => {
    let r: { ok: boolean; body?: string } | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x as { ok: boolean; body?: string }));
    engine.runUntilIdle();
    return r as { ok: boolean; body?: string } | null;
  };
  const ping = (from: string, to: string) => {
    const lines: string[] = [];
    dev<HostDevice>(from).ping(to, (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  return { topo, engine, dev, browse, ping };
}

const CLIENTS = ['PC0', 'PC1', 'Notebook0'];

describe('NAT und PAT nachvollziehen', () => {
  it('alle Clients kommen beim Server mit der WAN-Adresse, aber verschiedenen Ports an', () => {
    const { browse, dev } = setup();
    const seen = CLIENTS.map((c) => {
      const r = browse(c, NAT_SERVER_HOST);
      expect(r?.ok, c).toBe(true);
      const m = /(\d+\.\d+\.\d+\.\d+) : (\d+)/.exec(r!.body!.replace(/<[^>]+>/g, ''));
      expect(m, r!.body).not.toBeNull();
      return { ip: m![1], port: Number(m![2]) };
    });
    expect(seen.every((s) => s.ip === '203.0.113.2')).toBe(true);
    expect(new Set(seen.map((s) => s.port)).size).toBe(3);
    // Port-Erhaltung: Der erste Client behält seinen Quellport, die anderen bekommen den nächsten freien
    expect(seen.map((s) => s.port)).toEqual([49153, 49154, 49155]);
    // In der NAT-Tabelle stehen dieselben Ports mit den privaten Adressen
    const out = dev<RouterDevice>('Router0').show('ip nat translations');
    const lines = out!.join('\n');
    // Jeder vom Server gesehene Port steht als Inside global in der Tabelle, innen alle mit demselben Quellport
    for (const s of seen) expect(lines).toContain(`203.0.113.2:${s.port}`);
    for (const ip of ['192.168.1.10', '192.168.1.11', '192.168.1.12']) expect(lines).toContain(`${ip}:49153`);
  });

  it('ohne NAT kommt die Antwort aus dem Internet nicht zurück', () => {
    expect(setup(true).ping('PC0', '8.8.8.8')).toBe(2);
    expect(setup(false).ping('PC0', '8.8.8.8')).toBe(0);
    expect(setup(false).browse('PC1', NAT_SERVER_HOST)?.ok).not.toBe(true);
  });

  it('Notizen und Bereiche sind im Netzplan', () => {
    const { topo } = setup();
    expect(topo.notes?.map((n) => n.text)).toContain(t('examples.nat.todo'));
  });
});
