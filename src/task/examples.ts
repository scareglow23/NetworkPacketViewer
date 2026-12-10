// Mitgelieferte Beispielaufgaben (mit Musterlösung für die Tests).
import { connect, createDevice, defaultFirewall, defaultPool6, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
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
  const off = (d: DeviceConfig) => {
    d.stp = false; // im Startnetz ist Spanning Tree aus
  };
  const s1 = add('switch', 430, 110, off);
  const s2 = add('switch', 230, 300, off);
  const s3 = add('switch', 630, 300, off);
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
    'Fällt die Verbindung zwischen Switch0 und Switch1 aus, ist Switch0 vom Netz abgeschnitten.',
    '',
    '1. Verbinde Switch0 zusätzlich mit Switch2 (redundante Verbindung). Dadurch entsteht eine Schleife!',
    '2. Schicke im Simulationsmodus ein Paket von PC0 an PC1 und beobachte, was mit dem ARP-Broadcast passiert.',
    '3. Schalte an allen drei Switches Spanning Tree ein (Konfiguration). Schon ein Switch ohne STP reicht für einen Sturm! Beobachte die LEDs: Ein Port wird blockiert (orange).',
    '4. Lösche zum Test eine Verbindung zwischen den Switches: Der blockierte Port springt ein. (Mit „Zurück“ machst du es rückgängig.)',
  ].join('\n');
  task.checks = [
    c({ type: 'link', a: s1.id, b: s3.id, points: 2, hint: 'Werkzeug „Verbindung“: Switch0 mit Switch2 verbinden.' }),
    c({ type: 'config', device: s1.id, field: 'stp', port: 0, value: 'true', points: 1, hint: 'Switch → Konfiguration → Spanning Tree aktiv.' }),
    c({ type: 'config', device: s2.id, field: 'stp', port: 0, value: 'true', points: 1 }),
    c({ type: 'config', device: s3.id, field: 'stp', port: 0, value: 'true', points: 1 }),
    c({ type: 'ping', from: pc1.id, to: pc2.id, expect: true, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      for (const d of t.devices) if (d.type === 'switch') d.stp = true;
      const a = byName(t, 'Switch0');
      const b = byName(t, 'Switch2');
      connect(t, { device: a.id, port: 1 }, { device: b.id, port: 0 });
      return t;
    },
  };
}

// ---------- 6: VLANs trennen ----------

function vlanSeparation(): ExampleTask {
  const { topo, add, link } = builder();
  const sw = add('switch', 430, 140);
  const pcs = [0, 1, 2, 3].map((i) =>
    add('pc', 160 + i * 180, 380, (d) => {
      d.ports[0].ip = `192.168.1.${10 + i}`;
    }),
  );
  pcs.forEach((pc, i) => link(pc, 0, sw, i));
  const task = emptyTask(topo);
  task.title = '6 · VLANs trennen';
  task.text = [
    'Alle vier PCs hängen am selben Switch und erreichen sich gegenseitig.',
    'Die Verwaltung (PC0, PC1) soll vom Schülernetz (PC2, PC3) getrennt werden – ohne zweiten Switch.',
    '',
    '1. Switch → Konfiguration → VLANs: Fa0/1 und Fa0/2 in VLAN 10, Fa0/3 und Fa0/4 in VLAN 20.',
    '2. Teste mit ping: Innerhalb eines VLANs klappt es, zwischen den VLANs nicht.',
    '3. Beobachte im Simulationsmodus, an welche Ports die ARP-Anfrage geflutet wird.',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 0, value: '10', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 1, value: '10', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 2, value: '20', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 3, value: '20', points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[1].id, expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[2].id, to: pcs[3].id, expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[2].id, expect: false, points: 2, hint: 'Verwaltung und Schülernetz müssen in verschiedenen VLANs sein.' }),
    c({ type: 'ping', from: pcs[3].id, to: pcs[1].id, expect: false, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const s = byName(t, 'Switch0');
      [10, 10, 20, 20].forEach((v, i) => (s.ports[i].vlan = v));
      return t;
    },
  };
}

