// „Selbst testen“: Verbindungsregeln zählen erst, wenn der Schüler selbst getestet hat.
import { describe, expect, it } from 'vitest';
import { TASK_FOLDERS, firmennetzFolder } from '../src/task/folders';
import { applySelfTests, evaluate, score } from '../src/task/checker';
import { Engine, type UserTest } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import type { Topology } from '../src/model/topology';

/** Simuliert die Oberfläche: Engine mit Mitschrift der eigenen Tests */
function session(topo: Topology) {
  const engine = new Engine(structuredClone(topo));
  const tests: UserTest[] = [];
  engine.onUserTest = (x) => tests.push(x);
  engine.runUntilIdle();
  const host = (name: string) => {
    const cfg = engine.topo.devices.find((d) => d.name === name)!;
    return engine.device(cfg.id) as HostDevice;
  };
  const ping = (from: string, target: string) => {
    host(from).ping(target, () => {}, () => {}, 1);
    engine.runUntilIdle();
  };
  const browse = (from: string, url: string) => {
    host(from).browse(url, () => {});
    engine.runUntilIdle();
  };
  return { tests, ping, browse };
}

const folder = TASK_FOLDERS.find((f) => f.tasks.every((t) => t.task.selfTest))!;

describe('Selbst testen', () => {
  it('Einsteiger-Ordner nutzt „selbst testen“, das Firmennetz nicht', () => {
    expect(folder).toBeTruthy();
    expect(firmennetzFolder().tasks.some((t) => t.task.selfTest)).toBe(false);
  });

  it('gelöst, aber ungetestet: nichts erfüllt und das Ergebnis wird nicht verraten', () => {
    const ex = folder.tasks[0];
    const sol = ex.solution();
    const auto = evaluate(ex.task.checks, sol);
    expect(score(auto).points).toBe(score(auto).max);
    const r = applySelfTests(auto, [], sol);
    expect(score(r).points).toBe(0);
    expect(r.every((x) => x.untested && x.detail === r[0].detail)).toBe(true);
  });

  it('Aufgabe 1: Test vor der Reparatur zählt nicht, Test danach schon', () => {
    const ex = folder.tasks[0];
    const before = session(ex.task.start);
    before.ping('PC2', '192.168.1.10'); // PC2 hat noch keine Adresse
    const sol = ex.solution();
    const r1 = applySelfTests(evaluate(ex.task.checks, sol), before.tests, sol);
    expect(r1[0].ok).toBe(false);
    expect(r1[0].untested).toBeFalsy(); // getestet, aber erfolglos → Hinweis darf erscheinen

    const after = session(sol);
    after.ping('PC2', '192.168.1.10');
    after.ping('PC2', '192.168.1.11');
    after.ping('PC0', '192.168.1.12');
    const r2 = applySelfTests(evaluate(ex.task.checks, sol), [...before.tests, ...after.tests], sol);
    expect(score(r2).points).toBe(score(r2).max);
  });

  it('Aufgabe 4: Webseite über den Namen und die Adresse selbst aufrufen', () => {
    const ex = folder.tasks[3];
    const sol = ex.solution();
    const s = session(sol);
    s.browse('PC1', 'http://www.schule.lan/');
    s.browse('PC1', '192.168.1.10');
    const partial = applySelfTests(evaluate(ex.task.checks, sol), s.tests, sol);
    expect(partial.filter((x) => !x.ok).length).toBe(1); // PC0 noch nicht getestet
    s.browse('PC0', 'www.schule.lan');
    const r = applySelfTests(evaluate(ex.task.checks, sol), s.tests, sol);
    expect(score(r).points).toBe(score(r).max);
  });

  it('Aufgabe 5: „erreicht NICHT“ braucht einen erfolglosen eigenen Test', () => {
    const ex = folder.tasks[4];
    const sol = ex.solution();
    const s = session(sol);
    s.ping('PC Verwaltung 3', '192.168.10.11');
    s.ping('PC Verwaltung 3', '192.168.10.12');
    s.ping('PC Verwaltung 1', '192.168.10.12');
    let r = applySelfTests(evaluate(ex.task.checks, sol), s.tests, sol);
    expect(r.filter((x) => !x.ok).map((x) => x.label)).toHaveLength(1);
    s.ping('PC Verwaltung 3', '192.168.20.11');
    r = applySelfTests(evaluate(ex.task.checks, sol), s.tests, sol);
    expect(score(r).points).toBe(score(r).max);
  });
});

describe('Router-Ping in der Checkliste', () => {
  it('Subnetting Aufgabe 4: Router-A erreicht Router-B erst nach der Reparatur, eigener Router-Ping zählt', async () => {
    const { subnettingFolder } = await import('../src/task/folders');
    const { RouterDevice } = await import('../src/sim/devices/router');
    const ex = subnettingFolder().tasks[3];
    const rule = (topo: Topology) => evaluate(ex.task.checks, topo).find((r) => r.label.startsWith('Router-A'))!;
    expect(rule(ex.task.start).ok).toBe(false);
    const sol = ex.solution();
    expect(rule(sol).ok).toBe(true);

    // selbst in der Router-Konsole pingen
    const engine = new Engine(structuredClone(sol));
    const tests: UserTest[] = [];
    engine.onUserTest = (x) => tests.push(x);
    engine.runUntilIdle();
    const ra = engine.device(engine.topo.devices.find((d) => d.name === 'Router-A')!.id) as InstanceType<typeof RouterDevice>;
    ra.ping('10.0.0.2', () => {}, () => {});
    engine.runUntilIdle();
    const r = applySelfTests(evaluate(ex.task.checks, sol), tests, sol).find((x) => x.label.startsWith('Router-A'))!;
    expect(r.ok).toBe(true);
  });
});

describe('Selbst testen mit tracert', () => {
  it('Fehlersuche Internetzugang, Teil 2: zählt nur nach einem erfolgreichen tracert, nicht nach ping', async () => {
    const { internetFaultFolder } = await import('../src/task/folders-test');
    const ex = internetFaultFolder().tasks[1];
    const sol = ex.solution();
    const auto = evaluate(ex.task.checks, sol);
    const run = (cmd: 'ping' | 'tracert') => {
      const engine = new Engine(structuredClone(sol));
      const tests: UserTest[] = [];
      engine.onUserTest = (x) => tests.push(x);
      engine.runUntilIdle();
      const pc1 = engine.device(engine.topo.devices.find((d) => d.name === 'PC1')!.id) as HostDevice;
      if (cmd === 'ping') pc1.ping('8.8.8.8', () => {}, () => {}, 1);
      else pc1.tracert('8.8.8.8', () => {}, () => {});
      engine.runUntilIdle();
      return applySelfTests(auto, tests, sol)[0];
    };
    expect(run('ping').ok).toBe(false);
    expect(run('tracert').ok).toBe(true);

    // vor der Reparatur: tracert kommt nicht an → zählt nicht
    const engine = new Engine(structuredClone(ex.task.start));
    const tests: UserTest[] = [];
    engine.onUserTest = (x) => tests.push(x);
    engine.runUntilIdle();
    const pc1 = engine.device(engine.topo.devices.find((d) => d.name === 'PC1')!.id) as HostDevice;
    pc1.tracert('8.8.8.8', () => {}, () => {});
    engine.runUntilIdle();
    expect(tests.at(-1)).toMatchObject({ kind: 'tracert', ok: false });
  });
});
