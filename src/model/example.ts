// Beispielnetz: PC, Notebook, Handy, Server → Switch → Router (NAT, DHCP) → Internet
import { connect, createDevice, type DeviceConfig, type DeviceType, type Topology } from './topology';

const SCHOOL_PAGE = `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>Schulserver</h1>
  <p>Willkommen auf <b>www.schule.lan</b>!</p>
  <p>Diese Seite kommt vom Server im eigenen LAN.</p>
</body>
</html>`;

/** Kleines Startnetz: ein Switch, zwei PCs und ein Notebook mit festen Adressen – beim Öffnen läuft noch nichts. */
export function createStarter(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, ip: string): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    d.ports[0].ip = ip;
    d.dhcpClient = false;
    topo.devices.push(d);
    return d;
  };
  const sw = createDevice('switch', 420, 170, topo);
  topo.devices.push(sw);
  const pc0 = add('pc', 220, 380, '192.168.1.10');
  const pc1 = add('pc', 420, 400, '192.168.1.11');
  const nb = add('laptop', 620, 380, '192.168.1.12');
  [pc0, pc1, nb].forEach((d, i) => connect(topo, { device: d.id, port: 0 }, { device: sw.id, port: i }));
  return topo;
}

export function createExample(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };

  const inet = add('internet', 520, 80);
  const router = add('router', 520, 220, (d) => {
    d.ports[0].ip = '192.168.1.1';
    d.ports[2].ip = '203.0.113.2';
    d.gateway = '203.0.113.1';
    d.nat = true;
    d.dhcpPool = {
      enabled: true,
      start: '192.168.1.100',
      count: 50,
      mask: '255.255.255.0',
      gateway: '192.168.1.1',
      dns: '192.168.1.10',
    };
  });
  const sw = add('switch', 520, 360);
  const pc = add('pc', 250, 510, (d) => {
    d.ports[0].ip = '192.168.1.20';
    d.gateway = '192.168.1.1';
    d.dns = '192.168.1.10';
  });
  const nb = add('laptop', 420, 530, (d) => {
    d.dhcpClient = true;
  });
  const ph = add('phone', 600, 530, (d) => {
    d.dhcpClient = true;
  });
  const srv = add('server', 780, 510, (d) => {
    d.ports[0].ip = '192.168.1.10';
    d.gateway = '192.168.1.1';
    d.dns = '8.8.8.8';
    if (d.services) {
      d.services.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
      d.services.http.page = SCHOOL_PAGE;
    }
  });

  connect(topo, { device: inet.id, port: 0 }, { device: router.id, port: 2 });
  connect(topo, { device: router.id, port: 0 }, { device: sw.id, port: 0 });
  [pc, nb, ph, srv].forEach((d, i) => connect(topo, { device: d.id, port: 0 }, { device: sw.id, port: i + 1 }));
  return topo;
}

/** Hub und Switch nebeneinander: Ping im linken Netz erreicht alle Geräte am Hub, rechts nur das Ziel. */
export function createHubVsSwitch(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, ip = ''): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    if (ip) d.ports[0].ip = ip;
    d.dhcpClient = false;
    topo.devices.push(d);
    return d;
  };
  const hub = add('hub', 260, 170);
  const sw = add('switch', 700, 170);
  const left = [add('pc', 120, 370, '192.168.1.10'), add('pc', 260, 390, '192.168.1.11'), add('laptop', 400, 370, '192.168.1.12')];
  const right = [add('pc', 560, 370, '192.168.1.20'), add('pc', 700, 390, '192.168.1.21'), add('laptop', 840, 370, '192.168.1.22')];
  left.forEach((d, i) => connect(topo, { device: d.id, port: 0 }, { device: hub.id, port: i }));
  right.forEach((d, i) => connect(topo, { device: d.id, port: 0 }, { device: sw.id, port: i }));
  return topo;
}

/**
 * Broadcast-Sturm: vier Switches voll vermascht, Spanning Tree ausgeschaltet.
 * Jeder Broadcast (z. B. die ARP-Anfrage beim ersten Ping) vervielfacht sich an jedem Switch.
 */
export function createStormDemo(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const sw = [
    [300, 150],
    [620, 150],
    [300, 380],
    [620, 380],
  ].map(([x, y]) => {
    const d = createDevice('switch', x, y, topo);
    d.stp = false;
    topo.devices.push(d);
    return d;
  });
  const pairs: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  const next = new Map<string, number>();
  const port = (d: DeviceConfig) => {
    const p = next.get(d.id) ?? 0;
    next.set(d.id, p + 1);
    return p;
  };
  for (const [a, b] of pairs) connect(topo, { device: sw[a].id, port: port(sw[a]) }, { device: sw[b].id, port: port(sw[b]) });
  const pc0 = createDevice('pc', 140, 150, topo);
  pc0.ports[0].ip = '192.168.1.10';
  topo.devices.push(pc0);
  const pc1 = createDevice('pc', 780, 380, topo);
  pc1.ports[0].ip = '192.168.1.11';
  topo.devices.push(pc1);
  connect(topo, { device: pc0.id, port: 0 }, { device: sw[0].id, port: port(sw[0]) });
  connect(topo, { device: pc1.id, port: 0 }, { device: sw[3].id, port: port(sw[3]) });
  return topo;
}
