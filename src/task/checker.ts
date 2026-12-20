// Prüf-Engine: bewertet Regeln in einer unsichtbaren Kopie des Netzes und schlägt Regeln aus einer Lösung vor.
import { Engine, type UserTest } from '../sim/engine';
import { HostDevice, isApipa } from '../sim/devices/host';
import { SwitchDevice } from '../sim/devices/switch';
import { L3SwitchDevice } from '../sim/devices/l3switch';
import { RouterDevice } from '../sim/devices/router';
import { DEFAULT_LEASE, defaultRouteOf, isEndDevice, isRouting, parseVlanList, serverPools, type DeviceConfig, type DeviceType, type Topology } from '../model/topology';
import { answerKey, answerOk, findRef, newId, describeCheck, type Check, type CleanCheck, type ConfigCheck } from '../model/task';
import { isValidIp, prefixToMask, sameSubnet, networkAddress, prefixLength, isValidMask, parseIp } from '../net/addr';
import { eq6, isValidIp6, linkLocal } from '../net/ipv6';
import { t } from '../i18n';
import { builtinPageKey } from '../model/localize';

export interface CheckResult {
  check: Check;
  label: string;
  ok: boolean;
  detail: string;
  /** „Selbst testen“: noch kein passender eigener Test – Hinweis nicht zeigen */
  untested?: boolean;
}

/** Simuliertes Netz für die Prüfung (Kopie, damit die Arbeitsfläche unberührt bleibt). */
class Sandbox {
  readonly topo: Topology;
  readonly engine: Engine;

  constructor(topo: Topology) {
    this.topo = structuredClone(topo);
    this.engine = new Engine(this.topo);
    // Wie im echten Netz: DHCP-Clients holen sich zuerst ihre Adressen
    for (const dev of this.engine.devices.values()) {
      if (dev instanceof HostDevice && dev.cfg.dhcpClient && this.engine.peerOf(dev.cfg.id, 0)) dev.renew(() => {}, () => {});
    }
    this.engine.startIpv6();
    this.engine.runUntilIdle();
  }

  host(ref: string): HostDevice | string {
    const cfg = findRef(this.topo, ref);
    if (!cfg) return t('checker.notFound', { ref });
    const dev = this.engine.device(cfg.id);
    if (!(dev instanceof HostDevice)) return t('checker.notHost', { name: cfg.name });
    return dev;
  }

  /** Gerät, von dem aus gepingt wird: Endgerät oder Router/Layer-3-Switch (Konsole) */
  pinger(ref: string): HostDevice | RouterDevice | string {
    const cfg = findRef(this.topo, ref);
    if (!cfg) return t('checker.notFound', { ref });
    const dev = this.engine.device(cfg.id);
    if (dev instanceof HostDevice || dev instanceof RouterDevice) return dev;
    return t('checker.notHost', { name: cfg.name });
  }

  ping(h: HostDevice | RouterDevice, target: string): boolean {
    let ok = false;
    // Endgerät: Windows-Ausgabe, Router: Cisco-Ausgabe
    const print = (l: string) => {
      if ((l.startsWith('Antwort von') && l.includes('Bytes=')) || /^Success rate is [1-9]/.test(l)) ok = true;
    };
    h.ping(target, print, () => {}, 2);
    this.engine.runUntilIdle();
    return ok;
  }
}

/** Statische Routen eines Routers als „Netz/Präfix Next-Hop“, sortiert (das alte Feld Default-Route zählt mit) */
function staticRouteList(d: DeviceConfig): string[] {
  const list = (d.routes ?? [])
    .filter((r) => isValidIp(r.network) && isValidMask(r.mask) && isValidIp(r.nextHop))
    .map((r) => `${networkAddress(r.network, r.mask)}/${prefixLength(r.mask)} ${r.nextHop.trim()}`);
  if (isRouting(d.type) && isValidIp(d.gateway)) list.push(`0.0.0.0/0 ${d.gateway.trim()}`);
  return [...new Set(list)].sort();
}

