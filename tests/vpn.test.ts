// VPN Site-to-Site: IKEv2-Aufbau, ESP-Tunnel, Fehlerfälle.
import { describe, expect, it } from 'vitest';
import { createVpnDemo, VPN_PSK } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import type { RouterDevice } from '../src/sim/devices/router';
import type { Topology } from '../src/model/topology';
import { MODP14_G, MODP14_P, modPow } from '../src/sim/vpn';
import { t } from '../src/i18n';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { hopChanges, inbound, samePacket } from '../src/ui/osi';
import { shownBy, type Frame, type Proto } from '../src/net/packets';

const HQ = t('examples.vpnHq');
const BR = t('examples.vpnBranch');

function setup(change?: (topo: Topology) => void) {
  const topo = createVpnDemo();
  change?.(topo);
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const cfg = (name: string) => topo.devices.find((d) => d.name === name)!;
  const dev = <T,>(name: string) => engine.device(cfg(name).id) as T;
  const ping = (from: string, to: string, n = 2) => {
    const lines: string[] = [];
    dev<HostDevice>(from).ping(to, (l) => lines.push(l), () => {}, n);
    engine.runUntilIdle();
    return lines.filter((l) => l.includes('Bytes=')).length;
  };
  const browse = (from: string, url: string) => {
    let r: { ok: boolean } | null = null;
    dev<HostDevice>(from).browse(url, (x) => (r = x as { ok: boolean }));
    engine.runUntilIdle();
    return r as { ok: boolean } | null;
  };
  return { topo, engine, cfg, dev, ping, browse };
}

