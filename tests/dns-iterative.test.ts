// Iteratives DNS (Beispiel mit Webservern): Resolver fragt Root, TLD und autoritativen Server nacheinander (mit Cache).
import { describe, expect, it } from 'vitest';
import { createIterativeDnsWebDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { ServerDevice } from '../src/sim/devices/server';
import type { DnsMessage, Frame } from '../src/net/packets';
import { t } from '../src/i18n';
import { runCommands } from '../src/sim/headless';

function setup(change?: (topo: ReturnType<typeof createIterativeDnsWebDemo>) => void) {
  const topo = createIterativeDnsWebDemo();
  change?.(topo);
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const byName = (name: string) => topo.devices.find((d) => d.name === name)!;
  const dev = (name: string) => engine.device(byName(name).id) as HostDevice;
  /** Alle DNS-Anfragen, die der Resolver verschickt (Ziel-IP + Name), in Reihenfolge */
  const queries: { dst: string; name: string; rd?: boolean }[] = [];
  const replies: { src: string; msg: DnsMessage }[] = [];
  const seen = new Set<string>();
  const resolverIp = '192.168.1.53';
  const watch = (f: Frame) => {
    const p = f.payload;
    if (p.kind !== 'IPv4' || p.payload.kind !== 'UDP' || p.payload.payload.kind !== 'DNS') return;
    const m = p.payload.payload;
    // dasselbe Paket wird auf jedem Hop gesehen: nur einmal zählen
    const key = `${p.src}|${p.dst}|${m.id}|${m.response}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (!m.response && p.src === resolverIp) queries.push({ dst: p.dst, name: m.name, rd: m.rd });
    if (m.response && p.dst === resolverIp) replies.push({ src: p.src, msg: m });
  };
  const resolve = (from: string, name: string) => {
    let ip: string | null | undefined;
    let chain: string[] | undefined;
    queries.length = 0;
    replies.length = 0;
    seen.clear();
    const before = engine.log.length;
    dev(from).resolve(name, (x, c) => ((ip = x), (chain = c)), 'A');
    engine.runUntilIdle();
    for (const e of engine.log.slice(before)) if (e.frame) watch(e.frame);
    return { ip, chain };
  };
  return { engine, topo, dev, byName, resolve, queries, replies };
}

const ROOT = '198.51.100.10';
const TLD_DE = '198.51.100.20';
const TLD_COM = '198.51.100.21';
const AUTH_BSP = '198.51.100.30';
const AUTH_SCHULE = '198.51.100.31';
const AUTH_COM = '198.51.100.32';
const WWW_BSP = '198.51.100.80';
const WWW_SCHULE = '198.51.100.81';
const WWW_COM = '198.51.100.82';

describe('Iteratives DNS', () => {
  it('www.beispiel.de: Root → TLD .de → Auth beispiel.de, ohne RD', () => {
    const { resolve, queries, replies } = setup();
    expect(resolve('PC0', 'www.beispiel.de').ip).toBe(WWW_BSP);
    expect(queries.map((q) => q.dst)).toEqual([ROOT, TLD_DE, AUTH_BSP]);
    expect(queries.every((q) => q.rd === false)).toBe(true);
    const fromRoot = replies.find((r) => r.src === ROOT)!.msg;
    expect(fromRoot.answer).toBeNull();
    expect(fromRoot.authority).toEqual([{ zone: 'de', ns: 'a.nic.de' }]);
    expect(fromRoot.additional).toEqual([{ name: 'a.nic.de', ip: TLD_DE }]);
    const fromAuth = replies.find((r) => r.src === AUTH_BSP)!.msg;
    expect(fromAuth.aa).toBe(true);
  });

  it('je nach Name ein anderer TLD- und Auth-Server', () => {
    const { resolve, queries } = setup();
    expect(resolve('PC0', 'www.example.com').ip).toBe(WWW_COM);
    expect(queries.map((q) => q.dst)).toEqual([ROOT, TLD_COM, AUTH_COM]);
    expect(resolve('Notebook0', 'www.schule.de').ip).toBe(WWW_SCHULE);
    // .de kennt der Resolver noch nicht (nur .com): wieder beim Root
    expect(queries.map((q) => q.dst)).toEqual([ROOT, TLD_DE, AUTH_SCHULE]);
  });

  it('Cache: zweite Anfrage ohne Root/TLD, gelernte Delegation für die Zone', () => {
    const { resolve, queries } = setup();
    resolve('PC0', 'www.beispiel.de');
    expect(resolve('Notebook0', 'www.beispiel.de').ip).toBe(WWW_BSP);
    expect(queries).toEqual([]);
    // shop.beispiel.de: Zone beispiel.de ist bekannt → direkt zum Auth-Server (CNAME → www.beispiel.de)
    const shop = resolve('PC0', 'shop.beispiel.de');
    expect(shop.ip).toBe(WWW_BSP);
    expect(shop.chain).toEqual(['www.beispiel.de']);
    expect(queries.map((q) => q.dst)).toEqual([AUTH_BSP]);
    // www.schule.de: .de ist bekannt → Root wird übersprungen
    resolve('PC0', 'www.schule.de');
    expect(queries.map((q) => q.dst)).toEqual([TLD_DE, AUTH_SCHULE]);
  });

  it('CNAME in eine andere Zone: Resolver sucht den Zielnamen von vorn', () => {
    const { resolve, queries } = setup((topo) => {
      const auth = topo.devices.find((d) => d.name === t('examples.idns.auth', { zone: 'beispiel.de' }))!;
      auth.services!.dns.records.push({ name: 'blog.beispiel.de', ip: '', cname: 'www.example.com' });
    });
    const r = resolve('PC0', 'blog.beispiel.de');
    expect(r.ip).toBe(WWW_COM);
    expect(r.chain).toEqual(['www.example.com']);
    expect(queries.map((q) => q.dst)).toEqual([ROOT, TLD_DE, AUTH_BSP, ROOT, TLD_COM, AUTH_COM]);
  });

  it('unbekannter Name: NXDOMAIN, Client bekommt null', () => {
    const { resolve, replies } = setup();
    expect(resolve('PC0', 'gibtsnicht.beispiel.de').ip).toBeNull();
    expect(replies.find((r) => r.src === AUTH_BSP)!.msg.nxdomain).toBe(true);
    expect(resolve('PC0', 'www.example.org').ip).toBeNull(); // Root kennt .org nicht
  });

  it('Browser und Reset', () => {
    const { engine, dev, byName, resolve, queries } = setup();
    let ok = false;
    dev('PC0').browse('www.example.com', (r) => (ok = r.ok));
    engine.runUntilIdle();
    expect(ok).toBe(true);
    const resolver = engine.device(byName(t('examples.idns.resolver')).id) as ServerDevice;
    expect(resolver.resolver.rows().length).toBeGreaterThan(0);
    engine.reset();
    engine.runUntilIdle();
    expect(resolver.resolver.rows()).toEqual([]);
    resolve('PC0', 'www.example.com');
    expect(queries[0]?.dst).toBe(ROOT);
  });

  it('ohne Root-Server-Eintrag: keine Auflösung', () => {
    const { resolve } = setup((topo) => {
      topo.devices.find((d) => d.name === t('examples.idns.resolver'))!.services!.dns.rootHint = '';
    });
    expect(resolve('PC0', 'www.beispiel.de').ip).toBeNull();
  });

  it('nslookup: über den Resolver nicht autorisierend, direkt beim Auth-Server autorisierend', () => {
    const r = runCommands(createIterativeDnsWebDemo(), [
      { device: 'PC0', command: 'nslookup www.beispiel.de' },
      { device: 'PC0', command: `nslookup www.beispiel.de ${AUTH_BSP}` },
      { device: 'PC0', command: `nslookup www.beispiel.de ${ROOT}` },
      { device: 'PC0', command: 'nslookup shop.beispiel.de 198.51.100.30' },
    ]);
    const out = r.results.map((x) => x.output.join('\n'));
    const nonAuth = t('host.nslookupNonAuth');
    expect(out[0]).toContain(nonAuth);
    expect(out[0]).toMatch(/Address:\s+198\.51\.100\.80/);
    expect(out[1]).not.toContain(nonAuth);
    expect(out[1]).toMatch(/Server:\s+198\.51\.100\.30/);
    expect(out[1]).toMatch(/Address:\s+198\.51\.100\.80/);
    // Root kennt nur den Verweis auf .de
    expect(out[2]).toContain('de  nameserver = a.nic.de  (198.51.100.20)');
    expect(out[2]).not.toMatch(/Address:/);
    expect(out[3]).not.toContain(nonAuth);
    expect(out[3]).toMatch(/Aliases:\s+shop\.beispiel\.de/);
  });
});

describe('Iteratives DNS mit eigenen Webservern', () => {
  it('Auth-Server nennen nur die Adresse, die Seite kommt vom eigenen Webserver', () => {
    const topo = createIterativeDnsWebDemo();
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const dev = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
    const resolve = (name: string) => {
      let ip: string | null | undefined;
      dev('PC0').resolve(name, (x) => (ip = x), 'A');
      engine.runUntilIdle();
      return ip;
    };
    expect(resolve('www.beispiel.de')).toBe('198.51.100.80');
    expect(resolve('www.schule.de')).toBe('198.51.100.81');
    expect(resolve('www.example.com')).toBe('198.51.100.82');
    expect(resolve('shop.beispiel.de')).toBe('198.51.100.80');
    // Auth-Server liefern keine Webseiten mehr
    const auth = topo.devices.find((d) => d.name === t('examples.idns.auth', { zone: 'example.com' }))!;
    expect(auth.services!.http.enabled).toBe(false);
    for (const host of ['www.beispiel.de', 'www.schule.de', 'www.example.com']) {
      let res: { ok: boolean; ip?: string } | undefined;
      const start = engine.log.length;
      dev('PC0').browse(host, (r) => (res = r));
      engine.runUntilIdle();
      expect(res?.ok).toBe(true);
      // HTTP-Antwort kommt vom Webserver, nicht vom Auth-Server
      const web = topo.devices.find((d) => d.name === t('examples.idns.web', { name: host }))!;
      const http = engine.log.slice(start).filter((e) => e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'TCP' && e.frame.payload.payload.http?.status === 200);
      expect(http.length).toBeGreaterThan(0);
      expect(http.every((e) => e.frame!.payload.kind === 'IPv4' && e.frame!.payload.src === web.ports[0].ip)).toBe(true);
    }
  });
});
