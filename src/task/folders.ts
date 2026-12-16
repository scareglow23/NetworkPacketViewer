// Aufgabenordner: zusammenhängende Aufgaben, die aufeinander aufbauen.
// Jede Aufgabe startet mit dem Netz, in dem die vorige gelöst ist – alles andere ist schon vorbereitet.
import { createDmzNatDemo, createFirmennetzDemo, DNAT_HOST, dmzZones } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft } from '../model/task';
import { areaAround, connect, createDevice, defaultFirewall, setDefaultRoute, sviName, type DeviceConfig, type DeviceType, type FirewallConfig, type Topology } from '../model/topology';
import { randomMac } from '../net/addr';
import type { ExampleTask } from './examples';
import { t, tDyn } from '../i18n';
import { TEST_FOLDERS } from './folders-test';

// Sammlungen der Rubrik „Test“ (zur Durchsicht, noch keinem Thema zugeordnet)
export * from './folders-test';

export interface TaskFolder {
  title: string;
  text: string;
  tasks: ExampleTask[];
  /** Bauen die Aufgaben aufeinander auf (nächste startet mit der Lösung der vorigen)? */
  chained?: boolean;
}

const c = (x: CheckDraft): Check => ({ ...x, id: newId() }) as Check;

// ---------- Firmennetz einrichten ----------

/** Indizes der VLAN-Schnittstellen am Core-Switch (nach den 8 Switch-Ports) */
const SVI = { 10: 8, 20: 9, 30: 10, 40: 11, 99: 12 } as const;
const VLAN_NETS = [
  { vlan: 10, net: '172.16.0.0/14', gw: '172.19.255.254' },
  { vlan: 20, net: '172.20.0.0/14', gw: '172.23.255.254' },
  { vlan: 30, net: '172.24.0.0/14', gw: '172.27.255.254' },
  { vlan: 40, net: '172.28.0.0/14', gw: '172.31.255.254' },
] as const;
const SERVER1 = '10.0.0.10';

export function firmennetzFolder(): TaskFolder {
  const solved = createFirmennetzDemo();
  const byType = (topo: Topology, type: DeviceConfig['type']) => topo.devices.find((d) => d.type === type)!;
  const byName = (topo: Topology, name: string) => topo.devices.find((d) => d.name === name)!;
  // Gerätenamen der PCs: „<Abteilung>-<Etage>“ (Abteilung sprachabhängig)
  const pc = (vlan: 10 | 20 | 30 | 40, floor: string) => byName(solved, `${t(`examples.firma.v${vlan}`)}-${floor}`).id;
  const core = byType(solved, 'l3switch').id;
  const router = byType(solved, 'router').id;
  const inet = byType(solved, 'internet').id;
  const itPc = byName(solved, 'IT-PC1').id;
  const dev = (topo: Topology, id: string) => topo.devices.find((d) => d.id === id)!;
  /** Etage am anderen Ende des Kabels an Core-Port i (aus der Verkabelung, nicht angenommen) */
  const floorAt = (i: number) => {
    const l = solved.links.find((x) => (x.a.device === core && x.a.port === i) || (x.b.device === core && x.b.port === i))!;
    const peer = dev(solved, l.a.device === core ? l.b.device : l.a.device);
    return peer.name.replace(/^Switch-/, '');
  };

  /** Netz vor Aufgabe n (1–5): die Lösungen der Aufgaben n…5 sind zurückgenommen */
  const stage = (n: number): Topology => {
    const topo = structuredClone(solved);
    const cs = dev(topo, core);
    if (n <= 5) {
      // 5: CNAME zeigt (wie in der Ausgangslage) auf den falschen Namen
      const rec = dev(topo, inet).services!.dns.records.find((r) => r.name === 'ftp.firma.example')!;
      rec.cname = 'firma.example';
    }
    if (n <= 4) {
      cs.routes = [];
      cs.gateway = '';
      dev(topo, router).nat = false;
    }
    if (n <= 3) {
      for (const i of [SVI[10], SVI[20], SVI[30], SVI[40]]) Object.assign(cs.ports[i], { relay: false, helper: '' });
    }
    if (n <= 2) {
      for (const i of Object.values(SVI)) Object.assign(cs.ports[i], { ip: '', mask: '' });
    }
    if (n <= 1) {
      cs.ports.splice(SVI[10]); // VLAN-Schnittstellen gibt es erst ab Aufgabe 2
      for (const i of [0, 1, 2]) {
        Object.assign(cs.ports[i], { mode: 'access', vlan: 1 });
        delete cs.ports[i].allowed;
      }
      cs.ports[6].vlan = 1;
    }
    return topo;
  };

  const make = (n: number, checks: CheckDraft[]): ExampleTask => {
    const task = emptyTask(stage(n));
    task.title = tDyn(`examples.ft.t${n}.title`);
    task.text = tDyn(`examples.ft.t${n}.text`);
    task.checks = checks.map(c);
    return { task, solution: () => stage(n + 1) };
  };
  const h = (n: number, k: string) => tDyn(`examples.ft.t${n}.${k}`);

  const l = (n: number, k: string, vars?: Record<string, string | number>) => tDyn(`examples.ft.t${n}.${k}`, vars);

  const t1 = make(1, [
    ...[0, 1, 2].map((port): CheckDraft => ({ type: 'config', device: core, field: 'portVlan', port, value: 'trunk', points: 1, label: l(1, 'lPort', { port: port + 1, name: dev(solved, core).ports[port].name, floor: floorAt(port) }), hint: h(1, 'hTrunk') })),
    { type: 'config', device: core, field: 'portVlan', port: 6, value: '99', points: 1, label: l(1, 'lRz'), hint: h(1, 'hRz') },
    // Zusatz: auf jedem Trunk nur die VLANs der Etage erlauben
    ...[0, 1, 2].map((port): CheckDraft => ({ type: 'config', device: core, field: 'portVlan', port, value: `trunk ${dev(solved, core).ports[port].allowed}`, points: 1, label: l(1, 'lAllowed', { port: port + 1, name: dev(solved, core).ports[port].name, floor: floorAt(port) }), hint: h(1, 'hAllowed') })),
    { type: 'ping', from: pc(10, 'EG'), to: pc(10, '1.OG'), expect: true, points: 2, hint: h(1, 'hPing') },
    { type: 'ping', from: pc(10, 'EG'), to: pc(10, '2.OG'), expect: true, points: 2, hint: h(1, 'hPing') },
    { type: 'ping', from: pc(20, 'EG'), to: pc(20, '1.OG'), expect: true, points: 2, hint: h(1, 'hPing') },
    { type: 'ping', from: pc(30, 'EG'), to: pc(30, '2.OG'), expect: true, points: 2, hint: h(1, 'hPing') },
    { type: 'ping', from: pc(40, '1.OG'), to: pc(40, '2.OG'), expect: true, points: 2, hint: h(1, 'hPing') },
    { type: 'ping', from: pc(10, 'EG'), to: pc(20, 'EG'), expect: false, points: 1, hint: h(1, 'hSep') },
  ]);

  const t2 = make(2, [
    ...VLAN_NETS.flatMap(({ vlan, gw }): CheckDraft[] => [
      { type: 'config', device: core, field: 'ip', port: SVI[vlan], value: gw, points: 1, label: l(2, 'lGw', { vlan }), hint: h(2, 'hGw') },
      { type: 'config', device: core, field: 'mask', port: SVI[vlan], value: '255.252.0.0', points: 1, label: l(2, 'lMask', { vlan }), hint: h(2, 'hMask') },
    ]),
    { type: 'config', device: core, field: 'ip', port: SVI[99], value: '10.255.255.254', points: 1, label: l(2, 'lGw', { vlan: 99 }), hint: h(2, 'hGw99') },
    { type: 'config', device: core, field: 'mask', port: SVI[99], value: '255.0.0.0', points: 1, label: l(2, 'lMask', { vlan: 99 }), hint: h(2, 'hGw99') },
    ...VLAN_NETS.map(({ vlan, gw }): CheckDraft => ({ type: 'ping', from: itPc, to: gw, expect: true, points: 1, label: l(2, 'lPing', { vlan }), hint: h(2, 'hPing') })),
  ]);

  // Fehlersuche: Nur das Ergebnis zählt – die Checkliste soll die Ursache nicht verraten
  const t3 = make(3, [
    { type: 'dhcp', device: pc(10, 'EG'), network: VLAN_NETS[0].net, points: 3, hint: h(3, 'hDhcp') },
    { type: 'dhcp', device: pc(20, '1.OG'), network: VLAN_NETS[1].net, points: 3, hint: h(3, 'hDhcp') },
    { type: 'dhcp', device: pc(30, '2.OG'), network: VLAN_NETS[2].net, points: 3, hint: h(3, 'hDhcp') },
    { type: 'dhcp', device: pc(40, '1.OG'), network: VLAN_NETS[3].net, points: 3, hint: h(3, 'hDhcp') },
  ]);

  const t4 = make(4, [
    { type: 'config', device: core, field: 'defaultRoute', port: 0, value: '192.168.250.2', points: 2, label: l(4, 'lRoute'), hint: h(4, 'hRoute') },
    { type: 'config', device: router, field: 'nat', port: 0, value: 'true', points: 2, label: l(4, 'lNat'), hint: h(4, 'hNat') },
    { type: 'ping', from: pc(10, 'EG'), to: '8.8.8.8', expect: true, points: 2, hint: h(4, 'hPing') },
    { type: 'ping', from: itPc, to: '8.8.8.8', expect: true, points: 1, hint: h(4, 'hPing') },
    { type: 'http', from: pc(30, '2.OG'), url: 'www.example.com', contains: '', expect: true, points: 2, hint: h(4, 'hHttp') },
  ]);

  const t5 = make(5, [
    { type: 'config', device: inet, field: 'dnsRecord', port: 0, value: 'ftp.firma.example CNAME ftp1.firma.example', points: 2, label: l(5, 'lRecord'), hint: h(5, 'hRecord') },
    { type: 'dns', from: pc(20, 'EG'), name: 'ftp.firma.example', expectIp: '203.0.113.21', points: 3, label: l(5, 'lDns', { pc: t('examples.firma.v20') + '-EG' }), hint: h(5, 'hDns') },
  ]);

  return { title: t('examples.ft.title'), text: t('examples.ft.text'), tasks: [t1, t2, t3, t4, t5], chained: true };
}

// ---------- Fehlersuche für Einsteiger ----------
// Fünf kleine Netze mit je einem Fehler. Die Texte beschreiben nur das Problem, die Checkliste
// prüft nur das Ergebnis (Ping, Webseite) und verrät die Ursache nicht.

function builder() {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void) => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) => connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  /** PC mit fester Adresse (Maske /24) */
  const pc = (x: number, y: number, ip: string, gateway = '', dns = '', mask = '255.255.255.0') =>
    add('pc', x, y, (d) => {
      d.ports[0].ip = ip;
      d.ports[0].mask = mask;
      d.gateway = gateway;
      d.dns = dns;
    });
  return { topo, add, link, pc };
}

/**
 * Hilfen für Fehlersuche-Sammlungen: Jede Aufgabe ist ein eigenes kleines Netz mit einem Fehler,
 * die Schüler müssen Verbindungen selbst testen. Texte unter <prefix>.t<n>.title/text/hint.
 */
function faultHelpers(prefix: string) {
  const k = (n: number, key: string) => tDyn(`${prefix}.t${n}.${key}`);
  const make = (n: number, topo: Topology, checks: CheckDraft[], fix: (t: Topology) => void): ExampleTask => {
    const task = emptyTask(topo);
    task.title = k(n, 'title');
    task.text = k(n, 'text');
    task.checks = checks.map(c);
    task.locks.allowAdd = false;
    task.locks.allowDelete = false;
    task.selfTest = true; // die Schüler sollen selbst testen (ping, Browser)
    return {
      task,
      solution: () => {
        const s = structuredClone(task.start);
        fix(s);
        return s;
      },
    };
  };
  const byId = (topo: Topology, id: string) => topo.devices.find((d) => d.id === id)!;
  /** Ping-Regeln mit dem Hinweis der Aufgabe, 2 Punkte */
  const pings = (pairs: [DeviceConfig, DeviceConfig][], n: number, expect = true): CheckDraft[] =>
    pairs.map(([a, b]) => ({ type: 'ping', from: a.id, to: b.id, expect, points: 2, hint: k(n, 'hint') }));
  /** Ping-Regel ohne Hinweis, 1 Punkt (zeigt, was schon geht – darf beim Beheben nicht kaputtgehen) */
  const ping1 = (a: DeviceConfig, b: DeviceConfig): CheckDraft => ({ type: 'ping', from: a.id, to: b.id, expect: true, points: 1 });
  return { k, make, byId, pings, ping1 };
}

