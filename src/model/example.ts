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
