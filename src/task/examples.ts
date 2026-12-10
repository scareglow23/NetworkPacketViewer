// Mitgelieferte Beispielaufgaben (mit Musterlösung für die Tests).
import { connect, createDevice, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
import { createExample } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft, type Task } from '../model/task';

export interface ExampleTask {
  task: Task;
  solution: () => Topology;
}

function builder() {
  const topo: Topology = { devices: [], links: [] };
  const add = (type: DeviceType, x: number, y: number, setup?: (d: DeviceConfig) => void) => {
    const d = createDevice(type, x, y, topo);
    setup?.(d);
    topo.devices.push(d);
    return d;
  };
  const link = (a: DeviceConfig, pa: number, b: DeviceConfig, pb: number) =>
    connect(topo, { device: a.id, port: pa }, { device: b.id, port: pb });
  return { topo, add, link };
}

const byName = (t: Topology, n: string) => {
  const d = t.devices.find((x) => x.name === n);
  if (!d) throw new Error(`Gerät ${n} fehlt`);
  return d;
};

const c = (x: CheckDraft): Check => ({ ...x, id: newId() }) as Check;

// ---------- 1: Erstes Netzwerk ----------

function firstNetwork(): ExampleTask {
  const { topo, add } = builder();
  const sw = add('switch', 400, 160);
  const pc0 = add('pc', 260, 340);
  const pc1 = add('pc', 540, 340);
  const task = emptyTask(topo);
  task.title = '1 · Erstes Netzwerk';
  task.text = [
    'Baue ein kleines Netzwerk aus zwei PCs und einem Switch.',
    '',
    '1. Verbinde beide PCs mit dem Switch (Werkzeug „Kabel“).',
    '2. Gib beiden PCs eine IP-Adresse aus dem Netz 192.168.10.0/24 (Subnetzmaske 255.255.255.0).',
    '3. Teste mit „ping“ in der Eingabeaufforderung, ob sich die PCs erreichen.',
    '',
    'Tipp: Die Adressen müssen sich unterscheiden, aber im selben Netz liegen.',
  ].join('\n');
  task.checks = [
    c({ type: 'link', a: pc0.id, b: sw.id, points: 1, hint: 'Ist PC0 per Kabel mit dem Switch verbunden?' }),
    c({ type: 'link', a: pc1.id, b: sw.id, points: 1, hint: 'Ist PC1 per Kabel mit dem Switch verbunden?' }),
    c({ type: 'ping', from: pc0.id, to: pc1.id, expect: true, points: 2, hint: 'Liegen beide IP-Adressen im selben Netz? Ist die Subnetzmaske richtig?' }),
    c({ type: 'ping', from: pc1.id, to: pc0.id, expect: true, points: 2 }),
  ];
  task.locks.allowAdd = true;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const s = byName(t, 'Switch0');
      const a = byName(t, 'PC0');
      const b = byName(t, 'PC1');
      a.ports[0].ip = '192.168.10.1';
      b.ports[0].ip = '192.168.10.2';
      connect(t, { device: a.id, port: 0 }, { device: s.id, port: 0 });
      connect(t, { device: b.id, port: 0 }, { device: s.id, port: 1 });
      return t;
    },
  };
}

// ---------- 2: DHCP und DNS ----------

function dhcpDns(): ExampleTask {
  const { topo, add, link } = builder();
  const r = add('router', 420, 90, (d) => {
    d.ports[0].ip = '192.168.1.1';
  });
  const sw = add('switch', 420, 230);
  const srv = add('server', 700, 380, (d) => {
    if (d.services) d.services.http.page = '<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>Schulserver</h1>\n  <p>Geschafft – DNS und HTTP funktionieren!</p>\n</body></html>';
  });
  const nb = add('laptop', 260, 400, (d) => {
    d.dhcpClient = true;
  });
  const ph = add('phone', 470, 420, (d) => {
    d.dhcpClient = true;
  });
  link(r, 0, sw, 0);
  link(sw, 1, srv, 0);
  link(sw, 2, nb, 0);
  link(sw, 3, ph, 0);

  const task = emptyTask(topo);
  task.title = '2 · DHCP und DNS';
  task.text = [
    'Notebook und Handy sollen automatisch eine Adresse bekommen und den Schulserver über seinen Namen erreichen.',
    '',
    '1. Server: statische IP 192.168.1.10 / 255.255.255.0, Gateway 192.168.1.1.',
    '2. Router: DHCP-Server aktivieren (Start 192.168.1.100, 50 Adressen, Gateway 192.168.1.1, DNS 192.168.1.10).',
    '3. Server → Dienste: DNS-Server aktivieren mit dem Eintrag „www.schule.lan 192.168.1.10“.',
    '4. Öffne auf dem Notebook im Browser www.schule.lan.',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: srv.id, field: 'ip', port: 0, value: '192.168.1.10', points: 1 }),
    c({ type: 'config', device: r.id, field: 'dhcpServer', port: 0, value: 'true', points: 1, hint: 'Router → Konfiguration → DHCP-Server „aktiv“' }),
    c({ type: 'dhcp', device: nb.id, network: '192.168.1.0/24', points: 2, hint: 'Liegt die Start-Adresse des Pools im Netz des Routers?' }),
    c({ type: 'dhcp', device: ph.id, network: '192.168.1.0/24', points: 1 }),
    c({ type: 'config', device: srv.id, field: 'dnsServer', port: 0, value: 'true', points: 1 }),
    c({ type: 'dns', from: nb.id, name: 'www.schule.lan', expectIp: '192.168.1.10', points: 2, hint: 'Verteilt der DHCP-Server die richtige DNS-Adresse? Stimmt der DNS-Eintrag?' }),
    c({ type: 'http', from: nb.id, url: 'www.schule.lan', contains: 'Schulserver', expect: true, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const s = byName(t, 'Server0');
      s.ports[0].ip = '192.168.1.10';
      s.gateway = '192.168.1.1';
      if (s.services) s.services.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
      const rr = byName(t, 'Router0');
      rr.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '192.168.1.10' };
      return t;
    },
  };
}

