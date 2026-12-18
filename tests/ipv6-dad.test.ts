// Duplicate Address Detection (DAD): erst prüfen, dann die IPv6-Adresse benutzen. Fremde Geräte verwerfen
// die Neighbor Solicitation schon auf Schicht 2 (Multicast-MAC einer Gruppe, in der sie nicht Mitglied sind).
import { expect, it } from 'vitest';
import { ipv6Slaac } from '../src/task/examples';
import { Engine, type LogEntry } from '../src/sim/engine';
import { HostDevice } from '../src/sim/devices/host';
import { linkLocal, multicastMac, slaacAddress, solicitedNode } from '../src/net/ipv6';
import { t } from '../src/i18n';
import type { Topology } from '../src/model/topology';

const run = (topo: Topology) => {
  const e = new Engine(topo);
  e.startIpv6();
  e.runUntilIdle();
  return e;
};
const named = (topo: Topology, name: string) => topo.devices.find((d) => d.name === name)!;
/** DAD-Nachrichten: Neighbor Solicitation mit Absender :: */
const dadFrames = (e: Engine) =>
  e.log.filter((l): l is LogEntry & { frame: NonNullable<LogEntry['frame']> } => {
    const p = l.frame?.payload;
    return !!p && p.kind === 'IPv6' && p.src === '::' && p.payload.kind === 'ICMPv6' && p.payload.type === 'ns';
  });

it('SLAAC: Adresse erst nach DAD, Nachricht von :: an die Solicited-Node-Gruppe', () => {
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const pc0 = named(topo, 'PC0');
  const addr = slaacAddress('2001:db8:1::', pc0.ports[0].mac);
  expect((e.device(pc0.id) as HostDevice).global6(0)).toBe(addr);
  const forAddr = dadFrames(e).filter((l) => l.frame.payload.kind === 'IPv6' && l.frame.payload.payload.kind === 'ICMPv6' && l.frame.payload.payload.target === addr);
  expect(forAddr.length).toBeGreaterThan(0);
  const p = forAddr[0].frame.payload;
  expect(p.kind === 'IPv6' && p.dst).toBe(solicitedNode(addr));
  expect(forAddr[0].frame.dst).toBe(multicastMac(solicitedNode(addr)));
});

it('Andere Geräte verwerfen die DAD-Nachricht schon auf Schicht 2', () => {
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const nb0 = named(topo, 'Notebook0');
  const atNb = dadFrames(e).filter((l) => l.link?.to.device === nb0.id);
  expect(atNb.length).toBeGreaterThan(0);
  expect(atNb.every((l) => l.dropped === t('l3.mcastMacNotJoined', { mac: l.frame.dst }))).toBe(true);
});

it('Link-Local wird vor der Router Solicitation geprüft', () => {
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const pc0 = named(topo, 'PC0');
  const ll = linkLocal(pc0.ports[0].mac);
  const fromPc = e.log.filter((l) => l.link?.from.device === pc0.id && l.frame?.payload.kind === 'IPv6');
  const firstDad = fromPc.findIndex((l) => l.frame!.payload.kind === 'IPv6' && l.frame!.payload.src === '::' && l.frame!.payload.payload.kind === 'ICMPv6' && l.frame!.payload.payload.target === ll);
  const firstRs = fromPc.findIndex((l) => l.frame!.payload.kind === 'IPv6' && l.frame!.payload.payload.kind === 'ICMPv6' && l.frame!.payload.payload.type === 'rs');
  expect(firstDad).toBeGreaterThanOrEqual(0);
  expect(firstRs).toBeGreaterThan(firstDad);
});

it('Doppelt vergebene Adresse: Der andere antwortet, der PC benutzt die Adresse nicht', () => {
  const topo = ipv6Slaac().solution();
  const pc0 = named(topo, 'PC0');
  const nb0 = named(topo, 'Notebook0');
  const addr = slaacAddress('2001:db8:1::', pc0.ports[0].mac);
  // Notebook0 hat genau diese Adresse schon statisch
  nb0.ip6Mode = 'static';
  Object.assign(nb0.ports[0], { ip6: addr, prefix6: 64 });
  const e = run(topo);
  expect((e.device(pc0.id) as HostDevice).global6(0)).toBeNull();
  expect(e.log.some((l) => l.result === 'fail' && l.info === t('host.dadDuplicate', { ip: addr }))).toBe(true);
});

it('OSI-Ansicht: Bei einem fremden Gerät endet die DAD-Nachricht auf Schicht 2', async () => {
  const { inbound } = await import('../src/ui/osi');
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const nb0 = named(topo, 'Notebook0');
  const entry = dadFrames(e).find((l) => l.link?.to.device === nb0.id)!;
  const steps = inbound(topo, e, entry.frame, entry.link!.to);
  const last = steps[steps.length - 1];
  expect(last.layer).toBe(2);
  expect(last.verdict).toBe('drop');
});

it('MAC-Filter: eigene MAC, Broadcast, alle Knoten und eine Solicited-Node-Gruppe für Link-Local und global', () => {
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const pc0 = named(topo, 'PC0');
  const list = (e.device(pc0.id) as HostDevice).macFilter6(0);
  expect(list.map((x) => x.kind)).toEqual(['own', 'broadcast', 'allNodes', 'solicited']);
  const sn = list[3];
  expect(sn.addrs).toEqual([linkLocal(pc0.ports[0].mac), slaacAddress('2001:db8:1::', pc0.ports[0].mac)]);
  expect(sn.mac).toBe('33:33:FF:' + pc0.ports[0].mac.toUpperCase().slice(9));
  const router = topo.devices.find((d) => d.type === 'router')!;
  expect((e.device(router.id) as HostDevice).macFilter6(0).some((x) => x.kind === 'allRouters')).toBe(true);
});

it('OSI-Ansicht: erstes Router Advertisement bildet die Adresse, ein späteres findet sie schon vor', async () => {
  const { inbound } = await import('../src/ui/osi');
  const topo = ipv6Slaac().solution();
  const e = run(topo);
  const pc0 = named(topo, 'PC0');
  const addr = slaacAddress('2001:db8:1::', pc0.ports[0].mac);
  const ras = e.log.filter((l) => l.link?.to.device === pc0.id && l.frame?.payload.kind === 'IPv6' && l.frame.payload.payload.kind === 'ICMPv6' && l.frame.payload.payload.type === 'ra');
  expect(ras.length).toBeGreaterThanOrEqual(2);
  const text = (l: (typeof ras)[number]) => inbound(topo, e, l.frame!, l.link!.to).at(-1)!.text;
  expect(text(ras[0])).toBe(t('osi.in.raNew', { prefix: '2001:db8:1::/64', addr }));
  expect(text(ras[ras.length - 1])).toBe(t('osi.in.raKnown', { prefix: '2001:db8:1::/64', addr }));
});

it('Während DAD auf „Statisch“ umgestellt: Die automatische Adresse wird nicht mehr eingetragen', () => {
  const topo = ipv6Slaac().solution();
  const pc0 = named(topo, 'PC0');
  const e = new Engine(topo);
  e.startIpv6();
  // Bis das Router Advertisement da ist und DAD für die globale Adresse läuft
  for (let i = 0; i < 4; i++) e.advance();
  pc0.ip6Mode = 'static';
  e.runUntilIdle();
  expect(pc0.ports[0].ip6).toBeUndefined();
});