/** „10.2.0.0/16 192.168.0.2; 0.0.0.0/0 210.10.10.1“ → sortierte Liste; null bei Schreibfehler */
function parseRouteList(text: string): string[] | null {
  const out: string[] = [];
  for (const part of text.split(/[;,\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)\s+(\d+\.\d+\.\d+\.\d+)$/.exec(part);
    if (!m || !isValidIp(m[1]) || !isValidIp(m[3]) || Number(m[2]) > 32) return null;
    out.push(`${networkAddress(m[1], prefixToMask(Number(m[2])))}/${Number(m[2])} ${m[3]}`);
  }
  return [...new Set(out)].sort();
}

function cidrContains(network: string, ip: string): boolean {
  const [net, p] = network.split('/');
  const prefix = Number(p ?? 32);
  if (!isValidIp(net) || !Number.isFinite(prefix)) return false;
  return sameSubnet(ip, net, prefixToMask(prefix));
}

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/** Ist ip eine Host-Adresse (nicht Netz- oder Broadcast-Adresse) im Netz net/len? */
export function isHostIn(ip: string, net: string, len: number): boolean {
  if (!isValidIp(ip) || !isValidIp(net) || len < 0 || len > 32) return false;
  const mask = prefixToMask(len);
  if (networkAddress(net, mask) !== net || !sameSubnet(ip, net, mask)) return false;
  if (len >= 31) return true;
  const host = parseIp(ip)! - parseIp(net)!; // Host-Teil (ip liegt im Netz)
  return host !== 0 && host !== 2 ** (32 - len) - 1;
}

function configValue(d: DeviceConfig, c: ConfigCheck): string {
  switch (c.field) {
    case 'ip':
      return d.ports[c.port]?.ip ?? '';
    case 'mask':
      return d.ports[c.port]?.mask ?? '';
    case 'gateway':
      return d.gateway;
    case 'dns':
      return d.dns;
    case 'defaultRoute':
      // Feld „Default-Route“ oder – gleichwertig – eine statische Route 0.0.0.0 0.0.0.0 <Next Hop>
      return isRouting(d.type) ? defaultRouteOf(d) || d.gateway : '';
    case 'dhcpClient':
      return String(d.dhcpClient);
    case 'nat':
      return String(!!d.nat);
    case 'rip':
      return String(!!d.rip?.enabled);
    case 'dhcpServer':
      return String(isRouting(d.type) ? !!d.dhcpPool?.enabled : serverPools(d.services).some((p) => p.enabled));
    case 'leaseTime': {
      // Lease-Dauer des (ersten aktiven) DHCP-Bereichs in Sekunden; leer bedeutet 1 Tag
      const pool = isRouting(d.type) ? d.dhcpPool : (serverPools(d.services).find((p) => p.enabled) ?? serverPools(d.services)[0]);
      return pool ? String(pool.leaseTime && pool.leaseTime > 0 ? pool.leaseTime : DEFAULT_LEASE) : '';
    }
    case 'dnsServer':
      return String(!!d.services?.dns.enabled);
    case 'httpServer':
      return String(!!d.services?.http.enabled);
    case 'dnsRecord':
      return '';
    case 'dhcpRelay': {
      const p = d.ports[c.port];
      return p?.relay ? (p.helper ?? '').trim() : t('checker.off');
    }
    case 'staticRoutes':
      return ''; // eigene Auswertung (runCheck)
    case 'stpRoot':
      return ''; // wird in der Simulation ermittelt (runCheck)
    case 'stp':
      return ''; // gilt fürs ganze Netz (runCheck)
    case 'portVlan': {
      const p = d.ports[c.port];
      if (!p) return '';
      return p.mode === 'trunk' ? 'trunk' : String(p.vlan ?? 1);
    }
    case 'ip6':
      return d.ports[c.port]?.ip6 ?? ''; // Vergleich in runCheck (Schreibweisen)
  }
}

// ---------- Saubere Lösung ----------

/** Standardwerte, die gleichbedeutend mit „nicht gesetzt“ sind (ein Dialog darf sie ausdrücklich eintragen) */
const DEFAULTS: Record<string, unknown> = { stp: true, stpPriority: 32768, mode: 'access', vlan: 1, native: 1, prefix6: 64, ip6Mode: 'slaac', allowed: 'all' };

/** Leere, ausgeschaltete und Standardwerte weglassen, Schlüssel sortieren */
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === 'object') {
    // Ausgeschaltete Bereiche (DHCP-Pool, VPN, Firewall …) wirken nicht; der Dialog legt sie beim Öffnen leer an
    if ((v as { enabled?: unknown }).enabled === false) return undefined;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = prune((v as Record<string, unknown>)[k]);
      if (x === undefined || x === null || x === false || x === '' || DEFAULTS[k] === x) continue;
      if (Array.isArray(x) && x.length === 0) continue;
      if (typeof x === 'object' && !Array.isArray(x) && Object.keys(x as object).length === 0) continue;
      out[k] = x;
    }
    return out;
  }
  return typeof v === 'string' ? v.trim() : v;
}

