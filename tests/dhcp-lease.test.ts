// DHCP mit Lease-Zeit: T1 (Renew per Unicast), T2 (Rebind per Broadcast), Ablauf, NAK, RELEASE, Neustart (INIT-REBOOT).
import { describe, expect, it } from 'vitest';
import { createDhcpLeaseDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice, isApipa } from '../src/sim/devices/host';
import type { ServerDevice } from '../src/sim/devices/server';
import type { DhcpMessage, Ipv4Packet } from '../src/net/packets';
import { setLang, t } from '../src/i18n';
import { runCommands } from '../src/sim/headless';

const SERVER_IP = '192.168.1.10';

function setup() {
  const topo = createDhcpLeaseDemo();
  const engine = new Engine(topo);
  for (const d of engine.devices.values()) if (d instanceof HostDevice && d.cfg.dhcpClient) d.renew(() => {}, () => {});
  engine.runUntilIdle();
  const cfg = (name: string) => topo.devices.find((d) => d.name === name)!;
  const host = (name: string) => engine.device(cfg(name).id) as HostDevice;
  const server = engine.device(cfg(t('examples.lease.server')).id) as ServerDevice;
  /** Uhr weiterdrehen wie im Echtzeitmodus: Pakete eines Termins laufen durch, bevor der nächste kommt */
  const wait = (sec: number) => {
    const end = engine.clock + sec;
    for (let next = engine.nextClockEvent(); next && next.at <= end; next = engine.nextClockEvent()) {
      engine.advanceClock(next.at - engine.clock);
      engine.runUntilIdle();
    }
    engine.advanceClock(end - engine.clock);
  };
  /** DHCP-Nachrichten ab einer Stelle im Log, je Paket einmal (am Empfänger) */
  const dhcp = (from = 0, at?: string) =>
    engine.log
      .slice(from)
      .filter((e) => (!at || e.at === at) && e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'UDP' && e.frame.payload.payload.payload.kind === 'DHCP')
      .map((e) => {
        const ip = e.frame!.payload as Ipv4Packet;
        return { src: ip.src, dst: ip.dst, msg: (ip.payload as { payload: DhcpMessage }).payload };
      });
  return { topo, engine, host, server, cfg, wait, dhcp, srvName: t('examples.lease.server') };
}

