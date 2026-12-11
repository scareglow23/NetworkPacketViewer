// Router haben kein eigenes Feld „Default-Route“ mehr: Sie ist eine statische Route 0.0.0.0/0.
import { describe, expect, it } from 'vitest';
import { fromJson, toJson } from '../src/model/serialize';
import { createExample } from '../src/model/example';
import { defaultRouteOf } from '../src/model/topology';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { normalizeTask, emptyTask } from '../src/model/task';

describe('Default-Route als statische Route', () => {
  it('Beispielnetz: Router hat 0.0.0.0/0 in den statischen Routen, kein eigenes Feld', () => {
    const r = createExample().devices.find((d) => d.type === 'router')!;
    expect(r.gateway).toBe('');
    expect(defaultRouteOf(r)).toBe('203.0.113.1');
  });

  it('ältere Datei mit Feld „Default-Route“ wird beim Laden umgestellt', () => {
    const topo = createExample();
    const r = topo.devices.find((d) => d.type === 'router')!;
    r.routes = [];
    r.gateway = '203.0.113.1'; // so sahen alte Dateien aus
    const loaded = fromJson(toJson(topo)).devices.find((d) => d.type === 'router')!;
    expect(loaded.gateway).toBe('');
    expect(loaded.routes).toEqual([{ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '203.0.113.1' }]);
  });

  it('ältere Aufgabe: Startnetz wird ebenfalls umgestellt', () => {
    const topo = createExample();
    const r = topo.devices.find((d) => d.type === 'router')!;
    r.routes = [];
    r.gateway = '203.0.113.1';
    const task = normalizeTask(emptyTask(topo));
    expect(defaultRouteOf(task.start.devices.find((d) => d.type === 'router')!)).toBe('203.0.113.1');
  });

  it('vereinfachtes Format (MCP): "defaultRoute" bleibt als Kurzform erhalten', () => {
    const spec = topologyToSpec(createExample());
    const r = spec.devices.find((d) => d.type === 'router')!;
    expect(r.defaultRoute).toBe('203.0.113.1');
    expect(r.routes ?? []).toEqual([]);
    const back = specToTopology(spec).topo.devices.find((d) => d.type === 'router')!;
    expect(defaultRouteOf(back)).toBe('203.0.113.1');
    expect(back.gateway).toBe('');
  });
});
