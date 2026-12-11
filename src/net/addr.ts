// Hilfsfunktionen für MAC- und IPv4-Adressen.

export const BROADCAST_MAC = 'FF:FF:FF:FF:FF:FF';
export const ZERO_MAC = '00:00:00:00:00:00';
export const BROADCAST_IP = '255.255.255.255';

/** Wandelt "192.168.1.1" in eine Zahl (0 … 2^32-1) um, oder null bei ungültiger Eingabe. */
export function parseIp(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const v = Number(m[i]);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function intToIp(n: number): string {
  const v = n >>> 0;
  return [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
}

export function isValidIp(s: string | undefined | null): s is string {
  return typeof s === 'string' && parseIp(s) !== null;
}

/** Private Adresse nach RFC 1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) – wird im Internet nicht geroutet */
export function isPrivateIp(s: string): boolean {
  const n = parseIp(s);
  if (n === null) return false;
  return n >>> 24 === 10 || n >>> 20 === ((172 << 4) | 1) || n >>> 16 === ((192 << 8) | 168);
}

export function isValidMask(s: string | undefined | null): boolean {
  if (!isValidIp(s)) return false;
  const inv = ~(parseIp(s) as number) >>> 0;
  return ((inv + 1) & inv) === 0;
}

export function prefixLength(mask: string): number {
  let n = parseIp(mask) ?? 0;
  let c = 0;
  while (n > 0) {
    c += n % 2;
    n = Math.floor(n / 2);
  }
  return c;
}

export function prefixToMask(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.0.0.0';
  if (p >= 32) return '255.255.255.255';
  return intToIp((0xffffffff << (32 - p)) >>> 0);
}

export function sameSubnet(a: string, b: string, mask: string): boolean {
  const x = parseIp(a);
  const y = parseIp(b);
  const m = parseIp(mask);
  if (x === null || y === null || m === null) return false;
  return ((x & m) >>> 0) === ((y & m) >>> 0);
}

export function networkAddress(ip: string, mask: string): string {
  const x = parseIp(ip);
  const m = parseIp(mask);
  if (x === null || m === null) return '';
  return intToIp((x & m) >>> 0);
}

export function randomMac(): string {
  const bytes = [0x00, 0x1a];
  for (let i = 0; i < 4; i++) bytes.push(Math.floor(Math.random() * 256));
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}
