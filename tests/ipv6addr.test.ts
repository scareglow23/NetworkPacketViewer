import { describe, expect, it } from 'vitest';
import {
  eq6,
  formatIp6,
  isLinkLocal,
  isMulticast6,
  isValidIp6,
  linkLocal,
  multicastMac,
  network6,
  norm6,
  parseIp6,
  sameNet6,
  slaacAddress,
  solicitedNode,
} from '../src/net/ipv6';

describe('IPv6-Adressen', () => {
  it('parst und kürzt nach RFC 5952', () => {
    expect(norm6('2001:0DB8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
    expect(norm6('2001:db8:0:0:1:0:0:1')).toBe('2001:db8::1:0:0:1');
    expect(norm6('::')).toBe('::');
    expect(norm6('fe80::')).toBe('fe80::');
    expect(norm6('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2:3:4:5:6');
    expect(formatIp6(parseIp6('0:0:0:0:0:0:0:1')!)).toBe('::1');
  });

  it('erkennt ungültige Adressen', () => {
    for (const bad of ['', '1:2:3', '2001:db8:::1', 'g::1', '1::2::3', '12345::1', '192.168.1.1']) expect(isValidIp6(bad)).toBe(false);
    expect(isValidIp6('2001:db8::')).toBe(true);
  });

  it('vergleicht Netze und Adressen', () => {
    expect(sameNet6('2001:db8:1::10', '2001:db8:1::ffff', 64)).toBe(true);
    expect(sameNet6('2001:db8:1::10', '2001:db8:2::10', 64)).toBe(false);
    expect(network6('2001:db8:1:0:abcd::1', 64)).toBe('2001:db8:1::');
    expect(eq6('2001:DB8::1', '2001:db8:0::1')).toBe(true);
  });

  it('EUI-64, Link-Local und SLAAC aus der MAC', () => {
    // 00:1A:2B:3C:4D:5E → 021a:2bff:fe3c:4d5e
    expect(linkLocal('00:1A:2B:3C:4D:5E')).toBe('fe80::21a:2bff:fe3c:4d5e');
    expect(slaacAddress('2001:db8:1::', '00:1A:2B:3C:4D:5E')).toBe('2001:db8:1:0:21a:2bff:fe3c:4d5e');
    expect(isLinkLocal('fe80::1')).toBe(true);
    expect(isLinkLocal('2001:db8::1')).toBe(false);
  });

  it('Multicast: Solicited-Node und 33:33-MAC', () => {
    expect(solicitedNode('2001:db8::21a:2bff:fe3c:4d5e')).toBe('ff02::1:ff3c:4d5e');
    expect(multicastMac('ff02::1:ff3c:4d5e')).toBe('33:33:FF:3C:4D:5E');
    expect(multicastMac('ff02::1')).toBe('33:33:00:00:00:01');
    expect(isMulticast6('ff02::1')).toBe(true);
  });
});
