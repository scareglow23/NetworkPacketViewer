// Beispielnetz: PC, Notebook, Handy, Server → Switch → Router (NAT, DHCP) → Internet
import { areaAround, connect, createDevice, createNote, defaultFirewall, setDefaultRoute, setWlanMode, sviName, type DeviceConfig, type DeviceType, type DnsRecord, type Topology } from './topology';
import { randomMac } from '../net/addr';
import { t } from '../i18n';

export const schoolPage = (): string => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('examples.schoolServer')}</h1>
  <p>${t('examples.schoolPage')}</p>
  <p>${t('examples.schoolPageLan')}</p>
</body>
</html>`;

/** Baukasten für die Beispielnetze: Geräte anlegen (die Reihenfolge bestimmt die Namen PC0, PC1 …) und verkabeln */
function builder() {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void): DeviceConfig => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  /** Endgerät mit fester Adresse (kein DHCP) und optionalem Gateway */
  const host = (type: DeviceType, x: number, y: number, ip: string, gateway = ''): DeviceConfig =>
    add(type, x, y, (d) => {
      d.ports[0].ip = ip;
      d.gateway = gateway;
      d.dhcpClient = false;
    });
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) => connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  return { topo, add, host, link };
}

/** Kleines Startnetz: ein Switch, zwei PCs und ein Notebook mit festen Adressen – beim Öffnen läuft noch nichts. */
export function createStarter(): Topology {
  const { topo, add, host, link } = builder();
  const sw = add('switch', 420, 170);
  const pc0 = host('pc', 220, 380, '192.168.1.10');
  const pc1 = host('pc', 420, 400, '192.168.1.11');
  const nb = host('laptop', 620, 380, '192.168.1.12');
  [pc0, pc1, nb].forEach((d, i) => link(d, 0, sw, i));
  return topo;
}

export function createExample(): Topology {
  const { topo, add, link } = builder();

  const inet = add('internet', 520, 80);
  const router = add('router', 520, 220, (d) => {
    d.ports[0].ip = '192.168.1.1';
    d.ports[2].ip = '203.0.113.2';
    setDefaultRoute(d, '203.0.113.1');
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

  link(inet, 0, router, 2);
  link(router, 0, sw, 0);
  [pc, nb, ph, srv].forEach((d, i) => link(d, 0, sw, i + 1));
  return topo;
}

/**
 * WLAN: Router (DHCP) → Switch → PC per Kabel und ein Access Point („Schule“, Passwort geheim123).
 * Notebook und Handy verbinden sich per Funk; ein zweites Handy hat ein falsches Passwort und bleibt draußen.
 */
export function createWlanDemo(): Topology {
  const { topo, add, link } = builder();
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
  link(router, 0, sw, 0);
  link(pc, 0, sw, 1);
  link(ap, 0, sw, 2);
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
  const { topo, add, host, link } = builder();
  const net = '255.255.255.252';
  const router = (x: number, y: number, ips: [string, string][]) =>
    add('router', x, y, (d) => {
      ips.forEach(([ip, mask], i) => Object.assign(d.ports[i], { ip, mask }));
      d.rip = { enabled: true };
    });
  // Ports: 0 = Gi0/0, 1 = Gi0/1, 2 = WAN (hier als normale Schnittstelle genutzt, ohne NAT)
  const r0 = router(240, 170, [['192.168.1.1', '255.255.255.0'], ['10.0.0.1', net], ['10.0.0.9', net]]);
  const r1 = router(500, 70, [['10.0.0.2', net], ['10.0.0.5', net], ['203.0.113.2', '255.255.255.0']]);
  setDefaultRoute(r1, '203.0.113.1');
  r1.nat = true;
  r1.rip = { enabled: true, defaultOriginate: true };
  const inet = add('internet', 800, 40);
  const r2 = router(760, 170, [['192.168.2.1', '255.255.255.0'], ['10.0.0.6', net], ['10.0.0.14', net]]);
  const r3 = router(500, 270, [['10.0.0.10', net], ['10.0.0.13', net]]);
  const swA = add('switch', 240, 340);
  const swB = add('switch', 760, 340);
  const lanA = [host('pc', 140, 490, '192.168.1.10', '192.168.1.1'), host('laptop', 340, 490, '192.168.1.11', '192.168.1.1')];
  const lanB = [host('pc', 660, 490, '192.168.2.10', '192.168.2.1'), host('laptop', 860, 490, '192.168.2.11', '192.168.2.1')];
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
  const { topo, add, host, link } = builder();
  const hub = add('hub', 260, 170);
  const sw = add('switch', 700, 170);
  const left = [host('pc', 120, 370, '192.168.1.10'), host('pc', 260, 390, '192.168.1.11'), host('laptop', 400, 370, '192.168.1.12')];
  const right = [host('pc', 560, 370, '192.168.1.20'), host('pc', 700, 390, '192.168.1.21'), host('laptop', 840, 370, '192.168.1.22')];
  left.forEach((d, i) => link(d, 0, hub, i));
  right.forEach((d, i) => link(d, 0, sw, i));
  return topo;
}

/**
 * Broadcast-Sturm: vier Switches voll vermascht, Spanning Tree ausgeschaltet.
 * Jeder Broadcast (z. B. die ARP-Anfrage beim ersten Ping) vervielfacht sich an jedem Switch.
 */
export function createStormDemo(): Topology {
  const { topo, add, link } = builder();
  const sw = [
    [300, 150],
    [620, 150],
    [300, 380],
    [620, 380],
  ].map(([x, y]) => add('switch', x, y, (d) => (d.stp = false)));
  const pairs: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  const next = new Map<string, number>();
  const port = (d: DeviceConfig) => {
    const p = next.get(d.id) ?? 0;
    next.set(d.id, p + 1);
    return p;
  };
  for (const [a, b] of pairs) link(sw[a], port(sw[a]), sw[b], port(sw[b]));
  const pc0 = add('pc', 140, 150, (d) => (d.ports[0].ip = '192.168.1.10'));
  const pc1 = add('pc', 780, 380, (d) => (d.ports[0].ip = '192.168.1.11'));
  link(pc0, 0, sw[0], port(sw[0]));
  link(pc1, 0, sw[3], port(sw[3]));
  return topo;
}

/**
 * Statisches Routing: zwei LANs, verbunden über drei Router in einer Kette (Transfernetze /30).
 * Jeder Router kennt die fremden Netze nur über eingetragene statische Routen.
 *
 *   LAN A 192.168.1.0/24 – Router0 –(10.0.0.0/30)– Router1 –(10.0.0.4/30)– Router2 – LAN B 192.168.2.0/24
 */
export function createStaticRouting(): Topology {
  const { topo, add, host, link } = builder();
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
  const lanA = [host('pc', 140, 460, '192.168.1.10', '192.168.1.1'), host('laptop', 340, 460, '192.168.1.11', '192.168.1.1')];
  const lanB = [host('pc', 660, 460, '192.168.2.10', '192.168.2.1'), host('laptop', 860, 460, '192.168.2.11', '192.168.2.1')];
  link(r0, 1, r1, 0);
  link(r1, 1, r2, 1);
  link(r0, 0, swA, 0);
  link(r2, 0, swB, 0);
  lanA.forEach((d, i) => link(d, 0, swA, i + 1));
  lanB.forEach((d, i) => link(d, 0, swB, i + 1));
  return topo;
}

/**
 * Drei Subnetze: Das Netz 192.168.1.0/24 ist in /26-Subnetze (je 62 Hosts) aufgeteilt, ein Router verbindet sie.
 *
 *   Gi0/0 192.168.1.1/26   ─ Switch ─ Verwaltung  192.168.1.0   – .63
 *   Gi0/1 192.168.1.65/26  ─ Switch ─ Lehrer      192.168.1.64  – .127
 *   WAN   192.168.1.129/26 ─ Switch ─ Schüler     192.168.1.128 – .191   (WAN hier als normale Schnittstelle, ohne NAT)
 */
export function createSubnetDemo(): Topology {
  const { topo, add, link } = builder();
  const mask = '255.255.255.192';
  const gws = ['192.168.1.1', '192.168.1.65', '192.168.1.129'];
  const r = add('router', 460, 100, (d) => gws.forEach((ip, i) => Object.assign(d.ports[i], { ip, mask })));
  const host = (type: DeviceType, x: number, y: number, ip: string, gateway: string) =>
    add(type, x, y, (d) => {
      Object.assign(d.ports[0], { ip, mask });
      d.gateway = gateway;
      d.dhcpClient = false;
    });
  const nets: [number, DeviceType, string, DeviceType, string][] = [
    [160, 'pc', '192.168.1.10', 'pc', '192.168.1.11'],
    [460, 'pc', '192.168.1.70', 'laptop', '192.168.1.71'],
    [760, 'pc', '192.168.1.140', 'laptop', '192.168.1.141'],
  ];
  nets.forEach(([x, t0, ip0, t1, ip1], i) => {
    const sw = add('switch', x, 270);
    link(r, i, sw, 0);
    link(host(t0, x - 90, 440, ip0, gws[i]), 0, sw, 1);
    link(host(t1, x + 90, 440, ip1, gws[i]), 0, sw, 2);
  });
  return topo;
}

/**
 * DMZ: Router mit Firewall und drei Netzen. Der Webserver steht in der DMZ und ist aus dem Internet erreichbar,
 * das LAN ist geschützt – auch vor dem Webserver selbst, falls dieser gehackt wird.
 *
 *   Internet + Besucher ─ Switch ─ WAN [Router0 + Firewall] Gi0/0 ─ Switch ─ LAN 192.168.1.0/24 (privat, NAT)
 *                                                      Gi0/1 ─ Switch ─ DMZ 198.51.100.0/24 (öffentlich)
 */
export function createDmzDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 160, 120);
  const isp = add('switch', 160, 300);
  const visitor = host('laptop', 60, 480, '203.0.113.50', '203.0.113.2');
  visitor.name = t('examples.dmzVisitor');
  visitor.dns = '8.8.8.8';
  const r = add('router', 460, 300, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '198.51.100.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
    d.firewall = {
      ...defaultFirewall(),
      enabled: true,
      defaultAction: 'deny',
      rules: [
        // 1. Den Webserver darf jeder per HTTP erreichen (aus dem Internet und aus dem LAN)
        { action: 'allow', proto: 'tcp', src: 'any', dst: '198.51.100.10', port: '80', iface: 'any' },
        // 2. Aus der DMZ ins LAN: gesperrt (ein gehackter Server soll nicht ins LAN kommen)
        { action: 'deny', proto: 'any', src: '198.51.100.0/24', dst: '192.168.1.0/24', port: '', iface: 'Gi0/1' },
        // 3. Das LAN darf alles (Antworten kommen dank „stateful“ zurück)
        { action: 'allow', proto: 'any', src: '192.168.1.0/24', dst: 'any', port: '', iface: 'Gi0/0' },
      ],
    };
  });
  const lanSw = add('switch', 780, 170);
  const pc = host('pc', 640, 0, '192.168.1.10', '192.168.1.1');
  const nb = host('laptop', 920, 0, '192.168.1.11', '192.168.1.1');
  const dmzSw = add('switch', 780, 430);
  const web = host('server', 780, 580, '198.51.100.10', '198.51.100.1');
  web.name = t('examples.dmzServer');
  if (web.services) web.services.http.page = dmzPage();
  for (const d of [pc, nb]) d.dns = '8.8.8.8';
  link(inet, 0, isp, 0);
  link(visitor, 0, isp, 1);
  link(r, 2, isp, 2);
  link(r, 0, lanSw, 0);
  link(pc, 0, lanSw, 1);
  link(nb, 0, lanSw, 2);
  link(r, 1, dmzSw, 0);
  link(web, 0, dmzSw, 1);
  topo.notes = dmzZones(inet, isp, visitor, [lanSw, pc, nb], [dmzSw, web]);
  return topo;
}

/** Bereiche Internet, LAN und DMZ (Beispiele mit DMZ) */
export function dmzZones(inet: DeviceConfig, isp: DeviceConfig, visitor: DeviceConfig, lan: DeviceConfig[], dmz: DeviceConfig[]) {
  return [areaAround([inet, isp, visitor], t('examples.zone.internet'), 'blue'), areaAround(lan, t('examples.zone.lan'), 'green'), areaAround(dmz, t('examples.zone.dmz'), 'yellow')];
}

/** Öffentlicher Name des Webservers im Beispiel „DMZ mit Destination NAT“ (im Internet-DNS → WAN-Adresse) */
export const DNAT_HOST = 'www.firma.example';

/**
 * DMZ mit Destination NAT (realistisch): Der Router hat nur eine öffentliche Adresse (WAN 203.0.113.2).
 * LAN und DMZ sind private Netze. Eine Portweiterleitung schickt TCP 80 an der WAN-Adresse zum Webserver
 * 172.16.0.10 in der DMZ; im Internet-DNS zeigt www.firma.example auf die WAN-Adresse.
 *
 *   Internet + Besucher ─ Switch ─ WAN 203.0.113.2 [Router0: NAT + Firewall] Gi0/0 ─ Switch ─ LAN 192.168.1.0/24
 *                                       TCP 80 → 172.16.0.10:80             Gi0/1 ─ Switch ─ DMZ 172.16.0.0/24
 */
export function createDmzNatDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 160, 120, (d) => {
    d.services?.dns.records.push({ name: DNAT_HOST, ip: '203.0.113.2' });
  });
  const isp = add('switch', 160, 300);
  const visitor = host('laptop', 60, 480, '203.0.113.50', '203.0.113.1'); // Gateway = Provider: private Adressen sind aus dem Internet nicht erreichbar
  visitor.name = t('examples.dmzVisitor');
  visitor.dns = '8.8.8.8';
  const r = add('router', 460, 300, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '172.16.0.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
    // Destination NAT: WAN-Adresse Port 80 → Webserver in der DMZ
    d.portForwards = [{ proto: 'tcp', port: 80, insideIp: '172.16.0.10', insidePort: 80 }];
    d.firewall = {
      ...defaultFirewall(),
      enabled: true,
      defaultAction: 'deny',
      rules: [
        // 1. HTTP aus dem Internet zum Webserver (nur am WAN-Port: Freigabe der Portweiterleitung).
        //    Die Firewall prüft nach der Übersetzung, also mit der inneren Adresse. Das LAN darf über Regel 3.
        { action: 'allow', proto: 'tcp', src: 'any', dst: '172.16.0.10', port: '80', iface: 'WAN' },
        // 2. Aus der DMZ ins LAN: gesperrt
        { action: 'deny', proto: 'any', src: '172.16.0.0/24', dst: '192.168.1.0/24', port: '', iface: 'Gi0/1' },
        // 3. Das LAN darf alles
        { action: 'allow', proto: 'any', src: '192.168.1.0/24', dst: 'any', port: '', iface: 'Gi0/0' },
      ],
    };
  });
  const lanSw = add('switch', 780, 170);
  const pc = host('pc', 640, 0, '192.168.1.10', '192.168.1.1');
  const nb = host('laptop', 920, 0, '192.168.1.11', '192.168.1.1');
  const dmzSw = add('switch', 780, 430);
  const web = host('server', 780, 580, '172.16.0.10', '172.16.0.1');
  web.name = t('examples.dmzServer');
  if (web.services) web.services.http.page = dmzNatPage();
  for (const d of [pc, nb]) d.dns = '8.8.8.8';
  link(inet, 0, isp, 0);
  link(visitor, 0, isp, 1);
  link(r, 2, isp, 2);
  link(r, 0, lanSw, 0);
  link(pc, 0, lanSw, 1);
  link(nb, 0, lanSw, 2);
  link(r, 1, dmzSw, 0);
  link(web, 0, dmzSw, 1);
  topo.notes = dmzZones(inet, isp, visitor, [lanSw, pc, nb], [dmzSw, web]);
  return topo;
}

/**
 * VPN Site-to-Site: Zentrale und Filiale sind über das Internet verbunden. Die Router bauen per IKEv2 einen
 * IPsec-Tunnel auf (sobald Verkehr zwischen den beiden LANs anfällt) und schicken die Pakete verschlüsselt als ESP.
 * Ins Internet geht es wie gewohnt per NAT.
 *
 *            Internet ─ Switch (Provider 203.0.113.0/24)
 *        WAN .2 /                         \ WAN .3
 *   [Zentrale] ════ IPsec-Tunnel (ESP) ════ [Filiale]
 *   192.168.1.0/24                          192.168.2.0/24
 */
export const VPN_PSK = 'Schluessel2026';

export function createVpnDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 460, 40);
  const isp = add('switch', 460, 200);
  const site = (name: string, x: number, wan: string, peer: string, local: string, remote: string) =>
    add('router', x, 330, (d) => {
      d.name = name;
      Object.assign(d.ports[0], { ip: local.replace('0/24', '1'), mask: '255.255.255.0' });
      Object.assign(d.ports[2], { ip: wan, mask: '255.255.255.0' });
      setDefaultRoute(d, '203.0.113.1');
      d.nat = true;
      d.vpn = { enabled: true, peer, localNet: local, remoteNet: remote, psk: VPN_PSK };
    });
  const hq = site(t('examples.vpnHq'), 180, '203.0.113.2', '203.0.113.3', '192.168.1.0/24', '192.168.2.0/24');
  const br = site(t('examples.vpnBranch'), 740, '203.0.113.3', '203.0.113.2', '192.168.2.0/24', '192.168.1.0/24');
  const swA = add('switch', 180, 470);
  const pcA = host('pc', 60, 610, '192.168.1.10', '192.168.1.1');
  const srv = host('server', 300, 610, '192.168.1.20', '192.168.1.1');
  srv.name = t('examples.vpnServer');
  if (srv.services) srv.services.http.page = vpnPage();
  const swB = add('switch', 740, 470);
  const pcB = host('pc', 620, 610, '192.168.2.10', '192.168.2.1');
  const nbB = host('laptop', 860, 610, '192.168.2.11', '192.168.2.1');
  for (const d of [pcA, srv, pcB, nbB]) d.dns = '8.8.8.8';
  link(inet, 0, isp, 0);
  link(hq, 2, isp, 1);
  link(br, 2, isp, 2);
  link(hq, 0, swA, 0);
  link(pcA, 0, swA, 1);
  link(srv, 0, swA, 2);
  link(br, 0, swB, 0);
  link(pcB, 0, swB, 1);
  link(nbB, 0, swB, 2);
  topo.notes = [areaAround([hq, swA, pcA, srv], t('examples.vpnHq'), 'green'), areaAround([br, swB, pcB, nbB], t('examples.vpnBranch'), 'purple')];
  return topo;
}

/** Zugangsdaten der Einwahl im Beispiel „VPN (End-to-Site)“ */
export const RA_USERS = [{ user: 'anna', password: 'Homeoffice1' }];

/**
 * VPN End-to-Site: Anna im Homeoffice wählt sich per „vpn connect 203.0.113.2 anna Homeoffice1“ in die Zentrale ein
 * und bekommt eine Adresse aus 10.10.10.0/24. Ihr Heimrouter macht NAT → IKE und ESP laufen über UDP 4500.
 */
export function createVpnRaDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 460, 40);
  const isp = add('switch', 460, 200);
  const hq = add('router', 180, 330, (d) => {
    d.name = t('examples.vpnHq');
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
    d.remoteAccess = { enabled: true, pool: '10.10.10.0/24', nets: '192.168.1.0/24', users: RA_USERS.map((u) => ({ ...u })) };
  });
  const swA = add('switch', 180, 470);
  const pcA = host('pc', 60, 610, '192.168.1.10', '192.168.1.1');
  const srv = host('server', 300, 610, '192.168.1.20', '192.168.1.1');
  srv.name = t('examples.vpnServer');
  if (srv.services) srv.services.http.page = vpnPage();
  const home = add('router', 740, 330, (d) => {
    d.name = t('examples.raHome');
    Object.assign(d.ports[0], { ip: '192.168.178.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.10', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const anna = host('laptop', 740, 500, '192.168.178.20', '192.168.178.1');
  anna.name = 'Anna';
  // Eingerichtete VPN-Verbindung (wie unter Windows): verbinden per Knopf im Gerätedialog oder „vpn connect“
  anna.vpnProfile = { gateway: '203.0.113.2', ...RA_USERS[0] };
  for (const d of [pcA, srv, anna]) d.dns = '8.8.8.8';
  link(inet, 0, isp, 0);
  link(hq, 2, isp, 1);
  link(home, 2, isp, 2);
  link(hq, 0, swA, 0);
  link(pcA, 0, swA, 1);
  link(srv, 0, swA, 2);
  link(home, 0, anna, 0);
  topo.notes = [areaAround([hq, swA, pcA, srv], t('examples.vpnHq'), 'green'), areaAround([home, anna], t('examples.zone.home'), 'purple')];
  return topo;
}

export const vpnPage = (): string => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('examples.vpnServer')}</h1>
  <p>${t('examples.vpnPage')}</p>
</body>
</html>`;

