// VPN End-to-Site: Einwahl mit IKEv2 + EAP-MSCHAPv2, NAT-Traversal, Adresse aus dem Pool.
import { describe, expect, it } from 'vitest';
import { createVpnRaDemo, RA_USERS } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import type { Topology } from '../src/model/topology';
import { frameEsp, ikeOf, type Frame } from '../src/net/packets';
import { t } from '../src/i18n';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { inbound } from '../src/ui/osi';

const HQ = t('examples.vpnHq');
const [ANNA] = RA_USERS;

function setup(change?: (topo: Topology) => void) {
  const topo = createVpnRaDemo();
  change?.(topo);
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const cfg = (name: string) => topo.devices.find((d) => d.name === name)!;
  const dev = <T,>(name: string) => engine.device(cfg(name).id) as T;
  const run = (fn: (print: (l: string) => void, done: () => void) => void) => {
    const lines: string[] = [];
    fn((l) => lines.push(l), () => {});
    engine.runUntilIdle();
    return lines;
  };
  const connect = (name: string, user = ANNA, password = user.password) =>
    run((p, d) => dev<HostDevice>(name).vpnConnect('203.0.113.2', user.user, password, p, d));
  const ping = (from: string, to: string, n = 2) =>
    run((p, d) => dev<HostDevice>(from).ping(to, p, d, n)).filter((l) => l.includes('Bytes=')).length;
  const browse = (from: string, url: string) => {
    let r: { ok: boolean } | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x as { ok: boolean }));
    engine.runUntilIdle();
    return r as { ok: boolean } | null;
  };
  /** Frames auf dem Kabel zwischen zwei Geräten (in beide Richtungen) */
  const on = (a: string, b: string) =>
    engine.log.filter((e) => e.frame && e.link && [e.link.from.device, e.link.to.device].sort().join() === [cfg(a).id, cfg(b).id].sort().join()).map((e) => e.frame as Frame);
  return { topo, engine, cfg, dev, connect, ping, browse, on };
}

