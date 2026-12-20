// Sammlung „DHCP mit Lease-Zeit“: Startnetz ungelöst, Lösung erfüllt alle prüfbaren Regeln, die Antworten passen zur Simulation.
import { describe, expect, it } from 'vitest';
import { dhcpLeaseFolder, LEASE_MAC, LEASE_SERVER } from '../src/task/folders';
import { evaluate } from '../src/task/checker';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import type { ServerDevice } from '../src/sim/devices/server';
import { answerOk, type AnswerCheck } from '../src/model/task';
import { removeDevice, type Topology } from '../src/model/topology';
import type { DhcpMessage, Ipv4Packet } from '../src/net/packets';

const folder = dhcpLeaseFolder();
const answers = (i: number) => folder.tasks[i].task.checks.filter((c): c is AnswerCheck => c.type === 'answer');
/** Regeln, die das Netz selbst prüft (ohne Antworten und angeklickte Pakete) */
const netChecks = (i: number, topo: Topology) => evaluate(folder.tasks[i].task.checks.filter((c) => c.type !== 'answer' && c.type !== 'packet'), topo);

/** Netz starten wie die App: alle DHCP-Clients fragen gleichzeitig, die Uhr läuft wie in Echtzeit */
function run(topo: Topology) {
  const engine = new Engine(topo);
  const cfg = (name: string) => topo.devices.find((d) => d.name === name)!;
  const host = (name: string) => engine.device(cfg(name).id) as HostDevice;
  const server = () => engine.device(cfg('DHCP-Server').id) as ServerDevice;
  for (const d of engine.devices.values()) if (d instanceof HostDevice && d.cfg.dhcpClient) d.renew(() => {}, () => {});
  engine.runUntilIdle();
  const wait = (sec: number) => {
    const end = engine.clock + sec;
    for (let next = engine.nextClockEvent(); next && next.at <= end; next = engine.nextClockEvent()) {
      engine.advanceClock(next.at - engine.clock);
      engine.runUntilIdle();
    }
    engine.advanceClock(end - engine.clock);
  };
  const renew = (name: string) => {
    host(name).renew(() => {}, () => {});
    engine.runUntilIdle();
    return host(name).ip;
  };
  const dhcp = (from: number) =>
    engine.log
      .slice(from)
      .filter((e) => e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'UDP' && e.frame.payload.payload.payload.kind === 'DHCP')
      .map((e) => ({ dst: (e.frame!.payload as Ipv4Packet).dst, msg: ((e.frame!.payload as Ipv4Packet).payload as { payload: DhcpMessage }).payload }));
  return { engine, host, server, wait, renew, dhcp, cfg };
}