export function beginnerFolder(): TaskFolder {
  const { k, make, byId, pings } = faultHelpers('examples.fe');

  // 1: Ein PC hat keine IP-Adresse
  const e1 = (() => {
    const { topo, add, link, pc } = builder();
    const sw = add('switch', 400, 140);
    const a = pc(180, 340, '192.168.1.10');
    const b = pc(400, 360, '192.168.1.11');
    const x = pc(620, 340, '');
    [a, b, x].forEach((d, i) => link(d, 0, sw, i));
    return make(1, topo, pings([[x, a], [x, b], [a, x]], 1), (s) => (byId(s, x.id).ports[0].ip = '192.168.1.12'));
  })();

  // 2: Ein PC liegt in einem anderen Netz
  const e2 = (() => {
    const { topo, add, link, pc } = builder();
    const sw = add('switch', 430, 140);
    const pcs = ['192.168.1.10', '192.168.1.11', '192.168.1.12', '192.168.2.13'].map((ip, i) => pc(150 + i * 190, 350, ip));
    pcs.forEach((d, i) => link(d, 0, sw, i));
    const [a, b, c2, x] = pcs;
    return make(2, topo, pings([[x, a], [x, c2], [b, x]], 2), (s) => (byId(s, x.id).ports[0].ip = '192.168.1.13'));
  })();

  // 3: Bei einem PC fehlt das Standardgateway
  const e3 = (() => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 430, 110, (d) => {
      Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
      Object.assign(d.ports[1], { ip: '192.168.2.1', mask: '255.255.255.0' });
    });
    const sw = add('switch', 260, 250);
    const a = pc(140, 420, '192.168.1.10', '192.168.1.1');
    const x = pc(380, 420, '192.168.1.11', '');
    const srv = add('server', 640, 300, (d) => {
      Object.assign(d.ports[0], { ip: '192.168.2.10', mask: '255.255.255.0' });
      d.gateway = '192.168.2.1';
    });
    link(r, 0, sw, 0);
    link(a, 0, sw, 1);
    link(x, 0, sw, 2);
    link(r, 1, srv, 0);
    return make(
      3,
      topo,
      [
        ...pings([[x, srv]], 3),
        { type: 'ping', from: x.id, to: a.id, expect: true, points: 1 },
        { type: 'ping', from: a.id, to: srv.id, expect: true, points: 1 },
      ],
      (s) => (byId(s, x.id).gateway = '192.168.1.1'),
    );
  })();

  // 4: Bei einem PC ist der falsche DNS-Server eingetragen
  const e4 = (() => {
    const { topo, add, link, pc } = builder();
    const sw = add('switch', 430, 140);
    const srv = add('server', 700, 330, (d) => {
      Object.assign(d.ports[0], { ip: '192.168.1.10', mask: '255.255.255.0' });
      d.services!.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
      d.services!.http.page = `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.schoolServer')}</h1>\n</body></html>`;
    });
    const a = pc(160, 350, '192.168.1.20', '', '192.168.1.10');
    const x = pc(430, 380, '192.168.1.21', '', '192.168.1.30');
    link(a, 0, sw, 1);
    link(x, 0, sw, 2);
    link(srv, 0, sw, 0);
    return make(
      4,
      topo,
      [
        { type: 'http', from: x.id, url: 'www.schule.lan', contains: t('examples.schoolServer'), expect: true, points: 3, hint: k(4, 'hint') },
        { type: 'http', from: x.id, url: '192.168.1.10', contains: '', expect: true, points: 1 },
        { type: 'http', from: a.id, url: 'www.schule.lan', contains: '', expect: true, points: 1 },
      ],
      (s) => (byId(s, x.id).dns = '192.168.1.10'),
    );
  })();

  // 5: Ein Switch-Port steht im falschen VLAN
  const e5 = (() => {
    const { topo, add, link, pc } = builder();
    const vlans = [10, 10, 20, 20, 20]; // Port des neuen PCs (Fa0/5) steht falsch in VLAN 20
    const sw = add('switch', 520, 110, (d) => vlans.forEach((v, i) => (d.ports[i].vlan = v)));
    const pcs = ['192.168.10.11', '192.168.10.12', '192.168.20.11', '192.168.20.12', '192.168.10.13'].map((ip, i) => pc(100 + i * 210, 330 + Math.abs(i - 2) * -40 + 40, ip));
    pcs.forEach((d, i) => link(d, 0, sw, i));
    // Namen nach den Bereichen: „PC Verwaltung 1“ …, der neue PC ist „PC Verwaltung 3“
    const names = [k(5, 'admin'), k(5, 'admin'), k(5, 'teach'), k(5, 'teach'), k(5, 'admin')];
    const nr = [1, 2, 1, 2, 3];
    pcs.forEach((d, i) => (d.name = `${names[i]} ${nr[i]}`));
    const [v1, v2, u1, , x] = pcs;
    return make(
      5,
      topo,
      [
        ...pings([[x, v1], [x, v2]], 5),
        { type: 'ping', from: v1.id, to: v2.id, expect: true, points: 1 },
        { type: 'ping', from: x.id, to: u1.id, expect: false, points: 1 },
      ],
      (s) => (byType(s, 'switch').ports[4].vlan = 10),
    );
  })();

  return { title: t('examples.fe.title'), text: t('examples.fe.text'), tasks: [e1, e2, e3, e4, e5] };
}

const byType = (topo: Topology, type: DeviceType) => topo.devices.find((d) => d.type === type)!;

// ---------- Fehlersuche IPv4-Subnetting ----------
// Fünf Netze mit je einem Fehler rund um Masken und Adressbereiche; Verbindungen selbst testen.

const M24 = '255.255.255.0';
const M25 = '255.255.255.128';
const M26 = '255.255.255.192';
const M27 = '255.255.255.224';
const M30 = '255.255.255.252';

export function subnettingFolder(): TaskFolder {
  const { make, byId, pings, ping1 } = faultHelpers('examples.fs');

  // 1: Ein PC hat eine zu kleine Maske (/25) und liegt damit aus seiner Sicht in einem anderen Netz
  const s1 = (() => {
    const { topo, add, link, pc } = builder();
    const sw = add('switch', 480, 120);
    const ips = ['192.168.1.10', '192.168.1.11', '192.168.1.12', '192.168.1.13', '192.168.1.200'];
    const pcs = ips.map((ip, i) => pc(100 + i * 190, 340, ip, '', '', i === 4 ? M25 : M24));
    pcs.forEach((d, i) => link(d, 0, sw, i));
    const [p0, p1, p2, , x] = pcs;
    return make(1, topo, [...pings([[x, p0], [x, p2], [p1, x]], 1), ping1(p0, p1)], (s) => (byId(s, x.id).ports[0].mask = M24));
  })();

  // 2: Adresse sieht passend aus, liegt aber im nächsten /26 (10.10.10.130 statt .65–.126)
  const s2 = (() => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 470, 100, (d) => {
      ifc(d, 0, '10.10.10.65', M26);
      ifc(d, 1, '10.20.0.1', M24);
    });
    const sw = add('switch', 300, 240);
    const p0 = pc(120, 420, '10.10.10.66', '10.10.10.65', '', M26);
    const p1 = pc(300, 440, '10.10.10.67', '10.10.10.65', '', M26);
    const x = pc(480, 420, '10.10.10.130', '10.10.10.65', '', M26);
    const srv = add('server', 720, 300, (d) => {
      ifc(d, 0, '10.20.0.10', M24);
      d.gateway = '10.20.0.1';
    });
    link(r, 0, sw, 0);
    [p0, p1, x].forEach((d, i) => link(d, 0, sw, i + 1));
    link(r, 1, srv, 0);
    return make(2, topo, [...pings([[x, p0], [x, srv], [p1, x]], 2), ping1(p0, srv)], (s) => (byId(s, x.id).ports[0].ip = '10.10.10.68'));
  })();

  // 3: Router-Schnittstelle mit /27 statt /26 – Antworten an PCs ab .96 findet der Router nicht
  const s3 = (() => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 470, 100, (d) => {
      ifc(d, 0, '172.16.0.65', M27);
      ifc(d, 1, '172.16.1.1', M24);
    });
    const sw = add('switch', 330, 240);
    const pcs = ['172.16.0.70', '172.16.0.80', '172.16.0.100', '172.16.0.120'].map((ip, i) => pc(90 + i * 170, 420, ip, '172.16.0.65', '', M26));
    const srv = add('server', 760, 300, (d) => {
      ifc(d, 0, '172.16.1.10', M24);
      d.gateway = '172.16.1.1';
    });
    link(r, 0, sw, 0);
    pcs.forEach((d, i) => link(d, 0, sw, i + 1));
    link(r, 1, srv, 0);
    const [p0, p1, p2, p3] = pcs;
    return make(3, topo, [...pings([[p2, srv], [p3, srv]], 3), ping1(p0, srv), ping1(p1, srv)], (s) => (byId(s, r.id).ports[0].mask = M26));
  })();

  // 4: Transfernetz /30 – Router B hat 10.0.0.6 (nächstes /30) statt 10.0.0.2
  const s4 = (() => {
    const { topo, add, link, pc } = builder();
    const ra = add('router', 300, 110, (d) => {
      d.name = 'Router-A';
      ifc(d, 0, '192.168.10.1', M24);
      ifc(d, 1, '10.0.0.1', M30);
      d.routes = [{ network: '192.168.20.0', mask: M24, nextHop: '10.0.0.2' }];
    });
    const rb = add('router', 680, 110, (d) => {
      d.name = 'Router-B';
      ifc(d, 0, '192.168.20.1', M24);
      ifc(d, 1, '10.0.0.6', M30);
      d.routes = [{ network: '192.168.10.0', mask: M24, nextHop: '10.0.0.1' }];
    });
    const swa = add('switch', 300, 250);
    const swb = add('switch', 680, 250);
    const named = (d: DeviceConfig, name: string) => ((d.name = name), d);
    const a1 = named(pc(180, 420, '192.168.10.10', '192.168.10.1'), 'PC A1');
    const a2 = named(pc(380, 420, '192.168.10.11', '192.168.10.1'), 'PC A2');
    const b1 = named(pc(580, 420, '192.168.20.10', '192.168.20.1'), 'PC B1');
    const b2 = named(pc(780, 420, '192.168.20.11', '192.168.20.1'), 'PC B2');
    link(ra, 1, rb, 1);
    link(ra, 0, swa, 0);
    link(rb, 0, swb, 0);
    link(a1, 0, swa, 1);
    link(a2, 0, swa, 2);
    link(b1, 0, swb, 1);
    link(b2, 0, swb, 2);
    return make(4, topo, [...pings([[ra, rb], [a1, b1], [b2, a2]], 4), ping1(a1, a2), ping1(b1, b2)], (s) => (byId(s, rb.id).ports[1].ip = '10.0.0.2'));
  })();

  // 5: VLSM – Netz B an Router-2 ist als 192.168.50.64/26 statt .128/26 eingerichtet und überschneidet sich
  // mit Netz A (/25). Router-1 schickt wegen der passenderen /26-Route Antworten an .64–.127 zu Router-2.
  const s5 = (() => {
    const { topo, add, link, pc } = builder();
    const srv = add('server', 110, 110, (d) => {
      ifc(d, 0, '10.1.1.10', M24);
      d.gateway = '10.1.1.1';
    });
    const r1 = add('router', 400, 110, (d) => {
      d.name = 'Router-1';
      ifc(d, 0, '192.168.50.1', M25);
      ifc(d, 1, '10.0.0.1', M30);
      ifc(d, 2, '10.1.1.1', M24);
      d.routes = [{ network: '192.168.50.64', mask: M26, nextHop: '10.0.0.2' }];
    });
    const r2 = add('router', 740, 110, (d) => {
      d.name = 'Router-2';
      ifc(d, 0, '192.168.50.65', M26);
      ifc(d, 1, '10.0.0.2', M30);
      d.routes = [{ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '10.0.0.1' }];
    });
    const swa = add('switch', 400, 260);
    const swb = add('switch', 740, 260);
    const named = (d: DeviceConfig, name: string) => ((d.name = name), d);
    const a1 = named(pc(240, 430, '192.168.50.10', '192.168.50.1', '', M25), 'PC A1');
    const a2 = named(pc(400, 450, '192.168.50.70', '192.168.50.1', '', M25), 'PC A2');
    const a3 = named(pc(560, 430, '192.168.50.100', '192.168.50.1', '', M25), 'PC A3');
    const b1 = named(pc(680, 450, '192.168.50.66', '192.168.50.65', '', M26), 'PC B1');
    const b2 = named(pc(840, 430, '192.168.50.67', '192.168.50.65', '', M26), 'PC B2');
    link(r1, 2, srv, 0);
    link(r1, 1, r2, 1);
    link(r1, 0, swa, 0);
    link(r2, 0, swb, 0);
    [a1, a2, a3].forEach((d, i) => link(d, 0, swa, i + 1));
    [b1, b2].forEach((d, i) => link(d, 0, swb, i + 1));
    return make(5, topo, [...pings([[a2, srv], [a3, srv], [r1, a2]], 5), ping1(a1, srv), ping1(b1, srv), ping1(b2, srv)], (s) => {
      byId(s, r1.id).routes = [{ network: '192.168.50.128', mask: M26, nextHop: '10.0.0.2' }];
      byId(s, r2.id).ports[0].ip = '192.168.50.129';
      byId(s, b1.id).ports[0].ip = '192.168.50.130';
      byId(s, b2.id).ports[0].ip = '192.168.50.131';
      byId(s, b1.id).gateway = byId(s, b2.id).gateway = '192.168.50.129';
    });
  })();

  return { title: t('examples.fs.title'), text: t('examples.fs.text'), tasks: [s1, s2, s3, s4, s5] };
}

