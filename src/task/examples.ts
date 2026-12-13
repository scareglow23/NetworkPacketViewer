// Mitgelieferte Beispielaufgaben (mit Musterlösung für die Tests).
import { areaAround, connect, createDevice, defaultFirewall, defaultPool6, setDefaultRoute, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
import { createExample, createNatDemo, NAT_SERVER_HOST } from '../model/example';
import { emptyTask, newId, type Check, type CheckDraft, type Task } from '../model/task';
import { t } from '../i18n';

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

/** n-tes Gerät eines Typs (Reihenfolge der Erzeugung) – unabhängig von den sprachabhängigen Gerätenamen */
const byType = (topo: Topology, type: DeviceType, n = 0) => {
  const d = topo.devices.filter((x) => x.type === type)[n];
  if (!d) throw new Error(t('examples.deviceMissing', { name: `${type}${n}` }));
  return d;
};

const c = (x: CheckDraft): Check => ({ ...x, id: newId() }) as Check;

// ---------- 1: Erstes Netzwerk ----------

// Leeres Startnetz: Die Schüler platzieren die Geräte selbst. Die Regeln sprechen die Geräte deshalb über
// ihre automatischen Namen an (PC0, PC1, Switch0 – in beiden Sprachen gleich).
export function firstNetwork(): ExampleTask {
  const task = emptyTask({ devices: [], links: [] });
  task.title = t('examples.t1.title');
  task.text = t('examples.t1.text');
  task.checks = [
    c({ type: 'devices', deviceType: 'pc', min: 2, points: 1, hint: t('examples.t1.h0') }),
    c({ type: 'devices', deviceType: 'switch', min: 1, points: 1, hint: t('examples.t1.h0') }),
    c({ type: 'link', a: 'PC0', b: 'Switch0', points: 1, hint: t('examples.t1.h1') }),
    c({ type: 'link', a: 'PC1', b: 'Switch0', points: 1, hint: t('examples.t1.h2') }),
    c({ type: 'ping', from: 'PC0', to: 'PC1', expect: true, points: 2, hint: t('examples.t1.h3') }),
    c({ type: 'ping', from: 'PC1', to: 'PC0', expect: true, points: 2 }),
  ];
  return {
    task,
    solution: () => {
      const { topo, add, link } = builder();
      const s = add('switch', 400, 160);
      const a = add('pc', 260, 340, (d) => (d.ports[0].ip = '192.168.10.1'));
      const b = add('pc', 540, 340, (d) => (d.ports[0].ip = '192.168.10.2'));
      link(a, 0, s, 0);
      link(b, 0, s, 1);
      return topo;
    },
  };
}

// ---------- 2: DHCP ----------

export function dhcp(): ExampleTask {
  const { topo, add, link } = builder();
  const r = add('router', 420, 90, (d) => {
    d.ports[0].ip = '192.168.1.1';
  });
  const sw = add('switch', 420, 230);
  const pc = add('pc', 200, 400);
  const nb = add('laptop', 420, 420, (d) => {
    d.dhcpClient = true;
  });
  const ph = add('phone', 640, 400, (d) => {
    d.dhcpClient = true;
  });
  link(r, 0, sw, 0);
  link(sw, 1, pc, 0);
  link(sw, 2, nb, 0);
  link(sw, 3, ph, 0);

  const task = emptyTask(topo);
  task.title = t('examples.t2.title');
  task.text = t('examples.t2.text');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'dhcpServer', port: 0, value: 'true', points: 1, hint: t('examples.t2.h1') }),
    c({ type: 'dhcp', device: nb.id, network: '192.168.1.0/24', points: 2, hint: t('examples.t2.h2') }),
    c({ type: 'dhcp', device: ph.id, network: '192.168.1.0/24', points: 1 }),
    c({ type: 'config', device: pc.id, field: 'dhcpClient', port: 0, value: 'true', points: 1, hint: t('examples.t2.h3') }),
    c({ type: 'dhcp', device: pc.id, network: '192.168.1.0/24', points: 1 }),
    c({ type: 'ping', from: nb.id, to: pc.id, expect: true, points: 2, hint: t('examples.t2.h4') }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      byType(t, 'router', 0).dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '' };
      byType(t, 'pc', 0).dhcpClient = true;
      return t;
    },
  };
}

