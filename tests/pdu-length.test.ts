import { describe, expect, it } from 'vitest';
import type { Frame } from '../src/net/packets';
import { dhcpLength, dnsLength, dnsNameLength, ethernetData, l3Length } from '../src/ui/pdu-length';

const MAC = '00:11:22:33:44:55';
const ip4 = (payload: any): Frame => ({ src: MAC, dst: MAC, payload: { kind: 'IPv4', src: '10.0.0.1', dst: '10.0.0.2', ttl: 64, payload } });
const ip6 = (payload: any): Frame => ({ src: MAC, dst: MAC, payload: { kind: 'IPv6', src: 'fe80::1', dst: 'fe80::2', hopLimit: 255, payload } });

describe('PDU-Längen', () => {
  it('ARP: 28 Byte, im Frame auf 46 aufgefüllt', () => {
    const f: Frame = { src: MAC, dst: MAC, payload: { kind: 'ARP', op: 'request', senderMac: MAC, senderIp: '10.0.0.1', targetMac: MAC, targetIp: '10.0.0.2' } };
    expect(ethernetData(f)).toEqual({ payload: 28, padding: 18 });
    expect(ethernetData({ ...f, vlan: 10 })).toEqual({ payload: 28, padding: 14 });
  });

  it('Ping (IPv4): 20 + 8 + 32 = 60 Byte', () => {
    expect(l3Length(ip4({ kind: 'ICMP', type: 'echo-request', id: 1, seq: 1 }))).toBe(60);
  });

  it('ICMP-Fehler: 20 + 8 + (20 + 8) = 56 Byte', () => {
    expect(l3Length(ip4({ kind: 'ICMP', type: 'time-exceeded', id: 0, seq: 0, original: { dst: '1.2.3.4', id: 1, seq: 1 } }))).toBe(56);
  });

  it('DNS: Namen im Label-Format, Antwort mit Typ A oder AAAA', () => {
    expect(dnsNameLength('www.example.com')).toBe(17);
    const q = { kind: 'DNS' as const, id: 1, name: 'www.example.com', response: false };
    expect(dnsLength(q)).toBe(12 + 17 + 4);
    expect(dnsLength({ ...q, response: true, answer: '1.2.3.4' })).toBe(33 + 16);
    expect(dnsLength({ ...q, response: true, answer: '2001:db8::1', qtype: 'AAAA' })).toBe(33 + 28);
    expect(l3Length(ip4({ kind: 'UDP', srcPort: 50000, dstPort: 53, payload: q }))).toBe(20 + 8 + 33);
  });

  it('DHCP: Optionen zählen, auf 300 Byte aufgefüllt', () => {
    const d = dhcpLength({ kind: 'DHCP', op: 'DISCOVER', xid: 1, clientMac: MAC });
    expect(d).toEqual({ length: 300, options: 4, padding: 56 });
    const ack = dhcpLength({ kind: 'DHCP', op: 'ACK', xid: 1, clientMac: MAC, yourIp: '10.0.0.5', serverIp: '10.0.0.1', mask: '255.255.255.0', gateway: '10.0.0.1', dns: '10.0.0.2' });
    expect(ack.options).toBe(3 + 6 * 5 + 1);
    expect(ack.length).toBe(300);
  });

  it('NDP: Neighbor Solicitation mit Link-Layer-Option = 40 + 32', () => {
    expect(l3Length(ip6({ kind: 'ICMPv6', type: 'ns', target: 'fe80::2', mac: MAC }))).toBe(72);
  });

  it('HTTP: Umlaute zählen als 2 Byte', () => {
    const f = ip4({ kind: 'TCP', srcPort: 80, dstPort: 50000, flags: ['ACK', 'PSH'], seq: 1, ack: 1, http: { kind: 'HTTP', status: 200, body: 'ä' } });
    const text = 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nä';
    expect(l3Length(f)).toBe(20 + 20 + text.length + 1);
  });
});
