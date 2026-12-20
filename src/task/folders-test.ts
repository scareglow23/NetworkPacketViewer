// Aufgabensammlungen in der Rubrik „Test“: neue, kompakte Sammlungen zur Durchsicht.
// Nach der Freigabe wandern sie in catalog.json in die passenden Themen.
// Texte unter examples.<kürzel>.title/text und examples.<kürzel>.t<n>.*
import { createVpnDemo, VPN_PSK } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft } from '../model/task';
import { cleanSnapshot } from './checker';
import { areaAround, connect, createDevice, setDefaultRoute, setWlanMode, sviName, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
import { randomMac } from '../net/addr';
import type { ExampleTask } from './examples';
import type { TaskFolder } from './folders';
import { tDyn } from '../i18n';

const M24 = '255.255.255.0';
const M30 = '255.255.255.252';
const M16 = '255.255.0.0';

const c = (x: CheckDraft): Check => ({ ...x, id: newId() }) as Check;
const byId = (topo: Topology, id: string) => topo.devices.find((d) => d.id === id)!;

function builder() {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void) => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) => connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  /** Endgerät mit Namen und fester Adresse (leer = keine) */
  const host = (type: DeviceType, x: number, y: number, name: string, ip = '', gateway = '', dns = '', mask = M24) =>
    add(type, x, y, (d) => {
      d.name = name;
      Object.assign(d.ports[0], { ip, mask });
      d.gateway = gateway;
      d.dns = dns;
      d.dhcpClient = false;
    });
  return { topo, add, link, host };
}

interface MakeOpts {
  add?: boolean;
  del?: boolean;
  readonly?: string[];
  observe?: boolean;
}

/** Bausteine einer Sammlung: Texte, Aufgabe aus Startnetz + Regeln + Lösung, Ping-Regel */
function kit(prefix: string) {
  const k = (n: number, key: string) => tDyn(`examples.${prefix}.t${n}.${key}`);
  const make = (n: number, start: Topology, checks: CheckDraft[], solve: (s: Topology) => void, opts: MakeOpts = {}): ExampleTask => {
    const task = emptyTask(start);
    task.title = k(n, 'title');
    task.text = k(n, 'text');
    task.checks = checks.map(c);
    task.locks.allowAdd = !!opts.add;
    task.locks.allowDelete = !!opts.del;
    task.locks.readonly = opts.readonly ?? [];
    task.selfTest = true; // Verbindungen zählen erst nach einem eigenen Test
    return {
      task,
      solution: () => {
        const s = structuredClone(task.start);
        solve(s);
        return s;
      },
      ...(opts.observe ? { observe: true } : {}),
    };
  };
  const ping = (from: string, to: string, points: number, hint: string, expect = true): CheckDraft => ({ type: 'ping', from, to, expect, points, hint });
  const folder = (tasks: ExampleTask[], chained = false): TaskFolder => ({
    title: tDyn(`examples.${prefix}.title`),
    text: tDyn(`examples.${prefix}.text`),
    tasks,
    ...(chained ? { chained } : {}),
  });
  return { k, make, ping, folder };
}

/** Router mit LAN an Gi0/0 und Internet am WAN-Port (Transfernetz /30, Default-Route, NAT) */
function internetRouter(b: ReturnType<typeof builder>, x: number, y: number, lanIp: string) {
  const inet = b.add('internet', x, y - 150, (d) => (d.ports[0].mask = M30));
  const r = b.add('router', x, y, (d) => {
    Object.assign(d.ports[0], { ip: lanIp, mask: M24 });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: M30 });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  b.link(inet, 0, r, 2);
  return { inet, r };
}

const page = (title: string, text: string) => `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${title}</h1>
  <p>${text}</p>
</body>
</html>`;

// ---------- 1: IP-Adresse und Subnetzmaske ----------

export function ipBasicsFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xip');

  // 1: drei PCs am Switch, noch ohne Adressen
  const a = builder();
  const sw = a.add('switch', 450, 130);
  const pcs = [1, 2, 3].map((n, i) => a.host('pc', 200 + i * 250, 340, `PC${n}`));
  pcs.forEach((p, i) => a.link(p, 0, sw, i));
  const ips = ['192.168.1.11', '192.168.1.12', '192.168.1.13'];
  const t1 = make(
    1,
    a.topo,
    [
      ...pcs.map((p, i): CheckDraft => ({ type: 'config', device: p.id, field: 'ip', port: 0, value: ips[i], points: 1, hint: k(1, 'hIp') })),
      ping(pcs[0].id, pcs[1].id, 2, k(1, 'hPing')),
      ping(pcs[0].id, pcs[2].id, 2, k(1, 'hPing')),
    ],
    (s) => pcs.forEach((p, i) => Object.assign(byId(s, p.id).ports[0], { ip: ips[i], mask: M24 })),
  );

  // 2: zwei PCs, deren Adressen sich im dritten Block unterscheiden
  const b = builder();
  const sw2 = b.add('switch', 450, 130);
  const p1 = b.host('pc', 270, 340, 'PC1', '192.168.1.11');
  const p2 = b.host('pc', 630, 340, 'PC2', '192.168.2.12');
  b.link(p1, 0, sw2, 0);
  b.link(p2, 0, sw2, 1);
  const t2 = make(
    2,
    b.topo,
    [
      { type: 'config', device: p1.id, field: 'mask', port: 0, value: M16, points: 1, hint: k(2, 'hMask') },
      { type: 'config', device: p2.id, field: 'mask', port: 0, value: M16, points: 1, hint: k(2, 'hMask') },
      ping(p1.id, p2.id, 3, k(2, 'hPing')),
    ],
    (s) => [p1, p2].forEach((p) => (byId(s, p.id).ports[0].mask = M16)),
  );

  return folder([t1, t2]);
}

// ---------- 2: DHCP Schritt für Schritt ----------

/** Router mit Internet, Switch, DHCP-Server 192.168.1.10 und drei PCs */
function dhcpNet(pool: { enabled: boolean; count: number; gateway: string; dns: string }, clients: boolean[]) {
  const b = builder();
  const { r } = internetRouter(b, 450, 170, '192.168.1.1');
  const sw = b.add('switch', 450, 320);
  const srv = b.host('server', 780, 320, 'DHCP-Server', '192.168.1.10', '192.168.1.1', '8.8.8.8');
  srv.services!.http.enabled = false;
  srv.services!.dhcp = { enabled: pool.enabled, start: '192.168.1.100', count: pool.count, mask: M24, gateway: pool.gateway, dns: pool.dns };
  const pcs = clients.map((dhcp, i) => {
    const d = b.host('pc', 220 + i * 230, 500, `PC${i + 1}`);
    d.dhcpClient = dhcp;
    return d;
  });
  b.link(r, 0, sw, 0);
  b.link(srv, 0, sw, 1);
  pcs.forEach((p, i) => b.link(p, 0, sw, 2 + i));
  return { topo: b.topo, srv, pcs };
}

