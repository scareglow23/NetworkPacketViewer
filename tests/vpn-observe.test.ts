import { it, expect } from 'vitest';
import { vpnFolder } from '../src/task/folders';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { frameEsp, protoOf } from '../src/net/packets';
import { answerKey, type AnswerCheck } from '../src/model/task';
import { applySelfTests, evaluate, score } from '../src/task/checker';

const ex = vpnFolder().tasks[1];

it('VPN Teil 2: ICMP mit PC/Server-Adressen am PC Filiale, ESP mit Router-Adressen am Switch Internet', () => {
  const topo = structuredClone(ex.task.start);
  const e = new Engine(topo);
  const pcB = topo.devices.find((d) => d.type === 'pc' && d.ports[0].ip === '192.168.2.10')!;
  (e.device(pcB.id) as HostDevice).ping('192.168.1.20', () => {}, () => {}, 1);
  e.runUntilIdle();
  const seen = new Set<string>();
  for (const l of e.log) {
    if (!l.link || !l.frame || l.frame.payload.kind !== 'IPv4') continue;
    const p = frameEsp(l.frame) ? 'ESP' : protoOf(l.frame);
    const ip = l.frame.payload;
    for (const d of [l.link.from.device, l.link.to.device]) seen.add(`${e.name(d)}:${p}:${ip.src}>${ip.dst}`);
  }
  // Die Antworten der Aufgabe passen zu dem, was die Simulation zeigt
  expect(seen).toContain('Switch Internet:ESP:203.0.113.3>203.0.113.2');
  expect(seen).toContain('PC Filiale:ICMP:192.168.2.10>192.168.1.20');
});

it('VPN Teil 2: Antwortfelder zählen nur mit richtiger Antwort', () => {
  const answers = ex.task.checks.filter((c): c is AnswerCheck => c.type === 'answer');
  expect(answers.map((c) => c.answers)).toEqual(['192.168.2.10', '192.168.1.20', '203.0.113.3', '203.0.113.2']);
  const base = evaluate(ex.task.checks, ex.task.start);
  const seen = ex.task.checks.flatMap((c) => (c.type === 'packet' ? [{ kind: 'packet' as const, from: c.device, target: c.proto, ok: true }] : []));
  const given = (vals: string[]) => answers.map((c, i) => ({ kind: 'answer' as const, from: answerKey(c), target: vals[i], ok: true }));
  const full = applySelfTests(base, [...seen, ...given(['192.168.2.10', ' 192.168.1.20 ', '203.0.113.3', '203.0.113.2'])], ex.task.start);
  expect(score(full).points).toBe(score(full).max);
  const wrong = applySelfTests(base, [...seen, ...given(['192.168.2.10', '192.168.1.20', '192.168.2.10', '192.168.1.20'])], ex.task.start);
  expect(score(wrong).points).toBe(score(wrong).max - 2);
});