// ---------- 7: Router-on-a-Stick ----------

function routerOnAStick(): ExampleTask {
  const { topo, add, link } = builder();
  const r = add('router', 430, 80);
  const sw = add('switch', 430, 230, (d) => {
    [10, 10, 20, 20].forEach((v, i) => (d.ports[i].vlan = v));
  });
  const ips = ['192.168.10.10', '192.168.10.11', '192.168.20.10', '192.168.20.11'];
  const pcs = ips.map((ip, i) =>
    add('pc', 160 + i * 180, 420, (d) => {
      d.ports[0].ip = ip;
      d.gateway = ip.replace(/\.\d+$/, '.1');
    }),
  );
  pcs.forEach((pc, i) => link(pc, 0, sw, i));
  link(r, 0, sw, 7);
  const task = emptyTask(topo);
  task.title = '7 · Router-on-a-Stick';
  task.text = [
    'VLAN 10 (192.168.10.0/24) und VLAN 20 (192.168.20.0/24) sind am Switch schon eingerichtet.',
    'Damit sich die VLANs erreichen, soll der Router über EIN Kabel zwischen ihnen routen.',
    '',
    '1. Switch: Port Fa0/8 (zum Router) als Trunk einstellen.',
    '2. Router → Konfiguration → Subinterfaces: Gi0/0.10 mit 192.168.10.1 und Gi0/0.20 mit 192.168.20.1 anlegen.',
    '3. Teste ping von PC0 (VLAN 10) zu PC2 (VLAN 20) und schau dir im PDU-Popup den 802.1Q-Tag auf dem Trunk an.',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 7, value: 'trunk', points: 2, hint: 'Zum Router müssen beide VLANs – also ein Trunk.' }),
    c({ type: 'ping', from: pcs[0].id, to: '192.168.10.1', expect: true, points: 1, hint: 'Hat der Router ein Subinterface für VLAN 10?' }),
    c({ type: 'ping', from: pcs[2].id, to: '192.168.20.1', expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[2].id, expect: true, points: 3, hint: 'Gateways der PCs = IP des Subinterfaces im jeweiligen VLAN.' }),
    c({ type: 'ping', from: pcs[3].id, to: pcs[1].id, expect: true, points: 2 }),
  ];
  task.locks.readonly = pcs.map((p) => p.id);
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      byName(t, 'Switch0').ports[7].mode = 'trunk';
      const rr = byName(t, 'Router0');
      for (const v of [10, 20]) {
        rr.ports.push({ name: `Gi0/0.${v}`, mac: rr.ports[0].mac, ip: `192.168.${v}.1`, mask: '255.255.255.0', parent: 0, vlan: v });
      }
      return t;
    },
  };
}

// ---------- 8: IPv6 mit SLAAC ----------