// ---------- Gemeinsame Bausteine für die weiteren Sammlungen ----------

const ifc = (d: DeviceConfig, i: number, ip: string, mask: string) => Object.assign(d.ports[i], { ip, mask });
const named = <T extends DeviceConfig>(d: T, name: string): T => ((d.name = name), d);
/** Router ohne Internetanschluss: der dritte Port dient als normales Netz und heißt dann Gi0/2 statt WAN (die weiteren Gi0/3, Gi0/4) */
const lanRouter = (d: DeviceConfig) => d.ports.forEach((p, i) => i >= 2 && p.parent === undefined && (p.name = `Gi0/${i}`));
/** Ping-Regel zu einer Adresse statt zu einem Gerät */
const pingIp = (a: DeviceConfig, ip: string, points: number, hint?: string, expect = true): CheckDraft => ({ type: 'ping', from: a.id, to: ip, expect, points, ...(hint ? { hint } : {}) });

// ---------- Fehlersuche Routing ----------
// Statische Routen, Next Hop, Default-Route, RIP. Je ein Fehler, Verbindungen selbst testen.

export function routingFolder(): TaskFolder {
  const { k, make, byId, pings, ping1 } = faultHelpers('examples.fr');

  /** Zwei Standorte A und B, je ein Router mit Switch und zwei PCs, verbunden über ein Transfernetz */
  const twoSites = (transferMask: string, ipA: string, ipB: string, routeA: string | null, routeB: string | null) => {
    const { topo, add, link, pc } = builder();
    const ra = add('router', 300, 110, (d) => {
      d.name = 'Router-A';
      ifc(d, 0, '192.168.1.1', M24);
      ifc(d, 1, ipA, transferMask);
      if (routeA) d.routes = [{ network: '192.168.2.0', mask: M24, nextHop: routeA }];
    });
    const rb = add('router', 680, 110, (d) => {
      d.name = 'Router-B';
      ifc(d, 0, '192.168.2.1', M24);
      ifc(d, 1, ipB, transferMask);
      if (routeB) d.routes = [{ network: '192.168.1.0', mask: M24, nextHop: routeB }];
    });
    const swa = add('switch', 300, 250);
    const swb = add('switch', 680, 250);
    const a1 = named(pc(180, 420, '192.168.1.10', '192.168.1.1'), 'PC A1');
    const a2 = named(pc(400, 420, '192.168.1.11', '192.168.1.1'), 'PC A2');
    const b1 = named(pc(580, 420, '192.168.2.10', '192.168.2.1'), 'PC B1');
    const b2 = named(pc(800, 420, '192.168.2.11', '192.168.2.1'), 'PC B2');
    link(ra, 1, rb, 1);
    link(ra, 0, swa, 0);
    link(rb, 0, swb, 0);
    [a1, a2].forEach((d, i) => link(d, 0, swa, i + 1));
    [b1, b2].forEach((d, i) => link(d, 0, swb, i + 1));
    topo.notes = [areaAround([ra, swa, a1, a2], t('examples.zone.siteA'), 'green', 70), areaAround([rb, swb, b1, b2], t('examples.zone.siteB'), 'purple', 70)];
    return { topo, ra, rb, a1, a2, b1, b2 };
  };

  // 1: Router-B kennt den Rückweg nicht (Route fehlt)
  const r1 = (() => {
    const n = twoSites(M30, '10.0.0.1', '10.0.0.2', '10.0.0.2', null);
    return make(1, n.topo, [...pings([[n.a1, n.b1], [n.b2, n.a2]], 1), ping1(n.a1, n.a2), ping1(n.b1, n.b2)], (s) => {
      byId(s, n.rb.id).routes = [{ network: '192.168.1.0', mask: M24, nextHop: '10.0.0.1' }];
    });
  })();

  // 2: Route mit falschem Next Hop (10.0.0.3 gibt es nicht, Router-B hat 10.0.0.2)
  const r2 = (() => {
    const n = twoSites('255.255.255.248', '10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.1');
    return make(2, n.topo, [...pings([[n.a1, n.b1], [n.b2, n.a2]], 2), ping1(n.ra, n.rb), ping1(n.a1, n.a2)], (s) => {
      byId(s, n.ra.id).routes = [{ network: '192.168.2.0', mask: M24, nextHop: '10.0.0.2' }];
    });
  })();

  // 3: Default-Route am Rand-Router zeigt zurück ins Firmennetz statt zum Provider (Schleife)
  const r3 = (() => {
    const { topo, add, link, pc } = builder();
    const inet = add('internet', 820, 110);
    const inner = add('router', 300, 110, (d) => {
      d.name = 'Router-Innen';
      ifc(d, 0, '192.168.10.1', M24);
      ifc(d, 1, '10.0.0.1', M30);
      setDefaultRoute(d, '10.0.0.2');
    });
    const edge = add('router', 560, 110, (d) => {
      d.name = 'Router-Rand';
      ifc(d, 0, '10.0.0.2', M30);
      ifc(d, 2, '203.0.113.2', M24);
      d.routes = [{ network: '192.168.10.0', mask: M24, nextHop: '10.0.0.1' }];
      setDefaultRoute(d, '10.0.0.1');
      d.nat = true;
    });
    const sw = add('switch', 300, 260);
    const p1 = pc(180, 420, '192.168.10.10', '192.168.10.1', '8.8.8.8');
    const p2 = pc(420, 420, '192.168.10.11', '192.168.10.1', '8.8.8.8');
    link(inner, 1, edge, 0);
    link(edge, 2, inet, 0);
    link(inner, 0, sw, 0);
    [p1, p2].forEach((d, i) => link(d, 0, sw, i + 1));
    return make(
      3,
      topo,
      [
        { type: 'http', from: p1.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: k(3, 'hint') },
        pingIp(p2, '8.8.8.8', 2, k(3, 'hint')),
        ping1(p1, edge),
        pingIp(p2, '203.0.113.1', 1),
      ],
      (s) => setDefaultRoute(byId(s, edge.id), '203.0.113.1'),
    );
  })();

  /**
   * Routerring mit RIP: n Router, jeder mit einem PC an Gi0/0 (192.168.i.0/24),
   * Gi0/1 zum nächsten Router, WAN-Port zum vorigen (Transfernetze 10.0.ij.0/30).
   */
  const ripRing = (pos: [number, number][], ripOn: (i: number) => boolean) => {
    const { topo, add, link, pc } = builder();
    const n = pos.length;
    const net = (i: number) => `10.0.${i + 1}${((i + 1) % n) + 1}`; // Transfernetz zwischen Router i und i+1
    const routers = pos.map(([x, y], i) =>
      add('router', x, y, (d) => {
        d.name = `R${i + 1}`;
        lanRouter(d);
        ifc(d, 0, `192.168.${i + 1}.1`, M24);
        ifc(d, 1, `${net(i)}.1`, M30);
        ifc(d, 2, `${net((i + n - 1) % n)}.2`, M30);
        d.rip = { enabled: ripOn(i) };
      }),
    );
    const cx = pos.reduce((a, p) => a + p[0], 0) / n;
    const cy = pos.reduce((a, p) => a + p[1], 0) / n;
    const pcs = routers.map((_, i) => {
      // PC nach außen versetzt
      const [x, y] = pos[i];
      const dx = x - cx;
      const dy = y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return named(pc(Math.round(x + (dx / len) * 170), Math.round(y + (dy / len) * 150), `192.168.${i + 1}.10`, `192.168.${i + 1}.1`), `PC${i + 1}`);
    });
    routers.forEach((r, i) => {
      link(r, 1, routers[(i + 1) % n], 2);
      link(pcs[i], 0, r, 0);
    });
    return { topo, routers, pcs };
  };

  // 4: An einem Router im Ring ist RIP aus – sein Netz kennt niemand, und er kennt keine fremden Netze
  const r4 = (() => {
    const { topo, routers, pcs } = ripRing(
      [
        [300, 170],
        [620, 170],
        [620, 400],
        [300, 400],
      ],
      (i) => i !== 2,
    );
    const [p1, p2, p3, p4] = pcs;
    return make(4, topo, [...pings([[p1, p3], [p3, p2], [p4, p3]], 4), ping1(p1, p2), ping1(p2, p4), ping1(p4, p1)], (s) => {
      byId(s, routers[2].id).rip = { enabled: true };
    });
  })();

  // 5: Alte statische Route an R1 (zu einem Router, den es nicht mehr gibt) hat Vorrang vor RIP
  const r5 = (() => {
    const { topo, routers, pcs } = ripRing(
      [
        [460, 150],
        [680, 400],
        [240, 400],
      ],
      () => true,
    );
    routers[0].routes = [{ network: '192.168.3.0', mask: M24, nextHop: '192.168.1.254' }];
    const [p1, p2, p3] = pcs;
    return make(5, topo, [...pings([[p1, p3], [p3, p1]], 5), ping1(p2, p3), ping1(p1, p2)], (s) => {
      byId(s, routers[0].id).routes = [];
    });
  })();

  return { title: t('examples.fr.title'), text: t('examples.fr.text'), tasks: [r1, r2, r3, r4, r5] };
}

// ---------- Fehlersuche VLAN und Layer-3-Switch ----------