describe('VPN End-to-Site (Einwahl)', () => {
  it('Anna (hinter NAT) wählt sich ein, bekommt 10.10.10.10 und erreicht das Intranet', () => {
    const { connect, ping, browse, dev } = setup();
    expect(ping('Anna', '192.168.1.20')).toBe(0); // ohne VPN: private Adresse, nicht erreichbar
    const out = connect('Anna');
    expect(out.at(-1)).toContain('erfolgreich');
    const c = dev<HostDevice>('Anna').vpnClient;
    expect(c.state).toBe('up');
    expect(c.virtIp).toBe('10.10.10.10');
    expect(c.natT).toBe(true);
    expect(ping('Anna', '192.168.1.20')).toBe(2);
    expect(browse('Anna', '192.168.1.20')?.ok).toBe(true);
  });

  it('Ablauf: 8 IKE-Nachrichten, NAT erkannt → ab IKE_AUTH UDP 4500, ESP in UDP', () => {
    const { connect, ping, on } = setup();
    connect('Anna');
    ping('Anna', '192.168.1.10', 1);
    const wire = on(HQ, 'Switch0');
    const ike = wire.map((f) => ({ f, m: ikeOf(f.payload) })).filter((x) => x.m);
    expect(ike.length).toBe(8);
    const port = (f: Frame) => (f.payload.kind === 'IPv4' && f.payload.payload.kind === 'UDP' ? f.payload.payload.dstPort : 0);
    expect(ike.slice(0, 2).every((x) => x.m!.exchange === 'IKE_SA_INIT')).toBe(true);
    // Anfragen des Clients gehen an 500 bzw. 4500 des Gateways
    expect(ike.filter((x) => !x.m!.response).map((x) => port(x.f))).toEqual([500, 4500, 4500, 4500]);
    expect(ike.map((x) => x.m!.eap?.code).filter(Boolean)).toEqual(['Request', 'Response', 'Success']);
    expect(ike.find((x) => x.m!.cfg?.type === 'CFG_REPLY')?.m!.cfg?.ip).toBe('10.10.10.10');
    // Das Passwort steht nirgends im Klartext
    expect(JSON.stringify(wire)).not.toContain(ANNA.password);
    // ESP läuft in UDP 4500, außen nur öffentliche Adressen
    const esp = wire.filter((f) => frameEsp(f));
    expect(esp.length).toBeGreaterThan(0);
    expect(esp.every((f) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'UDP')).toBe(true);
    expect(esp.every((f) => f.payload.kind === 'IPv4' && f.payload.src.startsWith('203.0.113.') && f.payload.dst.startsWith('203.0.113.'))).toBe(true);
  });

  it('Ohne NAT unterwegs (Heimrouter routet nur): kein NAT erkannt → ESP direkt, ohne UDP', () => {
    const { connect, ping, dev, on } = setup((topo) => {
      topo.devices.find((d) => d.name === t('examples.raHome'))!.nat = false;
      // Rückweg zum Heimnetz für die Zentrale (sonst ginge die Antwort an die private Adresse ins Internet)
      const hq = topo.devices.find((d) => d.name === HQ)!;
      hq.routes = [...(hq.routes ?? []), { network: '192.168.178.0', mask: '255.255.255.0', nextHop: '203.0.113.10' }];
    });
    connect('Anna');
    const c = dev<HostDevice>('Anna').vpnClient;
    expect(c.state).toBe('up');
    expect(c.natT).toBe(false);
    expect(ping('Anna', '192.168.1.10')).toBe(2);
    const esp = on(HQ, 'Switch0').filter((f) => frameEsp(f));
    expect(esp.length).toBeGreaterThan(0);
    expect(esp.every((f) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'ESP')).toBe(true);
  });

  it('Split Tunnel: Internet geht weiter direkt, nur das Firmennetz durch den Tunnel', () => {
    const { connect, ping, dev } = setup();
    connect('Anna');
    const before = dev<HostDevice>('Anna').vpnClient.packetsOut;
    expect(ping('Anna', '8.8.8.8', 1)).toBe(1);
    expect(dev<HostDevice>('Anna').vpnClient.packetsOut).toBe(before);
  });

  it('Full Tunnel (0.0.0.0/0): auch Internet geht durch die Zentrale und wird dort per NAT übersetzt', () => {
    const { connect, ping, dev, on } = setup((topo) => {
      topo.devices.find((d) => d.name === HQ)!.remoteAccess!.nets = '0.0.0.0/0';
    });
    connect('Anna');
    expect(dev<HostDevice>('Anna').vpnClient.remoteNet).toBe('0.0.0.0/0');
    expect(ping('Anna', '8.8.8.8', 1)).toBe(1);
    expect(dev<HostDevice>('Anna').vpnClient.packetsOut).toBeGreaterThan(0);
    // Zur Wolke geht der Ping mit der WAN-Adresse der Zentrale
    const toInet = on('Internet', 'Switch0').filter((f) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'ICMP' && f.payload.dst === '8.8.8.8');
    expect(toInet.some((f) => f.payload.kind === 'IPv4' && f.payload.src === '203.0.113.2')).toBe(true);
  });

  it('Falsches Passwort: EAP Failure, Fehler 691, keine Adresse', () => {
    const { connect, dev, cfg, engine } = setup();
    const out = connect('Anna', ANNA, 'falsch');
    expect(out.join('\n')).toContain('691');
    expect(dev<HostDevice>('Anna').vpnClient.state).toBe('failed');
    expect((engine.device(cfg(HQ).id) as RouterDevice).ra.sessions.size).toBe(0);
  });

  it('Trennen: Delete an das Gateway, Adresse wird frei, Intranet nicht mehr erreichbar', () => {
    const { connect, ping, dev, cfg, engine } = setup();
    connect('Anna');
    expect(ping('Anna', '192.168.1.20', 1)).toBe(1);
    dev<HostDevice>('Anna').vpnClient.disconnect(() => {});
    engine.runUntilIdle();
    expect((engine.device(cfg(HQ).id) as RouterDevice).ra.sessions.size).toBe(0);
    expect(ping('Anna', '192.168.1.20', 1)).toBe(0);
  });

  it('ipconfig zeigt den VPN-Adapter', () => {
    const { connect, dev } = setup();
    connect('Anna');
    const lines = dev<HostDevice>('Anna').ipconfigLines().join('\n');
    expect(lines).toContain('PPP-Adapter VPN');
    expect(lines).toContain('10.10.10.10');
  });

  it('Netzbeschreibung (Spec): Einwahl bleibt beim Hin- und Rückweg erhalten', () => {
    const spec = topologyToSpec(createVpnRaDemo());
    const hq = spec.devices.find((d) => d.name === HQ)!;
    expect(hq.remoteAccess).toEqual({ pool: '10.10.10.0/24', nets: '192.168.1.0/24', users: RA_USERS });
    const back = specToTopology(spec).topo.devices.find((d) => d.name === HQ)!;
    expect(back.remoteAccess?.enabled).toBe(true);
    expect(back.remoteAccess?.users.map((u) => u.user)).toEqual(['anna']);
    expect(spec.devices.find((d) => d.name === 'Anna')!.vpnClient).toEqual({ gateway: '203.0.113.2', ...ANNA });
    expect(specToTopology(spec).topo.devices.find((d) => d.name === 'Anna')!.vpnProfile?.gateway).toBe('203.0.113.2');
  });

  it('MCP/headless: vpn connect im Terminal, danach Ping ins Intranet', () => {
    const r = runCommands(createVpnRaDemo(), [
      { device: 'Anna', command: 'vpn connect' }, // eingerichtetes Profil
      { device: 'Anna', command: 'ping -n 1 192.168.1.20' },
    ]);
    expect(r.results[0].output.join('\n')).toContain('erfolgreich');
    expect(r.results[1].output.join('\n')).toContain('Bytes=');
  });

  it('OSI: Gateway sieht ESP in UDP 4500 von Anna und entschlüsselt es für die Einwahl', () => {
    const { topo, engine, connect, ping, on, cfg } = setup();
    connect('Anna');
    ping('Anna', '192.168.1.20', 1);
    const f = on(HQ, 'Switch0').find((x) => frameEsp(x) && x.payload.kind === 'IPv4' && x.payload.dst === '203.0.113.2')!;
    const steps = inbound(topo, engine, f, { device: cfg(HQ).id, port: 2 });
    const text = steps.map((s) => s.text).join('\n');
    expect(text).toContain('4500');
    expect(text).toContain('anna');
    expect(steps.at(-1)?.verdict).toBe('forward');
  });

  it('Eingerichtetes Profil: verbinden ohne Angaben; ohne Profil gibt es einen Hinweis', () => {
    const { dev, engine } = setup();
    const anna = dev<HostDevice>('Anna');
    const lines: string[] = [];
    anna.vpnConnect(undefined, undefined, undefined, (l) => lines.push(l), () => {});
    engine.runUntilIdle();
    expect(anna.vpnClient.state).toBe('up');
    const { dev: dev2 } = setup((topo) => delete topo.devices.find((d) => d.name === 'Anna')!.vpnProfile);
    const out: string[] = [];
    dev2<HostDevice>('Anna').vpnConnect(undefined, undefined, undefined, (l) => out.push(l), () => {});
    expect(out.join()).toContain('Keine VPN-Verbindung eingerichtet');
  });

  it('Heimrouter übersetzt die VPN-Antwort (ESP in UDP 4500) nur per NAT – er ist nicht das Ziel', () => {
    const { connect, ping, on, dev } = setup();
    connect('Anna');
    ping('Anna', '192.168.1.10', 1);
    const home = dev<RouterDevice>(t('examples.raHome'));
    const back = on(t('examples.raHome'), 'Switch0').filter((f) => frameEsp(f) && f.payload.kind === 'IPv4' && f.payload.dst === '203.0.113.10');
    expect(back.length).toBeGreaterThan(0);
    for (const f of back) if (f.payload.kind === 'IPv4') expect(home.natForwards(f.payload, 2)).toBe(true);
  });

  it('Von der Zentrale aus: PC0 erreicht Anna über ihre VPN-Adresse, nicht über die Heimnetz-Adresse', () => {
    const { connect, ping } = setup();
    expect(ping('PC0', '10.10.10.10', 1)).toBe(0); // vor dem Verbinden gibt es die Adresse nicht
    connect('Anna');
    expect(ping('PC0', '10.10.10.10', 2)).toBe(2);
    expect(ping('PC0', '192.168.178.20', 1)).toBe(0);
  });
});
