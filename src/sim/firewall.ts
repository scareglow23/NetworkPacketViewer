// Einfache Firewall (Paketfilter) für Router: Regeln von oben nach unten, erste passende entscheidet.
import type { Ipv4Packet } from '../net/packets';
import type { FirewallConfig, FirewallRule } from '../model/topology';
import { isValidIp, parseIp } from '../net/addr';
import { t } from '../i18n';

export interface FirewallDecision {
  allow: boolean;
  /** Index der passenden Regel, -1 = Standardaktion, -2 = Antwort einer erlaubten Verbindung (stateful) */
  rule: number;
  reason: string;
}

/** Adressangabe prüfen: "any", IP oder Netz mit Präfix */
export function isValidAddrSpec(s: string): boolean {
  const t = s.trim().toLowerCase();
  if (t === 'any' || t === '') return true;
  const [ip, len] = t.split('/');
  if (!isValidIp(ip)) return false;
  if (len === undefined) return true;
  const n = Number(len);
  return Number.isInteger(n) && n >= 0 && n <= 32;
}

export function addrMatches(spec: string, ip: string): boolean {
  const t = spec.trim().toLowerCase();
  if (t === 'any' || t === '') return true;
  const [net, len] = t.split('/');
  const a = parseIp(net);
  const b = parseIp(ip);
  if (a === null || b === null) return false;
  const bits = len === undefined ? 32 : Number(len);
  if (bits === 0) return true;
  const mask = bits >= 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function isValidPortSpec(s: string): boolean {
  const t = s.trim();
  if (!t) return true;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** ESP (IPsec) passt nur auf Regeln mit Protokoll „alle“ */
function protoOf(pkt: Ipv4Packet): 'icmp' | 'tcp' | 'udp' | 'esp' {
  const k = pkt.payload.kind;
  return k === 'ICMP' ? 'icmp' : k === 'TCP' ? 'tcp' : k === 'ESP' ? 'esp' : 'udp';
}

function dstPort(pkt: Ipv4Packet): number | null {
  const l4 = pkt.payload;
  return l4.kind === 'ICMP' || l4.kind === 'ESP' ? null : l4.dstPort;
}

export function ruleMatches(r: FirewallRule, pkt: Ipv4Packet, ifaceName: string): boolean {
  if (r.iface && r.iface !== 'any' && r.iface !== ifaceName) return false;
  if (r.proto !== 'any' && r.proto !== protoOf(pkt)) return false;
  if (!addrMatches(r.src, pkt.src) || !addrMatches(r.dst, pkt.dst)) return false;
  if (r.port.trim()) {
    const p = dstPort(pkt);
    if (p === null || p !== Number(r.port)) return false;
  }
  return true;
}

export function describeRule(r: FirewallRule): string {
  const port = r.port.trim() ? t('sim.fw.port', { port: r.port }) : '';
  const iface = r.iface && r.iface !== 'any' ? t('sim.fw.inbound', { iface: r.iface }) : '';
  const action = r.action === 'allow' ? t('sim.common.allow') : t('sim.common.deny');
  return `${action} ${r.proto === 'any' ? t('sim.common.all') : r.proto.toUpperCase()} ${r.src || 'any'} → ${r.dst || 'any'}${port}${iface}`;
}

// ---------- Verbindungsverfolgung (stateful) ----------

/** Schlüssel einer Verbindung in Hinrichtung */
export function flowKey(pkt: Ipv4Packet): string | null {
  const l4 = pkt.payload;
  if (l4.kind === 'ICMP') return l4.type === 'echo-request' ? `icmp|${pkt.src}|${pkt.dst}|${l4.id}` : null;
  if (l4.kind === 'ESP') return null;
  return `${l4.kind}|${pkt.src}:${l4.srcPort}|${pkt.dst}:${l4.dstPort}`;
}

/** Schlüssel der Hinrichtung, zu der dieses Paket die Antwort wäre */
export function reverseKey(pkt: Ipv4Packet): string | null {
  const l4 = pkt.payload;
  if (l4.kind === 'ICMP') {
    if (l4.type === 'echo-reply') return `icmp|${pkt.dst}|${pkt.src}|${l4.id}`;
    if (l4.original) return `icmp|${pkt.dst}|${l4.original.dst}|${l4.original.id}`;
    return null;
  }
  if (l4.kind === 'ESP') return null;
  return `${l4.kind}|${pkt.dst}:${l4.dstPort}|${pkt.src}:${l4.srcPort}`;
}

/** Entscheidung ohne Nebenwirkungen */
export function decide(fw: FirewallConfig, pkt: Ipv4Packet, ifaceName: string, flows: ReadonlySet<string>): FirewallDecision {
  if (fw.stateful) {
    const rk = reverseKey(pkt);
    if (rk && flows.has(rk)) return { allow: true, rule: -2, reason: t('sim.fw.stateful') };
  }
  const i = fw.rules.findIndex((r) => ruleMatches(r, pkt, ifaceName));
  if (i >= 0) {
    const r = fw.rules[i];
    return { allow: r.action === 'allow', rule: i, reason: t('sim.fw.rule', { n: i + 1, rule: describeRule(r) }) };
  }
  return { allow: fw.defaultAction === 'allow', rule: -1, reason: t('sim.fw.default', { action: fw.defaultAction === 'allow' ? t('sim.common.allow') : t('sim.common.deny') }) };
}