export const dmzNatPage = (): string => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('examples.dmzServer')}</h1>
  <p>${t('examples.dmzNatPage')}</p>
</body>
</html>`;

export const dmzPage = (): string => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${t('examples.dmzServer')}</h1>
  <p>${t('examples.dmzPage')}</p>
</body>
</html>`;

/**
 * DHCP: Der Router verteilt als DHCP-Server Adressen aus 192.168.1.100–149 an PC, Notebook und Handy.
 * Im Simulationsmodus lassen sich DISCOVER → OFFER → REQUEST → ACK Schritt für Schritt verfolgen.
 */
export function createDhcpDemo(): Topology {
  const { topo, add, link } = builder();
  const r = add('router', 460, 110, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    d.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '' };
  });
  const sw = add('switch', 460, 270);
  const clients = [add('pc', 200, 450, (d) => (d.dhcpClient = true)), add('laptop', 460, 470, (d) => (d.dhcpClient = true))];
  // Das Handy hängt per WLAN am Access Point; der AP reicht DHCP einfach zum Router durch
  const ap = add('ap', 720, 400, (d) => (d.wlan = { ssid: 'Schule', key: 'geheim123' }));
  add('phone', 760, 560, (d) => {
    setWlanMode(topo, d, true);
    d.wlan = { ssid: 'Schule', key: 'geheim123' };
    d.dhcpClient = true;
  });
  link(r, 0, sw, 0);
  clients.forEach((d, i) => link(d, 0, sw, i + 1));
  link(ap, 0, sw, 3);
  return topo;
}

