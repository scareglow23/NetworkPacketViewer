// Aufgabenordner: zusammenhängende Aufgaben, die aufeinander aufbauen.
// Jede Aufgabe startet mit dem Netz, in dem die vorige gelöst ist – alles andere ist schon vorbereitet.
import { createFirmennetzDemo } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft } from '../model/task';
import { connect, createDevice, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
import type { ExampleTask } from './examples';
import { t, tDyn } from '../i18n';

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
  const pc = (x: number, y: number, ip: string, gateway = '', dns = '') =>
    add('pc', x, y, (d) => {
      d.ports[0].ip = ip;
      d.ports[0].mask = '255.255.255.0';
      d.gateway = gateway;
      d.dns = dns;
    });
  return { topo, add, link, pc };
}

export function beginnerFolder(): TaskFolder {
  const k = (n: number, key: string) => tDyn(`examples.fe.t${n}.${key}`);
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
  const pings = (pairs: [DeviceConfig, DeviceConfig][], n: number, expect = true): CheckDraft[] =>
    pairs.map(([a, b]) => ({ type: 'ping', from: a.id, to: b.id, expect, points: 2, hint: k(n, 'hint') }));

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

export const TASK_FOLDERS: TaskFolder[] = [/* @__PURE__ */ firmennetzFolder(), /* @__PURE__ */ beginnerFolder()];