function ipv6Slaac(): ExampleTask {
  const { topo, add, link } = builder();
  topo.ipv6 = true;
  const r = add('router', 430, 80);
  const sw1 = add('switch', 230, 230);
  const sw2 = add('switch', 630, 230);
  const pc0 = add('pc', 130, 400);
  const nb0 = add('laptop', 330, 400);
  const pc1 = add('pc', 630, 400);
  link(r, 0, sw1, 0);
  link(r, 1, sw2, 0);
  link(pc0, 0, sw1, 1);
  link(nb0, 0, sw1, 2);
  link(pc1, 0, sw2, 1);
  const task = emptyTask(topo);
  task.title = '8 · IPv6 mit SLAAC';
  task.text = [
    'Das Netz soll IPv6 sprechen – ohne dass an den Endgeräten etwas eingetragen wird.',
    'Die Endgeräte stehen bei IPv6 auf „Automatisch“ und haben bisher nur eine Link-Local-Adresse (fe80::…).',
    '',
    '1. Router: Gi0/0 bekommt 2001:db8:1::1/64, Gi0/1 bekommt 2001:db8:2::1/64.',
    '2. An beiden Schnittstellen RA auf „SLAAC“ stellen.',
    '3. Beobachte im Simulationsmodus Router Solicitation und Router Advertisement – und wie die PCs',
    '   ihre Adresse aus Präfix + MAC (EUI-64) bilden. ipconfig zeigt das Ergebnis.',
    '4. Teste ping zwischen den Netzen mit den IPv6-Adressen.',
  ].join('\n');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'ip6', port: 0, value: '2001:db8:1::1/64', points: 1 }),
    c({ type: 'config', device: r.id, field: 'ip6', port: 1, value: '2001:db8:2::1/64', points: 1 }),
    c({ type: 'ping', from: pc0.id, to: '2001:db8:1::1', expect: true, points: 2, hint: 'Hat PC0 schon eine IPv6-Adresse? Ohne Router Advertisement kein SLAAC.' }),
    c({ type: 'ping', from: pc0.id, to: pc1.id, expect: true, points: 3, hint: 'Beide Router-Schnittstellen brauchen eine Adresse und eingeschaltete RAs.' }),
    c({ type: 'ping', from: nb0.id, to: pc1.id, expect: true, points: 2 }),
  ];
  task.locks.readonly = [pc0.id, nb0.id, pc1.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byName(t, 'Router0');
      Object.assign(rr.ports[0], { ip6: '2001:db8:1::1', prefix6: 64, ra: true });
      Object.assign(rr.ports[1], { ip6: '2001:db8:2::1', prefix6: 64, ra: true });
      return t;
    },
  };
}

// ---------- 9: IPv6 mit DHCPv6 und DNS ----------

function ipv6Dhcp(): ExampleTask {
  const { topo, add, link } = builder();
  topo.ipv6 = true;
  const r = add('router', 430, 80, (d) => {
    Object.assign(d.ports[0], { ip6: '2001:db8:1::1', prefix6: 64, ra: true });
  });
  const sw = add('switch', 430, 230);
  const srv = add('server', 230, 400, (d) => {
    d.name = 'Server0';
    d.ip6Mode = 'static';
    Object.assign(d.ports[0], { ip6: '2001:db8:1::10', prefix6: 64 });
    d.gateway6 = '2001:db8:1::1';
    d.services!.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '2001:db8:1::10' }] };
    d.services!.http = { enabled: true, page: '<h1>Schulserver</h1><p>Erreichbar über IPv6.</p>' };
  });
  const pc0 = add('pc', 430, 400);
  const nb0 = add('laptop', 630, 400);
  link(r, 0, sw, 0);
  link(srv, 0, sw, 1);
  link(pc0, 0, sw, 2);
  link(nb0, 0, sw, 3);
  const task = emptyTask(topo);
  task.title = '9 · IPv6 mit DHCPv6 und DNS';
  task.text = [
    'Das Netz läuft nur mit IPv6. Die Endgeräte bilden ihre Adresse bisher per SLAAC – einen DNS-Server kennen sie aber nicht. Deshalb soll ein DHCPv6-Server die Adressen und den DNS-Server verteilen.',
    '',
    '1. Server0: DHCPv6-Server einschalten – Präfix 2001:db8:1::/64, DNS-Server 2001:db8:1::10.',
    '2. Router: an Gi0/0 RA auf „DHCPv6 (Adresse)“ stellen (M-Flag). Alternativ reicht für den DNS-Server auch „SLAAC + DNS per DHCPv6“ (O-Flag) – probiere beides und vergleiche im Simulationsmodus.',
    '3. ipconfig an PC0 zeigt Adresse und DNS-Server. Öffne im Browser www.schule.lan.',
  ].join('\n');
  task.checks = [
    c({ type: 'dns', from: pc0.id, name: 'www.schule.lan', expectIp: '2001:db8:1::10', points: 3, hint: 'Kennt PC0 einen DNS-Server (IPv6)? Den bekommt er nur per DHCPv6 – RA-Flag am Router prüfen.' }),
    c({ type: 'http', from: nb0.id, url: 'www.schule.lan', contains: 'Schulserver', expect: true, points: 2 }),
    c({ type: 'ping', from: pc0.id, to: nb0.id, expect: true, points: 1 }),
  ];
  task.locks.readonly = [pc0.id, nb0.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byName(t, 'Router0');
      rr.ports[0].raMode = 'dhcp6';
      byName(t, 'Server0').services!.dhcp6 = { ...defaultPool6(), enabled: true, prefix: '2001:db8:1::', dns: '2001:db8:1::10' };
      return t;
    },
  };
}