export function vlanFolder(): TaskFolder {
  const { k, make, byId, pings, ping1 } = faultHelpers('examples.fv');
  const adm = (n: number) => `${t('examples.fv.admin')} ${n}`;
  const tch = (n: number) => `${t('examples.fv.teach')} ${n}`;
  type Port = DeviceConfig['ports'][number];

  /** Zwei Etagen-Switches mit Trunk (Fa0/8), VLAN 10 Verwaltung und VLAN 20 Unterricht */
  const floors = (trunk1: Partial<Port>, trunk2: Partial<Port>) => {
    const { topo, add, link, pc } = builder();
    const sw1 = add('switch', 280, 130, (d) => {
      d.name = 'Switch-EG';
      d.ports[0].vlan = 10;
      d.ports[1].vlan = 20;
      Object.assign(d.ports[7], { mode: 'trunk' }, trunk1);
    });
    const sw2 = add('switch', 680, 130, (d) => {
      d.name = 'Switch-OG';
      d.ports[0].vlan = 10;
      d.ports[1].vlan = 20;
      d.ports[2].vlan = 10;
      Object.assign(d.ports[7], { mode: 'trunk' }, trunk2);
    });
    const v1 = named(pc(160, 360, '192.168.10.11'), adm(1));
    const u1 = named(pc(400, 360, '192.168.20.11'), tch(1));
    const v2 = named(pc(560, 360, '192.168.10.12'), adm(2));
    const u2 = named(pc(720, 380, '192.168.20.12'), tch(2));
    const v3 = named(pc(880, 360, '192.168.10.13'), adm(3));
    link(sw1, 7, sw2, 7);
    link(v1, 0, sw1, 0);
    link(u1, 0, sw1, 1);
    link(v2, 0, sw2, 0);
    link(u2, 0, sw2, 1);
    link(v3, 0, sw2, 2);
    topo.notes = [areaAround([sw1, v1, u1], t('examples.zone.ground'), 'green', 70), areaAround([sw2, v2, u2, v3], t('examples.zone.upper'), 'purple', 70)];
    return { topo, sw1, sw2, v1, u1, v2, u2, v3 };
  };

  // 1: Auf dem Trunk im EG ist nur VLAN 20 erlaubt
  const v1 = (() => {
    const n = floors({ allowed: '20' }, {});
    return make(1, n.topo, [...pings([[n.v1, n.v2], [n.v3, n.v1]], 1), ping1(n.u1, n.u2), ping1(n.v2, n.v3)], (s) => {
      byId(s, n.sw1.id).ports[7].allowed = '';
    });
  })();

  // 2: Native VLAN passt nicht zusammen (OG: 10, EG: 1)
  const v2 = (() => {
    const n = floors({}, { native: 10 });
    return make(2, n.topo, [...pings([[n.v1, n.v2], [n.v3, n.v1]], 2), ping1(n.u1, n.u2), ping1(n.v2, n.v3)], (s) => {
      delete byId(s, n.sw2.id).ports[7].native;
    });
  })();

  // 3: Router-on-a-Stick – Subinterface für VLAN 20 hört auf VLAN 30
  const v3 = (() => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 480, 90, (d) => {
      d.ports.push({ name: 'Gi0/0.10', mac: d.ports[0].mac, ip: '192.168.10.1', mask: M24, parent: 0, vlan: 10 });
      d.ports.push({ name: 'Gi0/0.20', mac: d.ports[0].mac, ip: '192.168.20.1', mask: M24, parent: 0, vlan: 30 });
    });
    const sw = add('switch', 480, 240, (d) => {
      [10, 10, 20, 20].forEach((v, i) => (d.ports[i].vlan = v));
      d.ports[7].mode = 'trunk';
    });
    const a1 = named(pc(160, 420, '192.168.10.11', '192.168.10.1'), adm(1));
    const a2 = named(pc(380, 440, '192.168.10.12', '192.168.10.1'), adm(2));
    const u1 = named(pc(580, 440, '192.168.20.11', '192.168.20.1'), tch(1));
    const u2 = named(pc(800, 420, '192.168.20.12', '192.168.20.1'), tch(2));
    [a1, a2, u1, u2].forEach((d, i) => link(d, 0, sw, i));
    link(r, 0, sw, 7);
    return make(3, topo, [...pings([[u1, a1], [a2, u2]], 3), pingIp(u1, '192.168.20.1', 2, k(3, 'hint')), ping1(a1, a2), pingIp(a1, '192.168.10.1', 1)], (s) => {
      byType(s, 'router').ports.find((p) => p.name === 'Gi0/0.20')!.vlan = 20;
    });
  })();

  /** Layer-3-Switch mit SVIs für VLAN 10, 20 und 30 (Gateway jeweils .1) */
  const l3 =
    (setup: (d: DeviceConfig) => void) =>
    (d: DeviceConfig): void => {
      d.name = 'Core-Switch';
      for (const vlan of [10, 20, 30]) d.ports.push({ name: sviName(vlan), mac: randomMac(), ip: `192.168.${vlan}.1`, mask: M24, svi: true, vlan });
      setup(d);
    };

  // 4: Der Port zum Server ist versehentlich „geroutet“ (no switchport) – VLAN 30 hat keinen Port mehr
  const v4 = (() => {
    const { topo, add, link, pc } = builder();
    const mls = add(
      'l3switch',
      480,
      130,
      l3((d) => {
        d.ports[0].vlan = 10;
        d.ports[1].vlan = 10;
        d.ports[2].vlan = 20;
        d.ports[3].mode = 'routed';
      }),
    );
    const a1 = named(pc(160, 360, '192.168.10.11', '192.168.10.1'), adm(1));
    const a2 = named(pc(340, 400, '192.168.10.12', '192.168.10.1'), adm(2));
    const u1 = named(pc(540, 400, '192.168.20.11', '192.168.20.1'), tch(1));
    const srv = add('server', 800, 340, (d) => {
      d.name = 'Server';
      ifc(d, 0, '192.168.30.10', M24);
      d.gateway = '192.168.30.1';
      d.services!.http.page = `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.schoolServer')}</h1>\n</body></html>`;
    });
    [a1, a2, u1, srv].forEach((d, i) => link(d, 0, mls, i));
    return make(
      4,
      topo,
      [
        { type: 'http', from: a1.id, url: '192.168.30.10', contains: t('examples.schoolServer'), expect: true, points: 2, hint: k(4, 'hint') },
        ...pings([[u1, srv]], 4),
        ping1(a1, u1),
        ping1(a2, a1),
      ],
      (s) => {
        const p = byId(s, mls.id).ports[3];
        delete p.mode;
        p.vlan = 30;
      },
    );
  })();

  // 5: DHCP-Relay fehlt an der SVI von VLAN 20 – die Clients dort bekommen keine Adresse
  const v5 = (() => {
    const { topo, add, link } = builder();
    const mls = add(
      'l3switch',
      440,
      110,
      l3((d) => {
        [10, 10, 20, 20, 30].forEach((v, i) => (d.ports[i].vlan = v));
        const svi10 = d.ports.find((p) => p.svi && p.vlan === 10)!;
        Object.assign(svi10, { relay: true, helper: '192.168.30.10' });
      }),
    );
    const client = (type: DeviceType, x: number, y: number, name: string) => named(add(type, x, y, (d) => (d.dhcpClient = true)), name);
    const a1 = client('pc', 80, 420, adm(1));
    const a2 = client('pc', 290, 460, adm(2));
    const u1 = client('pc', 520, 460, tch(1));
    const u2 = client('pc', 730, 420, tch(2));
    const srv = add('server', 860, 200, (d) => {
      d.name = t('examples.l3DhcpServer');
      ifc(d, 0, '192.168.30.10', M24);
      d.gateway = '192.168.30.1';
      d.services!.http.enabled = false;
      d.services!.dhcp = { name: t('examples.l3PoolAdmin'), enabled: true, start: '192.168.10.100', count: 50, mask: M24, gateway: '192.168.10.1', dns: '' };
      d.services!.dhcpExtra = [{ name: t('examples.l3PoolStudents'), enabled: true, start: '192.168.20.100', count: 50, mask: M24, gateway: '192.168.20.1', dns: '' }];
    });
    [a1, a2, u1, u2, srv].forEach((d, i) => link(d, 0, mls, i));
    return make(
      5,
      topo,
      [
        { type: 'dhcp', device: u1.id, network: '192.168.20.0/24', points: 2, hint: k(5, 'hint') },
        { type: 'dhcp', device: u2.id, network: '192.168.20.0/24', points: 2, hint: k(5, 'hint') },
        ...pings([[u1, srv]], 5),
        { type: 'dhcp', device: a1.id, network: '192.168.10.0/24', points: 1 },
        ping1(a2, srv),
      ],
      (s) => {
        const svi20 = byId(s, mls.id).ports.find((p) => p.svi && p.vlan === 20)!;
        Object.assign(svi20, { relay: true, helper: '192.168.30.10' });
      },
    );
  })();

  return { title: t('examples.fv.title'), text: t('examples.fv.text'), tasks: [v1, v2, v3, v4, v5] };
}

// ---------- Firewall, NAT und DMZ ----------
// Schritt für Schritt eine Firewall aufbauen (Aufgaben 1–4), zum Schluss eine Fehlersuche.

/** Öffentliche DMZ: Webserver mit eigener öffentlicher Adresse, LAN privat mit NAT */
const WEB = '198.51.100.10';
const LAN_OUT = { action: 'allow', proto: 'any', src: '192.168.1.0/24', dst: 'any', port: '', iface: 'Gi0/0' } as const;
const WEB_IN = { action: 'allow', proto: 'tcp', src: 'any', dst: WEB, port: '80', iface: 'any' } as const;

export function firewallFolder(): TaskFolder {
  const { k, make, byId, ping1 } = faultHelpers('examples.fw');
  const page = () => `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.fw.shop')}</h1>\n</body></html>`;

  /** Gleiches Netz für die Aufgaben 1–3 und 5, nur die Firewall unterscheidet sich */
  const dmz = (fw: FirewallConfig | undefined) => {
    const { topo, add, link, pc } = builder();
    const inet = add('internet', 140, 110);
    const isp = add('switch', 140, 290);
    const visitor = add('laptop', 70, 460, (d) => {
      d.name = t('examples.dmzVisitor');
      ifc(d, 0, '203.0.113.50', M24);
      d.gateway = '203.0.113.2'; // Der Provider leitet alles für die Firma an deren Router
      d.dns = '8.8.8.8';
    });
    const r = add('router', 440, 290, (d) => {
      ifc(d, 0, '192.168.1.1', M24);
      ifc(d, 1, '198.51.100.1', M24);
      ifc(d, 2, '203.0.113.2', M24);
      setDefaultRoute(d, '203.0.113.1');
      d.nat = true;
      if (fw) d.firewall = structuredClone(fw);
    });
    const lan = add('switch', 760, 160);
    const p1 = pc(640, 20, '192.168.1.10', '192.168.1.1', '8.8.8.8');
    const p2 = add('laptop', 900, 20, (d) => {
      ifc(d, 0, '192.168.1.11', M24);
      Object.assign(d, { gateway: '192.168.1.1', dns: '8.8.8.8' });
    });
    const dmzSw = add('switch', 760, 420);
    const web = add('server', 760, 580, (d) => {
      d.name = t('examples.dmzServer');
      ifc(d, 0, WEB, M24);
      Object.assign(d, { gateway: '198.51.100.1', dns: '8.8.8.8' });
      d.services!.http.page = page();
    });
    link(inet, 0, isp, 0);
    link(visitor, 0, isp, 1);
    link(r, 2, isp, 2);
    link(r, 0, lan, 0);
    link(p1, 0, lan, 1);
    link(p2, 0, lan, 2);
    link(r, 1, dmzSw, 0);
    link(web, 0, dmzSw, 1);
    topo.notes = dmzZones(inet, isp, visitor, [lan, p1, p2], [dmzSw, web]);
    return { topo, r, visitor, p1, p2, web };
  };
  const http = (from: DeviceConfig, url: string, points: number, hint?: string, contains = ''): CheckDraft => ({ type: 'http', from: from.id, url, contains, expect: true, points, ...(hint ? { hint } : {}) });
  const fw = (defaultAction: 'allow' | 'deny', rules: FirewallConfig['rules']): FirewallConfig => ({ ...defaultFirewall(), enabled: true, defaultAction, stateful: true, rules: rules.map((x) => ({ ...x })) });
  const setFw = (s: Topology, id: string, f: FirewallConfig) => (byId(s, id).firewall = f);

  // 1: Firewall einschalten – aus dem Internet darf niemand ins LAN
  const f1Solution = fw('allow', [{ action: 'deny', proto: 'any', src: 'any', dst: '192.168.1.0/24', port: '', iface: 'WAN' }]);
  const f1 = (() => {
    const n = dmz(undefined);
    return make(
      1,
      n.topo,
      [
        { type: 'ping', from: n.visitor.id, to: n.p1.id, expect: false, points: 3, hint: k(1, 'hint') },
        { type: 'ping', from: n.visitor.id, to: n.p2.id, expect: false, points: 1 },
        http(n.p1, 'www.example.com', 1),
        http(n.visitor, WEB, 1),
      ],
      (s) => setFw(s, n.r.id, structuredClone(f1Solution)),
    );
  })();

  // 2: Standard „sperren“ – nur noch erlauben, was gebraucht wird (Webseite, LAN nach draußen)
  const f2Solution = fw('deny', [WEB_IN, LAN_OUT]);
  const f2 = (() => {
    const n = dmz(f1Solution);
    return make(
      2,
      n.topo,
      [
        { type: 'ping', from: n.visitor.id, to: n.web.id, expect: false, points: 3, hint: k(2, 'hint') },
        http(n.visitor, WEB, 2, undefined, t('examples.fw.shop')),
        http(n.p1, 'www.example.com', 1),
        pingIp(n.p2, '8.8.8.8', 1),
        { type: 'ping', from: n.visitor.id, to: n.p1.id, expect: false, points: 1 },
      ],
      (s) => setFw(s, n.r.id, structuredClone(f2Solution)),
    );
  })();

  // 3: Der Webserver soll Updates aus dem Internet holen – aber nicht ins LAN dürfen (Reihenfolge der Regeln)
  const f3 = (() => {
    const n = dmz(f2Solution);
    return make(
      3,
      n.topo,
      [
        http(n.web, 'www.example.com', 2, k(3, 'hint')),
        pingIp(n.web, '8.8.8.8', 1),
        { type: 'ping', from: n.web.id, to: n.p1.id, expect: false, points: 3, hint: k(3, 'hint2') },
        { type: 'ping', from: n.web.id, to: n.p2.id, expect: false, points: 1 },
        ping1(n.p1, n.web),
      ],
      (s) =>
        setFw(
          s,
          n.r.id,
          fw('deny', [
            WEB_IN,
            LAN_OUT,
            { action: 'deny', proto: 'any', src: '198.51.100.0/24', dst: '192.168.1.0/24', port: '', iface: 'Gi0/1' },
            { action: 'allow', proto: 'any', src: '198.51.100.0/24', dst: 'any', port: '', iface: 'Gi0/1' },
          ]),
        ),
    );
  })();

  // 4: Portweiterleitung – Webserver mit privater Adresse über die WAN-Adresse erreichbar machen
  const f4 = (() => {
    const topo = createDmzNatDemo();
    const r = topo.devices.find((d) => d.type === 'router')!;
    r.portForwards = [];
    const visitor = topo.devices.find((d) => d.ports[0]?.ip === '203.0.113.50')!;
    const p1 = topo.devices.find((d) => d.ports[0]?.ip === '192.168.1.10')!;
    return make(4, topo, [http(visitor, DNAT_HOST, 3, k(4, 'hint')), http(p1, '172.16.0.10', 1), http(p1, 'www.example.com', 1)], (s) => {
      byId(s, r.id).portForwards = [{ proto: 'tcp', port: 80, insideIp: '172.16.0.10', insidePort: 80 }];
    });
  })();

  // 5: Fehlersuche – eine Sperrregel steht vor der Erlaubnis für die Webseite
  const f5 = (() => {
    const deny = { action: 'deny', proto: 'any', src: 'any', dst: '198.51.100.0/24', port: '', iface: 'WAN' } as const;
    const n = dmz(fw('deny', [deny, WEB_IN, LAN_OUT]));
    return make(
      5,
      n.topo,
      [http(n.visitor, WEB, 3, k(5, 'hint'), t('examples.fw.shop')), { type: 'ping', from: n.visitor.id, to: n.web.id, expect: false, points: 1 }, http(n.p1, WEB, 1), http(n.p2, 'www.example.com', 1)],
      (s) => setFw(s, n.r.id, fw('deny', [WEB_IN, deny, LAN_OUT])),
    );
  })();

  return { title: t('examples.fw.title'), text: t('examples.fw.text'), tasks: [f1, f2, f3, f4, f5] };
}

