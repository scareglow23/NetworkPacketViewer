// IPv6-Adressen: Parsen, Kurzschreibweise (RFC 5952), Netze, EUI-64, Link-Local, Multicast.

const MAX = (1n << 128n) - 1n;

export const ALL_NODES = 'ff02::1';
export const ALL_ROUTERS = 'ff02::2';
export const UNSPECIFIED = '::';
/** Multicast-Gruppe aller DHCPv6-Server und -Relays */
export const ALL_DHCP6_SERVERS = 'ff02::1:2';

/** "2001:db8::1" → 128-Bit-Zahl, oder null bei ungültiger Eingabe */
export function parseIp6(s: string): bigint | null {
  const t = s.trim().toLowerCase();
  if (!t || /[^0-9a-f:]/.test(t)) return null;
  const parts = t.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  if (parts.length === 1 && head.length !== 8) return null;
  if (parts.length === 2 && head.length + tail.length > 7) return null;
  const groups = parts.length === 2 ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

export function isValidIp6(s: string | undefined | null): s is string {
  return typeof s === 'string' && parseIp6(s) !== null;
}

/** 128-Bit-Zahl → Kurzschreibweise (längste Nullfolge als "::", Kleinbuchstaben) */
export function formatIp6(n: bigint): string {
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart < 0) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLen).join(':');
  return `${left}::${right}`;
}

/** Einheitliche Schreibweise (für Vergleiche); ungültige Eingaben bleiben unverändert */
export function norm6(s: string): string {
  const n = parseIp6(s);
  return n === null ? s.trim().toLowerCase() : formatIp6(n);
}

export function eq6(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = parseIp6(a);
  const y = parseIp6(b);
  return x !== null && x === y;
}

function mask(len: number): bigint {
  if (len <= 0) return 0n;
  if (len >= 128) return MAX;
  return (MAX << BigInt(128 - len)) & MAX;
}

export function isValidPrefixLen(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 128;
}

export function sameNet6(a: string, b: string, len: number): boolean {
  const x = parseIp6(a);
  const y = parseIp6(b);
  if (x === null || y === null) return false;
  const m = mask(len);
  return (x & m) === (y & m);
}

/** Netzadresse, z. B. network6("2001:db8:1::10", 64) = "2001:db8:1::" */
export function network6(ip: string, len: number): string {
  const x = parseIp6(ip);
  return x === null ? '' : formatIp6(x & mask(len));
}

/** Interface-ID nach Modified EUI-64 aus der MAC-Adresse (FFFE einfügen, U/L-Bit kippen) */
export function eui64(mac: string): bigint {
  const b = mac.split(':').map((x) => parseInt(x, 16) || 0);
  const bytes = [b[0] ^ 0x02, b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]];
  return bytes.reduce((acc, v) => (acc << 8n) | BigInt(v & 0xff), 0n);
}

/** Link-Local-Adresse fe80::/64 + EUI-64 */
export function linkLocal(mac: string): string {
  return formatIp6((0xfe80n << 112n) | eui64(mac));
}

/** SLAAC-Adresse: /64-Präfix + EUI-64 */
export function slaacAddress(prefix: string, mac: string): string {
  const p = parseIp6(prefix) ?? 0n;
  return formatIp6((p & mask(64)) | eui64(mac));
}

export function isLinkLocal(ip: string): boolean {
  const n = parseIp6(ip);
  return n !== null && n >> 118n === 0x3fan;
}

export function isMulticast6(ip: string): boolean {
  const n = parseIp6(ip);
  return n !== null && n >> 120n === 0xffn;
}

/** Solicited-Node-Multicast ff02::1:ffXX:XXXX (letzte 24 Bit der Adresse) */
export function solicitedNode(ip: string): string {
  const n = parseIp6(ip) ?? 0n;
  return formatIp6((0xff02n << 112n) | (0x1ffn << 24n) | (n & 0xffffffn));
}

/** Multicast-MAC 33:33:xx:xx:xx:xx (letzte 32 Bit der Multicast-Adresse) */
export function multicastMac(ip: string): string {
  const n = parseIp6(ip) ?? 0n;
  const low = Number(n & 0xffffffffn);
  const bytes = [0x33, 0x33, (low >>> 24) & 255, (low >>> 16) & 255, (low >>> 8) & 255, low & 255];
  return bytes.map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

export function isMulticastMac(mac: string): boolean {
  return mac.toUpperCase().startsWith('33:33:');
}

/** Präfix-Angabe "2001:db8::/32" → { prefix, len } */
export function parsePrefix6(s: string): { prefix: string; len: number } | null {
  const [a, l] = s.trim().split('/');
  const len = Number(l);
  if (!isValidIp6(a) || !isValidPrefixLen(len)) return null;
  return { prefix: network6(a, len), len };
}