// ---------- 3: DNS ----------

export function dns(): ExampleTask {
  const { topo, add, link } = builder();
  const r = add('router', 420, 90, (d) => {
    d.ports[0].ip = '192.168.1.1';
    d.dhcpPool = { enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '' };
  });
  const sw = add('switch', 420, 230);
  const srv = add('server', 700, 380, (d) => {
    d.ports[0].ip = '192.168.1.10';
    d.gateway = '192.168.1.1';
    if (d.services) d.services.http.page = `<!doctype html>\n<html><body style="font-family:sans-serif">\n  <h1>${t('examples.schoolServer')}</h1>\n  <p>${t('examples.t3.page')}</p>\n</body></html>`;
  });
  const nb = add('laptop', 420, 420, (d) => {
    d.dhcpClient = true;
  });
  const pc = add('pc', 160, 380, (d) => {
    d.ports[0].ip = '192.168.1.20';
    d.gateway = '192.168.1.1';
  });
  link(r, 0, sw, 0);
  link(sw, 1, srv, 0);
  link(sw, 2, nb, 0);
  link(sw, 3, pc, 0);

  const task = emptyTask(topo);
  task.title = t('examples.t3.title');
  task.text = t('examples.t3.text');
  task.checks = [
    c({ type: 'config', device: srv.id, field: 'dnsServer', port: 0, value: 'true', points: 1, hint: t('examples.t3.h1') }),
    c({ type: 'dns', from: nb.id, name: 'www.schule.lan', expectIp: '192.168.1.10', points: 2, hint: t('examples.t3.h2') }),
    c({ type: 'config', device: pc.id, field: 'dns', port: 0, value: '192.168.1.10', points: 1, hint: t('examples.t3.h3') }),
    c({ type: 'dns', from: pc.id, name: 'www.schule.lan', expectIp: '192.168.1.10', points: 1 }),
    c({ type: 'http', from: nb.id, url: 'www.schule.lan', contains: t('examples.schoolServer'), expect: true, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const s = byType(t, 'server', 0);
      if (s.services) s.services.dns = { enabled: true, records: [{ name: 'www.schule.lan', ip: '192.168.1.10' }] };
      byType(t, 'router', 0).dhcpPool!.dns = '192.168.1.10';
      byType(t, 'pc', 0).dns = '192.168.1.10';
      return t;
    },
  };
}

// ---------- 4: Ab ins Internet ----------

export function internet(): ExampleTask {
  const topo = createExample();
  const r = byType(topo, 'router', 0);
  r.ports[2].ip = '';
  setDefaultRoute(r, '');
  r.nat = false;
  const task = emptyTask(topo);
  const pc = byType(topo, 'pc', 0);
  const nb = byType(topo, 'laptop', 0);
  const srv = byType(topo, 'server', 0);
  const inet = byType(topo, 'internet', 0);
  // Transfernetz zum Provider: /30 – genau zwei Adressen, .1 für den Provider, .2 für den Router
  inet.ports[0].mask = '255.255.255.252';
  task.start = structuredClone(topo);
  task.title = t('examples.t4.title');
  task.text = t('examples.t4.text');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'ip', port: 2, value: '203.0.113.2', points: 1 }),
    c({ type: 'config', device: r.id, field: 'mask', port: 2, value: '255.255.255.252', points: 1, hint: t('examples.t4.h3') }),
    c({ type: 'config', device: r.id, field: 'defaultRoute', port: 0, value: '203.0.113.1', points: 1 }),
    c({ type: 'ping', from: pc.id, to: inet.id, expect: true, points: 2, hint: t('examples.t4.h1') }),
    c({ type: 'http', from: pc.id, url: 'www.example.com', contains: '', expect: true, points: 2 }),
    c({ type: 'ping', from: nb.id, to: 'www.beispiel.de', expect: true, points: 2 }),
    c({ type: 'ping', from: pc.id, to: srv.id, expect: true, points: 1, hint: t('examples.t4.h2') }),
  ];
  task.locks.readonly = [inet.id, srv.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byType(t, 'router', 0);
      rr.ports[2].ip = '203.0.113.2';
      rr.ports[2].mask = '255.255.255.252';
      setDefaultRoute(rr, '203.0.113.1');
      rr.nat = true;
      return t;
    },
  };
}

