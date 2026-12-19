// Längen der PDUs in Byte, so wie sie auf der Leitung stehen würden.
// Gezählt werden genau die Felder und Optionen, die die Header-Ansicht zeigt.
// Reine Logik (ohne DOM) – testbar.
import type { DhcpMessage, Dhcp6Message, DnsMessage, EapPayload, EspPacket, Frame, IkeMessage, IpPacket } from '../net/packets';
import { NATT_PORT, byteLength, httpText, tcpLen } from '../net/packets';
import { isValidIp } from '../net/addr';

export { byteLength };

/** HTTP-Nachricht als Text (Anfrage oder Antwort), leer wenn keine; bei einer Datei nur der HTTP-Kopf */
export function appText(f: Frame): string {
  const p = f.payload;
  if ((p.kind !== 'IPv4' && p.kind !== 'IPv6') || p.payload.kind !== 'TCP' || !p.payload.http) return '';
  return httpText(p.payload.http);
}

/** Testdaten eines Pings (wie bei Windows: 32 Byte) */
export const PING_DATA = 32;
/** BOOTP/DHCP-Nachrichten werden auf mindestens 300 Byte aufgefüllt (RFC 1542) */
export const DHCP_MIN = 300;

/** DHCP: 236 Byte fester Teil + 4 Byte Magic Cookie + Optionen, aufgefüllt auf 300 Byte */
export function dhcpLength(m: DhcpMessage): { length: number; options: number; padding: number } {
  const server = m.op === 'OFFER' || m.op === 'ACK';
  let options = 3; // 53 Message Type
  if (m.serverIp) options += 6; // 54 Server Identifier
  if (m.mask) options += 6; // 1 Subnet Mask
  if (m.gateway) options += 6; // 3 Router
  if (m.dns) options += 6; // 6 DNS
  if (server) options += 6; // 51 Lease Time
  if (server && m.leaseTime) options += 12; // 58 Renewal (T1), 59 Rebinding (T2)
  options += 1; // 255 End
  const raw = 236 + 4 + options;
  return { length: Math.max(raw, DHCP_MIN), options, padding: Math.max(0, DHCP_MIN - raw) };
}

/** DHCPv6: 4 Byte (Typ + Transaktions-ID) + Optionen (je 4 Byte Kopf + Inhalt) */
export function dhcp6Length(m: Dhcp6Message): number {
  const duid = 4 + 10; // DUID-LL: Typ, Hardware-Typ, MAC
  let len = 4 + duid; // 1 Client Identifier
  if (m.serverId) len += duid; // 2 Server Identifier
  if (m.address) len += 4 + 12 + 4 + 24; // 3 IA_NA mit 5 IA Address
  else if (m.op === 'SOLICIT' || m.op === 'REQUEST') len += 4 + 12; // 3 IA_NA (leer)
  if (m.dns) len += 4 + 16; // 23 DNS Recursive Name Server
  if (m.op === 'INFORMATION-REQUEST') len += 4 + 2; // 6 Option Request (DNS)
  return len;
}

/** Name im DNS-Format: jedes Label mit Längenbyte, am Ende ein Null-Byte */
export function dnsNameLength(name: string): number {
  const labels = name.split('.').filter(Boolean);
  return labels.reduce((n, l) => n + 1 + byteLength(l), 0) + 1;
}

/** DNS: 12 Byte Kopf + Frage (Name, Typ, Klasse) + ggf. Antwort (Namenszeiger, Typ, Klasse, TTL, Länge, Adresse) */
export function dnsLength(m: DnsMessage): number {
  const question = dnsNameLength(m.name) + 4;
  const answer = m.response && m.answer ? 2 + 2 + 2 + 4 + 2 + ((m.qtype ?? 'A') === 'AAAA' ? 16 : 4) : 0;
  // je CNAME-Eintrag: Namenszeiger, Typ, Klasse, TTL, Länge + Zielname
  const cnames = m.response ? (m.cname ?? []).reduce((n, c) => n + 2 + 2 + 2 + 4 + 2 + dnsNameLength(c), 0) : 0;
  // Verweis: NS-Einträge (Zone + Nameserver-Name) und Glue (Name + Adresse)
  const rr = (name: string) => dnsNameLength(name) + 2 + 2 + 4 + 2;
  const authority = m.response ? (m.authority ?? []).reduce((n, a) => n + rr(a.zone) + dnsNameLength(a.ns), 0) : 0;
  const additional = m.response ? (m.additional ?? []).reduce((n, a) => n + rr(a.name) + (a.ip.includes(':') ? 16 : 4), 0) : 0;
  return 12 + question + answer + cnames + authority + additional;
}