/**
 * DHCP mit Lease-Zeit: Ein Server vergibt Adressen für nur 2 Minuten. Im Echtzeitmodus sieht man, wie die Clients
 * nach der Hälfte erneuern (T1, Unicast), ohne Antwort alle Server fragen (T2, Broadcast) und die Adresse am Ende
 * verlieren. Dazu NAK (Bereich geändert) und RELEASE (ipconfig /release).
 */
export function createDhcpLeaseDemo(): Topology {
  const { topo, add, host, link } = builder();
  const srv = host('server', 460, 110, '192.168.1.10', '');
  srv.name = t('examples.lease.server');
  if (srv.services) {
    srv.services.dhcp = { enabled: true, start: '192.168.1.100', count: 20, mask: '255.255.255.0', gateway: '', dns: '', leaseTime: 120 };
    srv.services.dns.enabled = false;
    srv.services.http.enabled = false;
  }
  const sw = add('switch', 460, 270);
  const clients = [add('pc', 220, 450, (d) => (d.dhcpClient = true)), add('pc', 460, 470, (d) => (d.dhcpClient = true)), add('laptop', 700, 450, (d) => (d.dhcpClient = true))];
  link(srv, 0, sw, 0);
  clients.forEach((d, i) => link(d, 0, sw, i + 1));
  topo.notes = [createNote('note', 790, 40, t('examples.lease.todo'))];
  return topo;
}

