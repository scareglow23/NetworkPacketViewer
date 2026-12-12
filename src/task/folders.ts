// Aufgabenordner: zusammenhängende Aufgaben, die aufeinander aufbauen.
// Jede Aufgabe startet mit dem Netz, in dem die vorige gelöst ist – alles andere ist schon vorbereitet.
import { createFirmennetzDemo } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft } from '../model/task';
import type { DeviceConfig, Topology } from '../model/topology';
import type { ExampleTask } from './examples';
import { t, tDyn } from '../i18n';

export interface TaskFolder {
  title: string;
  text: string;
  tasks: ExampleTask[];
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

function firmennetzFolder(): TaskFolder {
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

  return { title: t('examples.ft.title'), text: t('examples.ft.text'), tasks: [t1, t2, t3, t4, t5] };
}

export const TASK_FOLDERS: TaskFolder[] = [firmennetzFolder()];