describe('DHCP mit Lease-Zeit (Sammlung)', () => {
  it('Teil 1: am Anfang 1 Tag, mit 120 s liegt T1 bei 60 s', () => {
    const ex = folder.tasks[0];
    expect(netChecks(0, structuredClone(ex.task.start)).every((r) => r.ok)).toBe(false);
    const solved = ex.solution();
    expect(netChecks(0, solved).every((r) => r.ok)).toBe(true);
    // Nur zwei Regeln: Lease-Dauer am Server und T1
    expect(ex.task.checks).toHaveLength(2);
    expect(run(structuredClone(ex.task.start)).host('PC1').leaseInfo()!.seconds).toBe(86400);
    const [qT1] = answers(0);
    const l = run(solved).host('PC1').leaseInfo()!;
    expect(answerOk(qT1, String(l.seconds * 0.5))).toBe(true);
    expect(answerOk(qT1, '0:01:00')).toBe(true);
  });

  it('Teil 2: REQUEST per Unicast an den Server, ACK, danach wieder 120 s', () => {
    const s = run(structuredClone(folder.tasks[1].task.start));
    const at = (from: number, name: string) => s.engine.log.slice(from).some((e) => e.link && s.engine.name(e.link.to.device) === name && e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'UDP' && e.frame.payload.payload.payload.kind === 'DHCP');
    // PC2 hat eine feste Adresse: keine eigenen Termine, das „Vorspulen“ trifft T1 von PC1
    expect(s.host('PC2').leaseInfo()).toBeNull();
    // ipconfig /renew: DISCOVER per Broadcast, auch bei PC2
    const from0 = s.engine.log.length;
    s.renew('PC1');
    expect(at(from0, 'PC2')).toBe(true);
    const from = s.engine.log.length;
    s.engine.skipToNextClockEvent();
    s.engine.runUntilIdle();
    // T1: REQUEST per Unicast, PC2 bekommt nichts davon mit
    expect(at(from, 'PC2')).toBe(false);
    const msgs = s.dhcp(from);
    const req = msgs.find((m) => m.msg.op === 'REQUEST');
    const [qDst, qReply, qSeconds] = answers(1);
    expect(answerOk(qDst, req!.dst)).toBe(true);
    expect(answerOk(qReply, msgs.find((m) => m.dst === s.host('PC1').ip)!.msg.op)).toBe(true);
    expect(answerOk(qSeconds, String(s.host('PC1').leaseInfo()!.seconds))).toBe(true);
  });

  it('Teil 3: Server aus, T2 als Broadcast, nach dem Ablauf DISCOVER und APIPA', () => {
    const ex = folder.tasks[2];
    expect(netChecks(2, structuredClone(ex.task.start)).every((r) => r.ok)).toBe(false);
    const topo = ex.solution();
    expect(netChecks(2, topo).every((r) => r.ok)).toBe(true);
    // Wie in der App: erst laufen die Leases, dann wird der Server ausgeschaltet
    const s = run(structuredClone(ex.task.start));
    s.server().cfg.services!.dhcp.enabled = false;
    const [qApipa] = answers(2);
    expect(ex.task.checks).toHaveLength(2);
    s.wait(104);
    const from = s.engine.log.length;
    s.wait(2); // T2 bei 105 s
    expect(s.dhcp(from).find((m) => m.msg.op === 'REQUEST')!.dst).toBe('255.255.255.255');
    const from2 = s.engine.log.length;
    s.wait(20); // Ablauf bei 120 s
    expect(s.dhcp(from2).some((m) => m.msg.op === 'DISCOVER')).toBe(true);
    s.engine.runUntilIdle();
    expect(answerOk(qApipa, s.host('PC1').ip.split('.').slice(0, 2).join('.'))).toBe(true);
  });

  it('Teil 4: PC1 gelöscht, Adresse erst nach dem Ablauf der Lease wieder frei', () => {
    const ex = folder.tasks[3];
    const start = structuredClone(ex.task.start);
    expect(netChecks(3, structuredClone(start)).every((r) => r.ok)).toBe(false);
    expect(netChecks(3, ex.solution()).every((r) => r.ok)).toBe(true);
    const s = run(start);
    const [qMac, qAtOnce, qIp] = answers(3);
    expect(s.host('PC1').ip).toBe('192.168.1.100');
    expect(s.host('PC3').ip).toMatch(/^169\.254\./);
    const row = s.server().dhcpServer.rows().find((r) => r[1] === '192.168.1.100')!;
    expect(answerOk(qMac, row[0])).toBe(true);
    expect(row[0]).toBe(LEASE_MAC.pc1);
    s.wait(70); // PC1 und PC2 erneuern bei T1 (der Server kennt sie danach aus ARP)
    removeDevice(start, s.cfg('PC1').id);
    s.engine.sync();
    expect(s.renew('PC3')).toMatch(/^169\.254\./);
    expect(answerOk(qAtOnce, 'nein')).toBe(true);
    s.wait(120);
    expect(s.server().dhcpServer.rows().find((r) => r[1] === '192.168.1.100')![2]).toMatch(/abgelaufen|expired/);
    const ip = s.renew('PC3');
    expect(answerOk(qIp, ip)).toBe(true);
  });

  it('Teil 5: RELEASE ohne Antwort, die Adresse ist sofort wieder frei', () => {
    const s = run(structuredClone(folder.tasks[4].task.start));
    const [qMsg, qServerReply, qIp] = answers(4);
    s.wait(70);
    const from = s.engine.log.length;
    s.host('PC1').release(() => {});
    s.engine.runUntilIdle();
    const msgs = s.dhcp(from);
    // Nur das RELEASE (je Kabelabschnitt ein Eintrag), keine Antwort des Servers
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.msg.op === 'RELEASE')).toBe(true);
    expect(msgs[0].dst).toBe(LEASE_SERVER);
    expect(answerOk(qMsg, 'DHCPRELEASE')).toBe(true);
    expect(answerOk(qServerReply, 'nein')).toBe(true);
    expect(answerOk(qIp, s.renew('PC3'))).toBe(true);
  });
});