export function dhcpStepsFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xdh');
  const NET = '192.168.1.0/24';

  // 1: Server einschalten, zwei PCs auf DHCP stellen
  const n1 = dhcpNet({ enabled: false, count: 50, gateway: '192.168.1.1', dns: '8.8.8.8' }, [false, false]);
  const t1 = make(
    1,
    n1.topo,
    [
      { type: 'config', device: n1.srv.id, field: 'dhcpServer', port: 0, value: 'true', points: 1, hint: k(1, 'hServer') },
      ...n1.pcs.map((p): CheckDraft => ({ type: 'dhcp', device: p.id, network: NET, points: 2, hint: k(1, 'hClient') })),
      ping(n1.pcs[0].id, n1.srv.id, 2, k(1, 'hPing')),
    ],
    (s) => {
      byId(s, n1.srv.id).services!.dhcp.enabled = true;
      n1.pcs.forEach((p) => (byId(s, p.id).dhcpClient = true));
    },
  );

  // 2: Der Bereich hat nur zwei Adressen, PC3 kommt dazu
  const n2 = dhcpNet({ enabled: true, count: 2, gateway: '192.168.1.1', dns: '8.8.8.8' }, [true, true, false]);
  const pc3 = n2.pcs[2];
  const t2 = make(
    2,
    n2.topo,
    [
      { type: 'config', device: pc3.id, field: 'dhcpClient', port: 0, value: 'true', points: 1, hint: k(2, 'hClient') },
      { type: 'dhcp', device: pc3.id, network: NET, points: 2, hint: k(2, 'hPool') },
      ping(pc3.id, n2.srv.id, 2, k(2, 'hPing')),
    ],
    (s) => {
      byId(s, n2.srv.id).services!.dhcp.count = 20;
      byId(s, pc3.id).dhcpClient = true;
    },
  );

  // 3: Der Bereich verteilt noch kein Gateway und keinen DNS-Server
  const n3 = dhcpNet({ enabled: true, count: 20, gateway: '', dns: '' }, [true, true]);
  const pc1 = n3.pcs[0];
  const t3 = make(
    3,
    n3.topo,
    [
      ping(pc1.id, '8.8.8.8', 2, k(3, 'hGw')),
      { type: 'http', from: pc1.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: k(3, 'hDns') },
    ],
    (s) => Object.assign(byId(s, n3.srv.id).services!.dhcp, { gateway: '192.168.1.1', dns: '8.8.8.8' }),
  );

  return folder([t1, t2, t3]);
}

// ---------- 3: DNS und Webserver ----------

export function dnsWebFolder(): TaskFolder {
  const { k, make, folder } = kit('xdn');
  const b = builder();
  const { r } = internetRouter(b, 450, 170, '192.168.1.1');
  const sw = b.add('switch', 450, 320);
  const title = tDyn('examples.xdn.pageTitle');
  const srv = b.host('server', 700, 480, 'Webserver', '192.168.1.10', '192.168.1.1');
  srv.services!.http = { enabled: false, page: page(title, tDyn('examples.xdn.pageText')) };
  const pc = b.host('pc', 220, 480, 'PC1', '192.168.1.11', '192.168.1.1');
  b.link(r, 0, sw, 0);
  b.link(srv, 0, sw, 1);
  b.link(pc, 0, sw, 2);
  const NAME = 'www.schule.lan';

  const t1 = make(
    1,
    b.topo,
    [
      { type: 'config', device: srv.id, field: 'httpServer', port: 0, value: 'true', points: 1, hint: k(1, 'hHttp') },
      { type: 'http', from: pc.id, url: '192.168.1.10', contains: title, expect: true, points: 2, hint: k(1, 'hBrowse') },
    ],
    (s) => (byId(s, srv.id).services!.http.enabled = true),
  );
  const t2 = make(
    2,
    t1.solution(),
    [
      { type: 'config', device: srv.id, field: 'dnsServer', port: 0, value: 'true', points: 1, hint: k(2, 'hDns') },
      { type: 'config', device: srv.id, field: 'dnsRecord', port: 0, value: `${NAME} 192.168.1.10`, points: 1, hint: k(2, 'hRecord') },
      { type: 'config', device: pc.id, field: 'dns', port: 0, value: '192.168.1.10', points: 1, hint: k(2, 'hPcDns') },
      { type: 'dns', from: pc.id, name: NAME, expectIp: '192.168.1.10', points: 2, hint: k(2, 'hLookup') },
      { type: 'http', from: pc.id, url: NAME, contains: title, expect: true, points: 2, hint: k(2, 'hLookup') },
    ],
    (s) => {
      byId(s, srv.id).services!.dns = { enabled: true, records: [{ name: NAME, ip: '192.168.1.10' }] };
      byId(s, pc.id).dns = '192.168.1.10';
    },
  );
  const t3 = make(
    3,
    t2.solution(),
    [
      { type: 'config', device: srv.id, field: 'dns', port: 0, value: '8.8.8.8', points: 1, hint: k(3, 'hForward') },
      { type: 'dns', from: pc.id, name: 'www.example.com', expectIp: '', points: 2, hint: k(3, 'hForward') },
      { type: 'http', from: pc.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: k(3, 'hForward') },
      { type: 'http', from: pc.id, url: NAME, contains: title, expect: true, points: 1, hint: k(3, 'hLocal') },
    ],
    (s) => (byId(s, srv.id).dns = '8.8.8.8'),
  );
  // 4: Beobachten im Simulationsmodus; gezählt wird die eigene Abfrage
  const t4 = make(4, t3.solution(), [{ type: 'dns', from: pc.id, name: 'www.example.com', expectIp: '', points: 1, hint: k(4, 'hint') }], () => {}, { observe: true });
  return folder([t1, t2, t3, t4], true);
}

// ---------- 4: Fehlersuche Dienste ----------

/** Funktionierendes Netz: Router mit DHCP, Server mit DNS und Webseite, PC1 per DHCP, PC2 mit fester Adresse */
function servicesNet() {
  const b = builder();
  const title = tDyn('examples.xdn.pageTitle');
  const r = b.add('router', 450, 100, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: M24 });
    d.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: M24, gateway: '192.168.1.1', dns: '192.168.1.10' };
  });
  const sw = b.add('switch', 450, 250);
  const srv = b.host('server', 750, 420, 'Server', '192.168.1.10', '192.168.1.1');
  srv.services!.http.page = page(title, tDyn('examples.xdn.pageText'));
  srv.services!.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
  const pc1 = b.host('pc', 150, 420, 'PC1');
  pc1.dhcpClient = true;
  const pc2 = b.host('pc', 450, 420, 'PC2', '192.168.1.21', '192.168.1.1', '192.168.1.10');
  b.link(r, 0, sw, 0);
  b.link(srv, 0, sw, 1);
  b.link(pc1, 0, sw, 2);
  b.link(pc2, 0, sw, 3);
  return { topo: b.topo, r, srv, pc1, pc2, title };
}