describe('VPN Site-to-Site (IKEv2 + ESP)', () => {
  it('Filiale erreicht die Zentrale durch den Tunnel (Ping und Intranet-Webseite)', () => {
    const { ping, browse, dev } = setup();
    expect(ping('PC1', '192.168.1.10')).toBe(2);
    expect(browse('PC1', '192.168.1.20')?.ok).toBe(true);
    expect(dev<RouterDevice>(HQ).tunnel.state).toBe('up');
    expect(dev<RouterDevice>(BR).tunnel.state).toBe('up');
  });

  it('IKEv2: genau 4 Nachrichten, danach ESP; beide Seiten haben denselben Schlüssel', () => {
    const { ping, engine, dev } = setup();
    ping('PC1', '192.168.1.10', 1);
    const ike = engine.log.filter((e) => e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'UDP' && e.frame.payload.payload.payload.kind === 'IKE' && e.at === 'Switch0');
    expect(ike.map((e) => {
      const m = (e.frame!.payload as any).payload.payload;
      return `${m.exchange} ${m.response ? 'R' : 'I'}`;
    })).toEqual(['IKE_SA_INIT I', 'IKE_SA_INIT R', 'IKE_AUTH I', 'IKE_AUTH R']);
    const a = dev<RouterDevice>(HQ).tunnel;
    const b = dev<RouterDevice>(BR).tunnel;
    expect(a.keyFingerprint).toHaveLength(16);
    expect(a.keyFingerprint).toBe(b.keyFingerprint);
    expect(a.keLocal).not.toBe(b.keLocal); // öffentliche DH-Werte verschieden, Schlüssel gleich
    expect(a.childIn).toBe(b.childOut);
    expect(a.childOut).toBe(b.childIn);
  });

  it('Im Internet sind nur die WAN-Adressen zu sehen – die LAN-Adressen stecken verschlüsselt im ESP', () => {
    const { ping, engine } = setup();
    ping('PC1', '192.168.1.10');
    const wan = engine.log.filter((e) => e.at === 'Switch0' && e.frame?.payload.kind === 'IPv4');
    expect(wan.some((e) => (e.frame!.payload as any).payload.kind === 'ESP')).toBe(true);
    for (const e of wan) {
      const p = e.frame!.payload as { src: string; dst: string };
      expect(p.src.startsWith('192.168.')).toBe(false);
      expect(p.dst.startsWith('192.168.')).toBe(false);
    }
  });

  it('Internet bleibt per NAT erreichbar (nicht durch den Tunnel)', () => {
    const { ping } = setup();
    expect(ping('PC0', '8.8.8.8')).toBe(2);
    expect(ping('PC1', '8.8.8.8')).toBe(2);
  });

  it('Ohne VPN: private Netze werden im Internet nicht geroutet', () => {
    const { ping } = setup((topo) => topo.devices.forEach((d) => d.vpn && (d.vpn.enabled = false)));
    expect(ping('PC1', '192.168.1.10')).toBe(0);
  });

  it('Falscher Schlüssel: AUTHENTICATION_FAILED, kein Tunnel', () => {
    const { ping, dev, engine } = setup((topo) => {
      topo.devices.find((d) => d.name === BR)!.vpn!.psk = 'falsch';
    });
    expect(ping('PC1', '192.168.1.10', 1)).toBe(0);
    expect(dev<RouterDevice>(BR).tunnel.state).toBe('failed');
    expect(dev<RouterDevice>(HQ).tunnel.state).toBe('failed');
    const notify = engine.log.find((e) => (e.frame?.payload as any)?.payload?.payload?.notify);
    expect((notify!.frame!.payload as any).payload.payload.notify).toBe('AUTHENTICATION_FAILED');
  });

  it('Netze passen nicht: TS_UNACCEPTABLE', () => {
    const { ping, dev } = setup((topo) => {
      topo.devices.find((d) => d.name === HQ)!.vpn!.remoteNet = '192.168.3.0/24';
    });
    expect(ping('PC1', '192.168.1.10', 1)).toBe(0);
    expect(dev<RouterDevice>(BR).tunnel.error).toBe(t('sim.vpn.tsRejected'));
  });

  it('Diffie-Hellman Gruppe 14: (g^a)^b = (g^b)^a mod p', () => {
    const a = 0x1234567890abcdefn;
    const b = 0xfedcba0987654321n;
    const A = modPow(MODP14_G, a, MODP14_P);
    const B = modPow(MODP14_G, b, MODP14_P);
    expect(modPow(B, a, MODP14_P)).toBe(modPow(A, b, MODP14_P));
    expect(MODP14_P.toString(2)).toHaveLength(2048);
  });

  it('PSK im Beispiel ist gesetzt', () => {
    expect(VPN_PSK.length).toBeGreaterThan(8);
  });

  it('Spec (MCP) überträgt die VPN-Einstellungen hin und zurück, Tunnel funktioniert danach', () => {
    const spec = topologyToSpec(createVpnDemo());
    const hq = spec.devices.find((d) => d.name === HQ)!;
    expect(hq.vpn).toEqual({ peer: '203.0.113.3', local: '192.168.1.0/24', remote: '192.168.2.0/24', psk: VPN_PSK });
    const topo = specToTopology(spec).topo;
    const engine = new Engine(topo);
    engine.runUntilIdle();
    const pc1 = topo.devices.find((d) => d.name === 'PC1')!;
    const lines: string[] = [];
    (engine.device(pc1.id) as HostDevice).ping('192.168.1.10', (l) => lines.push(l), () => {}, 1);
    engine.runUntilIdle();
    expect(lines.some((l) => l.includes('Bytes='))).toBe(true);
  });

  it('OSI-Sicht: Router verschlüsselt LAN-Paket, Gegenstelle entschlüsselt ESP', () => {
    const { topo, engine, cfg, ping } = setup();
    ping('PC1', '192.168.1.10', 1);
    const br = cfg(BR);
    const hq = cfg(HQ);
    const lanIn = engine.log.find((e) => e.frame && e.link?.to.device === br.id && e.frame.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'ICMP')!;
    const out = inbound(topo, engine, lanIn.frame!, lanIn.link!.to).map((s) => s.text);
    expect(out.at(-1)).toBe(t('osi.in.vpnOut', { peer: '203.0.113.2' }));
    const espIn = engine.log.find((e) => e.frame && e.link?.to.device === hq.id && e.frame.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'ESP')!;
    const steps = inbound(topo, engine, espIn.frame!, espIn.link!.to);
    expect(steps.at(-1)?.verdict).toBe('forward');
    expect(steps.some((s) => s.text.startsWith('IPsec'))).toBe(true);
  });

  it('Filter: ESP ist auch über das innere Protokoll sichtbar, IKE nur mit „VPN“', () => {
    const { engine, ping } = setup();
    ping('PC1', '192.168.1.10', 1);
    const frames = engine.log.flatMap((e) => (e.frame ? [e.frame] : []));
    const esp = frames.find((f) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'ESP')!;
    const ike = frames.find((f) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'UDP' && f.payload.payload.payload.kind === 'IKE')!;
    const only = (...p: Proto[]) => new Set<Proto>(p);
    expect(shownBy(only('ICMP'), esp)).toBe(true);
    expect(shownBy(only('VPN'), esp)).toBe(true);
    expect(shownBy(only('TCP'), esp)).toBe(false);
    expect(shownBy(only('ICMP'), ike)).toBe(false);
    expect(shownBy(only('VPN'), ike)).toBe(true);
  });

  it('OSI: Switch erkennt ESP- und IKE-Pakete auf Ein- und Ausgang als dasselbe Paket', () => {
    const { engine, cfg, ping } = setup();
    ping('PC1', '192.168.1.10', 1);
    const sw = cfg('Switch0').id;
    const isEsp = (f: Frame) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'ESP';
    const isIke = (f: Frame) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'UDP' && f.payload.payload.payload.kind === 'IKE';
    for (const kind of [isEsp, isIke]) {
      const ins = engine.log.filter((e) => e.frame && e.link?.to.device === sw && kind(e.frame));
      const outs = engine.log.filter((e) => e.frame && e.link?.from.device === sw && kind(e.frame));
      expect(ins.length).toBeGreaterThan(1);
      // jedes empfangene Paket findet genau ein gesendetes Gegenstück (Switch flutet nicht, MAC ist bekannt)
      for (const i of ins) expect(outs.filter((o) => samePacket(i.frame!, o.frame!)).length).toBe(1);
    }
  });

  it('Änderung am Hop: Tunnelende zeigt den Wechsel zwischen äußerem und innerem IP-Header', () => {
    const { engine, cfg, ping } = setup();
    ping('PC1', '192.168.1.10', 1);
    const br = cfg(BR).id;
    const hq = cfg(HQ).id;
    const isEsp = (f: Frame) => f.payload.kind === 'IPv4' && f.payload.payload.kind === 'ESP';
    const pick = (pred: (e: (typeof engine.log)[number]) => boolean) => engine.log.find((e) => e.frame && e.link && pred(e))!.frame!;
    // Einpacken bei Branch: ICMP aus dem LAN → ESP zur Zentrale
    const lanIn = pick((e) => e.link!.to.device === br && !isEsp(e.frame!) && e.frame!.payload.kind === 'IPv4' && e.frame!.payload.payload.kind === 'ICMP');
    const espOut = pick((e) => e.link!.from.device === br && isEsp(e.frame!));
    const wrap = hopChanges(lanIn, espOut, 'router');
    const f = (c: ReturnType<typeof hopChanges>, k: string) => c.find((x) => x.key === k)!;
    expect(f(wrap, 'srcIp')).toMatchObject({ before: '192.168.2.10', after: '203.0.113.3', changed: true });
    expect(f(wrap, 'dstIp')).toMatchObject({ before: '192.168.1.10', after: '203.0.113.2', changed: true });
    expect(f(wrap, 'proto')).toMatchObject({ before: 'ICMP', after: 'ESP (50)' });
    expect(f(wrap, 'icmpId').after).toBe(t('osi.field.encrypted'));
    expect(f(wrap, 'srcIp').why).toBe(t('osi.why.wrap.ip'));
    // Auspacken bei HQ: ESP → ICMP ins LAN
    const espIn = pick((e) => e.link!.to.device === hq && isEsp(e.frame!));
    const lanOut = pick((e) => e.link!.from.device === hq && !isEsp(e.frame!) && e.frame!.payload.kind === 'IPv4' && e.frame!.payload.payload.kind === 'ICMP');
    const unwrap = hopChanges(espIn, lanOut, 'router');
    expect(f(unwrap, 'srcIp')).toMatchObject({ before: '203.0.113.3', after: '192.168.2.10', changed: true });
    expect(f(unwrap, 'dstIp')).toMatchObject({ before: '203.0.113.2', after: '192.168.1.10', changed: true });
    expect(f(unwrap, 'espSpi').after).toBe('–');
    expect(f(unwrap, 'srcIp').why).toBe(t('osi.why.unwrap.ip'));
    // Ohne Tunnel bleibt die Tabelle wie bisher (kein Protokoll-Feld)
    expect(hopChanges(lanIn, lanIn, 'switch').some((c) => c.key === 'proto')).toBe(false);
  });
});
