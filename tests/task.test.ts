import { describe, expect, it } from 'vitest';
import { createExample } from '../src/model/example';
import { connect, createDevice, type Topology } from '../src/model/topology';
import { decodeFile, encodeResultFile, encodeTaskFile, emptyTask, resultHash, type Check } from '../src/model/task';
import { evaluate, score, suggestChecks } from '../src/task/checker';
import { EXAMPLE_TASKS, internet } from '../src/task/examples';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';

const byName = (t: Topology, n: string) => t.devices.find((d) => d.name === n)!;

describe('Prüf-Engine', () => {
  it('Funktionstests im Beispielnetz sind erfüllt', () => {
    const t = createExample();
    const pc = byName(t, 'PC0').id;
    const checks: Check[] = [
      { id: '1', type: 'ping', from: pc, to: byName(t, 'Server0').id, expect: true, points: 1 },
      { id: '2', type: 'dhcp', device: byName(t, 'Notebook0').id, network: '192.168.1.0/24', points: 1 },
      { id: '3', type: 'dns', from: pc, name: 'www.schule.lan', expectIp: '192.168.1.10', points: 1 },
      { id: '4', type: 'http', from: pc, url: 'www.schule.lan', contains: 'Schulserver', expect: true, points: 1 },
      { id: '5', type: 'http', from: pc, url: 'www.example.com', contains: '', expect: true, points: 1 },
      { id: '6', type: 'config', device: byName(t, 'Router0').id, field: 'nat', port: 0, value: 'true', points: 1 },
      { id: '7', type: 'link', a: 'Router0', b: 'Switch0', points: 1 },
      { id: '8', type: 'devices', deviceType: 'pc', min: 1, points: 1 },
      { id: '9', type: 'config', device: 'Server0', field: 'dnsRecord', port: 0, value: 'www.schule.lan 192.168.1.10', points: 1 },
    ];
    const res = evaluate(checks, t);
    expect(res.filter((r) => !r.ok).map((r) => `${r.label}: ${r.detail}`)).toEqual([]);
    expect(score(res)).toEqual({ points: 9, max: 9 });
  });

  it('erkennt Fehler (ohne NAT kein Internet, negative Erwartung)', () => {
    const t = createExample();
    byName(t, 'Router0').nat = false;
    const pc = byName(t, 'PC0').id;
    const res = evaluate(
      [
        { id: '1', type: 'ping', from: pc, to: '93.184.216.34', expect: true, points: 2 },
        { id: '2', type: 'ping', from: pc, to: '93.184.216.34', expect: false, points: 1 },
      ],
      t,
    );
    expect(res.map((r) => r.ok)).toEqual([false, true]);
    expect(score(res)).toEqual({ points: 1, max: 3 });
  });

  it('DHCP-Regel zählt eine APIPA-Adresse nicht als Erfolg', () => {
    const t = createExample();
    const r = byName(t, 'Router0');
    if (r.dhcpPool) r.dhcpPool.enabled = false;
    const res = evaluate([{ id: '1', type: 'dhcp', device: 'Notebook0', network: '', points: 1 }], t);
    expect(res[0].ok).toBe(false);
    expect(res[0].detail).toContain('APIPA');
  });

  it('verändert das geprüfte Netz nicht', () => {
    const t = createExample();
    const before = JSON.stringify(t);
    evaluate([{ id: '1', type: 'dhcp', device: 'Notebook0', network: '', points: 1 }], t);
    expect(JSON.stringify(t)).toBe(before);
  });

  it('Vorschläge aus der Lösung sind dort alle erfüllt', () => {
    const t = createExample();
    const s = suggestChecks(t);
    expect(s.length).toBeGreaterThan(10);
    expect(evaluate(s, t).every((r) => r.ok)).toBe(true);
  });
});