export function serviceFaultFolder(): TaskFolder {
  const { k, make, folder } = kit('xfd');
  const NAME = 'www.schule.lan';
  const web = (from: string, n: number, points = 2, contains = ''): CheckDraft => ({ type: 'http', from, url: NAME, contains, expect: true, points, hint: k(n, 'hint') });

  // 1: PC2 fragt den falschen DNS-Server
  const n1 = servicesNet();
  n1.pc2.dns = '192.168.1.1';
  const t1 = make(1, n1.topo, [web(n1.pc2.id, 1, 3, n1.title), web(n1.pc1.id, 1, 1)], (s) => (byId(s, n1.pc2.id).dns = '192.168.1.10'));

  // 2: Der DHCP-Bereich des Routers liegt im falschen Netz
  const n2 = servicesNet();
  n2.r.dhcpPool!.start = '192.168.2.100';
  // Hier holen sich beide PCs ihre Adresse per DHCP
  Object.assign(n2.pc2, { dhcpClient: true, gateway: '', dns: '' });
  n2.pc2.ports[0].ip = '';
  const t2 = make(
    2,
    n2.topo,
    [
      { type: 'dhcp', device: n2.pc1.id, network: '192.168.1.0/24', points: 2, hint: k(2, 'hint') },
      { type: 'dhcp', device: n2.pc2.id, network: '192.168.1.0/24', points: 1, hint: k(2, 'hint') },
      web(n2.pc1.id, 2),
    ],
    (s) => (byId(s, n2.r.id).dhcpPool!.start = '192.168.1.100'),
  );

  // 3: Der Webserver ist ausgeschaltet
  const n3 = servicesNet();
  n3.srv.services!.http.enabled = false;
  const t3 = make(3, n3.topo, [web(n3.pc1.id, 3, 2, n3.title), web(n3.pc2.id, 3, 1)], (s) => (byId(s, n3.srv.id).services!.http.enabled = true));

  // 4: Der DNS-Eintrag zeigt auf eine falsche Adresse
  const n4 = servicesNet();
  n4.srv.services!.dns.records = [{ name: NAME, ip: '192.168.1.20' }];
  const t4 = make(
    4,
    n4.topo,
    [{ type: 'dns', from: n4.pc1.id, name: NAME, expectIp: '192.168.1.10', points: 2, hint: k(4, 'hint') }, web(n4.pc1.id, 4, 2, n4.title)],
    (s) => (byId(s, n4.srv.id).services!.dns.records = [{ name: NAME, ip: '192.168.1.10' }]),
  );

  return folder([t1, t2, t3, t4]);
}

// ---------- 5: Fehlersuche Internetzugang ----------

function internetNet() {
  const b = builder();
  const { inet, r } = internetRouter(b, 450, 200, '192.168.1.1');
  const sw = b.add('switch', 450, 350);
  const pc1 = b.host('pc', 250, 500, 'PC1', '192.168.1.11', '192.168.1.1', '8.8.8.8');
  const pc2 = b.host('pc', 650, 500, 'PC2', '192.168.1.12', '192.168.1.1', '8.8.8.8');
  b.link(r, 0, sw, 0);
  b.link(pc1, 0, sw, 1);
  b.link(pc2, 0, sw, 2);
  return { topo: b.topo, inet, r, pc1, pc2 };
}

export function internetFaultFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xfi');
  const checks = (n: number, from: DeviceConfig): CheckDraft[] => [
    ping(from.id, '8.8.8.8', 2, k(n, 'hint')),
    { type: 'http', from: from.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: k(n, 'hint') },
  ];

  // 1: NAT ist aus
  const n1 = internetNet();
  n1.r.nat = false;
  const t1 = make(1, n1.topo, checks(1, n1.pc1), (s) => (byId(s, n1.r.id).nat = true), { readonly: [n1.inet.id] });

  // 2: Die Default-Route fehlt
  const n2 = internetNet();
  setDefaultRoute(n2.r, '');
  // Hier zählt als eigener Test tracert statt ping: Die Schüler sehen, wo der Weg endet und dass er nach der Reparatur weitergeht
  const [ping2, http2] = checks(2, n2.pc1);
  const t2 = make(2, n2.topo, [{ ...ping2, tool: 'tracert' } as CheckDraft, http2], (s) => setDefaultRoute(byId(s, n2.r.id), '203.0.113.1'), { readonly: [n2.inet.id] });

  // 3: PC1 hat ein falsches Gateway
  const n3 = internetNet();
  n3.pc1.gateway = '192.168.1.254';
  const t3 = make(3, n3.topo, checks(3, n3.pc1), (s) => (byId(s, n3.pc1.id).gateway = '192.168.1.1'), { readonly: [n3.inet.id] });

  // 4: Die WAN-Adresse liegt nicht im Transfernetz des Providers
  const n4 = internetNet();
  n4.r.ports[2].ip = '203.0.113.6';
  const t4 = make(4, n4.topo, checks(4, n4.pc2), (s) => (byId(s, n4.r.id).ports[2].ip = '203.0.113.2'), { readonly: [n4.inet.id] });

  return folder([t1, t2, t3, t4]);
}

// ---------- 6: Routing mit dem Layer-3-Switch ----------