// ---------- 3: Ab ins Internet ----------

function internet(): ExampleTask {
  const topo = createExample();
  const r = byName(topo, 'Router0');
  r.ports[2].ip = '';
  r.gateway = '';
  r.nat = false;
  const task = emptyTask(topo);
  const pc = byName(topo, 'PC0');
  const nb = byName(topo, 'Notebook0');
  const srv = byName(topo, 'Server0');
  const inet = byName(topo, 'Internet');
  task.title = '3 · Ab ins Internet';
  task.text = [
    'Das Schulnetz funktioniert intern, aber niemand kommt ins Internet.',
    '',
    'Der Provider hat euch folgende Daten gegeben:',
    '  WAN-Adresse: 203.0.113.2 / 255.255.255.0',
    '  Gateway des Providers: 203.0.113.1',
    '',
    'Konfiguriere den WAN-Port des Routers, die Default-Route und NAT.',
    'Prüfe mit „tracert www.example.com“, welchen Weg die Pakete nehmen.',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'ip', port: 2, value: '203.0.113.2', points: 1 }),
    c({ type: 'config', device: r.id, field: 'defaultRoute', port: 0, value: '203.0.113.1', points: 1 }),
    c({ type: 'ping', from: pc.id, to: inet.id, expect: true, points: 2, hint: 'Ohne NAT kommen die Antworten nicht zurück – private Adressen werden im Internet nicht geroutet.' }),
    c({ type: 'http', from: pc.id, url: 'www.example.com', contains: '', expect: true, points: 2 }),
    c({ type: 'ping', from: nb.id, to: 'www.beispiel.de', expect: true, points: 2 }),
    c({ type: 'ping', from: pc.id, to: srv.id, expect: true, points: 1, hint: 'Das interne Netz muss weiterhin funktionieren.' }),
  ];
  task.locks.readonly = [inet.id, srv.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byName(t, 'Router0');
      rr.ports[2].ip = '203.0.113.2';
      rr.ports[2].mask = '255.255.255.0';
      rr.gateway = '203.0.113.1';
      rr.nat = true;
      return t;
    },
  };
}

// ---------- 4: DHCP-Relay ----------

/** Zwei Netze an einem Router; der DHCP-Server steht im Netz A, die Clients im Netz B. */
export function relayTopology(): Topology {
  const { topo, add, link } = builder();
  const r = add('router', 430, 90, (d) => {
    d.ports[0].ip = '192.168.1.1';
    d.ports[1].ip = '192.168.2.1';
  });
  const swA = add('switch', 220, 240);
  const swB = add('switch', 640, 240);
  add('server', 120, 420, (d) => {
    d.ports[0].ip = '192.168.1.10';
    d.gateway = '192.168.1.1';
    d.dns = '192.168.1.10';
    if (d.services) {
      // Zwei Bereiche: Verwaltung (eigenes Netz) und Klassenzimmer (hinter dem Relay)
      d.services.dhcp = { name: 'Verwaltung', enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '192.168.1.10' };
      d.services.dhcpExtra = [
        { name: 'Klassenzimmer', enabled: true, start: '192.168.2.100', count: 50, mask: '255.255.255.0', gateway: '192.168.2.1', dns: '192.168.1.10' },
      ];
      d.services.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
    }
  });
  add('pc', 320, 430, (d) => {
    d.ports[0].ip = '192.168.1.20';
    d.gateway = '192.168.1.1';
    d.dns = '192.168.1.10';
  });
  add('laptop', 560, 430, (d) => {
    d.dhcpClient = true;
  });
  add('phone', 740, 430, (d) => {
    d.dhcpClient = true;
  });
  const [srv, pc, nb, ph] = topo.devices.slice(3);
  link(r, 0, swA, 0);
  link(r, 1, swB, 0);
  link(swA, 1, srv, 0);
  link(swA, 2, pc, 0);
  link(swB, 1, nb, 0);
  link(swB, 2, ph, 0);
  return topo;
}

