// Regel „Saubere Lösung“ und die Challenge „Fileserver nicht erreichbar“:
// Nur die saubere Reparatur bekommt volle Punkte, Umwege und Basteleien nicht.
import { describe, expect, it } from 'vitest';
import { challengeFolder } from '../src/task/folders';
import { canonDevice, evaluate, score } from '../src/task/checker';
import { getLang, inLang } from '../src/i18n';
import { defaultFirewall, defaultPage, defaultPool6, defaultRemoteAccess, defaultVpn, type Topology } from '../src/model/topology';

const ex = challengeFolder().tasks[0];
const dev = (topo: Topology, name: string) => topo.devices.find((d) => d.name === name)!;
const clean = (topo: Topology) => evaluate(ex.task.checks, topo).find((r) => r.check.type === 'clean')!;
const full = (topo: Topology) => {
  const s = score(evaluate(ex.task.checks, topo));
  return s.points === s.max;
};

describe('Challenge: Fileserver nicht erreichbar', () => {
  it('Startnetz: Fileserver aus anderen Netzen nicht erreichbar, Druckserver schon', () => {
    const r = evaluate(ex.task.checks, ex.task.start);
    expect(r.map((x) => x.ok)).toEqual([false, false, true, false]);
  });

  it('die Rückmeldung verrät im Startnetz nicht, welches Gerät kaputt ist', () => {
    const r = clean(ex.task.start);
    expect(r.ok).toBe(false);
    expect(r.detail).not.toMatch(/Fileserver|file server/i);
  });

  it('saubere Lösung: volle Punkte, auch wenn Geräte verschoben oder umbenannt werden', () => {
    const s = ex.solution();
    dev(s, 'PC-B1').x += 80;
    dev(s, 'Druckserver').name = 'Drucker';
    expect(full(s)).toBe(true);
  });

  it('Unsinn: andere Maske, die zufällig auch funktioniert (/20), ist nicht sauber', () => {
    const s = structuredClone(ex.task.start);
    dev(s, 'Fileserver').ports[0].mask = '255.255.240.0';
    const r = evaluate(ex.task.checks, s);
    expect(r[0].ok).toBe(true); // Ping klappt
    expect(clean(s).ok).toBe(false);
  });

  it('Unsinn: Fileserver ins Buchhaltungsnetz umziehen ist nicht sauber', () => {
    const s = structuredClone(ex.task.start);
    const fs = dev(s, 'Fileserver');
    Object.assign(fs.ports[0], { ip: '192.168.10.50', mask: '255.255.255.0' });
    fs.gateway = '192.168.10.1';
    const l = s.links.find((x) => x.a.device === fs.id || x.b.device === fs.id)!;
    const swB = dev(s, 'SW-Buchhaltung');
    if (l.a.device === fs.id) l.b = { device: swB.id, port: 5 };
    else l.a = { device: swB.id, port: 5 };
    const r = clean(s);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/Verkabelung|cabling/);
  });

  it('Unsinn: zusätzlich am Router oder an PCs geschraubt → Gerät wird genannt', () => {
    const s = ex.solution();
    dev(s, 'R-Firma').routes = [{ network: '192.168.0.0', mask: '255.255.0.0', nextHop: '192.168.100.10' }];
    dev(s, 'PC-B2').dns = '8.8.8.8';
    const r = clean(s);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('R-Firma');
    expect(r.detail).toContain('PC-B2');
  });

  it('Standardwerte, die ein Dialog ausdrücklich einträgt, zählen nicht als Änderung', () => {
    const s = ex.solution();
    const sw = dev(s, 'SW-Server');
    sw.stp = true;
    sw.ports.forEach((p) => Object.assign(p, { mode: 'access', vlan: 1 }));
    dev(s, 'R-Firma').nat = false;
    dev(s, 'R-Firma').routes = [];
    // Router-Dialog geöffnet: leere, ausgeschaltete Bereiche entstehen
    Object.assign(dev(s, 'R-Firma'), {
      dhcpPool: { enabled: false, start: '', count: 50, mask: '255.255.255.0', gateway: '', dns: '' },
      vpn: defaultVpn(),
      remoteAccess: defaultRemoteAccess(),
      firewall: defaultFirewall(),
      dhcp6Pool: defaultPool6(),
      portForwards: [],
    });
    expect(clean(s).ok).toBe(true);
    // Eingeschaltet ist es dagegen eine Änderung
    dev(s, 'R-Firma').firewall!.enabled = true;
    expect(clean(s).ok).toBe(false);
  });

  it('Sprachwechsel: übersetzte Standard-Webseiten der Server zählen nicht als Änderung', () => {
    const s = ex.solution();
    const other = inLang(getLang() === 'de' ? 'en' : 'de', defaultPage);
    expect(dev(s, 'Fileserver').services!.http.page).not.toBe(other);
    for (const d of s.devices) if (d.services) d.services.http.page = other;
    expect(clean(s).ok).toBe(true);
    // eine selbst geschriebene Seite ist dagegen eine Änderung
    dev(s, 'Fileserver').services!.http.page = '<h1>Hallo</h1>';
    expect(clean(s).ok).toBe(false);
  });

  it('per DHCP gelernte Adressen zählen nicht als Änderung', () => {
    const a = structuredClone(dev(ex.task.start, 'PC-B1'));
    a.dhcpClient = true;
    const b = structuredClone(a);
    Object.assign(b.ports[0], { ip: '192.168.10.100', mask: '255.255.255.0' });
    b.gateway = '192.168.10.1';
    expect(canonDevice(b)).toBe(canonDevice(a));
  });
});