export function l3SwitchFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xl3');
  const b = builder();
  const l3 = b.add('l3switch', 450, 130, (d) => {
    d.name = 'L3Switch';
    [10, 10, 20, 20].forEach((v, i) => (d.ports[i].vlan = v));
  });
  const nets = ['192.168.10', '192.168.10', '192.168.20', '192.168.20'];
  const pcs = [11, 12, 11, 12].map((h, i) => b.host('pc', 150 + i * 200, 350, `PC${i + 1}`, `${nets[i]}.${h}`));
  pcs.forEach((p, i) => b.link(p, 0, l3, i));
  b.topo.notes = [areaAround(pcs.slice(0, 2), 'VLAN 10', 'green'), areaAround(pcs.slice(2), 'VLAN 20', 'yellow')];
  const gw = (i: number) => `${nets[i]}.1`;

  const t1 = make(
    1,
    b.topo,
    [
      ping(pcs[0].id, '192.168.10.1', 1, k(1, 'hSvi')),
      ping(pcs[2].id, '192.168.20.1', 1, k(1, 'hSvi')),
      ...pcs.map((p, i): CheckDraft => ({ type: 'config', device: p.id, field: 'gateway', port: 0, value: gw(i), points: 1, hint: k(1, 'hGw') })),
      ping(pcs[0].id, pcs[2].id, 2, k(1, 'hPing')),
      ping(pcs[3].id, pcs[1].id, 2, k(1, 'hPing')),
    ],
    (s) => {
      const d = byId(s, l3.id);
      for (const v of [10, 20]) d.ports.push({ name: sviName(v), mac: randomMac(), ip: `192.168.${v}.1`, mask: M24, svi: true, vlan: v });
      pcs.forEach((p, i) => (byId(s, p.id).gateway = gw(i)));
    },
  );

  // 2: Ein Access-Switch im UG (unter dem L3Switch) kommt dazu, noch ohne Kabel zum L3Switch
  const start2 = t1.solution();
  const og = createDevice('switch', 450, 560, start2);
  og.name = 'Switch-UG';
  og.ports[0].vlan = 10;
  og.ports[1].vlan = 20;
  start2.devices.push(og);
  const add2 = (name: string, x: number, ip: string, port: number) => {
    const d = createDevice('pc', x, 740, start2);
    Object.assign(d, { name, gateway: ip.replace(/\.\d+$/, '.1'), dhcpClient: false });
    Object.assign(d.ports[0], { ip, mask: M24 });
    start2.devices.push(d);
    connect(start2, { device: d.id, port: 0 }, { device: og.id, port });
    return d;
  };
  const pc5 = add2('PC5', 300, '192.168.10.13', 0);
  const pc6 = add2('PC6', 600, '192.168.20.13', 1);
  // UG als Rahmen, darin die VLANs in denselben Farben wie oben
  const ug = areaAround([og, pc5, pc6], 'UG', 'blue', 140);
  ug.h = (ug.h ?? 0) + 25;
  start2.notes = [...(start2.notes ?? []), ug, areaAround([pc5], 'VLAN 10', 'green'), areaAround([pc6], 'VLAN 20', 'yellow')];
  const L3_PORT = 4; // Gi0/5: der erste freie Port am L3Switch
  const UG_PORT = 2; // Fa0/3: der erste freie Port am Switch-UG
  const t2 = make(
    2,
    start2,
    [
      { type: 'link', a: l3.id, b: og.id, points: 1, hint: k(2, 'hLink') },
      { type: 'config', device: l3.id, field: 'portVlan', port: L3_PORT, value: 'trunk', points: 1, hint: k(2, 'hTrunk') },
      { type: 'config', device: og.id, field: 'portVlan', port: UG_PORT, value: 'trunk', points: 1, hint: k(2, 'hTrunk') },
      ping(pc5.id, pcs[0].id, 2, k(2, 'hPing')),
      ping(pc6.id, pcs[2].id, 2, k(2, 'hPing')),
      ping(pc5.id, pcs[3].id, 1, k(2, 'hPing')),
    ],
    (s) => {
      byId(s, l3.id).ports[L3_PORT].mode = 'trunk';
      byId(s, og.id).ports[UG_PORT].mode = 'trunk';
      connect(s, { device: l3.id, port: L3_PORT }, { device: og.id, port: UG_PORT });
    },
  );

  return folder([t1, t2]);
}

// ---------- 7: Dynamisches Routing mit RIP ----------

export function ripFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xri');
  const b = builder();
  const { r: ra } = internetRouter(b, 180, 200, '192.168.1.1');
  ra.name = 'Router A';
  Object.assign(ra.ports[1], { ip: '10.0.0.1', mask: M30 });
  const rb = b.add('router', 480, 200, (d) => {
    d.name = 'Router B';
    Object.assign(d.ports[0], { ip: '192.168.2.1', mask: M24 });
    Object.assign(d.ports[1], { ip: '10.0.0.2', mask: M30 });
    Object.assign(d.ports[3], { ip: '10.0.0.5', mask: M30 });
  });
  const rc = b.add('router', 780, 200, (d) => {
    d.name = 'Router C';
    Object.assign(d.ports[0], { ip: '192.168.3.1', mask: M24 });
    Object.assign(d.ports[1], { ip: '10.0.0.6', mask: M30 });
  });
  const lan = (r: DeviceConfig, n: number, x: number, letter: string) => {
    const sw = b.add('switch', x, 350, (d) => (d.name = `Switch ${letter}`));
    const pc = b.host('pc', x, 500, `PC ${letter}`, `192.168.${n}.10`, `192.168.${n}.1`, '8.8.8.8');
    b.link(r, 0, sw, 0);
    b.link(pc, 0, sw, 1);
    b.topo.notes = [...(b.topo.notes ?? []), areaAround([sw, pc], `192.168.${n}.0/24`, (['green', 'purple', 'yellow'] as const)[n - 1], 90)];
    return pc;
  };
  const pcA = lan(ra, 1, 180, 'A');
  const pcB = lan(rb, 2, 480, 'B');
  const pcC = lan(rc, 3, 780, 'C');
  b.link(ra, 1, rb, 1);
  b.link(rb, 3, rc, 1);
  const rip = (s: Topology, r: DeviceConfig) => (byId(s, r.id).rip = { enabled: true });
  const ripCheck = (r: DeviceConfig, n: number): CheckDraft => ({ type: 'config', device: r.id, field: 'rip', port: 0, value: 'true', points: 1, hint: k(n, 'hRip') });

  const t1 = make(1, b.topo, [ripCheck(ra, 1), ripCheck(rb, 1), ping(pcA.id, pcB.id, 2, k(1, 'hPing')), ping(pcB.id, pcA.id, 1, k(1, 'hPing'))], (s) => {
    rip(s, ra);
    rip(s, rb);
  });
  const t2 = make(2, t1.solution(), [ripCheck(rc, 2), ping(pcA.id, pcC.id, 2, k(2, 'hPing')), ping(pcC.id, pcB.id, 1, k(2, 'hPing'))], (s) => rip(s, rc));
  const t3 = make(
    3,
    t2.solution(),
    [ping(pcC.id, 'www.example.com', 3, k(3, 'hDefault')), ping(pcB.id, '8.8.8.8', 1, k(3, 'hDefault'))],
    (s) => (byId(s, ra.id).rip = { enabled: true, defaultOriginate: true }),
  );
  return folder([t1, t2, t3], true);
}

// ---------- 8: WLAN einrichten ----------