describe('Dateien', () => {
  it('Aufgabendatei: kodieren und dekodieren', () => {
    const task = emptyTask(createExample());
    task.title = 'Test äöü';
    const text = encodeTaskFile({ format: 'packetviewer-task', version: 1, task });
    expect(text.startsWith('PVTASK1')).toBe(true);
    expect(text).not.toContain('Test');
    const d = decodeFile(text);
    expect(d.kind).toBe('task');
    if (d.kind === 'task') expect(d.file.task.title).toBe('Test äöü');
  });

  it('Abgabe: Prüfsumme erkennt Manipulation', () => {
    const task = emptyTask(createExample());
    const base = { format: 'packetviewer-result' as const, version: 1 as const, student: 'Max', date: '2026-12-10', score: 3, max: 5, results: [], task, work: task.start };
    const file = { ...base, hash: resultHash(base) };
    const d = decodeFile(encodeResultFile(file));
    expect(d.kind).toBe('result');
    if (d.kind === 'result') {
      const { hash, ...rest } = d.file;
      expect(resultHash(rest)).toBe(hash);
      expect(resultHash({ ...rest, score: 5 })).not.toBe(hash);
    }
  });

  it('normale Netzwerkdateien werden nicht als Aufgabe erkannt', () => {
    expect(decodeFile('{"devices":[],"links":[]}').kind).toBe('other');
  });
});

describe('Beispielaufgaben', () => {
  for (const ex of EXAMPLE_TASKS) {
    it(`${ex.task.title}: Startnetz ist noch nicht gelöst, Lösung ist vollständig`, () => {
      const start = score(evaluate(ex.task.checks, ex.task.start));
      expect(start.points).toBeLessThan(start.max);
      const solved = score(evaluate(ex.task.checks, ex.solution()));
      expect(solved.points).toBe(solved.max);
    });
  }
});

describe('Routing über zwei Router', () => {
  it('PCs in zwei Netzen erreichen sich über statische Routen', () => {
    const t: Topology = { devices: [], links: [] };
    const add = (type: Parameters<typeof createDevice>[0]) => {
      const d = createDevice(type, 0, 0, t);
      t.devices.push(d);
      return d;
    };
    const pcA = add('pc');
    const pcB = add('pc');
    const r1 = add('router');
    const r2 = add('router');
    pcA.ports[0].ip = '192.168.1.10';
    pcA.gateway = '192.168.1.1';
    pcB.ports[0].ip = '192.168.2.10';
    pcB.gateway = '192.168.2.1';
    r1.ports[0].ip = '192.168.1.1';
    r1.ports[1].ip = '10.0.0.1';
    r1.ports[1].mask = '255.255.255.252';
    r2.ports[0].ip = '192.168.2.1';
    r2.ports[1].ip = '10.0.0.2';
    r2.ports[1].mask = '255.255.255.252';
    r1.routes = [{ network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.0.2' }];
    r2.routes = [{ network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.0.1' }];
    connect(t, { device: pcA.id, port: 0 }, { device: r1.id, port: 0 });
    connect(t, { device: pcB.id, port: 0 }, { device: r2.id, port: 0 });
    connect(t, { device: r1.id, port: 1 }, { device: r2.id, port: 1 });

    const engine = new Engine(t);
    const host = engine.device(pcA.id) as HostDevice;
    const lines: string[] = [];
    host.tracert('192.168.2.10', (l) => lines.push(l), () => {});
    engine.runUntilIdle();
    const hops = lines.filter((l) => /^\s+\d+\s/.test(l));
    expect(hops.map((l) => l.trim().split(/\s+/).pop()?.replace(/^\[|\]$/g, ""))).toEqual(['192.168.1.1', '10.0.0.2', '192.168.2.10']);

    // ohne Rückroute keine Antwort
    r2.routes = [];
    const res = evaluate([{ id: '1', type: 'ping', from: pcA.id, to: pcB.id, expect: true, points: 1 }], t);
    expect(res[0].ok).toBe(false);
  });
});

describe('Default-Route als statische Route', () => {
  it('„0.0.0.0 0.0.0.0 203.0.113.1“ zählt wie das Feld Default-Route (Aufgabe „Ab ins Internet“)', async () => {
    const { evaluate: ev, score: sc } = await import('../src/task/checker');
    const ex = internet();
    const t = structuredClone(ex.task.start);
    const r = t.devices.find((d) => d.type === 'router')!;
    r.ports[2].ip = '203.0.113.2';
    r.ports[2].mask = '255.255.255.252';
    r.nat = true;
    r.routes = [{ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '203.0.113.1' }];
    expect(sc(ev(ex.task.checks, t))).toEqual({ points: 10, max: 10 });
    const engine = new Engine(t);
    const row = engine.device(r.id)!.status()[0].rows.find((x) => x[1] === '0.0.0.0/0');
    expect(row?.[0]).toBe('S*');
  });
});
