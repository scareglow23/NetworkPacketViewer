import { describe, expect, it } from 'vitest';
import { createExample } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { RouterDevice } from '../src/sim/devices/router';
import { t } from '../src/i18n';

function setup() {
  const topo = createExample();
  const engine = new Engine(topo);
  const dev = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id)!;
  return { engine, pc: dev('PC0') as HostDevice, router: dev('Router0') as RouterDevice };
}

const natTables = (r: RouterDevice) => {
  const s = r.status();
  return {
    ifaces: s.find((x) => x.title === t('sim.router.natIfaces')),
    table: s.find((x) => x.title === t('sim.router.natTable')),
  };
};

describe('NAT-Tabellen im Router-Status', () => {
  it('zeigt Inside/Outside-Schnittstellen und eine leere Übersetzungstabelle', () => {
    const { router } = setup();
    const { ifaces, table } = natTables(router);
    expect(ifaces?.rows.some((r) => r[0] === 'WAN' && r[2] === '203.0.113.2')).toBe(true);
    expect(ifaces?.rows.some((r) => r[2] === '192.168.1.0/24')).toBe(true);
    expect(ifaces?.note).toBeUndefined();
    expect(table?.rows).toEqual([]);
  });

  it('trägt nach einem Ping ins Internet die Übersetzung mit Paketzählern ein', () => {
    const { engine, pc, router } = setup();
    pc.ping('93.184.216.34', () => {}, () => {}, 2);
    engine.runUntilIdle();
    const rows = natTables(router).table!.rows.filter((r) => r[0] === 'ICMP');
    expect(rows).toHaveLength(1);
    const [, insideLocal, insideGlobal, outside, packets] = rows[0];
    expect(insideLocal.startsWith(`${pc.cfg.ports[0].ip}:`) || insideLocal.startsWith('192.168.1.')).toBe(true);
    expect(insideGlobal).toMatch(/^203\.0\.113\.2:\d+$/);
    expect(outside).toBe('93.184.216.34');
    expect(packets).toBe('2 / 2');
  });

  it('weist darauf hin, wenn der WAN-Port keine Adresse hat', () => {
    const { router } = setup();
    router.cfg.ports[2].ip = '';
    expect(natTables(router).ifaces?.note).toBe(t('sim.router.natNoWan'));
  });

  it('ohne NAT keine NAT-Tabellen', () => {
    const { router } = setup();
    router.cfg.nat = false;
    expect(natTables(router).table).toBeUndefined();
  });
});

describe('NAT-Router ist bei Antworten nicht das Ziel (kein Haken im Netzplan)', () => {
  it('Antwort an die WAN-Adresse wird per NAT weitergeleitet, ein Ping an den Router selbst nicht', () => {
    const { engine, pc, router } = setup();
    pc.ping('93.184.216.34', () => {}, () => {}, 1);
    pc.ping('203.0.113.2', () => {}, () => {}, 1);
    engine.runUntilIdle();
    const wanIn = engine.log.filter(
      (e) => e.frame && e.link?.to.device === router.cfg.id && e.link.to.port === 2 && e.frame.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'ICMP',
    );
    expect(wanIn.length).toBeGreaterThan(0);
    for (const e of wanIn) {
      const p = e.frame!.payload;
      if (p.kind === 'IPv4') expect(router.natForwards(p, 2)).toBe(true);
    }
    // Ping an die WAN-Adresse von außen (keine NAT-Verbindung): der Router ist selbst das Ziel
    const own = structuredClone(wanIn[0].frame!.payload);
    if (own.kind === 'IPv4' && own.payload.kind === 'ICMP') {
      own.payload.type = 'echo-request';
      own.payload.id = 4242;
      expect(router.natForwards(own, 2)).toBe(false);
    }
  });
});
