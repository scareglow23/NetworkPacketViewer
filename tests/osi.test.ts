// OSI-Sicht: Kapselung, Entkapselung und Vergleich mit dem vorigen Hop.
import { describe, expect, it } from 'vitest';
import { specToTopology, type NetworkSpec } from '../src/model/spec';
import { Engine, type LogEntry } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import { encapsulation, hopChanges, inbound, isResponse, layerLabel, previousHop, relabel, segmentsAfter } from '../src/ui/osi';

const net: NetworkSpec = {
  devices: [
    { name: 'Internet', type: 'internet' },
    {
      name: 'R1',
      type: 'router',
      interfaces: { 'Gi0/0': { ip: '192.168.1.1' }, 'Gi0/1': { ip: '192.168.2.1' }, WAN: { ip: '203.0.113.2' } },
      defaultRoute: '203.0.113.1',
      nat: true,
    },
    { name: 'SW1', type: 'switch' },
    { name: 'A', type: 'pc', ip: '192.168.1.10', gateway: '192.168.1.1' },
    { name: 'B', type: 'pc', ip: '192.168.2.10', gateway: '192.168.2.1' },
  ],
  links: [['Internet', 'R1:WAN'], ['R1:Gi0/0', 'SW1'], ['A', 'SW1'], ['R1:Gi0/1', 'B']],
};

function run(target: string) {
  const { topo } = specToTopology(net);
  const engine = new Engine(topo);
  const id = (n: string) => topo.devices.find((d) => d.name === n)!.id;
  (engine.device(id('A')) as HostDevice).ping(target, () => {}, () => {}, 1);
  engine.runUntilIdle();
  const find = (from: string, to: string, type = 'echo-request') =>
    engine.log.find(
      (e) =>
        e.link?.from.device === id(from) &&
        e.link?.to.device === id(to) &&
        e.frame?.payload.kind === 'IPv4' &&
        e.frame.payload.payload.kind === 'ICMP' &&
        e.frame.payload.payload.type === type,
    ) as LogEntry;
  return { topo, engine, id, find };
}

describe('Kapselung', () => {
  it('HTTP-Anfrage: Daten → Segment → Paket → Frame → Bits', () => {
    const f = {
      src: 'AA',
      dst: 'BB',
      payload: {
        kind: 'IPv4' as const,
        src: '1.1.1.1',
        dst: '2.2.2.2',
        ttl: 128,
        payload: { kind: 'TCP' as const, srcPort: 1025, dstPort: 80, flags: ['PSH' as const, 'ACK' as const], seq: 1, ack: 1, http: { kind: 'HTTP' as const, method: 'GET' as const, path: '/' } },
      },
    };
    const steps = encapsulation(f);
    expect(steps.map((s) => s.layer)).toEqual([7, 4, 3, 2, 1]);
    expect(steps.map((s) => s.pdu)).toEqual(['Daten', 'Segment', 'Paket', 'Frame', 'Bits']);
    expect(segmentsAfter(steps, steps.length - 1).map((s) => s.label)).toEqual(['Ethernet-Header', 'IPv4-Header', 'TCP-Header', 'HTTP', 'FCS']);
    expect(encapsulation(f, 'router').map((s) => s.layer)).toEqual([3, 2, 1]);
    expect(encapsulation(f, 'switch').map((s) => s.layer)).toEqual([2, 1]);
  });

  it('ping: Daten (7), dann ICMP + IP zusammen auf Schicht 3 – ohne Schicht 4', () => {
    const { find } = run('192.168.2.10');
    const steps = encapsulation(find('A', 'SW1').frame!);
    expect(steps.map((s) => s.layer)).toEqual([7, 3, 2, 1]);
    expect(segmentsAfter(steps, steps.length - 1).map((s) => s.label)).toEqual(['Ethernet-Header', 'IPv4-Header', 'ICMP-Header', 'ping-Daten', 'FCS']);
  });

  it('jede Schicht kommt höchstens einmal vor (alle Frames eines Ablaufs, alle Rollen)', () => {
    const { engine } = run('203.0.113.1');
    for (const e of engine.log) {
      if (!e.frame) continue;
      for (const role of ['origin', 'router', 'switch'] as const) {
        const layers = encapsulation(e.frame, role).map((s) => s.layer);
        expect(new Set(layers).size, e.info + " (" + role + ")").toBe(layers.length);
        expect([...layers].sort((a, b) => b - a)).toEqual(layers);
      }
    }
  });
});

