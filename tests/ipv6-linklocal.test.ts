// IPv6 Grundlagen Teil 1: Ping auf die Link-Local-Adresse, ohne jede Konfiguration.
import { expect, it } from 'vitest';
import { ipv6BasicsFolder } from '../src/task/folders-test';
import { Engine, type UserTest } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { applySelfTests, evaluate } from '../src/task/checker';
import { answerOk, type AnswerCheck } from '../src/model/task';
import { linkLocal, stripZone } from '../src/net/ipv6';

const folder = ipv6BasicsFolder();

it('Sammlung: zuerst Link-Local, dann Adressen von Hand, dann Router', () => {
  expect(folder.tasks).toHaveLength(3);
  expect(folder.tasks[0].task.title).toMatch(/^1 · Link-Local/);
  expect(folder.tasks[1].task.title).toMatch(/^2 ·/);
  expect(folder.tasks[2].task.title).toMatch(/^3 ·/);
});

it('Teil 1: ping auf fe80::… (auch mit Zonen-Index und Großbuchstaben) erfüllt die Ping-Regel', () => {
  const ex = folder.tasks[0];
  const topo = structuredClone(ex.task.start);
  const pc = (name: string) => topo.devices.find((d) => d.name === name)!;
  const ll = linkLocal(pc('PC2').ports[0].mac);
  expect(pc('PC1').ports[0].ip6).toBeUndefined();

  // Ohne eigenen Test: Netz geht, aber die Regel zählt noch nicht
  const results = evaluate(ex.task.checks, topo);
  expect(results.find((r) => r.check.type === 'ping')!.ok).toBe(true);
  expect(applySelfTests(results, [], topo).find((r) => r.check.type === 'ping')!.ok).toBe(false);

  const e = new Engine(topo);
  const tests: UserTest[] = [];
  e.onUserTest = (x) => tests.push(x);
  const out: string[] = [];
  (e.device(pc('PC1').id) as HostDevice).ping(`${ll.toUpperCase()}%11`, (l) => out.push(l), () => {}, 1);
  e.runUntilIdle();
  expect(out.some((l) => l.includes('Empfangen = 1'))).toBe(true);
  const after = applySelfTests(results, tests, topo);
  expect(after.find((r) => r.check.type === 'ping')!.ok).toBe(true);

  const q = ex.task.checks.find((c): c is AnswerCheck => c.type === 'answer')!;
  expect(answerOk(q, 'fe80')).toBe(true);
  expect(answerOk(q, 'FE80::')).toBe(true);
});

it('Zonen-Index wird entfernt, IPv4 und Namen bleiben unverändert', () => {
  expect(stripZone('fe80::1%11')).toBe('fe80::1');
  expect(stripZone('fe80::1%Fa0')).toBe('fe80::1');
  expect(stripZone('192.168.1.1')).toBe('192.168.1.1');
  expect(stripZone('www.example.com')).toBe('www.example.com');
});
