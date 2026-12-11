// Beispielnetz: PC, Notebook, Handy, Server → Switch → Router (NAT, DHCP) → Internet
import { connect, createDevice, setWlanMode, type DeviceConfig, type DeviceType, type Topology } from './topology';
import { t } from '../i18n';

const schoolPage = (): string => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('examples.schoolServer')}</h1>
  <p>${t('examples.schoolPage')}</p>
  <p>${t('examples.schoolPageLan')}</p>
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
      d.services.http.page = schoolPage();
    }
  });

  connect(topo, { device: inet.id, port: 0 }, { device: router.id, port: 2 });
  connect(topo, { device: router.id, port: 0 }, { device: sw.id, port: 0 });
  [pc, nb, ph, srv].forEach((d, i) => connect(topo, { device: d.id, port: 0 }, { device: sw.id, port: i + 1 }));
  return topo;
}

/**
 * WLAN: Router (DHCP) → Switch → PC per Kabel und ein Access Point („Schule“, Passwort geheim123).
 * Notebook und Handy verbinden sich per Funk; ein zweites Handy hat ein falsches Passwort und bleibt draußen.
 */
export function createWlanDemo(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const wlan = (ssid: string, key: string) => (d: DeviceConfig) => {
    setWlanMode(topo, d, true);
    d.wlan = { ssid, key };
    d.dhcpClient = true;
  };
  const router = add('router', 520, 90, (d) => {
    d.ports[0].ip = '192.168.1.1';
    d.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '' };
  });
  const sw = add('switch', 520, 210);
  const pc = add('pc', 300, 360, (d) => {
    d.ports[0].ip = '192.168.1.10';
    d.gateway = '192.168.1.1';
  });
  const ap = add('ap', 640, 340, (d) => (d.wlan = { ssid: 'Schule', key: 'geheim123' }));
  add('laptop', 540, 500, wlan('Schule', 'geheim123'));
  add('phone', 760, 500, wlan('Schule', 'geheim123'));
  add('phone', 860, 400, wlan('Schule', 'geheim'));
  connect(topo, { device: router.id, port: 0 }, { device: sw.id, port: 0 });
  connect(topo, { device: pc.id, port: 0 }, { device: sw.id, port: 1 });
  connect(topo, { device: ap.id, port: 0 }, { device: sw.id, port: 2 });
  return topo;
}

/**
 * Dynamisches Routing mit RIP: vier Router im Ring, zwei LANs, keine statischen Routen.
 * Zwischen den LANs gibt es zwei Wege (über Router1 oder Router3). Fällt ein Kabel aus, findet RIP den anderen Weg.
 * Router1 hängt am Internet (NAT) und gibt seine Default-Route per RIP an die anderen Router weiter.
 *
 *              Router1
 *   LAN A – Router0       Router2 – LAN B
 *              Router3
 */
export function createRipDemo(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const net = '255.255.255.252';
  const router = (x: number, y: number, ips: [string, string][]) =>
    add('router', x, y, (d) => {
      ips.forEach(([ip, mask], i) => Object.assign(d.ports[i], { ip, mask }));
      d.rip = { enabled: true };
    });
  // Ports: 0 = Gi0/0, 1 = Gi0/1, 2 = WAN (hier als normale Schnittstelle genutzt, ohne NAT)
  const r0 = router(240, 170, [['192.168.1.1', '255.255.255.0'], ['10.0.0.1', net], ['10.0.0.9', net]]);
  const r1 = router(500, 70, [['10.0.0.2', net], ['10.0.0.5', net], ['203.0.113.2', '255.255.255.0']]);
  r1.gateway = '203.0.113.1';
  r1.nat = true;
  r1.rip = { enabled: true, defaultOriginate: true };
  const inet = add('internet', 800, 40);
  const r2 = router(760, 170, [['192.168.2.1', '255.255.255.0'], ['10.0.0.6', net], ['10.0.0.14', net]]);
  const r3 = router(500, 270, [['10.0.0.10', net], ['10.0.0.13', net]]);
  const swA = add('switch', 240, 340);
  const swB = add('switch', 760, 340);
  const host = (type: DeviceType, x: number, ip: string, gw: string) =>
    add(type, x, 490, (d) => {
      d.ports[0].ip = ip;
      d.gateway = gw;
      d.dhcpClient = false;
    });
  const lanA = [host('pc', 140, '192.168.1.10', '192.168.1.1'), host('laptop', 340, '192.168.1.11', '192.168.1.1')];
  const lanB = [host('pc', 660, '192.168.2.10', '192.168.2.1'), host('laptop', 860, '192.168.2.11', '192.168.2.1')];
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) => connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  link(r0, 1, r1, 0);
  link(r1, 1, r2, 1);
  link(r0, 2, r3, 0);
  link(inet, 0, r1, 2);
  link(r3, 1, r2, 2);
  link(r0, 0, swA, 0);
  link(r2, 0, swB, 0);
  lanA.forEach((d, i) => link(d, 0, swA, i + 1));
  lanB.forEach((d, i) => link(d, 0, swB, i + 1));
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

/**
 * Statisches Routing: zwei LANs, verbunden über drei Router in einer Kette (Transfernetze /30).
 * Jeder Router kennt die fremden Netze nur über eingetragene statische Routen.
 *
 *   LAN A 192.168.1.0/24 – Router0 –(10.0.0.0/30)– Router1 –(10.0.0.4/30)– Router2 – LAN B 192.168.2.0/24
 */
export function createStaticRouting(): Topology {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const transfer = '255.255.255.252';
  const r0 = add('router', 240, 140, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '10.0.0.1', mask: transfer });
    d.routes = [{ network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.0.2' }];
  });
  const r1 = add('router', 500, 140, (d) => {
    Object.assign(d.ports[0], { ip: '10.0.0.2', mask: transfer });
    Object.assign(d.ports[1], { ip: '10.0.0.5', mask: transfer });
    d.routes = [
      { network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.0.1' },
      { network: '192.168.2.0', mask: '255.255.255.0', nextHop: '10.0.0.6' },
    ];
  });
  const r2 = add('router', 760, 140, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.2.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '10.0.0.6', mask: transfer });
    d.routes = [{ network: '192.168.1.0', mask: '255.255.255.0', nextHop: '10.0.0.5' }];
  });
  const swA = add('switch', 240, 300);
  const swB = add('switch', 760, 300);
  const host = (type: DeviceType, x: number, ip: string, gw: string) =>
    add(type, x, 460, (d) => {
      d.ports[0].ip = ip;
      d.gateway = gw;
      d.dhcpClient = false;
    });
  const lanA = [host('pc', 140, '192.168.1.10', '192.168.1.1'), host('laptop', 340, '192.168.1.11', '192.168.1.1')];
  const lanB = [host('pc', 660, '192.168.2.10', '192.168.2.1'), host('laptop', 860, '192.168.2.11', '192.168.2.1')];
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) => connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  link(r0, 1, r1, 0);
  link(r1, 1, r2, 1);
  link(r0, 0, swA, 0);
  link(r2, 0, swB, 0);
  lanA.forEach((d, i) => link(d, 0, swA, i + 1));
  lanB.forEach((d, i) => link(d, 0, swB, i + 1));
  return topo;
}