/**
 * Einstellungen eines Geräts in vergleichbarer Form: ohne ID, Name und Position und ohne das,
 * was das Gerät im Betrieb selbst lernt (Adressen per DHCP bzw. SLAAC).
 */
export function canonDevice(d: DeviceConfig): string {
  const c = structuredClone(d) as Partial<DeviceConfig>;
  delete c.id;
  delete c.name;
  delete c.x;
  delete c.y;
  // Mitgelieferte Webseiten übersetzt NetworkPacketViewer beim Sprachwechsel, das ist keine Änderung
  const http = c.services?.http;
  if (http) http.page = builtinPageKey(http.page) ?? http.page;
  if (isEndDevice(d.type)) {
    if (d.dhcpClient) {
      c.gateway = '';
      c.dns = '';
      for (const p of c.ports ?? []) Object.assign(p, { ip: '', mask: '' });
    }
    if (d.ip6Mode !== 'static') {
      delete c.gateway6;
      delete c.dns6;
      for (const p of c.ports ?? []) {
        delete p.ip6;
        delete p.prefix6;
      }
    }
  }
  return JSON.stringify(prune(c));
}

function linkKeys(topo: Topology): string[] {
  return topo.links.map((l) => [`${l.a.device}:${l.a.port}`, `${l.b.device}:${l.b.port}`].sort().join('|')).sort();
}

/** Musterlösung für die Regel „Saubere Lösung“; mit Startnetz werden die Geräte gemerkt, an denen sich etwas ändern muss. */
export function cleanSnapshot(solution: Topology, start?: Topology): Pick<CleanCheck, 'devices' | 'links' | 'fix'> {
  const devices: Record<string, string> = {};
  for (const d of solution.devices) devices[d.id] = canonDevice(d);
  const fix = start ? solution.devices.filter((d) => {
    const s = start.devices.find((x) => x.id === d.id);
    return !s || canonDevice(s) !== devices[d.id];
  }).map((d) => d.id) : [];
  return { devices, links: linkKeys(solution), fix };
}

function runClean(c: CleanCheck, topo: Topology): { ok: boolean; detail: string } {
  const name = (id: string) => topo.devices.find((d) => d.id === id)?.name ?? id;
  // Unnötig verändert: Geräte, die schon richtig waren (die zu reparierenden nennen wir nicht, das verriete die Lösung)
  const changed = new Set<string>();
  let open = false;
  for (const [id, want] of Object.entries(c.devices)) {
    const d = topo.devices.find((x) => x.id === id);
    const differs = !d || canonDevice(d) !== want;
    if (!differs) continue;
    if (c.fix.includes(id) || !d) open = true;
    else changed.add(name(id));
  }
  const extra = topo.devices.filter((d) => !(d.id in c.devices));
  for (const d of extra) changed.add(d.name);
  const have = linkKeys(topo);
  const cabling = have.length !== c.links.length || have.some((k, i) => k !== c.links[i]);
  if (!changed.size && !cabling && !open) return { ok: true, detail: t('checker.cleanOk') };
  const parts: string[] = [];
  if (changed.size) parts.push(t('checker.cleanChanged', { names: [...changed].join(', ') }));
  if (cabling) parts.push(t('checker.cleanCabling'));
  if (!parts.length) parts.push(t('checker.cleanOpen'));
  return { ok: false, detail: parts.join(' ') };
}

