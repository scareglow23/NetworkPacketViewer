import { describe, expect, it } from 'vitest';
import { createExample, createStarter } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { SwitchDevice } from '../src/sim/devices/switch';
import { RouterDevice } from '../src/sim/devices/router';
import type { BrowseResult } from '../src/sim/devices/host';
import { isReply } from '../src/net/packets';

function setup() {
  const topo = createExample();
  const engine = new Engine(topo);
  const dev = (name: string) => {
    const cfg = topo.devices.find((d) => d.name === name);
    if (!cfg) throw new Error(`Gerät ${name} fehlt`);
    const d = engine.device(cfg.id);
    if (!d) throw new Error(`Simulationsgerät ${name} fehlt`);
    return d;
  };
  const host = (name: string) => dev(name) as HostDevice;
  return { topo, engine, dev, host };
}

function run(engine: Engine, start: (print: (l: string) => void, done: () => void) => void) {
  const lines: string[] = [];
  let finished = false;
  start(
    (l) => lines.push(l),
    () => {
      finished = true;
    },
  );
  engine.runUntilIdle();
  return { lines, finished };
}

const replies = (lines: string[], from: string) => lines.filter((l) => l.startsWith(`Antwort von ${from}:`) && l.includes('Bytes=')).length;

function browse(engine: Engine, h: HostDevice, url: string): BrowseResult {
  let result: BrowseResult | null = null;
  h.browse(url, (r) => {
    result = r;
  });
  engine.runUntilIdle();
  if (!result) throw new Error('Browser hat nicht geantwortet');
  return result;
}

describe('Ethernet / ARP / IP', () => {
  it('PC pingt den Server im selben Netz', () => {
    const { engine, host } = setup();
    const r = run(engine, (p, d) => host('PC0').ping('192.168.1.10', p, d));
    expect(r.finished).toBe(true);
    expect(replies(r.lines, '192.168.1.10')).toBe(4);
  });

  it('Anfrage und Antwort werden unterschieden (für die Darstellung)', () => {
    const { engine, host } = setup();
    run(engine, (p, d) => host('PC0').ping('192.168.1.10', p, d, 1));
    const icmp = engine.log.filter((e) => e.proto === 'ICMP' && e.frame);
    expect(icmp.some((e) => !isReply(e.frame!))).toBe(true); // Echo-Anfrage
    expect(icmp.some((e) => isReply(e.frame!))).toBe(true); // Echo-Antwort
    const arp = engine.log.filter((e) => e.proto === 'ARP' && e.frame);
    expect(arp.map((e) => isReply(e.frame!))).toContain(true);
  });

  it('füllt ARP-Tabelle und MAC-Tabelle', () => {
    const { engine, host, dev } = setup();
    run(engine, (p, d) => host('PC0').ping('192.168.1.10', p, d));
    expect(host('PC0').arp.has('192.168.1.10')).toBe(true);
    expect(host('Server0').arp.has('192.168.1.20')).toBe(true);
    expect((dev('Switch0') as SwitchDevice).macTable.size).toBeGreaterThanOrEqual(2);
  });

  it('PC pingt das Gateway und die WAN-Adresse des Routers', () => {
    const { engine, host } = setup();
    let r = run(engine, (p, d) => host('PC0').ping('192.168.1.1', p, d));
    expect(replies(r.lines, '192.168.1.1')).toBe(4);
    r = run(engine, (p, d) => host('PC0').ping('203.0.113.2', p, d));
    expect(replies(r.lines, '203.0.113.2')).toBe(4);
  });

  it('falsches Gateway → Zeitüberschreitung', () => {
    const { engine, host } = setup();
    host('PC0').cfg.gateway = '192.168.1.254';
    const r = run(engine, (p, d) => host('PC0').ping('203.0.113.1', p, d));
    expect(r.finished).toBe(true);
    expect(replies(r.lines, '203.0.113.1')).toBe(0);
    expect(r.lines.filter((l) => l.includes('Zeitüberschreitung')).length).toBe(4);
  });

  it('Ping an eine Adresse außerhalb des Netzes ohne Gateway → Fehler', () => {
    const { engine, host } = setup();
    host('PC0').cfg.gateway = '';
    const r = run(engine, (p, d) => host('PC0').ping('8.8.8.8', p, d, 1));
    expect(r.lines.some((l) => l.includes('Keine Route'))).toBe(true);
  });
});