/**
 * DNS: Drei Clients mit unterschiedlichem DNS-Server zum Vergleichen (nslookup, Browser).
 * - PC0 fragt den Schul-DNS: kennt die internen Namen und leitet alles andere an 8.8.8.8 weiter
 * - Notebook0 fragt direkt 8.8.8.8: Internetseiten ja, www.schule.lan nicht (kennt nur der Schul-DNS)
 * - PC1 hat keinen DNS-Server: nur IP-Adressen funktionieren
 */
export function createDnsDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 460, 30);
  const r = add('router', 460, 180, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const sw = add('switch', 460, 330);
  const pc0 = host('pc', 160, 510, '192.168.1.10', '192.168.1.1');
  pc0.dns = '192.168.1.53';
  const nb = host('laptop', 380, 530, '192.168.1.11', '192.168.1.1');
  nb.dns = '8.8.8.8';
  const pc1 = host('pc', 600, 510, '192.168.1.12', '192.168.1.1');
  const dns = host('server', 840, 250, '192.168.1.53', '192.168.1.1');
  dns.name = t('examples.dnsServerName');
  dns.dns = '8.8.8.8'; // Weiterleitung: unbekannte Namen fragt der Schul-DNS bei 8.8.8.8 nach
  if (dns.services) {
    dns.services.dns = {
      enabled: true,
      records: [
        { name: 'www.schule.lan', ip: '192.168.1.80' },
        { name: 'intranet.schule.lan', ip: '192.168.1.80' },
      ],
    };
    dns.services.http.enabled = false;
  }
  const web = host('server', 840, 450, '192.168.1.80', '192.168.1.1');
  web.name = t('examples.schoolServer');
  if (web.services) web.services.http.page = schoolPage();
  link(inet, 0, r, 2);
  link(r, 0, sw, 0);
  [pc0, nb, pc1, dns, web].forEach((d, i) => link(d, 0, sw, i + 1));
  return topo;
}

/**
 * Layer-3-Switch: Der Switch routet selbst zwischen den VLANs – ohne Router-on-a-Stick.
 *
 *   Internet ─ WAN [Router0 NAT] Gi0/0 ─ 10.0.0.0/30 ─ Gi0/8 (geroutet) [L3Switch0]
 *     Vlan10 192.168.10.1 (Verwaltung) · Vlan20 192.168.20.1 (Schüler) · Vlan30 192.168.30.1 (Server)
 *     Gi0/7 Trunk ─ Switch0 (Access-Ports VLAN 10/20) · DHCP-Server in VLAN 30, erreichbar per DHCP-Relay an den SVIs
 */