function runCheck(c: Check, topo: Topology, box: () => Sandbox): { ok: boolean; detail: string } {
  switch (c.type) {
    case 'clean':
      return runClean(c, topo);
    case 'answer':
      // Die Antwort steht nicht im Netz; ob sie stimmt, entscheidet applySelfTests
      return c.answers.trim() ? { ok: true, detail: '' } : { ok: false, detail: t('checker.answerMissing') };
    case 'packet': {
      // Das Netz kann das nicht prüfen; ob das Paket angesehen wurde, entscheidet applySelfTests
      const d = findRef(topo, c.device);
      return d ? { ok: true, detail: '' } : { ok: false, detail: t('checker.missing') };
    }
    case 'devices': {
      const n = topo.devices.filter((d) => d.type === c.deviceType).length;
      return { ok: n >= c.min, detail: t('checker.present', { n }) };
    }
    case 'link': {
      const a = findRef(topo, c.a);
      const b = findRef(topo, c.b);
      if (!a || !b) return { ok: false, detail: t('checker.missing') };
      const ok = topo.links.some(
        (l) => (l.a.device === a.id && l.b.device === b.id) || (l.a.device === b.id && l.b.device === a.id),
      );
      return { ok, detail: ok ? t('checker.connected') : t('checker.noCable') };
    }
    case 'config': {
      const d = findRef(topo, c.device);
      if (!d) return { ok: false, detail: t('checker.missing') };
      // Trunk mit vorgegebenen erlaubten VLANs: „trunk 10,30,40“ (Reihenfolge und Schreibweise wie 10-30 egal)
      const trunkList = c.field === 'portVlan' ? /^trunk\s+(\S.*)$/i.exec(c.value.trim()) : null;
      if (trunkList) {
        const p = d.ports[c.port];
        const want = parseVlanList(trunkList[1]);
        const have = p?.mode === 'trunk' ? parseVlanList(p.allowed) : undefined;
        const same = !!want && !!have && want.size === have.size && [...want].every((v) => have.has(v));
        const shown = p?.mode !== 'trunk' ? String(p?.vlan ?? 1) : `trunk, ${t('checker.allowed', { list: have ? [...have].sort((a, b) => a - b).join(',') : t('dialog.all') })}`;
        return { ok: same, detail: t('checker.current', { value: shown }) };
      }
      if (c.field === 'stp') {
        if (d.type !== 'switch' && d.type !== 'l3switch') return { ok: false, detail: t('checker.notSwitch', { name: d.name }) };
        const on = d.stp !== false;
        return { ok: String(on) === c.value.trim().toLowerCase(), detail: on ? t('checker.stpOn') : t('checker.stpOff') };
      }
      if (c.field === 'stpRoot') {
        const s = box();
        const bridge = (id: string): SwitchDevice | null => {
          const x = s.engine.device(id);
          return x instanceof SwitchDevice ? x : x instanceof L3SwitchDevice ? x.fabric : null;
        };
        const sim = bridge(d.id);
        if (!sim) return { ok: false, detail: t('checker.notSwitch', { name: d.name }) };
        const isRoot = sim.isRoot();
        return { ok: String(isRoot) === c.value, detail: isRoot ? t('checker.isRoot') : t('checker.rootIs', { name: s.topo.devices.find((x) => bridge(x.id)?.isRoot())?.name ?? '–' }) };
      }
      if (c.field === 'ip6') {
        const p = d.ports[c.port];
        const [want, wantLen] = c.value.trim().split('/');
        const ok = !!p && eq6(p.ip6, want) && (!wantLen || (p.prefix6 ?? 64) === Number(wantLen));
        return { ok, detail: t('checker.current', { value: p?.ip6 ? `${p.ip6}/${p.prefix6 ?? 64}` : t('checker.empty') }) };
      }
      if (c.field === 'dnsRecord') {
        const [name, a, b] = c.value.trim().split(/\s+/);
        const recs = d.services?.dns.records ?? [];
        // „Name IP“ oder „Name CNAME Ziel“
        const isCname = a?.toUpperCase() === 'CNAME';
        const ok = recs.some((r) => norm(r.name) === norm(name) && (isCname ? norm(r.cname ?? '') === norm(b ?? '') : !a || r.ip.trim() === a));
        return { ok, detail: ok ? t('checker.recOk') : t('checker.recBad') };
      }
      if (c.field === 'staticRoutes') {
        // Genau diese statischen Routen (Reihenfolge egal): „10.2.0.0/16 192.168.0.2; 0.0.0.0/0 210.10.10.1“, leer = keine
        const have = staticRouteList(d);
        const want = parseRouteList(c.value);
        const ok = want !== null && want.length === have.length && want.every((r) => have.includes(r));
        return { ok, detail: t('checker.current', { value: have.length ? have.join('; ') : t('checker.noRoutes') }) };
      }
      // IP-Adresse „im Netz“: Wert 192.168.1.0/25 → Host-Adresse aus diesem Netz mit genau dieser Maske
      const inNet = c.field === 'ip' ? /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(c.value.trim()) : null;
      if (inNet) {
        const p = d.ports[c.port];
        const len = Number(inNet[2]);
        const ip = p?.ip ?? '';
        const ok = isValidIp(ip) && isValidMask(p.mask) && prefixLength(p.mask) === len && isHostIn(ip, inNet[1], len);
        return { ok, detail: t('checker.current', { value: isValidIp(ip) ? `${ip}/${isValidMask(p.mask) ? prefixLength(p.mask) : '?'}` : t('checker.empty') }) };
      }
      const actual = configValue(d, c);
      const ok = norm(actual) === norm(c.value);
      const shown = actual === 'true' ? t('checker.yes') : actual === 'false' ? t('checker.no') : actual || t('checker.empty');
      return { ok, detail: t('checker.current', { value: shown }) };
    }
    case 'ping': {
      const s = box();
      const h = s.pinger(c.from);
      if (typeof h === 'string') return { ok: false, detail: h };
      const target = findRef(s.topo, c.to);
      const ips = target
        ? [...target.ports.map((p) => p.ip).filter(isValidIp), ...(s.topo.ipv6 ? target.ports.map((p) => p.ip6).filter((x): x is string => isValidIp6(x)) : [])]
        : [c.to.trim()];
      // Ohne globale Adresse bleibt bei IPv6 die Link-Local-Adresse (nur im selben Netzsegment erreichbar)
      if (target && ips.length === 0 && s.topo.ipv6) ips.push(...target.ports.filter((p) => p.mac).map((p) => linkLocal(p.mac)));
      if (target && ips.length === 0) return { ok: c.expect === false, detail: t('checker.noIp', { name: target.name }) };
      const reached = ips.some((ip) => s.ping(h, ip));
      return { ok: reached === c.expect, detail: reached ? t('checker.reachable') : t('checker.unreachable') };
    }
    case 'dhcp': {
      const s = box();
      const h = s.host(c.device);
      if (typeof h === 'string') return { ok: false, detail: h };
      if (!h.cfg.dhcpClient) return { ok: false, detail: t('checker.notDhcp') };
      h.renew(() => {}, () => {});
      s.engine.runUntilIdle();
      if (!h.hasIp()) return { ok: false, detail: t('checker.noDhcpAnswer') };
      if (isApipa(h.ip)) return { ok: false, detail: t('checker.apipa', { ip: h.ip }) };
      if (c.network && !cidrContains(c.network, h.ip)) return { ok: false, detail: t('checker.wrongNet', { ip: h.ip }) };
      return { ok: true, detail: t('checker.got', { ip: h.ip }) };
    }
    case 'dns': {
      const s = box();
      const h = s.host(c.from);
      if (typeof h === 'string') return { ok: false, detail: h };
      let answer: string | null = null;
      const want = c.expectIp.trim();
      const v6 = isValidIp6(want);
      h.resolve(
        c.name,
        (ip) => {
          answer = ip;
        },
        v6 ? 'AAAA' : want ? 'A' : 'any',
      );
      s.engine.runUntilIdle();
      const a = answer as string | null;
      if (!a) return { ok: false, detail: t('checker.notResolved') };
      if (want && (v6 ? !eq6(a, want) : a !== want)) return { ok: false, detail: t('checker.returns', { ip: a }) };
      return { ok: true, detail: `→ ${a}` };
    }
    case 'http': {
      const s = box();
      const h = s.host(c.from);
      if (typeof h === 'string') return { ok: false, detail: h };
      let got = false;
      let detail = t('checker.noAnswer');
      h.browse(c.url, (r) => {
        if (r.ok && r.file) {
          // Datei-Download: „enthält“ prüft den Dateinamen
          got = !c.contains || r.file.name.toLowerCase().includes(c.contains.toLowerCase());
          detail = got ? `HTTP ${r.status}` : t('checker.noContent');
        } else if (r.ok && r.body !== undefined) {
          got = !c.contains || r.body.toLowerCase().includes(c.contains.toLowerCase());
          detail = got ? `HTTP ${r.status}` : t('checker.noContent');
        } else {
          detail = r.error ?? `HTTP ${r.status ?? '?'}`;
        }
      });
      s.engine.runUntilIdle();
      return { ok: got === c.expect, detail };
    }
  }
}