/** Länge des Schicht-4-Teils (ICMP/UDP/TCP inkl. Header und Daten) */
export function l4Length(p: IpPacket, f: Frame): number {
  const l4 = p.payload;
  if (l4.kind === 'ICMP') {
    // Fehlermeldung: IP-Header + erste 8 Byte des ursprünglichen Pakets
    return 8 + (l4.original ? 20 + 8 : PING_DATA);
  }
  if (l4.kind === 'ICMPv6') {
    const lla = l4.mac ? 8 : 0; // Option Source/Target Link-Layer Address
    switch (l4.type) {
      case 'echo-request':
      case 'echo-reply':
        return 8 + PING_DATA;
      case 'rs':
        return 8 + lla;
      case 'ra':
        return 16 + lla + (l4.prefix ? 32 : 0);
      case 'ns':
      case 'na':
        return 24 + lla;
      default:
        // Fehlermeldung: so viel vom ursprünglichen Paket wie möglich (hier: der ganze Ping)
        return 8 + 40 + 8 + PING_DATA;
    }
  }
  if (l4.kind === 'TCP') return 20 + tcpLen(l4);
  if (l4.kind === 'ESP') return espLength(l4, f).total;
  const m = l4.payload;
  // NAT-Traversal: ESP direkt in UDP 4500; IKE über 4500 mit 4 Null-Bytes davor (Non-ESP-Marker)
  if (m.kind === 'ESP') return 8 + espLength(m, f).total;
  if (m.kind === 'IKE') return 8 + (l4.dstPort === NATT_PORT ? 4 : 0) + ikeLength(m);
  if (m.kind === 'DHCP') return 8 + dhcpLength(m).length;
  if (m.kind === 'DHCPv6') return 8 + dhcp6Length(m);
  if (m.kind === 'RIP') return 8 + 4 + 20 * m.routes.length;
  return 8 + dnsLength(m);
}

/**
 * IKEv2-Nachricht (ohne UDP): 28 Byte Kopf plus Payloads.
 * IKE_SA_INIT: SA (Vorschlag mit 3 Verfahren) 40, KE (DH-Gruppe 14) 4+4+256, Nonce 4+32, 2× NAT_DETECTION je 28.
 * IKE_AUTH: alles im verschlüsselten SK-Payload (4 + IV 8 + Inhalt + 1 Byte Pad-Länge + ICV 16);
 * Inhalt: ID 12, AUTH 4+4+32, SA der Child SA 36, TSi 24, TSr 24 – bei einem Fehler nur Notify 8.
 */
export function ikeLength(m: IkeMessage): number {
  if (m.exchange === 'IKE_SA_INIT') return 28 + 40 + (4 + 4 + 256) + (4 + 32) + 2 * 28;
  let inner = 0;
  if (m.notify) inner += 8;
  if (m.del) inner += 8; // Delete-Payload für die IKE SA
  // ID: IPv4-Adresse (4 Byte) oder Name bzw. Benutzer (Text)
  if (m.id) inner += 4 + 4 + (isValidIp(m.id) ? 4 : byteLength(m.id));
  if (m.cert) inner += 4 + 1 + CERT_BYTES;
  // AUTH: mit Zertifikat eine RSA-Signatur (2048 Bit), sonst ein HMAC über den Schlüssel (32 Byte)
  if (m.auth) inner += 4 + 4 + (m.cert ? 256 : 32);
  if (m.eap) inner += 4 + eapLength(m.eap);
  // CP: Kopf 4 + Typ 4, je Attribut 4 Byte Kopf (Anfrage leer, Antwort mit Adresse und Maske je 4 Byte)
  if (m.cfg) inner += 4 + 4 + (m.cfg.type === 'CFG_REPLY' ? 2 * (4 + 4) : 2 * 4);
  if (m.childSpi) inner += 36;
  if (m.tsLocal) inner += 24;
  if (m.tsRemote) inner += 24;
  return 28 + 4 + 8 + inner + 1 + 16;
}

/** Größe des Gateway-Zertifikats (X.509, DER, RSA 2048 Bit) */
export const CERT_BYTES = 812;

/** EAP-MSCHAPv2 (RFC 2759 / draft-kamath): Kopf 4 + Typ 1 + MSCHAPv2-Kopf 4, dann je nach Nachricht */
export function eapLength(e: EapPayload): number {
  if (e.code === 'Success' || e.code === 'Failure') return 4;
  // Challenge: Länge 1 + 16 Byte + Servername; Response: Länge 1 + 49 Byte (Peer-Challenge, NT-Response, Flags) + Benutzername
  if (e.code === 'Request') return 4 + 1 + 4 + 1 + 16 + byteLength('vpn');
  return 4 + 1 + 4 + 1 + 49 + byteLength(e.user ?? '');
}

/**
 * ESP im Tunnelmodus: SPI + Sequenznummer 8, IV 8 (AES-GCM), inneres IP-Paket, Padding auf 4 Byte,
 * Pad-Länge + Next Header 2, ICV 16.
 */
export function espLength(esp: EspPacket, f: Frame): { inner: number; padding: number; total: number } {
  const inner = 20 + l4Length(esp.inner, { ...f, payload: esp.inner });
  const padding = (4 - ((inner + 2) % 4)) % 4;
  return { inner, padding, total: 8 + 8 + inner + padding + 2 + 16 };
}

/** Länge des IP-Pakets bzw. der ARP-/BPDU-Nachricht (Nutzdaten des Ethernet-Frames) */
export function l3Length(f: Frame): number {
  const p = f.payload;
  if (p.kind === 'ARP') return 28;
  if (p.kind === 'BPDU') return 3 + 35; // LLC + Configuration BPDU
  return (p.kind === 'IPv6' ? 40 : 20) + l4Length(p, f);
}

/** Datenfeld des Ethernet-Frames: Nutzdaten und Auffüllung auf die Mindestlänge (46 Byte, mit VLAN-Tag 42) */
export function ethernetData(f: Frame): { payload: number; padding: number } {
  const payload = l3Length(f);
  const min = f.vlan !== undefined ? 42 : 46;
  return { payload, padding: Math.max(0, min - payload) };
}