export function wlanFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xwl');
  const SSID = 'Schule';
  const KEY = 'geheim123';
  const b = builder();
  const r = b.add('router', 200, 120, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: M24 });
    d.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: M24, gateway: '192.168.1.1', dns: '' };
  });
  const sw = b.add('switch', 200, 280);
  const ap1 = b.add('ap', 450, 280, (d) => {
    d.name = 'AP1';
    d.wlan = { ssid: '', key: '' };
  });
  const station = (s: Topology, type: DeviceType, x: number, y: number, name: string, ssid: string, key: string) => {
    const d = createDevice(type, x, y, s);
    d.name = name;
    d.dhcpClient = true;
    s.devices.push(d);
    setWlanMode(s, d, true);
    d.wlan = { ssid, key };
    return d;
  };
  const nb1 = station(b.topo, 'laptop', 450, 460, tDyn('examples.xwl.nb1'), '', '');
  b.link(r, 0, sw, 0);
  b.link(ap1, 0, sw, 1);
  b.topo.notes = [areaAround([ap1, nb1], tDyn('examples.xwl.room1'), 'green', 120)];

  const t1 = make(
    1,
    b.topo,
    [{ type: 'dhcp', device: nb1.id, network: '192.168.1.0/24', points: 2, hint: k(1, 'hWlan') }, ping(nb1.id, '192.168.1.1', 2, k(1, 'hWlan'))],
    (s) => {
      byId(s, ap1.id).wlan = { ssid: SSID, key: KEY };
      byId(s, nb1.id).wlan = { ssid: SSID, key: KEY };
    },
  );

  // 2: Das Handy ist richtig eingestellt, steht aber außerhalb der Reichweite
  const start2 = t1.solution();
  const phone = station(start2, 'phone', 820, 120, tDyn('examples.xwl.phone'), SSID, KEY);
  const t2 = make(
    2,
    start2,
    [{ type: 'dhcp', device: phone.id, network: '192.168.1.0/24', points: 2, hint: k(2, 'hRange') }, ping(phone.id, '192.168.1.1', 1, k(2, 'hRange'))],
    (s) => Object.assign(byId(s, phone.id), { x: 620, y: 420 }),
  );

  // 3: Raum 2 liegt zu weit weg, ein zweiter Access Point muss her
  const start3 = t2.solution();
  const nb2 = station(start3, 'laptop', 1050, 310, tDyn('examples.xwl.nb2'), SSID, KEY);
  // Raum 2 liegt weit oben: Das Kabel vom neuen Access Point zum Switch läuft oberhalb von AP1 vorbei
  const roomTop = { ...nb2, y: 80 };
  start3.notes = [...(start3.notes ?? []), { ...areaAround([roomTop, nb2], tDyn('examples.xwl.room2'), 'purple', 190) }];
  const t3 = make(
    3,
    start3,
    [
      { type: 'devices', deviceType: 'ap', min: 2, points: 1, hint: k(3, 'hAp') },
      { type: 'dhcp', device: nb2.id, network: '192.168.1.0/24', points: 2, hint: k(3, 'hAp') },
      ping(nb2.id, '192.168.1.1', 2, k(3, 'hAp')),
    ],
    (s) => {
      const ap2 = createDevice('ap', 1050, 90, s);
      ap2.name = 'AP2';
      ap2.wlan = { ssid: SSID, key: KEY };
      s.devices.push(ap2);
      connect(s, { device: ap2.id, port: 0 }, { device: sw.id, port: 2 });
    },
    { add: true, readonly: [r.id, sw.id] },
  );

  return folder([t1, t2, t3]);
}

// ---------- 9: IPv6 Grundlagen ----------

export function ipv6BasicsFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xv6');
  const v6pc = (b: ReturnType<typeof builder>, x: number, y: number, name: string, ip6 = '') =>
    b.add('pc', x, y, (d) => {
      d.name = name;
      d.ip6Mode = 'static';
      if (ip6) Object.assign(d.ports[0], { ip6, prefix6: 64 });
    });

  // 1: Link-Local: Jede Karte hat sofort eine fe80-Adresse – ping ohne jede Konfiguration
  const l = builder();
  l.topo.ipv6 = true;
  const swL = l.add('switch', 450, 130);
  const o1 = v6pc(l, 270, 340, 'PC1');
  const o2 = v6pc(l, 630, 340, 'PC2');
  l.link(o1, 0, swL, 0);
  l.link(o2, 0, swL, 1);
  const t0 = make(
    1,
    l.topo,
    [ping(o1.id, o2.id, 2, k(1, 'hPing')), { type: 'answer', question: k(1, 'qPrefix'), answers: 'fe80;fe80::;fe80::/64;fe80::/10', label: k(1, 'qPrefix'), points: 1, hint: k(1, 'hPrefix') }],
    () => {},
    { readonly: l.topo.devices.map((d) => d.id), observe: true },
  );

  // 2: zwei PCs, IPv6-Adressen von Hand
  const a = builder();
  a.topo.ipv6 = true;
  const sw = a.add('switch', 450, 130);
  const p1 = v6pc(a, 270, 340, 'PC1');
  const p2 = v6pc(a, 630, 340, 'PC2');
  a.link(p1, 0, sw, 0);
  a.link(p2, 0, sw, 1);
  const t1 = make(
    2,
    a.topo,
    [
      { type: 'config', device: p1.id, field: 'ip6', port: 0, value: '2001:db8:1::11/64', points: 1, hint: k(2, 'hAddr') },
      { type: 'config', device: p2.id, field: 'ip6', port: 0, value: '2001:db8:1::12/64', points: 1, hint: k(2, 'hAddr') },
      ping(p1.id, '2001:db8:1::12', 2, k(2, 'hPing')),
    ],
    (s) => {
      Object.assign(byId(s, p1.id).ports[0], { ip6: '2001:db8:1::11', prefix6: 64 });
      Object.assign(byId(s, p2.id).ports[0], { ip6: '2001:db8:1::12', prefix6: 64 });
    },
  );

  // 3: Ein Router verbindet zwei IPv6-Netze
  const b = builder();
  b.topo.ipv6 = true;
  const r = b.add('router', 450, 100);
  const swA = b.add('switch', 250, 250, (d) => (d.name = 'Switch A'));
  const swB = b.add('switch', 650, 250, (d) => (d.name = 'Switch B'));
  const q1 = v6pc(b, 150, 420, 'PC1', '2001:db8:1::11');
  const q2 = v6pc(b, 350, 420, 'PC2', '2001:db8:1::12');
  const q3 = v6pc(b, 650, 420, 'PC3', '2001:db8:2::13');
  b.link(r, 0, swA, 0);
  b.link(r, 1, swB, 0);
  b.link(q1, 0, swA, 1);
  b.link(q2, 0, swA, 2);
  b.link(q3, 0, swB, 1);
  b.topo.notes = [areaAround([swA, q1, q2], '2001:db8:1::/64', 'green', 80), areaAround([swB, q3], '2001:db8:2::/64', 'purple', 110)];
  const t2 = make(
    3,
    b.topo,
    [
      { type: 'config', device: r.id, field: 'ip6', port: 0, value: '2001:db8:1::1/64', points: 1, hint: k(3, 'hRouter') },
      { type: 'config', device: r.id, field: 'ip6', port: 1, value: '2001:db8:2::1/64', points: 1, hint: k(3, 'hRouter') },
      ping(q1.id, '2001:db8:1::1', 1, k(3, 'hRouter')),
      ping(q1.id, '2001:db8:2::13', 2, k(3, 'hGw')),
      ping(q3.id, '2001:db8:1::12', 2, k(3, 'hGw')),
    ],
    (s) => {
      Object.assign(byId(s, r.id).ports[0], { ip6: '2001:db8:1::1', prefix6: 64 });
      Object.assign(byId(s, r.id).ports[1], { ip6: '2001:db8:2::1', prefix6: 64 });
      for (const [d, gw] of [[q1, '2001:db8:1::1'], [q2, '2001:db8:1::1'], [q3, '2001:db8:2::1']] as const) byId(s, d.id).gateway6 = gw;
    },
  );

  return folder([t0, t1, t2]);
}