export function createL3SwitchDemo(): Topology {
  const { topo, add, host, link } = builder();
  const inet = add('internet', 460, 40);
  const r = add('router', 460, 160, (d) => {
    Object.assign(d.ports[0], { ip: '10.0.0.1', mask: '255.255.255.252' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    d.routes = [{ network: '192.168.0.0', mask: '255.255.0.0', nextHop: '10.0.0.2' }];
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const mls = add('l3switch', 460, 360, (d) => {
    // Gi0/1 = VLAN 10, Gi0/2 = VLAN 30 (Server), Gi0/7 = Trunk zum Access-Switch, Gi0/8 = geroutet zum Router
    d.ports[0].vlan = 10;
    d.ports[1].vlan = 30;
    d.ports[6].mode = 'trunk';
    Object.assign(d.ports[7], { mode: 'routed', ip: '10.0.0.2', mask: '255.255.255.252' });
    for (const [vlan, relay] of [[10, true], [20, true], [30, false]] as const) {
      d.ports.push({
        name: sviName(vlan),
        mac: randomMac(),
        ip: `192.168.${vlan}.1`,
        mask: '255.255.255.0',
        svi: true,
        vlan,
        ...(relay ? { relay: true, helper: '192.168.30.10' } : {}),
      });
    }
    setDefaultRoute(d, '10.0.0.1');
  });
  const sw = add('switch', 220, 500, (d) => {
    d.ports[0].mode = 'trunk';
    d.ports[1].vlan = 10;
    d.ports[2].vlan = 20;
    d.ports[3].vlan = 20;
  });
  const dhcp = (type: DeviceType, x: number, y: number) => add(type, x, y, (d) => (d.dhcpClient = true));
  const pc0 = dhcp('pc', 90, 650);
  const nb0 = dhcp('laptop', 230, 670);
  const nb1 = dhcp('laptop', 370, 650);
  const pc1 = dhcp('pc', 580, 570);
  const srv = host('server', 780, 440, '192.168.30.10', '192.168.30.1');
  srv.name = t('examples.l3DhcpServer');
  if (srv.services) {
    srv.services.http.enabled = false;
    srv.services.dhcp = { name: t('examples.l3PoolAdmin'), enabled: true, start: '192.168.10.100', count: 50, mask: '255.255.255.0', gateway: '192.168.10.1', dns: '' };
    srv.services.dhcpExtra = [{ name: t('examples.l3PoolStudents'), enabled: true, start: '192.168.20.100', count: 50, mask: '255.255.255.0', gateway: '192.168.20.1', dns: '' }];
  }
  link(inet, 0, r, 2);
  link(r, 0, mls, 7);
  link(mls, 6, sw, 0);
  link(pc1, 0, mls, 0);
  link(srv, 0, mls, 1);
  link(pc0, 0, sw, 1);
  link(nb0, 0, sw, 2);
  link(nb1, 0, sw, 3);
  return topo;
}

/**
 * VLANs über drei Switches: Abteilungen sind nicht an Stockwerke gebunden, sondern an VLANs.
 * - VLAN 10 Management 192.168.1.0/24, VLAN 20 Entwicklung 192.168.2.0/24, VLAN 30 Sekretariat 192.168.3.0/24
 * - Core-Switch: Fa0/1 Trunk zum Router, Fa0/2–Fa0/6 Entwicklung, Fa0/7/Fa0/8 Trunks zu den anderen Switches
 * - Router-on-a-Stick: Gi0/0.10/.20/.30 sind die Gateways (.1), WAN mit NAT ins Internet
 *
 *                 Switch (oben): Sekretariat | Management
 *                        │ Trunk
 *   Internet ─ Router ─ Core-Switch ─ Entwicklung
 *                        │ Trunk
 *                 Switch (unten): Entwicklung | Sekretariat
 */
export function createVlanDemo(): Topology {
  const { topo, add, host, link } = builder();
  const VLANS = { mgmt: 10, dev: 20, sek: 30 } as const;
  const net = { 10: '192.168.1', 20: '192.168.2', 30: '192.168.3' } as const;
  const inet = add('internet', 80, 430);
  const r = add('router', 270, 430, (d) => {
    for (const v of [10, 20, 30] as const) d.ports.push({ name: `Gi0/0.${v}`, mac: d.ports[0].mac, ip: `${net[v]}.1`, mask: '255.255.255.0', parent: 0, vlan: v });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const top = add('switch', 480, 220, (d) => {
    d.ports[0].mode = 'trunk';
    d.ports[1].vlan = VLANS.sek;
    for (const i of [2, 3, 4]) d.ports[i].vlan = VLANS.mgmt;
  });
  const core = add('switch', 480, 450, (d) => {
    d.ports[0].mode = 'trunk';
    for (const i of [1, 2, 3, 4, 5]) d.ports[i].vlan = VLANS.dev;
    d.ports[6].mode = 'trunk';
    d.ports[7].mode = 'trunk';
  });
  const bottom = add('switch', 480, 610, (d) => {
    d.ports[0].mode = 'trunk';
    for (const i of [1, 2]) d.ports[i].vlan = VLANS.dev;
    for (const i of [3, 4]) d.ports[i].vlan = VLANS.sek;
  });
  const h = (type: DeviceType, x: number, y: number, v: 10 | 20 | 30, n: number) => {
    const d = host(type, x, y, `${net[v]}.${n}`, `${net[v]}.1`);
    d.dns = '8.8.8.8';
    return d;
  };
  // oben: Sekretariat (gelb) und Management (grün)
  const sekTop = h('pc', 300, 80, 30, 10);
  const mgmt = [h('server', 620, 80, 10, 100), h('pc', 760, 80, 10, 10), h('pc', 900, 80, 10, 11)];
  // Mitte: Entwicklung (blau) am Core-Switch
  const devMid = [h('pc', 640, 320, 20, 10), h('pc', 770, 320, 20, 11), h('laptop', 900, 320, 20, 12), h('laptop', 1030, 320, 20, 13), h('server', 1160, 320, 20, 100)];
  // unten: Entwicklung (blau) und Sekretariat (gelb)
  const devLow = [h('pc', 240, 760, 20, 20), h('pc', 380, 760, 20, 21)];
  const sekLow = [h('pc', 590, 760, 30, 20), h('pc', 730, 760, 30, 21)];

  link(inet, 0, r, 2);
  link(r, 0, core, 0);
  link(core, 6, top, 0);
  link(core, 7, bottom, 0);
  link(sekTop, 0, top, 1);
  mgmt.forEach((d, i) => link(d, 0, top, 2 + i));
  devMid.forEach((d, i) => link(d, 0, core, 1 + i));
  devLow.forEach((d, i) => link(d, 0, bottom, 1 + i));
  sekLow.forEach((d, i) => link(d, 0, bottom, 3 + i));

  const mg = t('examples.vlan.mgmt');
  const dv = t('examples.vlan.dev');
  const sk = t('examples.vlan.sek');
  topo.notes = [
    areaAround([sekTop], sk, 'yellow', 110),
    areaAround(mgmt, mg, 'green'),
    areaAround(devMid, dv, 'blue', 75),
    areaAround(devLow, dv, 'blue'),
    areaAround(sekLow, sk, 'yellow'),
    createNote('note', 30, 570, t('examples.vlan.note')),
  ];
  return topo;
}

/**
 * Firmennetz mit Layer-3-Core-Switch, fertig konfiguriert:
 * - VLAN 10 Verwaltung, 20 Forschung, 30 Labor, 40 Marketing: 172.16.0.0/12 in vier /14-Netze, Gateway jeweils die letzte Adresse
 * - VLAN 99 IT/Rechenzentrum: 10.0.0.0/8, Gateway 10.255.255.254
 * - Core-Switch (L3): Port 1–3 Trunks zu den Etagen (getaggt), Port 7 Rechenzentrum (VLAN 99), Port 8 geroutet 192.168.250.1/30
 * - Default-Route am Core-Switch zum Router 192.168.250.2; Router mit NAT (PAT) und Rückrouten zu den internen Netzen
 * - Server1 verteilt per DHCP Adressen für alle VLANs, an den SVIs 10–40 ist das DHCP-Relay eingeschaltet
 * - Öffentliche DNS-Einträge der Firma im Internet, ftp.firma.example ist ein CNAME auf ftp1.firma.example
 */
export function createFirmennetzDemo(): Topology {
  const { topo, add, host, link } = builder();
  const SERVER1 = '10.0.0.10';
  const vlans: { vlan: number; name: string; net: number; gw: string }[] = [
    { vlan: 10, name: t('examples.firma.v10'), net: 16, gw: '172.19.255.254' },
    { vlan: 20, name: t('examples.firma.v20'), net: 20, gw: '172.23.255.254' },
    { vlan: 30, name: t('examples.firma.v30'), net: 24, gw: '172.27.255.254' },
    { vlan: 40, name: t('examples.firma.v40'), net: 28, gw: '172.31.255.254' },
  ];
  const inet = add('internet', 110, 1060, (d) => {
    d.name = 'Internet';
    Object.assign(d.ports[0], { ip: '198.51.100.1', mask: '255.255.255.252' });
    d.services!.dns.records.push(
      { name: 'firma.example', ip: '203.0.113.80' },
      { name: 'firma.example', ip: '2001:db8:1234::80' },
      { name: 'ftp1.firma.example', ip: '203.0.113.21' },
      { name: 'ftp1.firma.example', ip: '2001:db8:1234::21' },
      { name: 'ftp.firma.example', ip: '', cname: 'ftp1.firma.example' },
      { name: 'ns.firma.example', ip: '203.0.113.53' },
      { name: 'ns.firma.example', ip: '2001:db8:1234::53' },
      { name: 'www.firma.example', ip: '', cname: 'firma.example' },
    );
  });
  const router = add('router', 110, 900, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.250.2', mask: '255.255.255.252' });
    Object.assign(d.ports[2], { ip: '198.51.100.2', mask: '255.255.255.252' });
    d.routes = [
      { network: '172.16.0.0', mask: '255.240.0.0', nextHop: '192.168.250.1' },
      { network: '10.0.0.0', mask: '255.0.0.0', nextHop: '192.168.250.1' },
    ];
    setDefaultRoute(d, '198.51.100.1');
    d.nat = true;
  });
  const core = add('l3switch', 110, 720, (d) => {
    d.name = 'Core-Switch';
    // Port 1–3: Trunks zu den Etagen; Port 7: Rechenzentrum (VLAN 99); Port 8: geroutet zum Router
    [0, 1, 2].forEach((i) => (d.ports[i].mode = 'trunk'));
    d.ports[6].vlan = 99;
    Object.assign(d.ports[7], { mode: 'routed', ip: '192.168.250.1', mask: '255.255.255.252' });
    for (const v of vlans) {
      d.ports.push({ name: sviName(v.vlan), mac: randomMac(), ip: v.gw, mask: '255.252.0.0', svi: true, vlan: v.vlan, relay: true, helper: SERVER1 });
    }
    d.ports.push({ name: sviName(99), mac: randomMac(), ip: '10.255.255.254', mask: '255.0.0.0', svi: true, vlan: 99 });
    setDefaultRoute(d, '192.168.250.2');
  });
  // Etagen: je ein Switch, die Abteilungen sind übers Gebäude verteilt
  const floors: [string, number, number[]][] = [
    ['2.OG', 60, [30, 40, 10]],
    ['1.OG', 270, [40, 10, 20]],
    ['EG', 480, [10, 20, 30]],
  ];
  floors.forEach(([floor, y, depts], fi) => {
    const sw = add('switch', 330, y, (d) => {
      d.name = `Switch-${floor}`;
      d.ports[0].mode = 'trunk';
      depts.forEach((v, i) => (d.ports[i + 1].vlan = v));
    });
    link(core, fi, sw, 0); // Port 1 (Gi0/1) = 2.OG, Port 2 = 1.OG, Port 3 = EG – wie in der Netzwerkskizze
    // Über den Trunk nur die VLANs, die es auf der Etage gibt (VLAN-Pruning)
    core.ports[fi].allowed = [...depts].sort((a, b) => a - b).join(',');
    depts.forEach((v, i) => {
      const pc = add('pc', 400 + i * 160, y + 110, (d) => {
        d.name = `${vlans.find((x) => x.vlan === v)!.name}-${floor}`;
        d.dhcpClient = true;
      });
      link(pc, 0, sw, i + 1);
    });
  });
  // Rechenzentrum (VLAN 99): Server1 mit DHCP für alle VLANs, weitere Server, IT-Arbeitsplätze
  const rz = add('switch', 440, 790, (d) => (d.name = 'Switch-RZ'));
  link(core, 6, rz, 0);
  const server1 = host('server', 720, 700, SERVER1, '10.255.255.254');
  server1.name = 'Server1';
  server1.ports[0].mask = '255.0.0.0';
  server1.dns = '8.8.8.8';
  if (server1.services) {
    server1.services.http.enabled = false;
    const pool = (name: string, start: string, mask: string, gateway: string) => ({ name, enabled: true, start, count: 100, mask, gateway, dns: '8.8.8.8' });
    server1.services.dhcp = pool(`VLAN 99 ${t('examples.firma.v99')}`, '10.0.1.1', '255.0.0.0', '10.255.255.254');
    server1.services.dhcpExtra = vlans.map((v) => pool(`VLAN ${v.vlan} ${v.name}`, `172.${v.net}.0.1`, '255.252.0.0', v.gw));
  }
  const server2 = host('server', 860, 800, '10.0.0.11', '10.255.255.254');
  server2.name = 'Server2';
  server2.ports[0].mask = '255.0.0.0';
  const storage = host('server', 720, 910, '10.0.0.20', '10.255.255.254');
  storage.name = 'Storage';
  storage.ports[0].mask = '255.0.0.0';
  if (storage.services) storage.services.http.enabled = false;
  link(server1, 0, rz, 1);
  link(server2, 0, rz, 2);
  link(storage, 0, rz, 3);
  [370, 520].forEach((x, i) => {
    const pc = add('pc', x, 960, (d) => {
      d.name = `IT-PC${i + 1}`;
      d.dhcpClient = true;
    });
    link(pc, 0, rz, 4 + i);
  });
  link(core, 7, router, 0);
  link(router, 2, inet, 0);
  return topo;
}

/** Beispielnetze im Menü „Beispiel“ (Schlüssel = Menüeintrag) */
/** Name des Servers im Internet im NAT-Beispiel (im Internet-DNS) */
export const NAT_SERVER_HOST = 'www.wer-bin-ich.example';

/**
 * NAT/PAT zum Nachvollziehen: drei Clients im privaten LAN, ein Router mit nur einer öffentlichen Adresse,
 * dahinter ein echter Server im Internet. Seine Webseite zeigt, mit welcher Adresse und welchem Port die
 * Anfrage ankommt. Alle Clients starten mit demselben Quellport (49152) – der Router muss sie per PAT
 * auf verschiedene öffentliche Ports abbilden. Bereiche und Notizen erklären innen/außen und was zu tun ist.
 *
 *   PC0, PC1, Notebook0 (192.168.1.0/24) ─ Switch ─ Gi0/0 [Router0 NAT/PAT] WAN 203.0.113.2 ─ Switch ─ Internet, Server 203.0.113.80
 */
export function createNatDemo(): Topology {
  const { topo, add, host, link } = builder();
  const lanSw = add('switch', 270, 250);
  const clients = [host('pc', 110, 420, '192.168.1.10', '192.168.1.1'), host('pc', 270, 450, '192.168.1.11', '192.168.1.1'), host('laptop', 430, 420, '192.168.1.12', '192.168.1.1')];
  for (const c of clients) c.dns = '8.8.8.8';
  const r = add('router', 640, 250, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const isp = add('switch', 940, 250);
  const inet = add('internet', 940, 90, (d) => d.services?.dns.records.push({ name: NAT_SERVER_HOST, ip: '203.0.113.80' }));
  const srv = host('server', 1060, 430, '203.0.113.80', '203.0.113.1');
  srv.name = t('examples.nat.server');
  if (srv.services) srv.services.http.page = `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.nat.server')}</h1>\n  <p>${t('examples.nat.page')}</p>\n</body></html>`;
  clients.forEach((c, i) => link(c, 0, lanSw, i + 1));
  link(r, 0, lanSw, 0);
  link(r, 2, isp, 0);
  link(inet, 0, isp, 1);
  link(srv, 0, isp, 2);
  // Beschriftung: innen (privat) und außen (öffentlich), Router dazwischen; Anleitung als Notizen
  topo.notes = [
    createNote('area', 30, 190, t('examples.nat.inside'), { w: 520, h: 360 }),
    createNote('area', 790, 20, t('examples.nat.outside'), { w: 420, h: 530 }),
    createNote('note', 30, 0, t('examples.nat.todo')),
    createNote('note', 560, 360, t('examples.nat.router')),
  ];
  topo.notes[0].color = 'green';
  topo.notes[3].color = 'blue';
  return topo;
}

/** Dateien des Fileservers im Download-Beispiel */
export const DOWNLOAD_FILES = [
  { name: 'bericht.pdf', size: 5000 },
  { name: 'foto.jpg', size: 12000 },
];

/** Name des Fileservers im Download-Beispiel (beim DNS-Server eingetragen) */
export const DOWNLOAD_HOST = 'dateien.schule.lan';

/**
 * Datei-Download mit TCP: Der Fileserver zerlegt die Datei in Segmente zu 1000 Byte, der PC bestätigt jedes zweite.
 * Der DNS-Server löst den Namen dateien.schule.lan zur Adresse des Fileservers auf.
 *
 *   PC0 192.168.1.10, Notebook0 192.168.1.11 ─ Switch ─ Fileserver 192.168.1.20, DNS-Server 192.168.1.53
 */
export function createDownloadDemo(): Topology {
  const { topo, add, host, link } = builder();
  const sw = add('switch', 760, 180);
  const pc = host('pc', 600, 380, '192.168.1.10');
  const nb = host('laptop', 760, 400, '192.168.1.11');
  const srv = host('server', 940, 360, '192.168.1.20');
  const dns = host('server', 960, 110, '192.168.1.53');
  // Beide Clients fragen den Schul-DNS; im Browser ist der Fileserver schon eingetragen
  for (const c of [pc, nb]) {
    c.dns = '192.168.1.53';
    c.browserUrl = DOWNLOAD_HOST;
  }
  dns.name = t('examples.dnsServerName');
  if (dns.services) {
    dns.services.dns = { enabled: true, records: [{ name: DOWNLOAD_HOST, ip: '192.168.1.20' }] };
    dns.services.http.enabled = false;
  }
  srv.name = t('examples.dl.server');
  if (srv.services) {
    srv.services.http.page = `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.dl.server')}</h1>\n  <p>${t('examples.dl.page')}</p>\n  {{downloads}}\n</body></html>`;
    srv.services.http.files = DOWNLOAD_FILES.map((f) => ({ ...f }));
  }
  link(pc, 0, sw, 0);
  link(nb, 0, sw, 1);
  link(srv, 0, sw, 2);
  link(dns, 0, sw, 3);
  // Anleitung und Beobachtungsaufträge bündig übereinander, das Netz rechts daneben
  topo.notes = [createNote('note', 110, 40, t('examples.dl.todo')), createNote('note', 110, 190, t('examples.dl.watch'))];
  topo.notes[1].color = 'blue';
  return topo;
}

/**
 * Iteratives DNS mit eigenen Webservern: Der Resolver im LAN fragt nacheinander Root, TLD und autoritativen Server.
 * Zwei TLDs (.de, .com) und drei autoritative Server: je nach Name nimmt der Resolver einen anderen Weg.
 * Die autoritativen Server liefern nur DNS, die Webseiten kommen von drei weiteren Servern
 * (www.beispiel.de .80, www.schule.de .81, www.example.com .82). So sieht man, dass der Nameserver nur
 * die Adresse verrät und der Browser danach einen ganz anderen Server anspricht.
 *
 *   PC0, Notebook0, Resolver (192.168.1.0/24) ─ Switch ─ Router0 ─ Switch „Internet“ (198.51.100.0/24)
 *     Root .10 · TLD .de .20 · TLD .com .21 · beispiel.de .30 · schule.de .31 · example.com .32
 */
export function createIterativeDnsWebDemo(): Topology {
  const { topo, add, host, link } = builder();
  const r = add('router', 450, 340, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '198.51.100.1', mask: '255.255.255.0' });
  });
  const lan = add('switch', 280, 340);
  const net = add('switch', 630, 480);
  net.name = t('examples.idns.internet');
  const pc0 = host('pc', 110, 230, '192.168.1.10', '192.168.1.1');
  const nb = host('laptop', 110, 450, '192.168.1.11', '192.168.1.1');
  for (const d of [pc0, nb]) d.dns = '192.168.1.53';
  const resolver = host('server', 280, 560, '192.168.1.53', '192.168.1.1');
  resolver.name = t('examples.idns.resolver');
  if (resolver.services) {
    resolver.services.dns = { enabled: true, records: [], mode: 'iterative', rootHint: '198.51.100.10' };
    resolver.services.http.enabled = false;
  }
  /** Webseite eines eigenen Webservers */
  const page = (www: string, ip: string) =>
    `<!doctype html>\n<html>\n<body style="font-family: sans-serif">\n  <h1>${www}</h1>\n  <p>${t('examples.idns.page', { ip })}</p>\n</body>\n</html>`;
  /** Nameserver ohne Webseite */
  const ns = (name: string, x: number, y: number, ip: string, records: DnsRecord[]) => {
    const d = host('server', x, y, ip, '198.51.100.1');
    d.name = name;
    if (d.services) {
      d.services.dns = { enabled: true, records };
      d.services.http.enabled = false;
    }
    return d;
  };
  const root = ns(t('examples.idns.root'), 1040, 90, '198.51.100.10', [
    { name: 'de', ip: '', ns: 'a.nic.de' },
    { name: 'a.nic.de', ip: '198.51.100.20' },
    { name: 'com', ip: '', ns: 'a.gtld-servers.net' },
    { name: 'a.gtld-servers.net', ip: '198.51.100.21' },
  ]);
  const tldDe = ns(t('examples.idns.tld', { tld: '.de' }), 920, 350, '198.51.100.20', [
    { name: 'beispiel.de', ip: '', ns: 'ns1.beispiel.de' },
    { name: 'ns1.beispiel.de', ip: '198.51.100.30' },
    { name: 'schule.de', ip: '', ns: 'ns.schule.de' },
    { name: 'ns.schule.de', ip: '198.51.100.31' },
  ]);
  const tldCom = ns(t('examples.idns.tld', { tld: '.com' }), 1180, 350, '198.51.100.21', [
    { name: 'example.com', ip: '', ns: 'ns1.example.com' },
    { name: 'ns1.example.com', ip: '198.51.100.32' },
  ]);
  const authBsp = ns(t('examples.idns.auth', { zone: 'beispiel.de' }), 830, 610, '198.51.100.30', [
    { name: 'www.beispiel.de', ip: '198.51.100.80' },
    { name: 'shop.beispiel.de', ip: '', cname: 'www.beispiel.de' },
  ]);
  const authSchule = ns(t('examples.idns.auth', { zone: 'schule.de' }), 1010, 610, '198.51.100.31', [{ name: 'www.schule.de', ip: '198.51.100.81' }]);
  const authCom = ns(t('examples.idns.auth', { zone: 'example.com' }), 1180, 610, '198.51.100.32', [{ name: 'www.example.com', ip: '198.51.100.82' }]);
  link(lan, 0, r, 0);
  link(r, 1, net, 0);
  [pc0, nb, resolver].forEach((d, i) => link(d, 0, lan, i + 1));
  [root, tldDe, tldCom, authBsp, authSchule, authCom].forEach((d, i) => link(d, 0, net, i + 1));
  // Eigene Webserver in einer Reihe unter „ihrem“ Auth-Server, über einen zweiten Switch angeschlossen
  const webSw = add('switch', 630, 800);
  webSw.name = t('examples.idns.webSwitch');
  const web = (zone: string, x: number, ip: string) => {
    const d = host('server', x, 910, ip, '198.51.100.1');
    d.name = t('examples.idns.web', { name: `www.${zone}` });
    if (d.services) {
      d.services.dns.enabled = false;
      d.services.http.page = page(`www.${zone}`, ip);
    }
    return d;
  };
  const webs = [web('beispiel.de', 830, '198.51.100.80'), web('schule.de', 1010, '198.51.100.81'), web('example.com', 1180, '198.51.100.82')];
  link(net, 7, webSw, 0);
  webs.forEach((d, i) => link(d, 0, webSw, i + 1));
  topo.notes = [
    // Ebenen der DNS-Hierarchie als Kästen: oben Root, darunter die TLDs, unten die autoritativen Server
    areaAround([root], t('examples.idns.levelRoot'), 'purple', 130),
    areaAround([tldDe, tldCom], t('examples.idns.levelTld'), 'blue', 110),
    areaAround([authBsp, authSchule, authCom], t('examples.idns.levelAuth'), 'green', 90),
    areaAround(webs, t('examples.idns.levelWeb'), 'red', 90),
    areaAround([pc0, nb, lan, resolver], t('examples.zone.lan'), 'yellow', 90),
    createNote('note', 20, 720, t('examples.idns.todoWeb')),
  ];
  return topo;
}

export const EXAMPLE_NETWORKS = {
  klein: createStarter,
  schule: createExample,
  routing: createStaticRouting,
  rip: createRipDemo,
  hub: createHubVsSwitch,
  sturm: createStormDemo,
  wlan: createWlanDemo,
  dmz: createDmzDemo,
  dmzNat: createDmzNatDemo,
  nat: createNatDemo,
  vpn: createVpnDemo,
  vpnRa: createVpnRaDemo,
  dns: createDnsDemo,
  dnsIterativWeb: createIterativeDnsWebDemo,
  dhcp: createDhcpDemo,
  dhcpLease: createDhcpLeaseDemo,
  subnetze: createSubnetDemo,
  vlan: createVlanDemo,
  l3switch: createL3SwitchDemo,
  firmennetz: createFirmennetzDemo,
  download: createDownloadDemo,
};
export type ExampleNetwork = keyof typeof EXAMPLE_NETWORKS;