describe('Startnetz', () => {
  it('ist klein, läuft beim Öffnen nicht los und alle erreichen sich', () => {
    const topo = createStarter();
    expect(topo.devices.filter((d) => d.type === 'switch')).toHaveLength(1);
    expect(topo.devices.filter((d) => d.type !== 'switch')).toHaveLength(3);
    const engine = new Engine(topo);
    engine.runUntilIdle();
    expect(engine.log).toHaveLength(0); // kein DHCP, kein STP – nichts fliegt von selbst
    const pc = engine.device(topo.devices.find((d) => d.type === 'pc')!.id) as HostDevice;
    const lines: string[] = [];
    pc.ping('192.168.1.12', (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    expect(lines.filter((l) => l.includes('Bytes=')).length).toBe(2);
  });
});

describe('DHCP', () => {
  it('Notebook und Handy erhalten verschiedene Adressen vom Router', () => {
    const { engine, host } = setup();
    const nb = host('Notebook0');
    const ph = host('Handy0');
    const r1 = run(engine, (p, d) => nb.renew(p, d));
    const r2 = run(engine, (p, d) => ph.renew(p, d));
    expect(r1.finished && r2.finished).toBe(true);
    expect(nb.ip).toMatch(/^192\.168\.1\.1\d\d$/);
    expect(ph.ip).toMatch(/^192\.168\.1\.1\d\d$/);
    expect(nb.ip).not.toBe(ph.ip);
    expect(nb.cfg.gateway).toBe('192.168.1.1');
    expect(nb.cfg.dns).toBe('192.168.1.10');
  });

  it('ohne DHCP-Server → APIPA-Adresse 169.254.x.y/16', () => {
    const { engine, host, dev } = setup();
    const router = dev('Router0') as RouterDevice;
    if (router.cfg.dhcpPool) router.cfg.dhcpPool.enabled = false;
    const nb = host('Notebook0');
    const r = run(engine, (p, d) => nb.renew(p, d));
    expect(r.finished).toBe(true);
    expect(nb.ip).toMatch(/^169\.254\.\d+\.\d+$/);
    expect(nb.cfg.ports[0].mask).toBe('255.255.0.0');
    expect(nb.cfg.gateway).toBe('');
    expect(r.lines.some((l) => l.includes('APIPA'))).toBe(true);
    expect(nb.ipconfigLines().some((l) => l.includes('Autokonfiguration'))).toBe(true);
  });

  it('zwei APIPA-Geräte erreichen sich, das Internet nicht', () => {
    const { engine, host, dev } = setup();
    const router = dev('Router0') as RouterDevice;
    if (router.cfg.dhcpPool) router.cfg.dhcpPool.enabled = false;
    const nb = host('Notebook0');
    const ph = host('Handy0');
    run(engine, (p, d) => nb.renew(p, d));
    run(engine, (p, d) => ph.renew(p, d));
    expect(nb.ip).not.toBe(ph.ip);
    let r = run(engine, (p, d) => nb.ping(ph.ip, p, d, 2));
    expect(replies(r.lines, ph.ip)).toBe(2);
    r = run(engine, (p, d) => nb.ping('203.0.113.1', p, d, 1));
    expect(replies(r.lines, '203.0.113.1')).toBe(0);
  });
});

describe('DNS und HTTP', () => {
  it('nslookup für einen lokalen Namen', () => {
    const { engine, host } = setup();
    const r = run(engine, (p, d) => host('PC0').nslookup('www.schule.lan', p, d));
    expect(r.lines).toContain('Address: 192.168.1.10');
  });

  it('Browser lädt die Seite des Schulservers', () => {
    const { engine, host } = setup();
    const res = browse(engine, host('PC0'), 'www.schule.lan');
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.body).toContain('Schulserver');
  });

  it('Webserver aus → Verbindung abgelehnt', () => {
    const { engine, host } = setup();
    const srv = host('Server0');
    if (srv.cfg.services) srv.cfg.services.http.enabled = false;
    const res = browse(engine, host('PC0'), '192.168.1.10');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('abgelehnt');
  });
});

describe('Internet über NAT', () => {
  it('Ping auf www.example.com (DNS-Weiterleitung + NAT)', () => {
    const { engine, host } = setup();
    const r = run(engine, (p, d) => host('PC0').ping('www.example.com', p, d));
    expect(replies(r.lines, '93.184.216.34')).toBe(4);
  });

  it('Browser lädt eine Seite aus dem Internet', () => {
    const { engine, host } = setup();
    const res = browse(engine, host('PC0'), 'http://www.example.com/');
    expect(res.ok).toBe(true);
    expect(res.body).toContain('www.example.com');
  });

  it('ohne NAT kommt keine Antwort zurück', () => {
    const { engine, host, dev } = setup();
    (dev('Router0') as RouterDevice).cfg.nat = false;
    const r = run(engine, (p, d) => host('PC0').ping('93.184.216.34', p, d));
    expect(replies(r.lines, '93.184.216.34')).toBe(0);
    expect(engine.log.some((e) => e.info.includes('Private Adressen'))).toBe(true);
  });

  it('tracert zeigt Router und Ziel', () => {
    const { engine, host } = setup();
    const r = run(engine, (p, d) => host('PC0').tracert('93.184.216.34', p, d));
    const hops = r.lines.filter((l) => /^\s+\d+\s/.test(l));
    expect(hops.length).toBe(2);
    expect(hops[0]).toContain('192.168.1.1');
    expect(hops[1]).toContain('93.184.216.34');
  });

  it('DHCP-Client erreicht das Internet', () => {
    const { engine, host } = setup();
    const nb = host('Notebook0');
    run(engine, (p, d) => nb.renew(p, d));
    const res = browse(engine, nb, 'www.beispiel.de');
    expect(res.ok).toBe(true);
  });
});
