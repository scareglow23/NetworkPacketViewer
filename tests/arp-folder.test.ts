import { it, expect } from 'vitest';
import { arpFolder, ARP_MAC } from '../src/task/folders';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { answerOk, type AnswerCheck } from '../src/model/task';
import type { Topology } from '../src/model/topology';

const folder = arpFolder();
const answers = (i: number) => folder.tasks[i].task.checks.filter((c): c is AnswerCheck => c.type === 'answer');
const pingFrom = (topo: Topology, from: string, to: string) => {
  const e = new Engine(topo);
  const id = topo.devices.find((d) => d.name === from)!.id;
  const out: string[] = [];
  (e.device(id) as HostDevice).ping(to, (l) => out.push(l), () => {}, 1);
  e.runUntilIdle();
  const ok = out.some((l) => l.includes('Empfangen = 1'));
  const arp = (name: string) => [...(e.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice).arp].map(([ip, x]) => `${ip}=${x.mac}`);
  return { e, ok, arp };
};

it('ARP Teil 1: Antworten passen zu den ARP-Tabellen nach dem Ping', () => {
  const { ok, arp } = pingFrom(structuredClone(folder.tasks[0].task.start), 'PC1', '192.168.1.12');
  expect(ok).toBe(true);
  expect(arp('PC1')).toEqual([`192.168.1.12=${ARP_MAC.pc2}`]);
  expect(arp('PC2')).toEqual([`192.168.1.11=${ARP_MAC.pc1}`]);
  expect(arp('PC3')).toEqual([]);
  const [mac, pc2, pc3] = answers(0);
  expect(answerOk(mac, ARP_MAC.pc2.toLowerCase())).toBe(true);
  expect(answerOk(mac, ARP_MAC.pc2.replace(/:/g, '-'))).toBe(true);
  expect(answerOk(pc2, '192.168.1.11')).toBe(true);
  expect(answerOk(pc3, '0')).toBe(true);
  expect(answerOk(pc3, 'Keine')).toBe(true);
});

it('ARP Teil 2: Anfrage als Broadcast auch bei PC3, Antwort als Unicast an PC1', () => {
  const topo = structuredClone(folder.tasks[1].task.start);
  const { e } = pingFrom(topo, 'PC1', '192.168.1.12');
  const arpFrames = e.log.filter((l) => l.link && l.frame?.payload.kind === 'ARP');
  const at = (name: string) => arpFrames.filter((l) => [l.link!.from.device, l.link!.to.device].some((d) => e.name(d) === name));
  const req = at('PC3').map((l) => l.frame!);
  expect(req.length).toBeGreaterThan(0);
  expect(req.every((f) => f.dst === 'FF:FF:FF:FF:FF:FF' && f.payload.kind === 'ARP' && f.payload.targetIp === '192.168.1.12')).toBe(true);
  const reply = arpFrames.map((l) => l.frame!).find((f) => f.payload.kind === 'ARP' && f.payload.op === 'reply')!;
  expect(reply.dst).toBe(ARP_MAC.pc1);
  const [bc, ip, rep] = answers(1);
  expect(answerOk(bc, 'ff:ff:ff:ff:ff:ff')).toBe(true);
  expect(answerOk(ip, '192.168.1.12')).toBe(true);
  expect(answerOk(rep, ARP_MAC.pc1)).toBe(true);
});

it('ARP Teil 3: ohne Gateway keine ARP-Anfrage, mit Gateway steht der Router in der Tabelle', () => {
  const ex = folder.tasks[2];
  const before = pingFrom(structuredClone(ex.task.start), 'PC1', '192.168.2.11');
  expect(before.ok).toBe(false);
  expect(before.arp('PC1')).toEqual([]);
  const after = pingFrom(ex.solution(), 'PC1', '192.168.2.11');
  expect(after.ok).toBe(true);
  expect(after.arp('PC1')).toEqual([`192.168.1.1=${ARP_MAC.rA}`]);
  const [ip, mac] = answers(2);
  expect(answerOk(ip, '192.168.1.1')).toBe(true);
  expect(answerOk(mac, ARP_MAC.rA)).toBe(true);
});