describe('DHCP mit Lease-Zeit', () => {
  it('Clients bekommen eine Lease von 120 s, der Server merkt sich den Ablauf', () => {
    const { host, server, engine } = setup();
    for (const n of ['PC0', 'PC1', 'Notebook0']) {
      const l = host(n).leaseInfo();
      expect(l?.seconds).toBe(120);
      expect(l?.server).toBe(SERVER_IP);
      expect(l?.expires).toBe(120);
      expect(host(n).ip).toMatch(/^192\.168\.1\.1(0\d|1\d)$/);
    }
    expect(server.dhcpServer.rows()).toHaveLength(3);
    expect(engine.nextClockEvent()?.at).toBe(60);
  });

  it('T1: Renew per Unicast an den Server, ACK per Unicast zurück, Lease verlängert', () => {
    const { host, wait, dhcp, engine, srvName } = setup();
    const ip = host('PC0').ip;
    const start = engine.log.length;
    wait(60);
    const req = dhcp(start, srvName).find((x) => x.msg.op === 'REQUEST' && x.msg.clientIp === ip);
    expect(req).toMatchObject({ src: ip, dst: SERVER_IP });
    const ack = dhcp(start, 'PC0').find((x) => x.msg.op === 'ACK');
    expect(ack).toMatchObject({ src: SERVER_IP, dst: ip });
    expect(ack?.msg.leaseTime).toBe(120);
    expect(host('PC0').ip).toBe(ip);
    expect(host('PC0').leaseInfo()).toMatchObject({ obtained: 60, expires: 180 });
    expect(host('PC0').leaseLines().join('\n')).toMatch(/Lease läuft ab.*0:03:00/);
    expect(host('PC0').ipconfigLines().join('\n')).not.toContain('Lease');
    // ipconfig /all wie unter Windows: DHCP aktiviert, Lease erhalten/läuft ab, DHCP-Server
    const all = host('PC0').ipconfigLines(true).join('\n');
    expect(all).toMatch(/DHCP aktiviert[ .]*: Ja/);
    expect(all).toMatch(/Lease erhalten[ .]*: 0:01:00/);
    expect(all).toMatch(/Lease läuft ab[ .]*: 0:03:00/);
    expect(all).toMatch(/DHCP-Server[ .]*: 192\.168\.1\.10/);
    // Auf Englisch mit den Windows-Begriffen
    setLang('en');
    try {
      const en = host('PC0').ipconfigLines(true).join('\n');
      expect(en).toContain('Windows IP Configuration');
      expect(en).toMatch(/DHCP Enabled[ .]*: Yes/);
      expect(en).toMatch(/Lease Obtained[ .]*: 0:01:00/);
      expect(en).toMatch(/Lease Expires[ .]*: 0:03:00/);
      expect(en).toMatch(/Default Gateway[ .]*: \(none\)/);
      expect(en).toMatch(/DHCP Server[ .]*: 192\.168\.1\.10/);
    } finally {
      setLang('de');
    }
  });

  it('Server aus: Renew bleibt unbeantwortet, bei T2 Rebind per Broadcast, nach 120 s ist die Adresse weg', () => {
    const { host, wait, dhcp, engine, server, srvName } = setup();
    const ip = host('PC0').ip;
    server.cfg.services!.dhcp.enabled = false;
    const start = engine.log.length;
    wait(100);
    expect(host('PC0').ip).toBe(ip);
    expect(host('PC0').leaseInfo()?.phase).toBe('renew');
    wait(10); // T2 bei 105 s
    expect(host('PC0').leaseInfo()?.phase).toBe('rebind');
    const rebind = dhcp(start, srvName).find((x) => x.msg.op === 'REQUEST' && x.msg.clientIp === ip && x.dst === '255.255.255.255');
    expect(rebind).toBeDefined();
    wait(15); // Ablauf bei 120 s, danach DISCOVER ohne Antwort → APIPA
    expect(host('PC0').leaseInfo()).toBeNull();
    expect(isApipa(host('PC0').ip)).toBe(true);
    expect(dhcp(start, srvName).some((x) => x.msg.op === 'DISCOVER')).toBe(true);
    expect(engine.nextClockEvent()).toBeNull();
  });

  it('Bereich geändert: Renew bekommt NAK, der Client holt sich eine neue Adresse', () => {
    const { host, wait, dhcp, engine, server } = setup();
    const old = host('PC0').ip;
    server.cfg.services!.dhcp.start = '192.168.1.200';
    const start = engine.log.length;
    wait(60);
    expect(dhcp(start, 'PC0').some((x) => x.msg.op === 'NAK')).toBe(true);
    expect(host('PC0').ip).not.toBe(old);
    expect(host('PC0').ip).toMatch(/^192\.168\.1\.2(0\d|1\d)$/);
    expect(host('PC0').leaseInfo()?.expires).toBe(180);
  });

  it('ipconfig /release: DHCPRELEASE, der Server gibt die Adresse sofort frei', () => {
    const { host, dhcp, engine, server, srvName } = setup();
    const pc = host('PC1');
    const ip = pc.ip;
    const start = engine.log.length;
    pc.release(() => {});
    engine.runUntilIdle();
    expect(dhcp(start, srvName).find((x) => x.msg.op === 'RELEASE')).toMatchObject({ src: ip, dst: SERVER_IP });
    expect(server.dhcpServer.rows().some((r) => r[1] === ip)).toBe(false);
    expect(pc.ip).toBe('');
    expect(pc.leaseInfo()).toBeNull();
  });

  it('Neustart mit alter Adresse: ACK bestätigt sie, eine Adresse aus einem fremden Netz bekommt NAK', () => {
    const topo = createDhcpLeaseDemo();
    const pc0 = topo.devices.find((d) => d.name === 'PC0')!;
    const pc1 = topo.devices.find((d) => d.name === 'PC1')!;
    Object.assign(pc0.ports[0], { ip: '192.168.1.105', mask: '255.255.255.0' });
    Object.assign(pc1.ports[0], { ip: '10.0.0.5', mask: '255.255.255.0' });
    const engine = new Engine(topo);
    const a = engine.device(pc0.id) as HostDevice;
    const b = engine.device(pc1.id) as HostDevice;
    expect(a.rebootLease()).toBe(true);
    expect(b.rebootLease()).toBe(true);
    engine.runUntilIdle();
    expect(a.ip).toBe('192.168.1.105');
    expect(a.leaseInfo()?.seconds).toBe(120);
    expect(b.ip).toMatch(/^192\.168\.1\.1(0\d|1\d)$/);
    expect(b.leaseInfo()).not.toBeNull();
    // mit Lease gibt es nichts zu bestätigen
    expect(a.rebootLease()).toBe(false);
  });

  it('Reset löscht Leases und Termine; runUntilIdle hängt nicht an der Uhr', () => {
    const { engine, host } = setup();
    expect(engine.nextClockEvent()).not.toBeNull();
    engine.runUntilIdle(); // Uhr-Termine zählen nicht als ausstehende Arbeit
    expect(engine.nextTime()).toBeNull();
    engine.reset();
    expect(engine.nextClockEvent()).toBeNull();
    expect(engine.clock).toBe(0);
    expect(host('PC0').leaseInfo()).toBeNull();
  });

  it('Headless: wait dreht die Uhr weiter, lease zeigt die verlängerte Lease', () => {
    const r = runCommands(createDhcpLeaseDemo(), [
      { device: 'PC0', command: 'lease' },
      { device: 'PC0', command: 'wait 61' },
      { device: 'PC0', command: 'lease' },
    ]);
    expect(r.results[0].output.join('\n')).toMatch(/Lease läuft ab.*0:02:00/);
    expect(r.results[1].output.join('\n')).toContain('0:01:01');
    expect(r.results[2].output.join('\n')).toMatch(/Lease läuft ab.*0:03:00/);
  });
});
