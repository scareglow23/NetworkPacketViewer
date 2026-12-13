// Aufgabenordner: Jede Aufgabe ist am Start ungelöst, ihre Lösung erfüllt alle Regeln,
// und die nächste Aufgabe beginnt genau mit dieser Lösung.
import { describe, expect, it } from 'vitest';
import { TASK_FOLDERS, firmennetzFolder } from '../src/task/folders';
import { evaluate, score } from '../src/task/checker';

describe('Aufgabenordner', () => {
  for (const folder of TASK_FOLDERS) {
    folder.tasks.forEach((ex, i) => {
      it(`${folder.title} – ${ex.task.title}`, () => {
        const start = evaluate(ex.task.checks, ex.task.start);
        expect(score(start).points, start.filter((r) => r.ok).map((r) => r.label).join('\n')).toBeLessThan(score(start).max);
        const solved = evaluate(ex.task.checks, ex.solution());
        expect(solved.filter((r) => !r.ok).map((r) => `${r.label}: ${r.detail}`)).toEqual([]);
        const next = folder.tasks[i + 1];
        if (next && folder.chained) expect(next.task.start).toEqual(ex.solution());
      });
    });
  }
});

describe('Firmennetz einrichten – Verkabelung und Anzeigetexte', () => {
  it('Core-Switch Port 1–3 gehen wie in der Skizze zum 2. OG, 1. OG und EG, die Checkliste nennt dieselbe Etage', () => {
    const ex = firmennetzFolder().tasks[0];
    const topo = ex.task.start;
    const core = topo.devices.find((d) => d.type === 'l3switch')!;
    const peer = (port: number) => {
      const l = topo.links.find((x) => (x.a.device === core.id && x.a.port === port) || (x.b.device === core.id && x.b.port === port))!;
      return topo.devices.find((d) => d.id === (l.a.device === core.id ? l.b.device : l.a.device))!.name;
    };
    expect([0, 1, 2].map(peer)).toEqual(['Switch-2.OG', 'Switch-1.OG', 'Switch-EG']);
    const labels = evaluate(ex.task.checks, topo).map((r) => r.label);
    expect(labels[0]).toMatch(/Port 1 \(Gi0\/1, zum 2\.OG\)/);
    expect(labels[1]).toMatch(/Port 2 \(Gi0\/2, zum 1\.OG\)/);
    expect(labels[2]).toMatch(/Port 3 \(Gi0\/3, zum EG\)/);
  });
});

describe('Regel Port-VLAN mit erlaubten VLANs', () => {
  it('„trunk 10,30,40“ prüft die Liste: alle erlaubt oder andere VLANs zählen nicht, Schreibweise egal', () => {
    const ex = firmennetzFolder().tasks[0];
    const solved = ex.solution();
    const core = solved.devices.find((d) => d.type === 'l3switch')!;
    const allowedCheck = ex.task.checks.find((c) => c.type === 'config' && c.field === 'portVlan' && c.port === 0 && c.value.startsWith('trunk '))!;
    const ok = () => evaluate([allowedCheck], solved)[0].ok;
    expect(core.ports[0].allowed).toBe('10,30,40');
    expect(ok()).toBe(true);
    core.ports[0].allowed = '40 , 10,30';
    expect(ok()).toBe(true);
    core.ports[0].allowed = '';
    expect(ok()).toBe(false);
    core.ports[0].allowed = '10-40';
    expect(ok()).toBe(false);
    core.ports[0].allowed = '10,30';
    expect(ok()).toBe(false);
  });
});

describe('Longest Prefix Match', () => {
  it('eine passendere statische Route (/26) schlägt das direkt verbundene Netz (/25)', async () => {
    const { subnettingFolder } = await import('../src/task/folders');
    const ex = subnettingFolder().tasks[4];
    const r = evaluate(ex.task.checks, ex.task.start);
    const byLabel = (s: string) => r.find((x) => x.label.startsWith(s))!;
    expect(byLabel('PC A1').ok).toBe(true); // .10 liegt nur im /25
    expect(byLabel('PC A2').ok).toBe(false); // .70 passt besser zur Route 192.168.50.64/26 → Router-2
    expect(byLabel('PC B1').ok).toBe(true);
  });
});