/** Bewertet alle Regeln für das angegebene Netz. */
export function evaluate(checks: Check[], topo: Topology): CheckResult[] {
  let sandbox: Sandbox | null = null;
  const box = () => (sandbox ??= new Sandbox(topo));
  return checks.map((check) => {
    let r: { ok: boolean; detail: string };
    try {
      r = runCheck(check, topo, box);
    } catch (e) {
      r = { ok: false, detail: t('checker.failed', { msg: (e as Error).message }) };
    }
    return { check, label: check.label?.trim() || describeCheck(check, topo), ...r };
  });
}

/** Host einer URL wie im Browser: ohne http://, ohne Pfad, klein geschrieben */
const urlHost = (url: string) => {
  const u = url.trim().replace(/^https?:\/\//i, '');
  const lit = /^\[([0-9a-fA-F:]+)\]/.exec(u);
  return (lit ? lit[1] : u.split('/')[0]).toLowerCase().replace(/\.$/, '');
};

/**
 * „Selbst testen“: Eine Verbindungsregel (ping, http, dns) zählt nur, wenn der letzte eigene Test
 * dazu das erwartete Ergebnis hatte – und die automatische Prüfung es bestätigt.
 * Ohne eigenen Test wird das tatsächliche Ergebnis nicht verraten.
 */
export function applySelfTests(results: CheckResult[], tests: UserTest[], topo: Topology, all = true): CheckResult[] {
  return results.map((r) => {
    const c = r.check;
    if (c.type === 'answer') {
      if (!r.ok) return r;
      const key = answerKey(c);
      const last = [...tests].reverse().find((x) => x.kind === 'answer' && x.from === key);
      if (!last?.target.trim()) return { ...r, ok: false, detail: t('checker.notAnswered'), untested: true };
      return answerOk(c, last.target) ? { ...r, detail: t('checker.answerRight') } : { ...r, ok: false, detail: t('checker.answerWrong') };
    }
    if (c.type === 'packet') {
      if (!r.ok) return r;
      const dev = findRef(topo, c.device)?.id ?? c.device;
      const seen = tests.some((x) => x.kind === 'packet' && x.from === dev && x.target.toUpperCase() === c.proto.trim().toUpperCase());
      return seen ? { ...r, detail: t('checker.packetSeen') } : { ...r, ok: false, detail: t('checker.packetNotSeen'), untested: true };
    }
    if (c.type !== 'ping' && c.type !== 'http' && c.type !== 'dns') return r;
    if (!all && !c.selfTest) return r; // nur einzelne Regeln verlangen einen eigenen Test
    const from = findRef(topo, c.from)?.id ?? c.from;
    const mine = tests.filter((x) => x.from === from);
    let matching: UserTest[];
    let expect = true;
    if (c.type === 'ping') {
      expect = c.expect;
      const target = findRef(topo, c.to);
      const ips = target ? target.ports.flatMap((p) => [p.ip, p.ip6 ?? '', topo.ipv6 && p.mac ? linkLocal(p.mac) : '']).filter(Boolean) : [c.to.trim()];
      const kind = c.tool === 'tracert' ? 'tracert' : 'ping';
      // IPv6 in beliebiger Schreibweise (Groß-/Kleinschreibung, ausgelassene Nullen)
      const same = (a: string, b?: string) => !!b && (a === b || (isValidIp6(a) && isValidIp6(b) && eq6(a, b)));
      matching = mine.filter((x) => x.kind === kind && (ips.some((ip) => same(ip, x.ip) || same(ip, x.target)) || (!!target && x.target.toLowerCase() === target.name.toLowerCase())));
    } else if (c.type === 'http') {
      expect = c.expect;
      const host = urlHost(c.url);
      matching = mine.filter((x) => x.kind === 'http' && x.target.toLowerCase() === host);
    } else {
      const name = c.name.trim().toLowerCase().replace(/\.$/, '');
      // nslookup oder ein erfolgreicher Aufruf über den Namen (ping, Browser)
      matching = mine.filter((x) => x.target.toLowerCase().replace(/\.$/, '') === name && (x.kind === 'dns' || x.ok));
    }
    const last = matching[matching.length - 1];
    if (!last) return { ...r, ok: false, detail: t('checker.notTested'), untested: true };
    if (last.ok !== expect) return { ...r, ok: false, detail: t(last.ok ? 'checker.lastTestOk' : 'checker.lastTestFail') };
    return r;
  });
}

export function score(results: CheckResult[]): { points: number; max: number } {
  let points = 0;
  let max = 0;
  for (const r of results) {
    max += r.check.points;
    if (r.ok) points += r.check.points;
  }
  return { points, max };
}

// ---------- Vorschläge aus einer Lösung ----------

const MAX_PAIRWISE = 5;

/** Regel ohne id; points optional (Omit verteilt über die Union) */
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewCheck = DistOmit<Check, 'id' | 'points'> & { points?: number };

/** Erzeugt sinnvolle Regeln aus dem aktuellen (gelösten) Netz – nur solche, die dort erfüllt sind. */
export function suggestChecks(topo: Topology): Check[] {
  const cands: Check[] = [];
  const add = (c: NewCheck) => cands.push({ id: newId(), points: 1, ...c } as Check);
  const hosts = topo.devices.filter((d) => isEndDevice(d.type));
  const clients = hosts.filter((d) => d.type !== 'server');
  const servers = topo.devices.filter((d) => d.type === 'server');
  const routers = topo.devices.filter((d) => isRouting(d.type));
  const internet = topo.devices.find((d) => d.type === 'internet');
  const firstClient = clients[0] ?? hosts[0];

  // Geräte
  const counts = new Map<DeviceType, number>();
  for (const d of topo.devices) counts.set(d.type, (counts.get(d.type) ?? 0) + 1);
  for (const [deviceType, min] of counts) add({ type: 'devices', deviceType, min });

  // Erreichbarkeit
  if (hosts.length <= MAX_PAIRWISE) {
    for (const a of hosts) for (const b of hosts) if (a !== b) add({ type: 'ping', from: a.id, to: b.id, expect: true, points: 2 });
  } else {
    for (const a of clients) for (const b of [...servers, ...routers]) add({ type: 'ping', from: a.id, to: b.id, expect: true, points: 2 });
  }
  for (const a of clients) for (const r of routers) if (hosts.length <= MAX_PAIRWISE) add({ type: 'ping', from: a.id, to: r.id, expect: true });

  // DHCP
  for (const d of hosts) {
    if (!d.dhcpClient) continue;
    const p = d.ports[0];
    const network = isValidIp(p.ip) && isValidMask(p.mask) ? `${networkAddress(p.ip, p.mask)}/${prefixLength(p.mask)}` : '';
    add({ type: 'dhcp', device: d.id, network, points: 2 });
  }

  // Server-Konfiguration, DNS, HTTP
  for (const s of servers) {
    if (!s.dhcpClient && s.ports[0].ip) add({ type: 'config', device: s.id, field: 'ip', port: 0, value: s.ports[0].ip });
    const svc = s.services;
    if (!svc) continue;
    if (svc.dns.enabled) {
      for (const r of svc.dns.records) {
        add({ type: 'config', device: s.id, field: 'dnsRecord', port: 0, value: r.cname ? `${r.name} CNAME ${r.cname}` : `${r.name} ${r.ip}` });
        if (firstClient) add({ type: 'dns', from: firstClient.id, name: r.name, expectIp: r.ip, points: 2 });
        if (svc.http.enabled && r.ip === s.ports[0].ip && firstClient) {
          const h1 = /<h1[^>]*>([^<]{2,60})<\/h1>/i.exec(svc.http.page)?.[1]?.trim() ?? '';
          add({ type: 'http', from: firstClient.id, url: r.name, contains: h1, expect: true, points: 2 });
        }
      }
    }
  }

  // Router
  for (const r of routers) {
    if (r.nat) add({ type: 'config', device: r.id, field: 'nat', port: 0, value: 'true' });
    if (r.rip?.enabled) add({ type: 'config', device: r.id, field: 'rip', port: 0, value: 'true' });
    if (r.dhcpPool?.enabled) add({ type: 'config', device: r.id, field: 'dhcpServer', port: 0, value: 'true' });
  }

  // Internet
  const rec = internet?.services?.dns.records[0];
  if (internet && rec && firstClient) {
    add({ type: 'ping', from: firstClient.id, to: rec.name, expect: true, points: 2 });
    add({ type: 'http', from: firstClient.id, url: rec.name, contains: '', expect: true, points: 2 });
  }

  // Nur Regeln vorschlagen, die in der Lösung erfüllt sind
  const results = evaluate(cands, topo);
  return results.filter((r) => r.ok).map((r) => r.check);
}

/** Fürs Abgabeprotokoll: aktueller Stand pro Regel */
export function summarizeResults(results: CheckResult[]): { label: string; ok: boolean; points: number; max: number }[] {
  return results.map((r) => ({ label: r.label, ok: r.ok, points: r.ok ? r.check.points : 0, max: r.check.points }));
}