// ---------- Subnetting planen ----------
// Netze aufteilen und selbst einrichten. Geprüft wird „Adresse liegt im richtigen Netz, Maske passt“
// (Regel IP-Adresse mit Wert Netz/Präfix) und dass die Verbindungen funktionieren.

export function subnetPlanFolder(): TaskFolder {
  const { k, make, byId } = faultHelpers('examples.sp');
  /**
   * Adresse liegt im Netz net/len (beliebige Host-Adresse, passende Maske). Der Anzeigetext nennt nur den
   * Namen des Netzes (bzw. „Transfernetz“), nicht die Lösung.
   */
  const inNet = (d: DeviceConfig, port: number, net: string, label: string | null, points = 1): CheckDraft => {
    const dev = `${d.name} ${d.ports[port].name}`;
    return { type: 'config', device: d.id, field: 'ip', port, value: net, points, label: label === null ? t('examples.sp.addrTransfer', { dev }) : t('examples.sp.addrOf', { dev, net: label }) };
  };
  const ping = (a: DeviceConfig, b: DeviceConfig, points: number, hint?: string): CheckDraft => ({ type: 'ping', from: a.id, to: b.id, expect: true, points, ...(hint ? { hint } : {}) });
  const set = (s: Topology, d: DeviceConfig, port: number, ip: string, mask: string, gateway?: string) => {
    const x = byId(s, d.id);
    ifc(x, port, ip, mask);
    if (gateway !== undefined) x.gateway = gateway;
  };
  const blankPc = (pc: ReturnType<typeof builder>['pc'], x: number, y: number, name: string) => named(pc(x, y, '', '', '', ''), name);
  /** Router, zwei Switches, je zwei PCs ohne Adressen */
  const twoNets = (names: [string, string]) => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 480, 100);
    const swa = add('switch', 280, 250);
    const swb = add('switch', 680, 250);
    const a = [blankPc(pc, 170, 420, `${names[0]} 1`), blankPc(pc, 390, 420, `${names[0]} 2`)];
    const b = [blankPc(pc, 570, 420, `${names[1]} 1`), blankPc(pc, 790, 420, `${names[1]} 2`)];
    link(r, 0, swa, 0);
    link(r, 1, swb, 0);
    a.forEach((d, i) => link(d, 0, swa, i + 1));
    b.forEach((d, i) => link(d, 0, swb, i + 1));
    return { topo, r, a, b };
  };
  /** Aufgabe mit zwei Netzen: Router, PCs im jeweiligen Netz, Pings über den Router */
  const twoNetTask = (n: number, names: [string, string], nets: [string, string], sol: { mask: string; gw: [string, string]; first: [number, number] }, netNames = names) => {
    const x = twoNets(names);
    const [A, B] = nets;
    const [la, lb] = netNames;
    return make(
      n,
      x.topo,
      [
        inNet(x.r, 0, A, la),
        inNet(x.r, 1, B, lb),
        ...x.a.map((d) => inNet(d, 0, A, la)),
        ...x.b.map((d) => inNet(d, 0, B, lb)),
        ping(x.a[0], x.b[0], 2, k(n, 'hint')),
        ping(x.b[1], x.a[1], 2, k(n, 'hint')),
      ],
      (s) => {
        set(s, x.r, 0, sol.gw[0], sol.mask);
        set(s, x.r, 1, sol.gw[1], sol.mask);
        const base = (ip: string) => ip.replace(/\d+$/, '');
        x.a.forEach((d, i) => set(s, d, 0, `${base(sol.gw[0])}${sol.first[0] + i}`, sol.mask, sol.gw[0]));
        x.b.forEach((d, i) => set(s, d, 0, `${base(sol.gw[1])}${sol.first[1] + i}`, sol.mask, sol.gw[1]));
      },
    );
  };

  // 1: 192.168.100.0/24 halbieren (zwei /25)
  const s1 = twoNetTask(
    1,
    [`PC ${t('examples.sp.netA')}`, `PC ${t('examples.sp.netB')}`],
    ['192.168.100.0/25', '192.168.100.128/25'],
    { mask: M25, gw: ['192.168.100.1', '192.168.100.129'], first: [10, 140] },
    [t('examples.sp.netA'), t('examples.sp.netB')],
  );

  // 2: Das 2. und das 4. /26 aus 172.16.5.0/24
  const s2 = twoNetTask(2, [t('examples.sp.purchase'), t('examples.sp.stock')], ['172.16.5.64/26', '172.16.5.192/26'], {
    mask: M26,
    gw: ['172.16.5.65', '172.16.5.193'],
    first: [70, 200],
  });

  // 3: VLSM – 60, 25 und 10 Hosts aus 192.168.50.0/24, der Größe nach lückenlos
  const s3 = (() => {
    const { topo, add, link, pc } = builder();
    const r = add('router', 480, 100, lanRouter);
    const sws = [add('switch', 200, 260), add('switch', 480, 280), add('switch', 760, 260)];
    const labels = [t('examples.sp.office'), t('examples.sp.workshop'), t('examples.sp.lab')];
    const pcs = sws.map((sw, i) => [0, 1].map((j) => blankPc(pc, sw.x - 90 + j * 180, 450 + (i === 1 ? 20 : 0), `${labels[i]} ${j + 1}`)));
    sws.forEach((sw, i) => {
      link(r, i, sw, 0);
      pcs[i].forEach((d, j) => link(d, 0, sw, j + 1));
    });
    const nets = ['192.168.50.0/26', '192.168.50.64/27', '192.168.50.96/28'];
    const masks = [M26, M27, '255.255.255.240'];
    const gws = ['192.168.50.1', '192.168.50.65', '192.168.50.97'];
    return make(
      3,
      topo,
      [
        ...nets.map((x, i) => inNet(r, i, x, labels[i])),
        ...pcs.flatMap((g, i) => g.map((d) => inNet(d, 0, nets[i], labels[i]))),
        ping(pcs[0][0], pcs[1][0], 2, k(3, 'hint')),
        ping(pcs[2][0], pcs[0][1], 2, k(3, 'hint')),
        ping(pcs[1][1], pcs[2][1], 2, k(3, 'hint')),
      ],
      (s) => {
        nets.forEach((_, i) => {
          set(s, r, i, gws[i], masks[i]);
          pcs[i].forEach((d, j) => set(s, d, 0, gws[i].replace(/\d+$/, (x) => String(Number(x) + 5 + j)), masks[i], gws[i]));
        });
      },
    );
  })();

  // 4: Zwei Standorte – Transfernetz /30 einrichten und statische Routen eintragen
  const s4 = (() => {
    const { topo, add, link, pc } = builder();
    const north = t('examples.sp.north');
    const south = t('examples.sp.south');
    const rn = add('router', 300, 110, (d) => {
      d.name = `Router-${north}`;
      ifc(d, 0, '10.8.1.1', M24);
    });
    const rs = add('router', 680, 110, (d) => {
      d.name = `Router-${south}`;
      ifc(d, 0, '10.8.2.1', M24);
    });
    const swn = add('switch', 300, 260);
    const sws = add('switch', 680, 260);
    const n1 = named(pc(180, 420, '10.8.1.10', '10.8.1.1'), `PC ${north} 1`);
    const n2 = named(pc(400, 420, '10.8.1.11', '10.8.1.1'), `PC ${north} 2`);
    const s1p = named(pc(580, 420, '10.8.2.10', '10.8.2.1'), `PC ${south} 1`);
    const s2p = named(pc(800, 420, '10.8.2.11', '10.8.2.1'), `PC ${south} 2`);
    link(rn, 1, rs, 1);
    link(rn, 0, swn, 0);
    link(rs, 0, sws, 0);
    [n1, n2].forEach((d, i) => link(d, 0, swn, i + 1));
    [s1p, s2p].forEach((d, i) => link(d, 0, sws, i + 1));
    const T = '10.8.255.0/30';
    return make(4, topo, [inNet(rn, 1, T, null), inNet(rs, 1, T, null), ping(rn, rs, 1), ping(n1, s1p, 3, k(4, 'hint')), ping(s2p, n2, 3, k(4, 'hint'))], (s) => {
      set(s, rn, 1, '10.8.255.1', M30);
      set(s, rs, 1, '10.8.255.2', M30);
      byId(s, rn.id).routes = [{ network: '10.8.2.0', mask: M24, nextHop: '10.8.255.2' }];
      byId(s, rs.id).routes = [{ network: '10.8.1.0', mask: M24, nextHop: '10.8.255.1' }];
    });
  })();

  // 5: Aus Vorgaben planen: Verwaltung 100, Produktion 50, Gäste 20 Hosts und ein Transfernetz aus 172.20.8.0/24
  const s5 = (() => {
    const { topo, add, link, pc } = builder();
    const r1 = add('router', 320, 110, (d) => {
      d.name = `Router-${t('examples.sp.hq')}`;
      lanRouter(d);
    });
    const r2 = add('router', 720, 110, (d) => (d.name = `Router-${t('examples.sp.plant')}`));
    const swV = add('switch', 160, 270);
    const swG = add('switch', 420, 290);
    const swP = add('switch', 720, 270);
    const v = [blankPc(pc, 80, 440, `${t('examples.sp.admin')} 1`), blankPc(pc, 240, 460, `${t('examples.sp.admin')} 2`)];
    const g = [blankPc(pc, 420, 470, `${t('examples.sp.guest')} 1`)];
    const p = [blankPc(pc, 620, 440, `${t('examples.sp.prod')} 1`), blankPc(pc, 820, 440, `${t('examples.sp.prod')} 2`)];
    link(r1, 0, swV, 0);
    link(r1, 2, swG, 0);
    link(r1, 1, r2, 1);
    link(r2, 0, swP, 0);
    v.forEach((d, i) => link(d, 0, swV, i + 1));
    g.forEach((d, i) => link(d, 0, swG, i + 1));
    p.forEach((d, i) => link(d, 0, swP, i + 1));
    const V = '172.20.8.0/25';
    const P = '172.20.8.128/26';
    const G = '172.20.8.192/27';
    const T = '172.20.8.224/30';
    return make(
      5,
      topo,
      [
        inNet(r1, 0, V, t('examples.sp.admin')),
        inNet(r2, 0, P, t('examples.sp.prod')),
        inNet(r1, 2, G, t('examples.sp.guest')),
        inNet(r1, 1, T, null),
        inNet(r2, 1, T, null),
        ...v.map((d) => inNet(d, 0, V, t('examples.sp.admin'))),
        ...p.map((d) => inNet(d, 0, P, t('examples.sp.prod'))),
        ...g.map((d) => inNet(d, 0, G, t('examples.sp.guest'))),
        ping(v[0], p[0], 3, k(5, 'hint')),
        ping(p[1], g[0], 2, k(5, 'hint')),
        ping(g[0], v[1], 2, k(5, 'hint')),
      ],
      (s) => {
        set(s, r1, 0, '172.20.8.1', M25);
        set(s, r1, 2, '172.20.8.193', M27);
        set(s, r1, 1, '172.20.8.225', M30);
        set(s, r2, 0, '172.20.8.129', M26);
        set(s, r2, 1, '172.20.8.226', M30);
        byId(s, r1.id).routes = [{ network: '172.20.8.128', mask: M26, nextHop: '172.20.8.226' }];
        setDefaultRoute(byId(s, r2.id), '172.20.8.225');
        v.forEach((d, i) => set(s, d, 0, `172.20.8.${10 + i}`, M25, '172.20.8.1'));
        p.forEach((d, i) => set(s, d, 0, `172.20.8.${140 + i}`, M26, '172.20.8.129'));
        g.forEach((d, i) => set(s, d, 0, `172.20.8.${200 + i}`, M27, '172.20.8.193'));
      },
    );
  })();

  return { title: t('examples.sp.title'), text: t('examples.sp.text'), tasks: [s1, s2, s3, s4, s5] };
}