// ---------- 10: Firewall ----------

function firewall(): ExampleTask {
  const { topo, add, link } = builder();
  const inet = add('internet', 430, 70);
  const r = add('router', 430, 220, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '192.168.2.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    d.gateway = '203.0.113.1';
    d.nat = true;
  });
  const sw = add('switch', 230, 360);
  const pc0 = add('pc', 130, 500, (d) => Object.assign(d, { gateway: '192.168.1.1', dns: '8.8.8.8' }));
  const nb0 = add('laptop', 330, 500, (d) => Object.assign(d, { gateway: '192.168.1.1', dns: '8.8.8.8' }));
  const srv = add('server', 630, 360, (d) => {
    d.name = 'Webserver';
    d.gateway = '192.168.2.1';
    d.services!.http = { enabled: true, page: '<h1>Schulserver</h1><p>Intranet</p>' };
  });
  pc0.ports[0].ip = '192.168.1.10';
  pc0.ports[0].mask = '255.255.255.0';
  nb0.ports[0].ip = '192.168.1.11';
  nb0.ports[0].mask = '255.255.255.0';
  srv.ports[0].ip = '192.168.2.10';
  srv.ports[0].mask = '255.255.255.0';
  link(inet, 0, r, 2);
  link(r, 0, sw, 0);
  link(pc0, 0, sw, 1);
  link(nb0, 0, sw, 2);
  link(r, 1, srv, 0);
  const task = emptyTask(topo);
  task.title = '10 · Firewall';
  task.text = [
    'Der Webserver steht in einem eigenen Netz (192.168.2.0/24). Aus dem Schülernetz soll nur noch die Webseite erreichbar sein – alles andere zum Server wird gesperrt.',
    '',
    '1. Schalte am Router die Firewall ein.',
    '2. Erlaube TCP Port 80 zum Webserver 192.168.2.10 und sperre danach jeden anderen Verkehr zum Netz 192.168.2.0/24. Die Reihenfolge der Regeln ist wichtig!',
    '3. Das Internet soll weiterhin funktionieren.',
    '4. Beobachte im Simulationsmodus, wo ein gesperrtes Paket verworfen wird (OSI-Ansicht am Router).',
  ].join('\n');
  task.checks = [
    c({ type: 'http', from: pc0.id, url: '192.168.2.10', contains: 'Schulserver', expect: true, points: 2, hint: 'Die Regel „erlauben TCP Port 80“ muss vor der Sperre stehen.' }),
    c({ type: 'ping', from: pc0.id, to: srv.id, expect: false, points: 2, hint: 'Ping (ICMP) zum Server muss gesperrt sein.' }),
    c({ type: 'ping', from: nb0.id, to: srv.id, expect: false, points: 1 }),
    c({ type: 'http', from: nb0.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: 'Sperrt eine Regel zu viel? Nur das Netz 192.168.2.0/24 soll gesperrt werden.' }),
  ];
  task.locks.readonly = [pc0.id, nb0.id, srv.id, inet.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      byName(t, 'Router0').firewall = {
        ...defaultFirewall(),
        enabled: true,
        rules: [
          { action: 'allow', proto: 'tcp', src: 'any', dst: '192.168.2.10', port: '80', iface: 'any' },
          { action: 'deny', proto: 'any', src: 'any', dst: '192.168.2.0/24', port: '', iface: 'any' },
        ],
      };
      return t;
    },
  };
}

export const EXAMPLE_TASKS: ExampleTask[] = [
  firstNetwork(),
  dhcpDns(),
  internet(),
  dhcpRelay(),
  stpRedundancy(),
  vlanSeparation(),
  routerOnAStick(),
  ipv6Slaac(),
  ipv6Dhcp(),
  firewall(),
];