// ---------- 5: DHCP-Relay ----------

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
      d.services.dhcp = { name: t('examples.t5.office'), enabled: true, start: '192.168.1.100', count: 50, mask: '255.255.255.0', gateway: '192.168.1.1', dns: '192.168.1.10' };
      d.services.dhcpExtra = [
        { name: t('examples.t5.classroom'), enabled: true, start: '192.168.2.100', count: 50, mask: '255.255.255.0', gateway: '192.168.2.1', dns: '192.168.1.10' },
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

export function dhcpRelay(): ExampleTask {
  const topo = relayTopology();
  const r = byType(topo, 'router', 0);
  const srv = byType(topo, 'server', 0);
  const nb = byType(topo, 'laptop', 0);
  const ph = byType(topo, 'phone', 0);
  const task = emptyTask(topo);
  task.title = t('examples.t5.title');
  task.text = t('examples.t5.text');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'dhcpRelay', port: 1, value: '192.168.1.10', points: 2, hint: t('examples.t5.h1') }),
    c({ type: 'dhcp', device: nb.id, network: '192.168.2.0/24', points: 3, hint: t('examples.t5.h2') }),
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
      const rr = byType(t, 'router', 0);
      rr.ports[1].relay = true;
      rr.ports[1].helper = '192.168.1.10';
      return t;
    },
  };
}

// ---------- 6: Redundanz mit Spanning Tree ----------

export function stpRedundancy(): ExampleTask {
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
  task.title = t('examples.t6.title');
  task.text = t('examples.t6.text');
  task.checks = [
    c({ type: 'link', a: s1.id, b: s3.id, points: 2, hint: t('examples.t6.h1') }),
    c({ type: 'config', device: s1.id, field: 'stp', port: 0, value: 'true', points: 1, hint: t('examples.t6.h2') }),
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
      const a = byType(t, 'switch', 0);
      const b = byType(t, 'switch', 2);
      connect(t, { device: a.id, port: 1 }, { device: b.id, port: 0 });
      return t;
    },
  };
}

// ---------- 7: VLANs trennen ----------

export function vlanSeparation(): ExampleTask {
  const { topo, add, link } = builder();
  const sw = add('switch', 430, 140);
  const pcs = [0, 1, 2, 3].map((i) =>
    add('pc', 160 + i * 180, 380, (d) => {
      d.ports[0].ip = `192.168.1.${10 + i}`;
    }),
  );
  pcs.forEach((pc, i) => link(pc, 0, sw, i));
  const task = emptyTask(topo);
  task.title = t('examples.t7.title');
  task.text = t('examples.t7.text');
  task.checks = [
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 0, value: '10', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 1, value: '10', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 2, value: '20', points: 1 }),
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 3, value: '20', points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[1].id, expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[2].id, to: pcs[3].id, expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[2].id, expect: false, points: 2, hint: t('examples.t7.h1') }),
    c({ type: 'ping', from: pcs[3].id, to: pcs[1].id, expect: false, points: 2 }),
  ];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const s = byType(t, 'switch', 0);
      [10, 10, 20, 20].forEach((v, i) => (s.ports[i].vlan = v));
      return t;
    },
  };
}

// ---------- 8: Router-on-a-Stick ----------

export function routerOnAStick(): ExampleTask {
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
  task.title = t('examples.t8.title');
  task.text = t('examples.t8.text');
  task.checks = [
    c({ type: 'config', device: sw.id, field: 'portVlan', port: 7, value: 'trunk', points: 2, hint: t('examples.t8.h1') }),
    c({ type: 'ping', from: pcs[0].id, to: '192.168.10.1', expect: true, points: 1, hint: t('examples.t8.h2') }),
    c({ type: 'ping', from: pcs[2].id, to: '192.168.20.1', expect: true, points: 1 }),
    c({ type: 'ping', from: pcs[0].id, to: pcs[2].id, expect: true, points: 3, hint: t('examples.t8.h3') }),
    c({ type: 'ping', from: pcs[3].id, to: pcs[1].id, expect: true, points: 2 }),
  ];
  task.locks.readonly = pcs.map((p) => p.id);
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      byType(t, 'switch', 0).ports[7].mode = 'trunk';
      const rr = byType(t, 'router', 0);
      for (const v of [10, 20]) {
        rr.ports.push({ name: `Gi0/0.${v}`, mac: rr.ports[0].mac, ip: `192.168.${v}.1`, mask: '255.255.255.0', parent: 0, vlan: v });
      }
      return t;
    },
  };
}