function dhcpRelay(): ExampleTask {
  const topo = relayTopology();
  const r = byName(topo, 'Router0');
  const srv = byName(topo, 'Server0');
  const nb = byName(topo, 'Notebook0');
  const ph = byName(topo, 'Handy0');
  const task = emptyTask(topo);
  task.title = '4 · DHCP-Relay';
  task.text = [
    'Die Schule hat zwei Netze: Verwaltung (192.168.1.0/24) und Klassenzimmer (192.168.2.0/24).',
    'Der DHCP-Server steht in der Verwaltung und hat zwei Bereiche: „Verwaltung“ und „Klassenzimmer“ (siehe Server → Dienste).',
    'Trotzdem bekommen Notebook und Handy nur APIPA-Adressen (169.254.x.x).',
    '',
    '1. Finde heraus, warum die DHCP-Anfragen nicht beim Server ankommen.',
    '2. Schalte am Router an der richtigen Schnittstelle das DHCP-Relay ein.',
    '3. Fordere auf Notebook und Handy neu an (ipconfig /renew) und verfolge im',
    '   Simulationsmodus, wie DISCOVER und OFFER über den Router laufen (GIADDR!).',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'dhcpRelay', port: 1, value: '192.168.1.10', points: 2, hint: 'Router → Konfiguration → DHCP-Relay: an der Schnittstelle zum Klassenzimmer-Netz' }),
    c({ type: 'dhcp', device: nb.id, network: '192.168.2.0/24', points: 3, hint: 'DHCP-Broadcasts überqueren keinen Router – dafür braucht es das Relay (ip helper-address).' }),
    c({ type: 'dhcp', device: ph.id, network: '192.168.2.0/24', points: 2 }),
    c({ type: 'ping', from: nb.id, to: srv.id, expect: true, points: 2 }),
    c({ type: 'http', from: ph.id, url: 'www.schule.lan', contains: '', expect: true, points: 1 }),
  ];
  task.locks.readonly = [srv.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byName(t, 'Router0');
      rr.ports[1].relay = true;
      rr.ports[1].helper = '192.168.1.10';
      return t;
    },
  };
}

// ---------- 5: Redundanz mit Spanning Tree ----------

function stpRedundancy(): ExampleTask {
  const { topo, add, link } = builder();
  const s1 = add('switch', 430, 110);
  const s2 = add('switch', 230, 300, (d) => {
    d.stpPriority = 24576; // im Startnetz ist Switch1 die Root-Bridge
  });
  const s3 = add('switch', 630, 300);
  const pc1 = add('pc', 230, 470, (d) => {
    d.ports[0].ip = '10.0.0.1';
  });
  const pc2 = add('pc', 630, 470, (d) => {
    d.ports[0].ip = '10.0.0.2';
  });
  link(s1, 0, s2, 0);
  link(s2, 1, s3, 1);
  link(s2, 2, pc1, 0);
  link(s3, 2, pc2, 0);
  const task = emptyTask(topo);
  task.title = '5 · Redundanz mit Spanning Tree';
  task.text = [
    'Fällt das Kabel zwischen Switch0 und Switch1 aus, ist Switch0 vom Netz abgeschnitten.',
    '',
    '1. Verbinde Switch0 zusätzlich mit Switch2 (redundantes Kabel). Dadurch entsteht eine Schleife!',
    '2. Beobachte die LEDs: Spanning Tree blockiert einen Port (orange). Schau im Reiter „Status“ der Switches nach Rolle und Zustand.',
    '3. Aktuell ist Switch1 die Root-Bridge (Priorität 24576). Switch0 soll Root werden – stelle seine Bridge-Priorität passend ein.',
    '4. Lösche zum Test ein Kabel zwischen den Switches: Der blockierte Port springt ein. (Mit „Zurück“ machst du es rückgängig.)',
  ].join('\n');
  task.checks = [
    c({ type: 'link', a: s1.id, b: s3.id, points: 2, hint: 'Werkzeug „Kabel“: Switch0 mit Switch2 verbinden.' }),
    c({ type: 'config', device: s1.id, field: 'stpRoot', port: 0, value: 'true', points: 3, hint: 'Die kleinste Bridge-ID gewinnt: Switch0 → Konfiguration → Bridge-Priorität kleiner als 24576 wählen.' }),
    c({ type: 'ping', from: pc1.id, to: pc2.id, expect: true, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const a = byName(t, 'Switch0');
      const b = byName(t, 'Switch2');
      a.stpPriority = 4096;
      connect(t, { device: a.id, port: 1 }, { device: b.id, port: 0 });
      return t;
    },
  };
}

export const EXAMPLE_TASKS: ExampleTask[] = [firstNetwork(), dhcpDns(), internet(), dhcpRelay(), stpRedundancy()];