// ---------- 10: VPN zwischen zwei Standorten ----------

/** VPN-Beispielnetz mit eindeutigen Namen (Teil 1 und 2 der VPN-Sammlung, Challenge „Intranet“) */
function vpnNet() {
  const topo = createVpnDemo();
  const [hq, br] = topo.devices.filter((d) => d.type === 'router');
  const [pcA, pcB] = topo.devices.filter((d) => d.type === 'pc' || d.type === 'laptop');
  const [swNet, swHq] = topo.devices.filter((d) => d.type === 'switch');
  hq.name = tDyn('examples.xvp.rHq');
  br.name = tDyn('examples.xvp.rBr');
  pcA.name = tDyn('examples.xvp.pcHq');
  pcB.name = tDyn('examples.xvp.pcBr');
  swNet.name = tDyn('examples.xvp.swNet');
  swHq.name = tDyn('examples.xvp.swHq');
  const srv = topo.devices.find((d) => d.type === 'server')!;
  const readonly = topo.devices.filter((d) => d.type !== 'router').map((d) => d.id);
  return { topo, hq, br, pcA, pcB, srv, swNet, swHq, readonly };
}

/** Verbindungsregeln im VPN-Netz: Filiale → Intranet (Ping und Webseite), Zentrale → Filiale */
function vpnChecks(x: ReturnType<typeof vpnNet>, ping: ReturnType<typeof kit>['ping'], hint: string): CheckDraft[] {
  return [
    ping(x.pcB.id, x.srv.id, 3, hint),
    { type: 'http', from: x.pcB.id, url: '192.168.1.20', contains: tDyn('examples.vpnServer'), expect: true, points: 2, hint },
    ping(x.pcA.id, x.pcB.id, 1, hint),
  ];
}

export function vpnFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xvp');

  // 1: Die Router haben noch kein VPN
  const n1 = vpnNet();
  const vpnHq = structuredClone(n1.hq.vpn!);
  const vpnBr = structuredClone(n1.br.vpn!);
  n1.hq.vpn = { enabled: false, peer: '', localNet: '', remoteNet: '', psk: '' };
  n1.br.vpn = { enabled: false, peer: '', localNet: '', remoteNet: '', psk: '' };
  const t1 = make(1, n1.topo, vpnChecks(n1, ping, k(1, 'hint')), (s) => {
    byId(s, n1.hq.id).vpn = { ...vpnHq, psk: VPN_PSK };
    byId(s, n1.br.id).vpn = { ...vpnBr, psk: VPN_PSK };
  }, { readonly: n1.readonly });

  // 2: Fertiger Tunnel; im Simulationsmodus das Paket am PC Filiale (ICMP) und im Internet (ESP) ansehen
  const n2 = vpnNet();
  const t2 = make(
    2,
    n2.topo,
    [
      { type: 'packet', device: n2.pcB.id, proto: 'ICMP', points: 1, hint: k(2, 'hIcmp') },
      { type: 'packet', device: n2.swNet.id, proto: 'ESP', points: 1, hint: k(2, 'hEsp') },
      // Wissens-Check: am PC die eigentlichen Adressen, im Internet nur die der Router
      ...(
        [
          ['qPcSrc', '192.168.2.10'],
          ['qPcDst', '192.168.1.20'],
          ['qNetSrc', '203.0.113.3'],
          ['qNetDst', '203.0.113.2'],
        ] as const
      ).map(([q, a]): CheckDraft => ({ type: 'answer', question: k(2, q), answers: a, label: k(2, q), points: 1, hint: k(2, 'hAnswer') })),
    ],
    () => {},
    { readonly: n2.topo.devices.map((d) => d.id), observe: true },
  );
  t2.task.solvedText = k(2, 'solved');

  return folder([t1, t2]);
}

// ---------- Challenges: ein Ticket, ein Netz, ein Fehler ----------

/** Firmennetz: Buchhaltung, Vertrieb und Server hinter einem Router (jedes Netz /24, Gateway .1) */
function companyNet() {
  const b = builder();
  const r = b.add('router', 450, 130, (d) => {
    d.name = 'R-Firma';
    Object.assign(d.ports[0], { ip: '192.168.10.1', mask: M24 });
    Object.assign(d.ports[1], { ip: '192.168.20.1', mask: M24 });
    Object.assign(d.ports[3], { ip: '192.168.100.1', mask: M24 });
  });
  const named = (type: DeviceType, x: number, y: number, name: string) => b.add(type, x, y, (d) => (d.name = name));
  const swB = named('switch', 180, 300, 'SW-Buchhaltung');
  const swV = named('switch', 450, 300, 'SW-Vertrieb');
  const swS = named('switch', 740, 300, 'SW-Server');
  const pcB1 = b.host('pc', 90, 470, 'PC-B1', '192.168.10.11', '192.168.10.1');
  const pcB2 = b.host('pc', 270, 470, 'PC-B2', '192.168.10.12', '192.168.10.1');
  const pcV1 = b.host('pc', 380, 470, 'PC-V1', '192.168.20.11', '192.168.20.1');
  const pcV2 = b.host('pc', 540, 470, 'PC-V2', '192.168.20.12', '192.168.20.1');
  const fs = b.host('server', 670, 470, 'Fileserver', '192.168.100.10', '192.168.100.1');
  const ps = b.host('server', 830, 470, 'Druckserver', '192.168.100.20', '192.168.100.1');
  b.link(r, 0, swB, 0);
  b.link(r, 1, swV, 0);
  b.link(r, 3, swS, 0);
  b.link(pcB1, 0, swB, 1);
  b.link(pcB2, 0, swB, 2);
  b.link(pcV1, 0, swV, 1);
  b.link(pcV2, 0, swV, 2);
  b.link(fs, 0, swS, 1);
  b.link(ps, 0, swS, 2);
  return { topo: b.topo, r, pcB2, pcV1, fs, ps };
}