// ---------- 9: IPv6 mit SLAAC ----------

export function ipv6Slaac(): ExampleTask {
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
  task.title = t('examples.t9.title');
  task.text = t('examples.t9.text');
  task.checks = [
    c({ type: 'config', device: r.id, field: 'ip6', port: 0, value: '2001:db8:1::1/64', points: 1 }),
    c({ type: 'config', device: r.id, field: 'ip6', port: 1, value: '2001:db8:2::1/64', points: 1 }),
    c({ type: 'ping', from: pc0.id, to: '2001:db8:1::1', expect: true, points: 2, hint: t('examples.t9.h1') }),
    c({ type: 'ping', from: pc0.id, to: pc1.id, expect: true, points: 3, hint: t('examples.t9.h2') }),
    c({ type: 'ping', from: nb0.id, to: pc1.id, expect: true, points: 2 }),
  ];
  task.locks.readonly = [pc0.id, nb0.id, pc1.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byType(t, 'router', 0);
      Object.assign(rr.ports[0], { ip6: '2001:db8:1::1', prefix6: 64, ra: true });
      Object.assign(rr.ports[1], { ip6: '2001:db8:2::1', prefix6: 64, ra: true });
      return t;
    },
  };
}

// ---------- 10: IPv6 mit DHCPv6 und DNS ----------

export function ipv6Dhcp(): ExampleTask {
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
    d.services!.http = { enabled: true, page: `<h1>${t('examples.schoolServer')}</h1><p>${t('examples.t10.page')}</p>` };
  });
  const pc0 = add('pc', 430, 400);
  const nb0 = add('laptop', 630, 400);
  link(r, 0, sw, 0);
  link(srv, 0, sw, 1);
  link(pc0, 0, sw, 2);
  link(nb0, 0, sw, 3);
  const task = emptyTask(topo);
  task.title = t('examples.t10.title');
  task.text = t('examples.t10.text');
  task.checks = [
    c({ type: 'dns', from: pc0.id, name: 'www.schule.lan', expectIp: '2001:db8:1::10', points: 3, hint: t('examples.t10.h1') }),
    c({ type: 'http', from: nb0.id, url: 'www.schule.lan', contains: t('examples.schoolServer'), expect: true, points: 2 }),
    c({ type: 'ping', from: pc0.id, to: nb0.id, expect: true, points: 1 }),
  ];
  task.locks.readonly = [pc0.id, nb0.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      const rr = byType(t, 'router', 0);
      rr.ports[0].raMode = 'dhcp6';
      byType(t, 'server', 0).services!.dhcp6 = { ...defaultPool6(), enabled: true, prefix: '2001:db8:1::', dns: '2001:db8:1::10' };
      return t;
    },
  };
}

// ---------- 11: Firewall ----------

