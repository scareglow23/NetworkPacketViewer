import { describe, expect, it } from 'vitest';
import { createExample } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';

function setup() {
  const topo = createExample();
  const engine = new Engine(topo);
  const host = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
  const arpCount = (from: number) => engine.log.slice(from).filter((e) => e.proto === 'ARP').length;
  const ping = (h: HostDevice, target: string) => {
    const start = engine.log.length;
    h.ping(target, () => {}, () => {}, 1);
    engine.runUntilIdle();
    return arpCount(start);
  };
  return { engine, host, ping };
}

describe('ARP-Cache', () => {
  it('ARP nur beim ersten Kontakt, danach aus dem Cache', () => {
    const { host, ping } = setup();
    expect(ping(host('PC0'), '192.168.1.10')).toBeGreaterThan(0);
    expect(ping(host('PC0'), '192.168.1.10')).toBe(0);
  });

  it('Konfigurationsänderung ohne neue Adresse behält den Cache', () => {
    const { host, ping } = setup();
    const pc = host('PC0');
    ping(pc, '192.168.1.10');
    pc.cfg.name = 'PC-Neu';
    pc.cfg.dns = '8.8.8.8';
    pc.configUpdated();
    expect(pc.arp.has('192.168.1.10')).toBe(true);
    expect(ping(pc, '192.168.1.10')).toBe(0);
  });

  it('neue eigene IP leert den Cache und sendet Gratuitous ARP', () => {
    const { engine, host, ping } = setup();
    const pc = host('PC0');
    ping(pc, '192.168.1.10');
    const start = engine.log.length;
    pc.cfg.ports[0].ip = '192.168.1.21';
    pc.configUpdated();
    engine.runUntilIdle();
    expect(pc.arp.size).toBe(0);
    expect(engine.log.slice(start).some((e) => e.info.includes('Wer hat 192.168.1.21? (fragt 192.168.1.21)'))).toBe(true);
  });

  it('Gratuitous ARP aktualisiert vorhandene Einträge der Nachbarn', () => {
    const { engine, host, ping } = setup();
    const pc = host('PC0');
    const srv = host('Server0');
    ping(pc, '192.168.1.10');
    const oldMac = srv.arp.get('192.168.1.20')?.mac;
    pc.cfg.ports[0].mac = '00:1A:00:00:00:99';
    pc.cfg.ports[0].ip = '192.168.1.22';
    pc.configUpdated();
    pc.cfg.ports[0].ip = '192.168.1.20';
    pc.configUpdated();
    engine.runUntilIdle();
    expect(oldMac).toBeDefined();
    expect(srv.arp.get('192.168.1.20')?.mac).toBe('00:1A:00:00:00:99');
  });

  it('Zurücksetzen leert den Cache, danach kommt wieder ARP', () => {
    const { engine, host, ping } = setup();
    ping(host('PC0'), '192.168.1.10');
    engine.reset();
    expect(ping(host('PC0'), '192.168.1.10')).toBeGreaterThan(0);
  });

  it('ICMP wartet sichtbar am PC, bis ARP aufgelöst ist', () => {
    const { engine, host } = setup();
    const pc = host('PC0');
    pc.ping('192.168.1.10', () => {}, () => {}, 1);
    const w = pc.waiting();
    expect(w.length).toBe(1);
    expect(w[0].packet.payload.kind).toBe('ICMP');
    expect(w[0].nextHop).toBe('192.168.1.10');
    engine.runUntilIdle();
    expect(pc.waiting().length).toBe(0);
  });

  it('ARP-Anfrage wird bei Unbeteiligten als verworfen markiert, beim Ziel nicht', () => {
    const { engine, host } = setup();
    host('PC0').ping('192.168.1.10', () => {}, () => {}, 1);
    engine.runUntilIdle();
    const req = engine.log.filter((e) => e.frame?.payload.kind === 'ARP' && e.frame.payload.op === 'request' && e.from === 'Switch0');
    const dropped = req.filter((e) => e.dropped).map((e) => e.at).sort();
    expect(dropped).toEqual(['Handy0', 'Notebook0', 'Router0']);
    expect(req.find((e) => e.at === 'Server0')?.dropped).toBeUndefined();
    expect(req.find((e) => e.at === 'Router0')?.dropped).toContain('gilt nicht mir');
    // Switches verwerfen nichts – sie leiten weiter
    expect(engine.log.filter((e) => e.at === 'Switch0' && e.dropped)).toHaveLength(0);
  });

  it('meldet IP-Adressenkonflikte', () => {
    const { engine, host } = setup();
    const pc = host('PC0');
    pc.cfg.ports[0].ip = '192.168.1.10'; // gleiche IP wie der Server
    pc.configUpdated();
    engine.runUntilIdle();
    expect(engine.log.some((e) => e.info.includes('IP-Adressenkonflikt'))).toBe(true);
  });
});