// ---------- Filialen vernetzen ----------
// Zentrale Essen mit
// drei Filialen über /30-Transfernetze, Routing-Tabelle des Routers Essen, später eine zusätzliche Leitung
// und dynamisches Routing. Router Essen hat fünf Schnittstellen wie im Netzplan (IF1–IF4, dsl).

/** Port-Nummern am Router Essen: dsl bleibt Port 2 (der WAN-Port mit NAT), IF3 und IF4 sind angehängt */
const ESSEN = { if1: 0, if2: 1, dsl: 2, if3: 3, if4: 4 } as const;
const M16 = '255.255.0.0';

export function branchRoutingFolder(): TaskFolder {
  const { topo: base, add, link, pc } = builder();
  const essen = add('router', 520, 340, (d) => {
    d.name = 'Router Essen';
    Object.assign(d.ports[0], { name: 'IF1', ip: '10.1.0.1', mask: M16 });
    Object.assign(d.ports[1], { name: 'IF2', ip: '', mask: '' });
    Object.assign(d.ports[2], { name: 'dsl', ip: '210.10.10.2', mask: M30 });
    Object.assign(d.ports[3], { name: 'IF3', ip: '', mask: '' });
    Object.assign(d.ports[4], { name: 'IF4', ip: '', mask: '' });
    d.nat = true;
  });
  /** Filial-Router: Gi0/0 = Filialnetz, Gi0/1 = Standleitung zur Zentrale, Gi0/2 frei; Default-Route zur Zentrale */
  const branch = (name: string, x: number, y: number, n: number, transfer: string, essenIp: string) =>
    add('router', x, y, (d) => {
      d.name = `Router ${name}`;
      lanRouter(d);
      ifc(d, 0, `10.${n}.0.1`, M16);
      ifc(d, 1, transfer, M30);
      setDefaultRoute(d, essenIp);
    });
  const bochum = branch('Bochum', 240, 540, 2, '192.168.0.2', '192.168.0.1');
  const duisburg = branch('Duisburg', 240, 150, 3, '192.168.0.6', '192.168.0.5');
  const dortmund = branch('Dortmund', 800, 150, 4, '192.168.0.10', '192.168.0.9');
  const inet = add('internet', 850, 500, (d) => Object.assign(d.ports[0], { ip: '210.10.10.1', mask: M30 }));
  const sw = add('switch', 520, 480);
  const server = named(
    add('server', 440, 600, (d) => {
      Object.assign(d.ports[0], { ip: '10.1.0.10', mask: M16 });
      d.gateway = '10.1.0.1';
    }),
    'Fileserver',
  );
  const pcEssen = named(pc(600, 600, '10.1.0.20', '10.1.0.1', '8.8.8.8', M16), 'PC Essen');
  const pcBochum = named(pc(80, 620, '10.2.0.10', '10.2.0.1', '8.8.8.8', M16), 'PC Bochum');
  const pcDuisburg = named(pc(80, 70, '10.3.0.10', '10.3.0.1', '8.8.8.8', M16), 'PC Duisburg');
  const pcDortmund = named(pc(960, 70, '10.4.0.10', '10.4.0.1', '8.8.8.8', M16), 'PC Dortmund');
  link(essen, ESSEN.if1, sw, 0);
  link(server, 0, sw, 1);
  link(pcEssen, 0, sw, 2);
  link(essen, ESSEN.if2, bochum, 1);
  link(essen, ESSEN.if3, duisburg, 1);
  link(essen, ESSEN.if4, dortmund, 1);
  link(essen, ESSEN.dsl, inet, 0);
  link(pcBochum, 0, bochum, 0);
  link(pcDuisburg, 0, duisburg, 0);
  link(pcDortmund, 0, dortmund, 0);
  base.notes = [
    areaAround([essen, sw, server, pcEssen], t('examples.ap.zEssen'), 'blue', 90),
    areaAround([bochum, pcBochum], t('examples.ap.zBochum'), 'green', 80),
    areaAround([duisburg, pcDuisburg], t('examples.ap.zDuisburg'), 'purple', 80),
    areaAround([dortmund, pcDortmund], t('examples.ap.zDortmund'), 'yellow', 80),
  ];

  const dev = (topo: Topology, d: DeviceConfig) => topo.devices.find((x) => x.id === d.id)!;
  const branchRoutes = [
    { network: '10.2.0.0', mask: M16, nextHop: '192.168.0.2' },
    { network: '10.3.0.0', mask: M16, nextHop: '192.168.0.6' },
    { network: '10.4.0.0', mask: M16, nextHop: '192.168.0.10' },
  ];
  /** Netz vor Aufgabe n (1–4); stage(5) ist die Lösung von Aufgabe 4 */
  const stage = (n: number): Topology => {
    const topo = structuredClone(base);
    const e = dev(topo, essen);
    if (n > 1) {
      ifc(e, ESSEN.if2, '192.168.0.1', M30);
      ifc(e, ESSEN.if3, '192.168.0.5', M30);
      ifc(e, ESSEN.if4, '192.168.0.9', M30);
    }
    if (n > 2) e.routes = branchRoutes.map((r) => ({ ...r }));
    if (n > 3) setDefaultRoute(e, '210.10.10.1');
    if (n > 4) {
      // Neue Leitung Bochum–Duisburg, RIP überall, statische Routen raus (bis auf den Weg ins Internet)
      const b = dev(topo, bochum);
      const d = dev(topo, duisburg);
      ifc(b, 2, '192.168.0.13', M30);
      ifc(d, 2, '192.168.0.14', M30);
      connect(topo, { device: b.id, port: 2 }, { device: d.id, port: 2 });
      e.routes = [];
      setDefaultRoute(e, '210.10.10.1');
      e.rip = { enabled: true, defaultOriginate: true };
      for (const r of [bochum, duisburg, dortmund]) {
        dev(topo, r).routes = [];
        dev(topo, r).rip = { enabled: true };
      }
    }
    return topo;
  };

  const k = (n: number, key: string) => tDyn(`examples.ap.t${n}.${key}`);
  const make = (n: number, checks: CheckDraft[], selfTest = false): ExampleTask => {
    const task = emptyTask(stage(n));
    task.title = k(n, 'title');
    task.text = k(n, 'text');
    task.checks = checks.map(c);
    task.locks.allowAdd = false;
    task.locks.allowDelete = false;
    if (selfTest) task.selfTest = true; // Pings zählen erst, wenn die Schüler sie selbst ausgeführt haben
    return { task, solution: () => stage(n + 1) };
  };
  const ip = (d: DeviceConfig, port: number, value: string, label: string, hint: string, points = 1): CheckDraft => ({ type: 'config', device: d.id, field: 'ip', port, value, points, label, hint });
  const ping = (a: DeviceConfig, to: DeviceConfig | string, points: number, hint: string): CheckDraft => ({ type: 'ping', from: a.id, to: typeof to === 'string' ? to : to.id, expect: true, points, hint });

  /** Adresse und gleich danach die Maske einer Standleitungs-Schnittstelle */
  const ifaceChecks = (port: number, n: 2 | 3 | 4, addr: string): CheckDraft[] => [
    ip(essen, port, addr, k(1, `lIf${n}`), k(1, 'hIp'), 2),
    { type: 'config', device: essen.id, field: 'mask', port, value: M30, points: 1, label: tDyn('examples.ap.t1.lMask', { iface: `IF${n}` }), hint: k(1, 'hMask') },
  ];
  const t1 = make(1, [
    ...ifaceChecks(ESSEN.if2, 2, '192.168.0.1'),
    ...ifaceChecks(ESSEN.if3, 3, '192.168.0.5'),
    ...ifaceChecks(ESSEN.if4, 4, '192.168.0.9'),
    ping(essen, bochum, 1, k(1, 'hPing')),
    ping(essen, duisburg, 1, k(1, 'hPing')),
    ping(essen, dortmund, 1, k(1, 'hPing')),
  ]);
  const t2 = make(2, [
    ping(pcBochum, server, 2, k(2, 'hPing')),
    ping(pcDuisburg, server, 2, k(2, 'hPing')),
    ping(pcDortmund, server, 2, k(2, 'hPing')),
    ping(pcBochum, pcDortmund, 1, k(2, 'hPing')),
    ping(pcEssen, pcDuisburg, 1, k(2, 'hPing')),
  ], true);
  const t3 = make(3, [
    { type: 'config', device: essen.id, field: 'defaultRoute', port: 0, value: '210.10.10.1', points: 2, label: k(3, 'lRoute'), hint: k(3, 'hRoute') },
    ping(server, '8.8.8.8', 2, k(3, 'hPing')),
    ping(pcDortmund, '8.8.8.8', 2, k(3, 'hPing')),
    // Webseite muss im Browser selbst aufgerufen werden – die automatische Prüfung allein zählt nicht
    { type: 'http', from: pcBochum.id, url: 'www.example.com', contains: '', expect: true, points: 2, label: k(3, 'lWeb'), hint: k(3, 'hWeb'), selfTest: true },
  ]);
  const t4 = make(4, [
    { type: 'link', a: bochum.id, b: duisburg.id, points: 2, label: k(4, 'lLink'), hint: k(4, 'hLink') },
    ip(bochum, 2, '192.168.0.12/30', k(4, 'lIpB'), k(4, 'hIp')),
    ip(duisburg, 2, '192.168.0.12/30', k(4, 'lIpD'), k(4, 'hIp')),
    ...[essen, bochum, duisburg, dortmund].map((r): CheckDraft => ({ type: 'config', device: r.id, field: 'rip', port: 0, value: 'true', points: 1, label: tDyn('examples.ap.t4.lRip', { name: r.name }), hint: k(4, 'hRip') })),
    // Statische Routen haben Vorrang vor RIP – bleiben sie stehen, hilft die neue Leitung bei einem Ausfall nicht
    { type: 'config', device: essen.id, field: 'staticRoutes', port: 0, value: '0.0.0.0/0 210.10.10.1', points: 2, label: k(4, 'lStaticEssen'), hint: k(4, 'hStatic') },
    ...[bochum, duisburg, dortmund].map((r): CheckDraft => ({ type: 'config', device: r.id, field: 'staticRoutes', port: 0, value: '', points: 1, label: tDyn('examples.ap.t4.lStatic', { name: r.name }), hint: k(4, 'hStatic') })),
    ping(pcBochum, pcDuisburg, 1, k(4, 'hPing')),
    ping(pcDuisburg, server, 1, k(4, 'hPing')),
    ping(pcDortmund, '8.8.8.8', 1, k(4, 'hPing')),
  ]);

  return { title: t('examples.ap.title'), text: t('examples.ap.text'), tasks: [t1, t2, t3, t4], chained: true };
}

// ---------- Netzwerk-Erweiterung mit VLAN ----------

/**
 * Drei Etagen, jede mit einer Abteilung in einem eigenen VLAN – 2. OG Management (VLAN 10), 1. OG IT (VLAN 20),
 * EG Sekretariat (VLAN 30). Router-on-a-Stick mit NAT, Trunks zwischen den Switches.
 * Aufgabe 1: Sekretariats-PC im 2. OG (VLAN 30 am Port), Aufgabe 2: IT-PC im EG (VLAN 20 am Port).
 */