export function firewall(): ExampleTask {
  const { topo, add, link } = builder();
  const inet = add('internet', 430, 70);
  const r = add('router', 430, 220, (d) => {
    Object.assign(d.ports[0], { ip: '192.168.1.1', mask: '255.255.255.0' });
    Object.assign(d.ports[1], { ip: '192.168.2.1', mask: '255.255.255.0' });
    Object.assign(d.ports[2], { ip: '203.0.113.2', mask: '255.255.255.0' });
    setDefaultRoute(d, '203.0.113.1');
    d.nat = true;
  });
  const sw = add('switch', 230, 360);
  const pc0 = add('pc', 130, 500, (d) => Object.assign(d, { gateway: '192.168.1.1', dns: '8.8.8.8' }));
  const nb0 = add('laptop', 330, 500, (d) => Object.assign(d, { gateway: '192.168.1.1', dns: '8.8.8.8' }));
  const srv = add('server', 720, 220, (d) => {
    d.name = t('examples.t11.webserver');
    d.gateway = '192.168.2.1';
    d.services!.http = { enabled: true, page: `<h1>${t('examples.schoolServer')}</h1><p>Intranet</p>` };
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
  topo.notes = [areaAround([sw, pc0, nb0], t('examples.zone.students'), 'green'), areaAround([srv], t('examples.zone.servers'), 'yellow')];
  const task = emptyTask(topo);
  task.title = t('examples.t11.title');
  task.text = t('examples.t11.text');
  task.checks = [
    c({ type: 'http', from: pc0.id, url: '192.168.2.10', contains: t('examples.schoolServer'), expect: true, points: 2, hint: t('examples.t11.h1') }),
    c({ type: 'ping', from: pc0.id, to: srv.id, expect: false, points: 2, hint: t('examples.t11.h2') }),
    c({ type: 'ping', from: nb0.id, to: srv.id, expect: false, points: 1 }),
    c({ type: 'http', from: nb0.id, url: 'www.example.com', contains: '', expect: true, points: 2, hint: t('examples.t11.h3') }),
  ];
  task.locks.readonly = [pc0.id, nb0.id, srv.id, inet.id];
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const t = structuredClone(task.start);
      byType(t, 'router', 0).firewall = {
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

// ---------- 12: NAT und PAT verstehen (Lernaufgabe mit Anleitung) ----------

// Netz aus dem Beispiel „NAT und PAT nachvollziehen“, aber mit ausgeschaltetem NAT. Die Schüler sehen zuerst,
// dass ohne NAT keine Antwort zurückkommt, schalten NAT ein und vergleichen dann, was der Wer-bin-ich-Server
// sieht, mit der NAT-Tabelle des Routers. Verbindungen zählen erst, wenn sie selbst getestet wurden.
export function natPat(): ExampleTask {
  const topo = createNatDemo();
  const r = byType(topo, 'router');
  r.nat = false;
  // Die Anleitung steht im Aufgabentext; im Netzplan bleiben nur die Bereiche und die Router-Notiz
  topo.notes = topo.notes?.filter((n) => n.text !== t('examples.nat.todo'));
  const [pc0, pc1] = [byType(topo, 'pc', 0), byType(topo, 'pc', 1)];
  const nb0 = byType(topo, 'laptop', 0);
  const task = emptyTask(topo);
  task.title = t('examples.t12.title');
  task.text = t('examples.t12.text');
  task.selfTest = true;
  const page = (d: DeviceConfig, points: number) =>
    c({ type: 'http', from: d.id, url: NAT_SERVER_HOST, contains: '203.0.113.2', expect: true, points, hint: t('examples.t12.hPage'), label: t('examples.t12.page', { dev: d.name }) });
  task.checks = [
    c({ type: 'config', device: r.id, field: 'nat', port: 0, value: 'true', points: 2, hint: t('examples.t12.hNat') }),
    c({ type: 'ping', from: pc0.id, to: '8.8.8.8', expect: true, points: 1, hint: t('examples.t12.hNat') }),
    page(pc0, 1),
    page(pc1, 1),
    page(nb0, 1),
  ];
  task.locks.readonly = topo.devices.filter((d) => d.id !== r.id).map((d) => d.id);
  task.locks.allowAdd = false;
  task.locks.allowDelete = false;
  return {
    task,
    solution: () => {
      const s = structuredClone(task.start);
      byType(s, 'router').nat = true;
      return s;
    },
  };
}

// Alle mitgelieferten Einzelaufgaben. /* @__PURE__ */: In Schülerversionen mit Auswahl fallen
// die nicht gewählten Aufgaben beim Build ganz heraus.
export const EXAMPLE_TASKS: ExampleTask[] = [
  /* @__PURE__ */ firstNetwork(),
  /* @__PURE__ */ dhcp(),
  /* @__PURE__ */ dns(),
  /* @__PURE__ */ internet(),
  /* @__PURE__ */ dhcpRelay(),
  /* @__PURE__ */ stpRedundancy(),
  /* @__PURE__ */ vlanSeparation(),
  /* @__PURE__ */ routerOnAStick(),
  /* @__PURE__ */ ipv6Slaac(),
  /* @__PURE__ */ ipv6Dhcp(),
  /* @__PURE__ */ firewall(),
  /* @__PURE__ */ natPat(),
];