export function challengeFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xch');

  // 1: Der Fileserver hat die Maske /16. Anfragen kommen an, die Antworten in andere Netze nicht zurück.
  const n1 = companyNet();
  n1.fs.ports[0].mask = M16;
  const solve1 = (s: Topology) => (byId(s, n1.fs.id).ports[0].mask = M24);
  const solved1 = structuredClone(n1.topo);
  solve1(solved1);
  const t1 = make(
    1,
    n1.topo,
    [
      ping(n1.pcB2.id, n1.fs.id, 3, k(1, 'hPing')),
      ping(n1.pcV1.id, n1.fs.id, 2, k(1, 'hPing')),
      ping(n1.pcB2.id, n1.ps.id, 1, k(1, 'hPrint')),
      { type: 'clean', ...cleanSnapshot(solved1, n1.topo), points: 4, label: k(1, 'lClean'), hint: k(1, 'hClean') },
    ],
    solve1,
  );
  t1.task.solvedText = k(1, 'solved');

  return folder([t1]);
}

// ---------- Challenge: Filiale erreicht das Intranet nicht (VPN) ----------

export function vpnChallengeFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xcv');

  // Router Filiale: entferntes Netz 192.168.10.0/24 statt 192.168.1.0/24 → Pakete ans Intranet gehen nicht in den Tunnel
  const n1 = vpnNet();
  n1.br.vpn!.remoteNet = '192.168.10.0/24';
  const solve1 = (s: Topology) => (byId(s, n1.br.id).vpn!.remoteNet = '192.168.1.0/24');
  const solved1 = structuredClone(n1.topo);
  solve1(solved1);
  const t1 = make(
    1,
    n1.topo,
    [
      ...vpnChecks(n1, ping, k(1, 'hPing')),
      { type: 'clean', ...cleanSnapshot(solved1, n1.topo), points: 4, label: k(1, 'lClean'), hint: k(1, 'hClean') },
    ],
    solve1,
  );
  t1.task.solvedText = k(1, 'solved');

  return folder([t1]);
}

// ---------- ARP: Von der IP-Adresse zur MAC-Adresse ----------

/** Feste, gut lesbare MAC-Adressen, damit die Antworten in der Checkliste immer stimmen */
export const ARP_MAC = {
  pc1: '00:1A:2B:00:00:11',
  pc2: '00:1A:2B:00:00:12',
  pc3: '00:1A:2B:00:00:13',
  pcB: '00:1A:2B:00:02:11',
  rA: '00:1A:2B:00:01:01',
  rB: '00:1A:2B:00:02:01',
};

/** MAC-Adresse als Antwort: mit Doppelpunkten oder Bindestrichen */
const macAnswers = (mac: string) => `${mac};${mac.replace(/:/g, '-')}`;

/** Drei PCs an einem Switch im Netz 192.168.1.0/24 */
function arpLan() {
  const b = builder();
  const sw = b.add('switch', 450, 130);
  const pcs = [1, 2, 3].map((n, i) => {
    const p = b.host('pc', 200 + i * 250, 340, `PC${n}`, `192.168.1.${10 + n}`);
    p.ports[0].mac = [ARP_MAC.pc1, ARP_MAC.pc2, ARP_MAC.pc3][i];
    return p;
  });
  pcs.forEach((p, i) => b.link(p, 0, sw, i));
  return { topo: b.topo, pcs };
}

export function arpFolder(): TaskFolder {
  const { k, make, ping, folder } = kit('xar');
  const answer = (n: number, q: string, answers: string): CheckDraft => ({ type: 'answer', question: k(n, q), answers, label: k(n, q), points: 1, hint: k(n, 'hAnswer') });

  // 1: ARP-Tabelle vor und nach dem Ping ansehen
  const n1 = arpLan();
  const [a1, a2] = n1.pcs;
  const t1 = make(
    1,
    n1.topo,
    [
      ping(a1.id, a2.id, 2, k(1, 'hPing')),
      answer(1, 'qMac', macAnswers(ARP_MAC.pc2)),
      answer(1, 'qPc2', '192.168.1.11'),
      answer(1, 'qPc3', '0;keine;null;none;zero'),
    ],
    () => {},
    { readonly: n1.topo.devices.map((d) => d.id), observe: true },
  );
  t1.task.solvedText = k(1, 'solved');

  // 2: Anfrage (Broadcast) und Antwort (Unicast) im Simulationsmodus
  const n2 = arpLan();
  const [b1] = n2.pcs;
  const t2 = make(
    2,
    n2.topo,
    [
      { type: 'packet', device: b1.id, proto: 'ARP', points: 1, hint: k(2, 'hReq') },
      answer(2, 'qBroadcast', macAnswers('FF:FF:FF:FF:FF:FF')),
      answer(2, 'qTargetIp', '192.168.1.12'),
      answer(2, 'qReplyMac', macAnswers(ARP_MAC.pc1)),
    ],
    () => {},
    { readonly: n2.topo.devices.map((d) => d.id), observe: true },
  );
  t2.task.solvedText = k(2, 'solved');

  // 3: Ziel in einem anderen Netz: PC1 fragt per ARP nach dem Gateway, nicht nach dem Ziel
  const c3 = builder();
  const r = c3.add('router', 450, 100, (d) => {
    d.name = 'Router';
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: M24, mac: ARP_MAC.rA });
    Object.assign(d.ports[1], { ip: '192.168.2.1', mask: M24, mac: ARP_MAC.rB });
  });
  const swA = c3.add('switch', 250, 250, (d) => (d.name = 'Switch A'));
  const swB = c3.add('switch', 650, 250, (d) => (d.name = 'Switch B'));
  const pc1 = c3.host('pc', 250, 420, 'PC1', '192.168.1.11');
  pc1.ports[0].mac = ARP_MAC.pc1;
  const pcB = c3.host('pc', 650, 420, 'PC B', '192.168.2.11', '192.168.2.1');
  pcB.ports[0].mac = ARP_MAC.pcB;
  c3.link(r, 0, swA, 0);
  c3.link(r, 1, swB, 0);
  c3.link(pc1, 0, swA, 1);
  c3.link(pcB, 0, swB, 1);
  c3.topo.notes = [areaAround([swA, pc1], '192.168.1.0/24', 'green', 80), areaAround([swB, pcB], '192.168.2.0/24', 'purple', 80)];
  const t3 = make(
    3,
    c3.topo,
    [
      { type: 'config', device: pc1.id, field: 'gateway', port: 0, value: '192.168.1.1', points: 1, hint: k(3, 'hGw') },
      ping(pc1.id, pcB.id, 2, k(3, 'hPing')),
      answer(3, 'qIp', '192.168.1.1'),
      answer(3, 'qMac', macAnswers(ARP_MAC.rA)),
    ],
    (s) => (byId(s, pc1.id).gateway = '192.168.1.1'),
    { readonly: [r.id, swA.id, swB.id, pcB.id] },
  );
  t3.task.solvedText = k(3, 'solved');

  return folder([t1, t2, t3]);
}

