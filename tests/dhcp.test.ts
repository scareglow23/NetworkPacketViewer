import { describe, expect, it } from 'vitest';
import { createExample } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { ServerDevice } from '../src/sim/devices/server';
import type { RouterDevice } from '../src/sim/devices/router';
import { relayTopology } from '../src/task/examples';

function setup() {
  const topo = createExample();
  const engine = new Engine(topo);
  const host = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
  const renew = (h: HostDevice) => {
    const lines: string[] = [];
    h.renew((l) => lines.push(l), () => {});
    engine.runUntilIdle();
    return lines;
  };
  return { topo, engine, host, renew };
}

describe('DHCP-Relay', () => {
  const relaySetup = () => {
    const topo = relayTopology();
    const engine = new Engine(topo);
    const dev = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id)!;
    const renew = (h: HostDevice) => {
      h.renew(() => {}, () => {});
      engine.runUntilIdle();
    };
    return { topo, engine, dev, renew };
  };

  it('ohne Relay: Client im anderen Netz bekommt nur APIPA', () => {
    const { dev, renew } = relaySetup();
    const nb = dev('Notebook0') as HostDevice;
    renew(nb);
    expect(nb.ip).toMatch(/^169\.254\./);
  });

  it('mit Relay: Adresse aus dem Pool des entfernten Servers, GIADDR gesetzt', () => {
    const { engine, dev, renew } = relaySetup();
    const r = dev('Router0') as RouterDevice;
    r.cfg.ports[1].relay = true;
    r.cfg.ports[1].helper = '192.168.1.10';
    const nb = dev('Notebook0') as HostDevice;
    renew(nb);
    expect(nb.ip).toMatch(/^192\.168\.2\.1\d\d$/);
    expect(nb.cfg.gateway).toBe('192.168.2.1');
    const relayed = engine.log.filter((e) => e.info.includes('über Relay 192.168.2.1'));
    expect(relayed.length).toBeGreaterThan(0);
  });

  it('Relay eingetragen, aber nicht eingeschaltet → kein DHCP', () => {
    const { dev, renew } = relaySetup();
    const r = dev('Router0') as RouterDevice;
    r.cfg.ports[1].helper = '192.168.1.10';
    const nb = dev('Notebook0') as HostDevice;
    renew(nb);
    expect(nb.ip).toMatch(/^169\.254\./);
  });

  it('ein Server, zwei Bereiche: eigenes Netz direkt, anderes Netz über Relay', () => {
    const { dev, renew } = relaySetup();
    const r = dev('Router0') as RouterDevice;
    r.cfg.ports[1].relay = true;
    r.cfg.ports[1].helper = '192.168.1.10';
    const pc = dev('PC0') as HostDevice;
    pc.cfg.dhcpClient = true;
    const nb = dev('Notebook0') as HostDevice;
    renew(pc);
    renew(nb);
    expect(pc.ip).toMatch(/^192\.168\.1\.1\d\d$/);
    expect(pc.cfg.gateway).toBe('192.168.1.1');
    expect(nb.ip).toMatch(/^192\.168\.2\.1\d\d$/);
    expect(nb.cfg.gateway).toBe('192.168.2.1');
  });

  it('ohne passenden Bereich vergibt der Server nichts (auch nicht über Relay)', () => {
    const { engine, dev, renew } = relaySetup();
    const r = dev('Router0') as RouterDevice;
    r.cfg.ports[1].relay = true;
    r.cfg.ports[1].helper = '192.168.1.10';
    const srv = dev('Server0') as HostDevice;
    if (srv.cfg.services) srv.cfg.services.dhcpExtra = []; // Bereich „Klassenzimmer“ fehlt
    const nb = dev('Notebook0') as HostDevice;
    renew(nb);
    expect(nb.ip).toMatch(/^169\.254\./);
    expect(engine.log.some((e) => e.info.includes('Kein Bereich'))).toBe(true);
  });

  it('Gerät wechselt das Netz → neue Adresse aus dem passenden Bereich', () => {
    const { topo, engine, dev, renew } = relaySetup();
    const r = dev('Router0') as RouterDevice;
    r.cfg.ports[1].relay = true;
    r.cfg.ports[1].helper = '192.168.1.10';
    const nb = dev('Notebook0') as HostDevice;
    renew(nb);
    expect(nb.ip).toMatch(/^192\.168\.2\./);
    // Notebook an den Switch der Verwaltung umstecken
    const link = topo.links.find((l) => l.a.device === nb.cfg.id || l.b.device === nb.cfg.id)!;
    const swA = topo.devices.find((d) => d.name === 'Switch0')!;
    const end = link.a.device === nb.cfg.id ? link.b : link.a;
    end.device = swA.id;
    end.port = 5;
    engine.sync();
    renew(nb);
    expect(nb.ip).toMatch(/^192\.168\.1\./);
  });
});

describe('DHCP: keine doppelten Adressen', () => {
  it('nach "Zurücksetzen" (Vergabeliste leer) bekommt ein anderes Gerät nicht dieselbe Adresse', () => {
    const { engine, host, renew } = setup();
    const nb = host('Notebook0');
    const ph = host('Handy0');
    renew(nb);
    const first = nb.ip;
    engine.reset(); // Router vergisst seine Vergaben, Notebook behält die Adresse
    const lines = renew(ph);
    expect(ph.ip).not.toBe('');
    expect(ph.ip).not.toBe(first);
    expect(nb.ip).toBe(first);
    expect(lines.join('\n') + engine.log.map((e) => e.info).join('\n')).toMatch(/DECLINE|bereits/);
  });

  it('statisch vergebene Adresse im Pool wird nicht doppelt vergeben', () => {
    const { host, renew } = setup();
    const pc = host('PC0');
    pc.cfg.ports[0].ip = '192.168.1.100'; // liegt im Pool des Routers
    pc.configUpdated();
    const nb = host('Notebook0');
    renew(nb);
    expect(nb.ip).toMatch(/^192\.168\.1\.\d+$/);
    expect(nb.ip).not.toBe('192.168.1.100');
  });

  it('zwei DHCP-Server mit gleichem Pool erzeugen keine Doppelvergabe', () => {
    const { host, renew } = setup();
    const srv = host('Server0') as ServerDevice;
    if (srv.cfg.services) {
      srv.cfg.services.dhcp = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '192.168.1.10' };
    }
    const nb = host('Notebook0');
    const ph = host('Handy0');
    renew(nb);
    renew(ph);
    expect(nb.ip).not.toBe('');
    expect(ph.ip).not.toBe('');
    expect(nb.ip).not.toBe(ph.ip);
  });

  it('erneutes Anfordern behält die eigene Adresse', () => {
    const { host, renew } = setup();
    const nb = host('Notebook0');
    renew(nb);
    const first = nb.ip;
    renew(nb);
    expect(nb.ip).toBe(first);
  });
});