function vlanExtensionNet() {
  const { topo, add, link } = builder();
  const net = { 10: '192.168.1', 20: '192.168.2', 30: '192.168.3' } as const;
  const inet = add('internet', 80, 450);
  const r = add('router', 270, 450, (d) => {
    for (const v of [10, 20, 30] as const) d.ports.push({ name: `Gi0/0.${v}`, mac: d.ports[0].mac, ip: `${net[v]}.1`, mask: '255.255.255.0', parent: 0, vlan: v });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const sw2 = add('switch', 480, 230, (d) => {
    d.name = t('examples.ve.sw2');
    d.ports[0].mode = 'trunk';
    d.ports[1].vlan = 10;
    d.ports[2].vlan = 10;
  });
  const sw1 = add('switch', 480, 450, (d) => {
    d.name = t('examples.ve.sw1');
    d.ports[0].mode = 'trunk';
    d.ports[1].vlan = 20;
    d.ports[2].vlan = 20;
    d.ports[6].mode = 'trunk';
    d.ports[7].mode = 'trunk';
  });
  const sw0 = add('switch', 480, 620, (d) => {
    d.name = t('examples.ve.sw0');
    d.ports[0].mode = 'trunk';
    d.ports[1].vlan = 30;
    d.ports[2].vlan = 30;
  });
  const host = (type: DeviceType, x: number, y: number, name: string, v: 10 | 20 | 30, n: number) =>
    add(type, x, y, (d) => {
      d.name = name;
      Object.assign(d.ports[0], { ip: `${net[v]}.${n}`, mask: '255.255.255.0' });
      d.gateway = `${net[v]}.1`;
      d.dns = '8.8.8.8';
      d.dhcpClient = false;
    });
  const mgmt = [host('pc', 380, 90, t('examples.ve.mgmtPc1'), 10, 10), host('pc', 580, 90, t('examples.ve.mgmtPc2'), 10, 11)];
  const it = [host('pc', 650, 330, t('examples.ve.itPc1'), 20, 10), host('server', 790, 330, t('examples.ve.itSrv'), 20, 100)];
  const sek = [host('pc', 380, 770, t('examples.ve.sekPc1'), 30, 10), host('pc', 580, 770, t('examples.ve.sekPc2'), 30, 11)];
  link(inet, 0, r, 2);
  link(r, 0, sw1, 0);
  link(sw1, 6, sw2, 0);
  link(sw1, 7, sw0, 0);
  mgmt.forEach((d, i) => link(d, 0, sw2, 1 + i));
  it.forEach((d, i) => link(d, 0, sw1, 1 + i));
  sek.forEach((d, i) => link(d, 0, sw0, 1 + i));
  // Eine Abteilung (Farbe) je Etage
  topo.notes = [
    areaAround(mgmt, t('examples.vlan.mgmt'), 'green'),
    areaAround(it, t('examples.ve.itArea'), 'blue'),
    areaAround(sek, t('examples.vlan.sek'), 'yellow'),
  ];
  const newSek = t('examples.ve.newSek');
  const newIt = t('examples.ve.newIt');
  /** Neuer PC (Musterlösung): Adresse, Gateway, Kabel zum Switch-Port und dessen VLAN */
  const place = (s: Topology, x: number, y: number, name: string, ip: string, sw: DeviceConfig, port: number, vlan: number) => {
    const d = createDevice('pc', x, y, s);
    d.name = name;
    Object.assign(d.ports[0], { ip, mask: '255.255.255.0' });
    d.gateway = ip.replace(/\.\d+$/, '.1');
    d.dhcpClient = false;
    s.devices.push(d);
    s.devices.find((x) => x.id === sw.id)!.ports[port].vlan = vlan;
    connect(s, { device: d.id, port: 0 }, { device: sw.id, port });
  };
  const addSek = (s: Topology) => place(s, 800, 90, newSek, '192.168.3.12', sw2, 3, 30);
  const addIt = (s: Topology) => place(s, 800, 770, newIt, '192.168.2.11', sw0, 3, 20);
  const hint = (key: string) => tDyn(`examples.ve.${key}`);
  /** Prüfregeln für den Sekretariats-PC im 2. OG bzw. den IT-PC im EG */
  const sekChecks = (): Check[] => [
    c({ type: 'link', a: newSek, b: sw2.id, points: 1, hint: hint('hLink') }),
    c({ type: 'ping', from: newSek, to: sek[0].id, expect: true, points: 3, hint: hint('hVlan') }),
    c({ type: 'ping', from: newSek, to: mgmt[0].id, expect: true, points: 1, hint: hint('hGw') }),
  ];
  const itChecks = (): Check[] => [
    c({ type: 'link', a: newIt, b: sw0.id, points: 1, hint: hint('hLink') }),
    c({ type: 'ping', from: newIt, to: it[1].id, expect: true, points: 3, hint: hint('hVlan') }),
    c({ type: 'ping', from: newIt, to: mgmt[0].id, expect: true, points: 1, hint: hint('hGw') }),
  ];
  const readonly = [inet, r, ...mgmt, ...it, ...sek].map((d) => d.id);
  return { topo, newSek, newIt, addSek, addIt, sekChecks, itChecks, readonly };
}

export function vlanExtensionFolder(): TaskFolder {
  const n = vlanExtensionNet();
  // Stände einmal berechnen: Die nächste Aufgabe startet genau mit der Lösung der vorigen
  const stage1 = n.topo;
  const stage2 = structuredClone(stage1);
  n.addSek(stage2);
  const stage3 = structuredClone(stage2);
  n.addIt(stage3);
  const make = (k: 1 | 2, start: Topology, solved: Topology, checks: Check[]): ExampleTask => {
    const task = emptyTask(start);
    task.title = tDyn(`examples.ve.t${k}.title`);
    task.text = tDyn(`examples.ve.t${k}.text`, { sek: n.newSek, it: n.newIt });
    task.checks = checks;
    // Neue Geräte des Startnetzes (Sekretariats-PC aus Aufgabe 1) bleiben änderbar; die übrigen sind gesperrt
    task.locks.readonly = n.readonly;
    task.locks.allowAdd = true;
    task.locks.allowDelete = false;
    return { task, solution: () => structuredClone(solved) };
  };
  return {
    title: t('examples.ve.title'),
    text: t('examples.ve.text'),
    tasks: [make(1, stage1, stage2, n.sekChecks()), make(2, stage2, stage3, n.itChecks())],
    chained: true,
  };
}

// ---------- Der Switch ----------
// Vier Aufgaben für Einsteiger: Hub, Switch, VLANs an einem Switch, VLANs über zwei Switches (Trunk).
// Jede Aufgabe hat ihr eigenes Netz. Verbindungen zählen erst, wenn die Schüler sie selbst getestet haben.

export function vlanBasicsFolder(): TaskFolder {
  const k = (n: number, key: string) => tDyn(`examples.vg.t${n}.${key}`);
  const make = (n: number, start: Topology, checks: CheckDraft[], solve: (s: Topology) => void, locks: { add: boolean; del: boolean }): ExampleTask => {
    const task = emptyTask(start);
    task.title = k(n, 'title');
    task.text = k(n, 'text');
    task.checks = checks.map(c);
    task.locks.allowAdd = locks.add;
    task.locks.allowDelete = locks.del;
    task.selfTest = true; // Pings zählen erst nach einem eigenen Test (ping oder Werkzeug „Paket“)
    return {
      task,
      solution: () => {
        const s = structuredClone(task.start);
        solve(s);
        return s;
      },
    };
  };
  const byId = (topo: Topology, id: string) => topo.devices.find((d) => d.id === id)!;
  const ping = (from: string, to: string, expect: boolean, points: number, hint: string): CheckDraft => ({ type: 'ping', from, to, expect, points, hint });
  const ips4 = ['192.168.1.10', '192.168.1.11', '192.168.1.12', '192.168.1.13'];

  // 1: Hub mit vier PCs, noch ohne Kabel und Adressen
  const hubNet = builder();
  const hub = hubNet.add('hub', 430, 130);
  const hubPcs = [0, 1, 2, 3].map((i) => hubNet.pc(130 + i * 200, 360, ''));
  const wireHub = (s: Topology) => {
    hubPcs.forEach((p, i) => {
      byId(s, p.id).ports[0].ip = ips4[i];
      byId(s, p.id).ports[0].mask = M24;
      connect(s, { device: p.id, port: 0 }, { device: hub.id, port: i });
    });
  };
  const [p0, p1, p2, p3] = hubPcs.map((p) => p.id);
  const t1 = make(
    1,
    hubNet.topo,
    [
      ...hubPcs.map((p): CheckDraft => ({ type: 'link', a: p.id, b: hub.id, points: 1, hint: k(1, 'hLink') })),
      ping(p0, p1, true, 2, k(1, 'hPing')),
      ping(p2, p3, true, 2, k(1, 'hPing')),
      ping(p3, p0, true, 2, k(1, 'hPing')),
    ],
    wireHub,
    { add: false, del: false },
  );

  // 2: Dasselbe Netz, dazu ein Switch. Der Hub wird durch den Switch ersetzt.
  const swStart = t1.solution();
  const sw = createDevice('switch', 700, 130, swStart);
  swStart.devices.push(sw);
  const t2 = make(
    2,
    swStart,
    [
      ...hubPcs.map((p): CheckDraft => ({ type: 'link', a: p.id, b: sw.id, points: 1, hint: k(2, 'hLink') })),
      ping(p0, p1, true, 2, k(2, 'hPing')),
      ping(p2, p3, true, 2, k(2, 'hPing')),
      ping(p1, p2, true, 2, k(2, 'hPing')),
    ],
    (s) => {
      s.devices = s.devices.filter((d) => d.id !== hub.id);
      s.links = s.links.filter((l) => l.a.device !== hub.id && l.b.device !== hub.id);
      hubPcs.forEach((p, i) => connect(s, { device: p.id, port: 0 }, { device: sw.id, port: i }));
    },
    { add: false, del: true },
  );

  // 3: Ein Switch, Verwaltung und Unterricht im selben IP-Netz. Trennung nur durch VLANs, danach kommt PC4 dazu.
  const v = builder();
  const vsw = v.add('switch', 480, 130);
  const vpcs = ips4.map((ip, i) => v.pc(150 + i * 220, 370, ip));
  vpcs.forEach((p, i) => v.link(p, 0, vsw, i));
  v.topo.notes = [areaAround(vpcs.slice(0, 2), k(3, 'areaAdmin'), 'green'), areaAround(vpcs.slice(2), k(3, 'areaTeach'), 'yellow')];
  const [a1, a2, u1, u2] = vpcs.map((p) => p.id);
  const NEW_PC = 'PC4';
  const t3 = make(
    3,
    v.topo,
    [
      ...[10, 10, 20, 20].map((vlan, port): CheckDraft => ({ type: 'config', device: vsw.id, field: 'portVlan', port, value: String(vlan), points: 1, hint: k(3, 'hVlan') })),
      ping(a1, a2, true, 1, k(3, 'hSame')),
      ping(u1, u2, true, 1, k(3, 'hSame')),
      ping(a1, u1, false, 2, k(3, 'hSep')),
      ping(u2, a2, false, 2, k(3, 'hSep')),
      { type: 'link', a: NEW_PC, b: vsw.id, points: 1, hint: k(3, 'hNew') },
      { type: 'config', device: vsw.id, field: 'portVlan', port: 4, value: '10', points: 1, hint: k(3, 'hNewVlan') },
      ping(NEW_PC, a1, true, 2, k(3, 'hNewVlan')),
      ping(NEW_PC, u1, false, 2, k(3, 'hNewVlan')),
    ],
    (s) => {
      const ssw = byId(s, vsw.id);
      [10, 10, 20, 20].forEach((vlan, i) => (ssw.ports[i].vlan = vlan));
      const d = createDevice('pc', 480, 560, s);
      d.name = NEW_PC;
      Object.assign(d.ports[0], { ip: '192.168.1.14', mask: M24 });
      s.devices.push(d);
      ssw.ports[4].vlan = 10;
      connect(s, { device: d.id, port: 0 }, { device: vsw.id, port: 4 });
    },
    { add: true, del: false },
  );

  // 4: Zwei Etagen, zwei Netze. Im EG ist alles eingerichtet, im OG fehlen VLANs und Adressen, dazwischen fehlt der Trunk.
  const e = builder();
  const swEg = e.add('switch', 260, 150, (d) => {
    d.name = k(4, 'swEg');
    d.ports[0].vlan = 10;
    d.ports[1].vlan = 20;
  });
  const swOg = e.add('switch', 700, 150, (d) => (d.name = k(4, 'swOg')));
  const named4 = (d: DeviceConfig, key: string) => named(d, k(4, key));
  const admEg = named4(e.pc(150, 380, '192.168.10.11'), 'admin1');
  const tchEg = named4(e.pc(370, 380, '192.168.20.11'), 'teach1');
  const admOg = named4(e.pc(590, 380, ''), 'admin2');
  const tchOg = named4(e.pc(810, 380, ''), 'teach2');
  e.link(admEg, 0, swEg, 0);
  e.link(tchEg, 0, swEg, 1);
  e.link(admOg, 0, swOg, 0);
  e.link(tchOg, 0, swOg, 1);
  e.topo.notes = [areaAround([swEg, admEg, tchEg], k(4, 'areaEg'), 'blue'), areaAround([swOg, admOg, tchOg], k(4, 'areaOg'), 'purple')];
  const TRUNK = 2; // Fa0/3: der erste freie Port, den das Werkzeug „Verbindung“ wählt
  const t4 = make(
    4,
    e.topo,
    [
      { type: 'config', device: swOg.id, field: 'portVlan', port: 0, value: '10', points: 1, hint: k(4, 'hAccess') },
      { type: 'config', device: swOg.id, field: 'portVlan', port: 1, value: '20', points: 1, hint: k(4, 'hAccess') },
      { type: 'link', a: swEg.id, b: swOg.id, points: 1, hint: k(4, 'hLink') },
      { type: 'config', device: swEg.id, field: 'portVlan', port: TRUNK, value: 'trunk', points: 1, hint: k(4, 'hTrunk') },
      { type: 'config', device: swOg.id, field: 'portVlan', port: TRUNK, value: 'trunk', points: 1, hint: k(4, 'hTrunk') },
      ping(admEg.id, admOg.id, true, 2, k(4, 'hPing')),
      ping(tchEg.id, tchOg.id, true, 2, k(4, 'hPing')),
      ping(admOg.id, admEg.id, true, 1, k(4, 'hPing')),
      { type: 'config', device: swEg.id, field: 'portVlan', port: TRUNK, value: 'trunk 10,20', points: 1, hint: k(4, 'hAllowed') },
      { type: 'config', device: swOg.id, field: 'portVlan', port: TRUNK, value: 'trunk 10,20', points: 1, hint: k(4, 'hAllowed') },
    ],
    (s) => {
      const og = byId(s, swOg.id);
      og.ports[0].vlan = 10;
      og.ports[1].vlan = 20;
      Object.assign(byId(s, admOg.id).ports[0], { ip: '192.168.10.12', mask: M24 });
      Object.assign(byId(s, tchOg.id).ports[0], { ip: '192.168.20.12', mask: M24 });
      for (const id of [swEg.id, swOg.id]) Object.assign(byId(s, id).ports[TRUNK], { mode: 'trunk', allowed: '10,20' });
      connect(s, { device: swEg.id, port: TRUNK }, { device: swOg.id, port: TRUNK });
    },
    { add: false, del: false },
  );

  return { title: t('examples.vg.title'), text: t('examples.vg.text'), tasks: [t1, t2, t3, t4] };
}

// ---------- Statisches Routing Schritt für Schritt ----------
// Vier Aufgaben: Router mit zwei Netzen, Standardgateway, erste statische Route (Hin- und Rückweg),
// drei Router mit Default-Route. Verbindungen zählen erst nach einem eigenen Test.

export function routingBasicsFolder(): TaskFolder {
  const k = (n: number, key: string) => tDyn(`examples.rg.t${n}.${key}`);
  const make = (n: number, start: Topology, checks: CheckDraft[], solve: (s: Topology) => void): ExampleTask => {
    const task = emptyTask(start);
    task.title = k(n, 'title');
    task.text = k(n, 'text');
    task.checks = checks.map(c);
    task.locks.allowAdd = false;
    task.locks.allowDelete = false;
    task.selfTest = true;
    return {
      task,
      solution: () => {
        const s = structuredClone(task.start);
        solve(s);
        return s;
      },
    };
  };
  const byId = (topo: Topology, id: string) => topo.devices.find((d) => d.id === id)!;
  const ping = (from: string, to: string, expect: boolean, points: number, hint: string): CheckDraft => ({ type: 'ping', from, to, expect, points, hint });
  const ipCheck = (dev: string, port: number, value: string, hint: string, field: 'ip' | 'mask' = 'ip'): CheckDraft => ({ type: 'config', device: dev, field, port, value, points: 1, hint });
  const netA = t('examples.rg.netA');
  const netB = t('examples.rg.netB');
  const netC = t('examples.rg.netC');
  const rName = (x: string) => `${t('examples.rg.router')} ${x}`;

  // 1 und 2: ein Router zwischen Netz A und Netz B. Am Anfang ohne Kabel, Adressen und Gateways.
  const one = builder();
  const router = one.add('router', 470, 110, (d) => (d.name = t('examples.rg.router')));
  const swA = one.add('switch', 250, 250, (d) => (d.name = 'Switch A'));
  const swB = one.add('switch', 690, 250, (d) => (d.name = 'Switch B'));
  const pA1 = named(one.pc(140, 430, '192.168.1.10'), 'PC A1');
  const pA2 = named(one.pc(360, 430, '192.168.1.11'), 'PC A2');
  const pB1 = named(one.pc(580, 430, '192.168.2.10'), 'PC B1');
  const pB2 = named(one.pc(800, 430, '192.168.2.11'), 'PC B2');
  [pA1, pA2].forEach((d, i) => one.link(d, 0, swA, i));
  [pB1, pB2].forEach((d, i) => one.link(d, 0, swB, i));
  one.topo.notes = [areaAround([swA, pA1, pA2], `${netA} 192.168.1.0/24`, 'green', 80), areaAround([swB, pB1, pB2], `${netB} 192.168.2.0/24`, 'purple', 80)];
  const t1 = make(
    1,
    one.topo,
    [
      { type: 'link', a: router.id, b: swA.id, points: 1, hint: k(1, 'hLink') },
      { type: 'link', a: router.id, b: swB.id, points: 1, hint: k(1, 'hLink') },
      ipCheck(router.id, 0, '192.168.1.1', k(1, 'hIp')),
      ipCheck(router.id, 0, M24, k(1, 'hIp'), 'mask'),
      ipCheck(router.id, 1, '192.168.2.1', k(1, 'hIp')),
      ipCheck(router.id, 1, M24, k(1, 'hIp'), 'mask'),
      ping(pA1.id, '192.168.1.1', true, 2, k(1, 'hPingRouter')),
      ping(pB1.id, '192.168.2.1', true, 2, k(1, 'hPingRouter')),
      ping(pA1.id, '192.168.2.1', false, 1, k(1, 'hPingFar')),
    ],
    (s) => {
      ifc(byId(s, router.id), 0, '192.168.1.1', M24);
      ifc(byId(s, router.id), 1, '192.168.2.1', M24);
      connect(s, { device: router.id, port: 0 }, { device: swA.id, port: 2 });
      connect(s, { device: router.id, port: 1 }, { device: swB.id, port: 2 });
    },
  );

  const gws: [DeviceConfig, string][] = [[pA1, '192.168.1.1'], [pA2, '192.168.1.1'], [pB1, '192.168.2.1'], [pB2, '192.168.2.1']];
  const t2 = make(
    2,
    t1.solution(),
    [
      ...gws.map(([d, gw]): CheckDraft => ({ type: 'config', device: d.id, field: 'gateway', port: 0, value: gw, points: 1, hint: k(2, 'hGw') })),
      ping(pA1.id, pB1.id, true, 2, k(2, 'hPing')),
      ping(pB2.id, pA2.id, true, 2, k(2, 'hPing')),
      ping(pA2.id, pB1.id, true, 1, k(2, 'hPing')),
    ],
    (s) => gws.forEach(([d, gw]) => (byId(s, d.id).gateway = gw)),
  );

  // 3: zwei Router, dazwischen ein Transfernetz 10.0.0.0/30. Adressen im Transfernetz und Routen fehlen.
  const two = builder();
  const ra = two.add('router', 300, 110, (d) => {
    d.name = rName('A');
    ifc(d, 0, '192.168.1.1', M24);
  });
  const rb = two.add('router', 660, 110, (d) => {
    d.name = rName('B');
    ifc(d, 0, '192.168.2.1', M24);
  });
  const sA = two.add('switch', 300, 260, (d) => (d.name = 'Switch A'));
  const sB = two.add('switch', 660, 260, (d) => (d.name = 'Switch B'));
  const pcA = named(two.pc(300, 430, '192.168.1.10', '192.168.1.1'), 'PC A');
  const pcB = named(two.pc(660, 430, '192.168.2.10', '192.168.2.1'), 'PC B');
  two.link(ra, 0, sA, 0);
  two.link(rb, 0, sB, 0);
  two.link(pcA, 0, sA, 1);
  two.link(pcB, 0, sB, 1);
  two.link(ra, 1, rb, 1);
  two.topo.notes = [areaAround([sA, pcA], `${netA} 192.168.1.0/24`, 'green', 110), areaAround([sB, pcB], `${netB} 192.168.2.0/24`, 'purple', 110)];
  const t3 = make(
    3,
    two.topo,
    [
      ipCheck(ra.id, 1, '10.0.0.1', k(3, 'hTransfer')),
      ipCheck(ra.id, 1, M30, k(3, 'hTransfer'), 'mask'),
      ipCheck(rb.id, 1, '10.0.0.2', k(3, 'hTransfer')),
      ipCheck(rb.id, 1, M30, k(3, 'hTransfer'), 'mask'),
      ping(pcA.id, '10.0.0.1', true, 1, k(3, 'hTransfer')),
      { type: 'config', device: ra.id, field: 'staticRoutes', port: 0, value: '192.168.2.0/24 10.0.0.2', points: 2, label: k(3, 'lRouteA'), hint: k(3, 'hRoute') },
      { type: 'config', device: rb.id, field: 'staticRoutes', port: 0, value: '192.168.1.0/24 10.0.0.1', points: 2, label: k(3, 'lRouteB'), hint: k(3, 'hBack') },
      ping(pcA.id, pcB.id, true, 2, k(3, 'hBack')),
      ping(pcB.id, pcA.id, true, 2, k(3, 'hBack')),
      ping(pcA.id, '10.0.0.2', true, 1, k(3, 'hBack')),
    ],
    (s) => {
      ifc(byId(s, ra.id), 1, '10.0.0.1', M30);
      ifc(byId(s, rb.id), 1, '10.0.0.2', M30);
      byId(s, ra.id).routes = [{ network: '192.168.2.0', mask: M24, nextHop: '10.0.0.2' }];
      byId(s, rb.id).routes = [{ network: '192.168.1.0', mask: M24, nextHop: '10.0.0.1' }];
    },
  );

  // 4: drei Router in einer Kette. Router B in der Mitte braucht zwei Routen, die Router am Rand je eine Default-Route.
  const three = builder();
  const r1 = three.add('router', 170, 110, (d) => {
    d.name = rName('A');
    ifc(d, 0, '192.168.1.1', M24);
    ifc(d, 1, '10.0.0.1', M30);
  });
  const r2 = three.add('router', 480, 110, (d) => {
    d.name = rName('B');
    ifc(d, 0, '192.168.2.1', M24);
    ifc(d, 1, '10.0.0.2', M30);
    ifc(d, 3, '10.0.0.5', M30);
  });
  const r3 = three.add('router', 790, 110, (d) => {
    d.name = rName('C');
    ifc(d, 0, '192.168.3.1', M24);
    ifc(d, 1, '10.0.0.6', M30);
  });
  const lan = (r: DeviceConfig, x: number, letter: string, n: number, type: DeviceType = 'pc') => {
    const sw = three.add('switch', x, 260, (d) => (d.name = `Switch ${letter}`));
    const h = three.add(type, x, 430, (d) => {
      d.name = `${type === 'server' ? 'Server' : 'PC'} ${letter}`;
      ifc(d, 0, `192.168.${n}.10`, M24);
      d.gateway = `192.168.${n}.1`;
      d.dhcpClient = false;
    });
    three.link(r, 0, sw, 0);
    three.link(h, 0, sw, 1);
    return [sw, h] as const;
  };
  const [s1, hA] = lan(r1, 170, 'A', 1);
  const [s2, hB] = lan(r2, 480, 'B', 2, 'server');
  const [s3, hC] = lan(r3, 790, 'C', 3);
  three.link(r1, 1, r2, 1);
  three.link(r2, 3, r3, 1);
  three.topo.notes = [
    areaAround([s1, hA], `${netA} 192.168.1.0/24`, 'green', 110),
    areaAround([s2, hB], `${netB} 192.168.2.0/24`, 'purple', 110),
    areaAround([s3, hC], `${netC} 192.168.3.0/24`, 'yellow', 110),
  ];
  const t4 = make(
    4,
    three.topo,
    [
      { type: 'config', device: r2.id, field: 'staticRoutes', port: 0, value: '192.168.1.0/24 10.0.0.1; 192.168.3.0/24 10.0.0.6', points: 3, label: k(4, 'lRoutesB'), hint: k(4, 'hRoutesB') },
      { type: 'config', device: r1.id, field: 'defaultRoute', port: 0, value: '10.0.0.2', points: 2, label: k(4, 'lDefaultA'), hint: k(4, 'hDefault') },
      { type: 'config', device: r3.id, field: 'defaultRoute', port: 0, value: '10.0.0.5', points: 2, label: k(4, 'lDefaultC'), hint: k(4, 'hDefault') },
      ping(hA.id, hB.id, true, 2, k(4, 'hPing')),
      ping(hA.id, hC.id, true, 2, k(4, 'hPing')),
      ping(hC.id, hB.id, true, 2, k(4, 'hPing')),
      ping(hA.id, '8.8.8.8', false, 1, k(4, 'hPing')),
    ],
    (s) => {
      byId(s, r2.id).routes = [
        { network: '192.168.1.0', mask: M24, nextHop: '10.0.0.1' },
        { network: '192.168.3.0', mask: M24, nextHop: '10.0.0.6' },
      ];
      setDefaultRoute(byId(s, r1.id), '10.0.0.2');
      setDefaultRoute(byId(s, r3.id), '10.0.0.5');
    },
  );

  return { title: t('examples.rg.title'), text: t('examples.rg.text'), tasks: [t1, t2, t3, t4] };
}

export const TASK_FOLDERS: TaskFolder[] = [
  /* @__PURE__ */ beginnerFolder(),
  /* @__PURE__ */ subnettingFolder(),
  /* @__PURE__ */ routingBasicsFolder(),
  /* @__PURE__ */ routingFolder(),
  /* @__PURE__ */ vlanBasicsFolder(),
  /* @__PURE__ */ vlanFolder(),
  /* @__PURE__ */ subnetPlanFolder(),
  /* @__PURE__ */ firewallFolder(),
  /* @__PURE__ */ firmennetzFolder(),
  /* @__PURE__ */ branchRoutingFolder(),
  /* @__PURE__ */ vlanExtensionFolder(),
  ...TEST_FOLDERS.map((f) => f()),
];
