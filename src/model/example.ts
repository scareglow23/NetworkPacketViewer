// Beispielnetz: PC, Notebook, Handy, Server → Switch → Router (NAT, DHCP) → Internet
import { connect, createDevice, defaultFirewall, setDefaultRoute, setWlanMode, type DeviceConfig, type DeviceType, type Topology } from './topology';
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
  return topo;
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
  return topo;
}

/** Zugangsdaten der Einwahl im Beispiel „VPN (End-to-Site)“ */
export const RA_USERS = [
  { user: 'anna', password: 'Homeoffice1' },
  { user: 'ben', password: 'Unterwegs2' },
];

/**
 * VPN End-to-Site: Anna im Homeoffice (hinter dem NAT ihres Heimrouters) und Ben unterwegs (mit öffentlicher Adresse)
 * wählen sich per „vpn connect 203.0.113.2 …“ in die Zentrale ein und bekommen eine Adresse aus 10.10.10.0/24.
 * Anna: NAT erkannt → IKE und ESP über UDP 4500. Ben: kein NAT → ESP direkt.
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
  const ben = host('laptop', 860, 120, '203.0.113.20', '203.0.113.1');
  ben.name = 'Ben';
  for (const d of [pcA, srv, anna, ben]) d.dns = '8.8.8.8';
  link(inet, 0, isp, 0);
  link(hq, 2, isp, 1);
  link(home, 2, isp, 2);
  link(ben, 0, isp, 3);
  link(hq, 0, swA, 0);
  link(pcA, 0, swA, 1);
  link(srv, 0, swA, 2);
  link(home, 0, anna, 0);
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
  const clients = [
    add('pc', 200, 450, (d) => (d.dhcpClient = true)),
    add('laptop', 460, 470, (d) => (d.dhcpClient = true)),
    add('phone', 720, 450, (d) => (d.dhcpClient = true)),
  ];
  link(r, 0, sw, 0);
  clients.forEach((d, i) => link(d, 0, sw, i + 1));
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