// ---------- DHCP mit Lease-Zeit ----------

/** Feste MAC-Adressen, damit die Antworten in der Checkliste immer stimmen */
export const LEASE_MAC = {
  pc1: '00:1A:2B:00:10:01',
  pc2: '00:1A:2B:00:10:02',
  pc3: '00:1A:2B:00:10:03',
};
export const LEASE_SERVER = '192.168.1.10';

/** DHCP-Server 192.168.1.10 mit Bereich ab 192.168.1.100, Switch, PCs als DHCP-Clients (PC1 bekommt .100, PC2 .101) */
function leaseNet(count: number, pcCount: number, leaseTime?: number) {
  const b = builder();
  const srv = b.host('server', 450, 110, 'DHCP-Server', LEASE_SERVER);
  srv.services!.http.enabled = false;
  srv.services!.dhcp = { enabled: true, start: '192.168.1.100', count, mask: M24, gateway: '', dns: '', ...(leaseTime ? { leaseTime } : {}) };
  const sw = b.add('switch', 450, 270);
  const macs = [LEASE_MAC.pc1, LEASE_MAC.pc2, LEASE_MAC.pc3];
  const pcs = Array.from({ length: pcCount }, (_, i) => {
    const d = b.host('pc', 200 + i * 250, 450, `PC${i + 1}`);
    d.ports[0].mac = macs[i];
    d.dhcpClient = true;
    return d;
  });
  b.link(srv, 0, sw, 0);
  pcs.forEach((p, i) => b.link(p, 0, sw, i + 1));
  return { topo: b.topo, srv, sw, pcs };
}

export function dhcpLeaseFolder(): TaskFolder {
  const { k, make, folder } = kit('xdl');
  const answer = (n: number, q: string, answers: string): CheckDraft => ({ type: 'answer', question: k(n, q), answers, label: k(n, q), points: 1, hint: k(n, 'hAnswer') });
  const NET = '192.168.1.0/24';

  // 1: Die Lease gilt einen Tag. Kurze Lease einstellen und T1/T2 mit „lease“ ablesen
  const n1 = leaseNet(20, 2);
  const t1 = make(
    1,
    n1.topo,
    [
      answer(1, 'qBefore', '86400;86400s;1tag;einentag;24h;24stunden;1day;oneday;24hours'),
      { type: 'config', device: n1.srv.id, field: 'leaseTime', port: 0, value: '120', points: 2, hint: k(1, 'hLease') },
      answer(1, 'qT1', '60;60s;0:01:00;1min;1minute'),
      answer(1, 'qT2', '105;105s;0:01:45;1min45s'),
    ],
    (s) => (byId(s, n1.srv.id).services!.dhcp.leaseTime = 120),
    { readonly: [n1.sw.id, ...n1.pcs.map((p) => p.id)] },
  );
  t1.task.solvedText = k(1, 'solved');

  // 2: Erneuern bei T1 beobachten: REQUEST per Unicast an den Server, ACK zurück
  const n2 = leaseNet(20, 2, 120);
  const t2 = make(
    2,
    n2.topo,
    [
      { type: 'packet', device: n2.pcs[0].id, proto: 'DHCP', points: 1, hint: k(2, 'hPacket') },
      answer(2, 'qDst', LEASE_SERVER),
      answer(2, 'qReply', 'ACK;DHCPACK;DHCP-ACK'),
      answer(2, 'qSeconds', '120;120s;2min;2minuten;2minutes'),
    ],
    () => {},
    { readonly: n2.topo.devices.map((d) => d.id), observe: true },
  );
  t2.task.solvedText = k(2, 'solved');

  // 3: Der Server fällt aus: T1 ohne Antwort, T2 per Broadcast, am Ende ist die Adresse weg
  const n3 = leaseNet(20, 2, 120);
  const t3 = make(
    3,
    n3.topo,
    [
      { type: 'config', device: n3.srv.id, field: 'dhcpServer', port: 0, value: 'false', points: 1, hint: k(3, 'hOff') },
      answer(3, 'qT2Dst', '255.255.255.255'),
      answer(3, 'qAfter', 'DISCOVER;DHCPDISCOVER;DHCP-DISCOVER'),
      answer(3, 'qApipa', '169.254;169.254.'),
    ],
    (s) => (byId(s, n3.srv.id).services!.dhcp.enabled = false),
    { readonly: [n3.sw.id, ...n3.pcs.map((p) => p.id)] },
  );
  t3.task.solvedText = k(3, 'solved');

  // 4: Nur 2 Adressen, PC3 geht leer aus. PC1 löschen: Seine Adresse wird erst frei, wenn die Lease abläuft
  const n4 = leaseNet(2, 3, 120);
  const [p41, p42, p43] = n4.pcs;
  const t4 = make(
    4,
    n4.topo,
    [
      answer(4, 'qMac', macAnswers(LEASE_MAC.pc1)),
      answer(4, 'qAtOnce', 'nein;no'),
      { type: 'dhcp', device: p43.id, network: NET, points: 2, hint: k(4, 'hRenew') },
      answer(4, 'qIp', '192.168.1.100'),
    ],
    (s) => {
      s.devices = s.devices.filter((d) => d.id !== p41.id);
      s.links = s.links.filter((l) => l.a.device !== p41.id && l.b.device !== p41.id);
    },
    { del: true, readonly: [n4.srv.id, n4.sw.id, p42.id, p43.id] },
  );
  t4.task.solvedText = k(4, 'solved');

  // 5: Sauber abmelden: ipconfig /release gibt die Adresse sofort zurück
  const n5 = leaseNet(2, 3, 120);
  const t5 = make(
    5,
    n5.topo,
    [
      { type: 'packet', device: n5.pcs[0].id, proto: 'DHCP', points: 1, hint: k(5, 'hPacket') },
      answer(5, 'qMsg', 'RELEASE;DHCPRELEASE;DHCP-RELEASE'),
      answer(5, 'qServerReply', 'nein;no'),
      answer(5, 'qIp', '192.168.1.100'),
    ],
    () => {},
    { readonly: n5.topo.devices.map((d) => d.id), observe: true },
  );
  t5.task.solvedText = k(5, 'solved');

  return folder([t1, t2, t3, t4, t5]);
}

export const TEST_FOLDERS = [ipBasicsFolder, dhcpStepsFolder, dnsWebFolder, serviceFaultFolder, internetFaultFolder, l3SwitchFolder, ripFolder, wlanFolder, ipv6BasicsFolder, vpnFolder, challengeFolder, vpnChallengeFolder, arpFolder, dhcpLeaseFolder];
