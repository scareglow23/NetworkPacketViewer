// Sammlung „Filialen vernetzen“ und zusätzliche Router-Schnittstellen
import { describe, expect, it } from 'vitest';
import { branchRoutingFolder } from '../src/task/folders';
import { evaluate } from '../src/task/checker';
import { addRouterPort, connect, createDevice, removePortAt, type Topology } from '../src/model/topology';
import type { CheckDraft } from '../src/model/task';

const byName = (topo: Topology, name: string) => topo.devices.find((d) => d.name === name)!;
const ping = (topo: Topology, from: string, to: string) =>
  evaluate([{ type: 'ping', from: byName(topo, from).id, to: byName(topo, to).id, expect: true, points: 1, id: 'x' } as CheckDraft & { id: string }], topo)[0].ok;
/** Kabel zwischen zwei Geräten ziehen (Leitung fällt aus) */
const cut = (topo: Topology, a: string, b: string) => {
  const [x, y] = [byName(topo, a).id, byName(topo, b).id];
  topo.links = topo.links.filter((l) => !((l.a.device === x && l.b.device === y) || (l.a.device === y && l.b.device === x)));
};

describe('Filialen vernetzen', () => {
  const folder = branchRoutingFolder();

  it('Router Essen hat die Schnittstellen aus dem Netzplan, dsl ist der WAN-Port', () => {
    const essen = byName(folder.tasks[0].task.start, 'Router Essen');
    expect(essen.ports.map((p) => p.name)).toEqual(['IF1', 'IF2', 'dsl', 'IF3', 'IF4']);
  });

  it('Lösung von Aufgabe 3: vollständige Routing-Tabelle des Routers Essen (IF2–IF4 mit der niedrigsten Adresse)', () => {
    const essen = byName(folder.tasks[2].solution(), 'Router Essen');
    expect(essen.ports.slice(1).map((p) => p.ip)).toEqual(['192.168.0.1', '210.10.10.2', '192.168.0.5', '192.168.0.9']);
    expect(essen.routes!.map((r) => `${r.network} ${r.mask} ${r.nextHop}`)).toEqual([
      '10.2.0.0 255.255.0.0 192.168.0.2',
      '10.3.0.0 255.255.0.0 192.168.0.6',
      '10.4.0.0 255.255.0.0 192.168.0.10',
      '0.0.0.0 0.0.0.0 210.10.10.1',
    ]);
  });

  it('mit RIP und neuer Leitung: fällt Essen–Duisburg aus, geht es über Bochum weiter', () => {
    const topo = folder.tasks[3].solution();
    cut(topo, 'Router Essen', 'Router Duisburg');
    expect(ping(topo, 'PC Duisburg', 'Fileserver')).toBe(true);
  });

  it('Aufgabe 4: RIP an, aber statische Routen stehen gelassen – nicht gelöst', () => {
    const ex = folder.tasks[3];
    const topo = ex.solution();
    for (const name of ['Router Bochum', 'Router Duisburg', 'Router Dortmund']) byName(topo, name).routes = structuredClone(byName(ex.task.start, name).routes);
    byName(topo, 'Router Essen').routes = structuredClone(byName(ex.task.start, 'Router Essen').routes);
    const failed = evaluate(ex.task.checks, topo).filter((r) => !r.ok).map((r) => r.label);
    expect(failed).toContain('Router Essen: statisch nur noch die Route ins Internet');
    expect(failed).toContain('Router Dortmund: keine statischen Routen mehr');
  });

  it('Aufgabe 2 verlangt, dass die Schüler selbst pingen', () => {
    expect(folder.tasks[1].task.selfTest).toBe(true);
  });

  it('nur statische Routen: fällt Essen–Duisburg aus, ist Duisburg abgeschnitten', () => {
    const topo = folder.tasks[3].task.start;
    cut(topo, 'Router Essen', 'Router Duisburg');
    expect(ping(topo, 'PC Duisburg', 'Fileserver')).toBe(false);
  });
});

describe('Router: zusätzliche Schnittstellen', () => {
  it('Router ab Werk mit fünf Schnittstellen; weitere kommen ans Ende (Gi0/4 …), höchstens acht', () => {
    const topo: Topology = { devices: [], links: [] };
    const r = createDevice('router', 0, 0, topo);
    expect(r.ports.map((p) => p.name)).toEqual(['Gi0/0', 'Gi0/1', 'WAN', 'Gi0/2', 'Gi0/3']);
    expect(addRouterPort(r)!.name).toBe('Gi0/4');
    expect(addRouterPort(r)!.name).toBe('Gi0/5');
    while (addRouterPort(r));
    expect(r.ports.length).toBe(8);
  });

  it('Löschen einer Schnittstelle: Kabel und Subinterfaces dahinter rücken nach', () => {
    const topo: Topology = { devices: [], links: [] };
    const r = createDevice('router', 0, 0, topo);
    const pc = createDevice('pc', 100, 0, topo);
    topo.devices.push(r, pc);
    r.ports.push({ name: 'Gi0/0.10', mac: r.ports[0].mac, ip: '', mask: '', parent: 0, vlan: 10 }); // Index 5
    addRouterPort(r); // Gi0/4, Index 6 – hinter dem Subinterface
    r.ports.push({ name: 'Gi0/4.20', mac: r.ports[6].mac, ip: '', mask: '', parent: 6, vlan: 20 });
    connect(topo, { device: r.id, port: 6 }, { device: pc.id, port: 0 });
    removePortAt(topo, r, 5); // Subinterface Gi0/0.10 löschen
    expect(r.ports[5].name).toBe('Gi0/4');
    expect(r.ports[6].parent).toBe(5);
    const end = [topo.links[0].a, topo.links[0].b].find((e) => e.device === r.id)!;
    expect(end.port).toBe(5);
  });
});

describe('Einzelne Regel „selbst testen“', () => {
  it('Aufgabe 3: die Webseite zählt erst nach eigenem Aufruf, die Pings sofort', async () => {
    const { applySelfTests } = await import('../src/task/checker');
    const ex = branchRoutingFolder().tasks[2];
    const topo = ex.solution();
    const auto = evaluate(ex.task.checks, topo);
    expect(auto.every((r) => r.ok)).toBe(true);
    const untested = applySelfTests(auto, [], topo, !!ex.task.selfTest);
    expect(untested.filter((r) => !r.ok).map((r) => r.check.type)).toEqual(['http']);
    const pc = byName(topo, 'PC Bochum').id;
    const tested = applySelfTests(auto, [{ kind: 'http', from: pc, target: 'www.example.com', ok: true }], topo, !!ex.task.selfTest);
    expect(tested.every((r) => r.ok)).toBe(true);
  });
});