describe('Vorheriger Hop', () => {
  it('Router: neue MAC-Adressen, TTL −1, IP-Adressen gleich', () => {
    const { engine, find } = run('192.168.2.10');
    const e = find('R1', 'B');
    const prev = previousHop(engine.log, e.frame!, e.link!, e.time - 1);
    expect(prev?.link?.to.device).toBe(e.link!.from.device);
    const ch = hopChanges(prev!.frame!, e.frame!, 'router');
    const changed = ch.filter((c) => c.changed).map((c) => c.field);
    expect(changed).toEqual(expect.arrayContaining(['Quell-MAC', 'Ziel-MAC', 'TTL']));
    expect(changed).not.toContain('Quell-IP');
    expect(changed).not.toContain('Ziel-IP');
  });

  it('Switch: Frame unverändert', () => {
    const { engine, find } = run('192.168.2.10');
    const e = find('SW1', 'R1');
    const prev = previousHop(engine.log, e.frame!, e.link!, e.time - 1);
    expect(prev).not.toBeNull();
    expect(hopChanges(prev!.frame!, e.frame!, 'switch').some((c) => c.changed)).toBe(false);
  });

  it('NAT: Quell-IP wird ersetzt, die freie ICMP-ID bleibt erhalten (Port-Erhaltung)', () => {
    const { engine, find } = run('203.0.113.1');
    const e = find('R1', 'Internet');
    const prev = previousHop(engine.log, e.frame!, e.link!, e.time - 1);
    expect(prev).not.toBeNull();
    const changed = hopChanges(prev!.frame!, e.frame!, 'router').filter((c) => c.changed);
    expect(changed.map((c) => c.field)).toContain('Quell-IP');
    expect(changed.map((c) => c.field)).not.toContain('ICMP-ID');
    expect(changed.find((c) => c.field === 'Quell-IP')?.why).toContain('NAT');
  });

  it('Der erste Hop hat keinen Vorgänger', () => {
    const { engine, find } = run('192.168.2.10');
    const e = find('A', 'SW1');
    expect(previousHop(engine.log, e.frame!, e.link!, e.time - 1)).toBeNull();
  });
});

describe('Entkapselung', () => {
  it('Router leitet weiter (bis Schicht 3), Ziel verarbeitet, Switch nur Schicht 2', () => {
    const { topo, engine, find } = run('192.168.2.10');
    const atRouter = find('SW1', 'R1');
    const r = inbound(topo, engine, atRouter.frame!, atRouter.link!.to);
    expect(r[r.length - 1]).toMatchObject({ layer: 3, verdict: 'forward' });
    const atB = find('R1', 'B');
    const b = inbound(topo, engine, atB.frame!, atB.link!.to);
    expect(b[b.length - 1]).toMatchObject({ layer: 3, verdict: 'deliver' });
    const atSw = find('A', 'SW1');
    const s = inbound(topo, engine, atSw.frame!, atSw.link!.to);
    expect(Math.max(...s.map((x) => x.layer))).toBe(2);
    expect(s[s.length - 1].verdict).toBe('forward');
  });

  it('Fremde Ziel-MAC wird auf Schicht 2 verworfen', () => {
    const { topo, engine, find, id } = run('192.168.2.10');
    const e = find('R1', 'B');
    const steps = inbound(topo, engine, { ...e.frame!, dst: '00:11:22:33:44:55' }, { device: id('B'), port: 0 });
    expect(steps[steps.length - 1]).toMatchObject({ layer: 2, verdict: 'drop' });
  });
});

describe('Antwort erkennen (In/Out am Endgerät)', () => {
  it('Echo-Antwort gehört zur Echo-Anfrage, ARP-Antwort zur ARP-Anfrage', () => {
    const { engine, find, id } = run('192.168.2.10');
    const req = find('R1', 'B');
    const rep = find('B', 'R1', 'echo-reply');
    expect(isResponse(req.frame!, rep.frame!)).toBe(true);
    expect(isResponse(rep.frame!, req.frame!)).toBe(false);
    const arp = (op: string, from: string) =>
      engine.log.find((e) => e.frame?.payload.kind === 'ARP' && e.frame.payload.op === op && e.link?.from.device === id(from))!;
    expect(isResponse(arp('request', 'R1').frame!, arp('reply', 'B').frame!)).toBe(true);
  });

  it('weitergeleitetes Paket ist keine Antwort', () => {
    const { find } = run('192.168.2.10');
    expect(isResponse(find('SW1', 'R1').frame!, find('R1', 'B').frame!)).toBe(false);
  });
});

describe('TCP/IP-Modell', () => {
  it('rechnet Schichtnummern um', () => {
    expect(layerLabel(7, 'tcpip')).toEqual({ num: 4, name: 'Anwendung' });
    expect(layerLabel(3, 'tcpip').name).toBe('Internet');
    expect(relabel('ausgepackt bis Schicht 3, Schicht 4–7 bleiben', 'tcpip')).toBe('ausgepackt bis Schicht 2, Schicht 3–4 bleiben');
    expect(relabel('Schicht 1 und Schicht 2', 'tcpip')).toBe('Schicht 1 und Schicht 1');
    expect(relabel('Schicht 3', 'osi')).toBe('Schicht 3');
  });
});
