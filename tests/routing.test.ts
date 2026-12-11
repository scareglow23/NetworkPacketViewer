import { describe, expect, it } from 'vitest';
import { createStaticRouting } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { RouterDevice } from '../src/sim/devices/router';

function setup() {
  const topo = createStaticRouting();
  const engine = new Engine(topo);
  const byType = (type: string, n = 0) => topo.devices.filter((d) => d.type === type)[n];
  const host = (type: string, n = 0) => engine.device(byType(type, n).id) as HostDevice;
  return { topo, engine, byType, host };
}

function run(engine: Engine, start: (print: (l: string) => void, done: () => void) => void): string[] {
  const lines: string[] = [];
  start(
    (l) => lines.push(l),
    () => undefined,
  );
  engine.runUntilIdle();
  return lines;
}

const replies = (lines: string[], from: string) => lines.filter((l) => l.startsWith(`Antwort von ${from}:`) && l.includes('Bytes=')).length;

describe('Beispielnetz: statisches Routing über drei Router', () => {
  it('PC in LAN A erreicht PC in LAN B', () => {
    const { engine, host } = setup();
    const lines = run(engine, (p, d) => host('pc', 0).ping('192.168.2.10', p, d));
    expect(replies(lines, '192.168.2.10')).toBeGreaterThan(0);
  });

  it('auch in Gegenrichtung (Notebook in LAN B → Notebook in LAN A)', () => {
    const { engine, host } = setup();
    const lines = run(engine, (p, d) => host('laptop', 1).ping('192.168.1.11', p, d));
    expect(replies(lines, '192.168.1.11')).toBeGreaterThan(0);
  });

  it('tracert zeigt alle drei Router', () => {
    const { engine, host } = setup();
    const lines = run(engine, (p, d) => host('pc', 0).tracert('192.168.2.10', p, d)).join('\n');
    for (const hop of ['192.168.1.1', '10.0.0.2', '10.0.0.6', '192.168.2.10']) expect(lines).toContain(hop);
  });

  it('ohne Route am mittleren Router geht es nicht mehr', () => {
    const { engine, host, byType } = setup();
    const r1 = byType('router', 1);
    r1.routes = r1.routes?.filter((r) => r.network !== '192.168.2.0');
    (engine.device(r1.id) as RouterDevice).configUpdated();
    const lines = run(engine, (p, d) => host('pc', 0).ping('192.168.2.10', p, d));
    expect(replies(lines, '192.168.2.10')).toBe(0);
  });
});
