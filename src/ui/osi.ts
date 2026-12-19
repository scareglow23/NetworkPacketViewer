// OSI-Sicht auf ein Paket: Kapselung beim Absender, Entkapselung beim Empfänger, Vergleich mit dem vorigen Hop.
// Reine Logik (ohne DOM) – wird von pdu-view.ts dargestellt und ist testbar.
import type { Endpoint, Engine, LogEntry } from '../sim/engine';
import type { Frame } from '../net/packets';
import { espOf, frameEsp, isNdp, NATT_PORT, shortBridge, summarize, tcpLen } from '../net/packets';
import { BROADCAST_IP, BROADCAST_MAC } from '../net/addr';
import { eq6, isMulticast6 } from '../net/ipv6';
import { L3Device } from '../sim/l3';
import { SwitchDevice } from '../sim/devices/switch';
import { RouterDevice } from '../sim/devices/router';
import { L3SwitchDevice } from '../sim/devices/l3switch';
import { HostDevice } from '../sim/devices/host';
import { isRouting, type Topology } from '../model/topology';
import { t, tDyn } from '../i18n';

/** OSI-Modell: Schicht → Name (in der aktuellen Sprache) */
export const LAYER_NAMES: Readonly<Record<number, string>> = new Proxy({} as Record<number, string>, {
  get: (_, layer) => tDyn(`osi.layer.${String(layer)}`),
});

const TCPIP_KEYS: Record<number, string> = { 7: 'app', 6: 'app', 5: 'app', 4: 'transport', 3: 'internet', 2: 'link', 1: 'link' };

/** TCP/IP-Modell: Schicht → Name */
export const TCPIP_NAMES: Readonly<Record<number, string>> = new Proxy({} as Record<number, string>, {
  get: (_, layer) => tDyn(`osi.tcpip.${TCPIP_KEYS[Number(layer)] ?? 'app'}`),
});

/** OSI-Schicht → Schicht im TCP/IP-Modell (4 Schichten) */
const TCPIP_NUM: Record<number, number> = { 7: 4, 6: 4, 5: 4, 4: 3, 3: 2, 2: 1, 1: 1 };

export type LayerModel = 'osi' | 'tcpip';

/** Beschriftung einer (OSI-)Schicht im gewählten Modell */
export function layerLabel(layer: number, model: LayerModel): { num: number; name: string } {
  if (model === 'osi') return { num: layer, name: LAYER_NAMES[layer] };
  return { num: TCPIP_NUM[layer] ?? layer, name: layer === 1 ? t('osi.tcpip.linkBits') : TCPIP_NAMES[layer] };
}

/** Schichtnummern in Erklärtexten ins TCP/IP-Modell übertragen ("Schicht 4–7" → "Schicht 3–4") */
export function relabel(text: string, model: LayerModel): string {
  if (model === 'osi') return text;
  return text.replace(/((?:Schicht(?:en)?|[Ll]ayers?)\s)(\d)(?:\s?([–-])\s?(\d))?/g, (_m, pre: string, a: string, dash?: string, b?: string) => {
    const x = TCPIP_NUM[Number(a)] ?? Number(a);
    if (!b) return `${pre}${x}`;
    const y = TCPIP_NUM[Number(b)] ?? Number(b);
    return x === y ? `${pre}${x}` : `${pre}${x}${dash}${y}`;
  });
}

// ---------- Kapselung ----------

export interface Segment {
  /** Schicht, die dieses Stück hinzufügt */
  layer: number;
  label: string;
  detail: string;
  /** Anhang am Ende (FCS) statt Header vorne */
  trailer?: boolean;
  /** Angabe nie abschneiden (z. B. die MAC-Adressen im Ethernet-Header) */
  full?: boolean;
  /** von einem Zwischengerät unverändert übernommen (nicht neu erzeugt) */
  kept?: boolean;
}

/** Ein Schritt = genau eine Schicht */
export interface EncapStep {
  layer: number;
  pdu: string;
  /** in diesem Schritt hinzugefügte Teile (Header vorne, Anhänge hinten) */
  add: Segment[];
  note: string;
}

export type SenderRole = 'origin' | 'router' | 'switch' | 'hub';

function appData(f: Frame): { label: string; detail: string } | null {
  const p = f.payload;
  if (p.kind !== 'IPv4' && p.kind !== 'IPv6') return null;
  const x = p.payload;
  if (x.kind === 'UDP') {
    const m = x.payload;
    if (m.kind === 'DHCP') return { label: 'DHCP', detail: m.op };
    if (m.kind === 'DHCPv6') return { label: 'DHCPv6', detail: m.op };
    if (m.kind === 'RIP') return { label: 'RIP', detail: t('osi.ripRoutes', { n: m.routes.length }) };
    if (m.kind === 'IKE') return { label: 'IKEv2', detail: `${m.exchange} ${m.response ? t('osi.reply') : t('osi.query')}` };
    if (m.kind === 'ESP') return null; // NAT-Traversal: verschlüsseltes Paket, keine Anwendungsdaten
    if (m.response && !m.answer && m.authority?.length) return { label: 'DNS', detail: t('osi.dnsReferral', { name: m.name, zone: m.authority[0].zone }) };
    if (m.response && m.nxdomain) return { label: 'DNS', detail: t('osi.dnsNx', { name: m.name }) };
    return { label: 'DNS', detail: `${m.response ? t('osi.reply') : t('osi.query')} ${m.qtype ?? 'A'} ${m.name}` };
  }
  if (x.kind === 'TCP') {
    if (x.data) return { label: 'HTTP', detail: t('osi.fileData', { file: x.data.file, part: x.data.part, parts: x.data.parts, bytes: x.data.bytes }) };
    if (x.http) return { label: 'HTTP', detail: x.http.method ? `GET ${x.http.path ?? '/'}` : t('osi.page', { status: x.http.status ?? '' }) };
    return null; // reines TCP-Steuersegment (SYN, ACK …) ohne Nutzdaten
  }
  // ping: keine Anwendungsdaten. Die Testdaten gehören zur ICMP-Nachricht (Schicht 3, siehe encapsulation)
  return null;
}

/** Was ein Zwischengerät unverändert weiterreicht */
function passthrough(f: Frame, role: SenderRole): Segment | null {
  const p = f.payload;
  if (role === 'switch') {
    if (p.kind === 'IPv4' || p.kind === 'IPv6') return { layer: 3, label: t('osi.packetOf', { kind: p.kind }), detail: t('osi.unchanged'), kept: true };
    if (p.kind === 'ARP') return { layer: 3, label: t('osi.arpMsg'), detail: t('osi.unchanged'), kept: true };
    return null;
  }
  if (p.kind !== 'IPv4' && p.kind !== 'IPv6') return null;
  const x = p.payload;
  if (x.kind === 'TCP' || x.kind === 'UDP') {
    const app = appData(f);
    return { layer: 4, label: app ? `${x.kind} + ${app.label}` : t('osi.segmentOf', { kind: x.kind }), detail: t('osi.unchangedNat'), kept: true };
  }
  const app = appData(f);
  return { layer: 3, label: app ? t('osi.plusData', { kind: x.kind }) : x.kind, detail: t('osi.unchangedNat'), kept: true };
}

/**
 * Schritte der Kapselung, von oben nach unten – jede Schicht genau einmal.
 * origin = das Gerät erzeugt das Paket selbst; router = packt nur bis Schicht 3 aus und neu ein; switch = nur Schicht 2.
 */
export function encapsulation(f: Frame, role: SenderRole = 'origin'): EncapStep[] {
  if (role === 'hub') {
    return [
      {
        layer: 1,
        pdu: t('osi.bits'),
        add: [],
        note: t('osi.hubNote'),
      },
    ];
  }
  const p = f.payload;
  const steps: EncapStep[] = [];
  const ip = p.kind === 'IPv4' || p.kind === 'IPv6' ? p : null;
  const app = appData(f);
  const inner = role === 'origin' ? null : passthrough(f, role);

  // Schicht 7: Daten
  if (role === 'origin' && app) {
    steps.push({
      layer: 7,
      pdu: t('osi.data'),
      add: [{ layer: 7, label: app.label, detail: app.detail }],
      note: t('osi.appNote', { app: app.label }),
    });
  }

  // Schicht 4: Segment
  if (ip && role === 'origin') {
    const x = ip.payload;
    if (x.kind === 'UDP' && x.payload.kind === 'ESP') {
      // NAT-Traversal: Das ESP-Paket steckt in UDP 4500, damit ein NAT es über den Port zuordnen kann
      const esp = x.payload;
      steps.push({
        layer: 4,
        pdu: t('osi.segment'),
        add: [
          { layer: 4, label: t('osi.headerOf', { kind: 'UDP' }), detail: t('osi.portArrow', { src: x.srcPort, dst: x.dstPort }) },
          { layer: 4, label: t('osi.espHeader'), detail: `SPI 0x${esp.spi}, Seq ${esp.seq}` },
          { layer: 4, label: t('osi.espInner'), detail: summarize({ ...f, vlan: undefined, payload: esp.inner }), kept: true },
          { layer: 4, label: t('osi.espTrailer'), detail: 'ICV', trailer: true },
        ],
        note: t('osi.espNattNote'),
      });
    } else if (x.kind === 'UDP' || x.kind === 'TCP') {
      steps.push({
        layer: 4,
        pdu: t('osi.segment'),
        add: [{ layer: 4, label: t('osi.headerOf', { kind: x.kind }), detail: t('osi.portArrow', { src: x.srcPort, dst: x.dstPort }) + (x.kind === 'TCP' ? ` [${x.flags.join(',')}]` : '') }],
        note: x.kind === 'TCP' ? t('osi.tcpNote') : t('osi.udpNote'),
      });
    }
  }

  // Schicht 3: Paket (bzw. ARP-Nachricht)
  if (p.kind === 'ARP' && role === 'origin') {
    steps.push({
      layer: 3,
      pdu: t('osi.arpMsg'),
      add: [{ layer: 3, label: t('osi.arpLabel', { op: p.op === 'request' ? t('osi.query') : t('osi.reply') }), detail: t('osi.arpSeeks', { sender: p.senderIp, target: p.targetIp }) }],
      note: t('osi.arpNote'),
    });
  } else if (ip && role !== 'switch') {
    const x = ip.payload;
    const add: Segment[] = [{ layer: 3, label: t('osi.headerOf', { kind: ip.kind }), detail: `${ip.src} → ${ip.dst}, ${ip.kind === 'IPv4' ? `TTL ${ip.ttl}` : `Hop Limit ${ip.hopLimit}`}` }];
    let note =
      role === 'router'
        ? t('osi.routerL3Note', { field: ip.kind === 'IPv4' ? t('osi.theTtl') : t('osi.theHopLimit') })
        : t('osi.l3Note');
    if (role === 'origin' && x.kind === 'UDP' && x.payload.kind === 'ESP') note = t('osi.espNote', { peer: ip.dst });
    if (role === 'origin' && x.kind === 'ESP') {
      // Tunnelmodus: neuer IP-Header (WAN → Gegenstelle), ESP-Header, verschlüsseltes inneres Paket, Trailer + ICV
      add.push({ layer: 3, label: t('osi.espHeader'), detail: `SPI 0x${x.spi}, Seq ${x.seq}` });
      add.push({ layer: 3, label: t('osi.espInner'), detail: summarize({ ...f, vlan: undefined, payload: x.inner }), kept: true });
      add.push({ layer: 3, label: t('osi.espTrailer'), detail: 'ICV', trailer: true });
      note = t('osi.espNote', { peer: ip.dst });
    }
    if (role === 'origin' && (x.kind === 'ICMP' || x.kind === 'ICMPv6')) {
      const ndp = x.kind === 'ICMPv6' && isNdp(x);
      add.push({ layer: 3, label: ndp ? 'NDP' : t('osi.headerOf', { kind: x.kind }), detail: summarize({ ...f, vlan: undefined }).split(':')[0] });
      // ping: Die Testdaten sind ein Feld der ICMP-Echo-Nachricht, keine Daten einer höheren Schicht
      if (x.type === 'echo-request' || x.type === 'echo-reply') add.push({ layer: 3, label: t('osi.data'), detail: t('osi.testData') });
      note = ndp
        ? t('osi.ndpNote')
        : t('osi.icmpNote', { kind: x.kind });
    }
    if (inner) add.push(inner);
    steps.push({ layer: 3, pdu: t('osi.packet'), add, note });
  }

  // Schicht 2: Frame
  const macLines = (dst: string, src: string) => {
    const w = Math.max(t('osi.macDst').length, t('osi.macSrc').length);
    return `${t('osi.macDst').padEnd(w)} ${dst}\n${t('osi.macSrc').padEnd(w)} ${src}`;
  };
  // Ziel-MAC zuerst (wie im echten Rahmen), jede Angabe in eigener Zeile, damit nichts abgeschnitten wird
  const tag = f.vlan !== undefined ? `\n802.1Q VLAN ${f.vlan}` : '';
  const l2: Segment[] = [
    { layer: 2, label: p.kind === 'BPDU' ? t('osi.dot3Header') : t('osi.ethHeader'), detail: macLines(f.dst, f.src) + tag, full: true },
  ];
  if (p.kind === 'BPDU') l2.push({ layer: 2, label: 'STP-BPDU', detail: t('osi.bpduDetail', { root: shortBridge(p.root), cost: p.cost }) });
  if (role === 'switch' && inner) l2.push(inner);
  l2.push({ layer: 2, label: 'FCS', detail: t('osi.checksum'), trailer: true });
  steps.push({
    layer: 2,
    pdu: t('osi.frame'),
    add: l2,
    note:
      role === 'switch'
        ? t('osi.switchL2Note')
        : role === 'router'
          ? t('osi.routerL2Note')
          : p.kind === 'BPDU'
            ? t('osi.bpduL2Note')
            : t('osi.l2Note'),
  });

  // Schicht 1: Bits
  steps.push({ layer: 1, pdu: t('osi.bits'), add: [], note: t('osi.l1Note') });
  return steps;
}

/** Alle Teile in Reihenfolge auf dem Kabel nach Schritt i (neueste Header vorne, Anhänge hinten) */
export function segmentsAfter(steps: EncapStep[], i: number): Segment[] {
  let out: Segment[] = [];
  for (const s of steps.slice(0, i + 1)) {
    const head = s.add.filter((x) => !x.trailer);
    const tail = s.add.filter((x) => x.trailer);
    out = [...head, ...out, ...tail];
  }
  return out;
}

// ---------- Entkapselung beim Empfänger ----------

export type Verdict = 'up' | 'drop' | 'forward' | 'deliver';

export interface InStep {
  layer: number;
  text: string;
  /** Ergebnis dieses Schritts – der letzte Schritt bestimmt, was mit dem Paket passiert */
  verdict?: Verdict;
}

/**
 * Was macht der Empfänger mit dem Frame? Schicht für Schicht von unten nach oben.
 * sviCopy: nur die Sicht des Router-Teils eines Layer-3-Switches auf die Broadcast-Kopie an diese VLAN-Schnittstelle.
 */
export function inbound(topo: Topology, engine: Engine, f: Frame, to: Endpoint, sviCopy?: number): InStep[] {
  const cfg = topo.devices.find((d) => d.id === to.device);
  const dev = engine.device(to.device);
  if (!cfg) return [{ layer: 1, text: t('osi.in.gone') }];
  let port = cfg.ports[sviCopy ?? to.port];
  const steps: InStep[] = sviCopy !== undefined ? [] : [{ layer: 1, text: t('osi.in.signal', { port: port?.name ?? '?' }), verdict: 'up' }];
  const s = (layer: number, text: string, verdict?: Verdict) => steps.push({ layer, text, verdict });
  // Layer-3-Switch: Switch-Ports arbeiten wie beim Switch, geroutete Ports wie beim Router
  const sw = sviCopy !== undefined ? null : dev instanceof SwitchDevice ? dev : dev instanceof L3SwitchDevice && dev.fabric.isL2(to.port) ? dev.fabric : null;

  if (f.payload.kind === 'BPDU') {
    if (!sw) {
      s(2, t('osi.in.bpduNotSwitch'), 'drop');
      return steps;
    }
    const b = f.payload;
    s(2, t('osi.in.bpduCompare', { root: shortBridge(b.root), cost: b.cost }));
    s(2, t('osi.in.bpduRoles'));
    s(2, t('osi.in.bpduOwn'), 'deliver');
    return steps;
  }

  if (cfg.type === 'hub') {
    s(1, t('osi.in.hub'), 'forward');
    return steps;
  }
  if (cfg.type === 'ap') {
    s(2, t('osi.in.learn', { mac: f.src, port: port?.name ?? '?' }));
    if (f.dst === BROADCAST_MAC) s(2, t('osi.in.apFlood'), 'forward');
    else s(2, t('osi.in.lookup', { mac: f.dst }), 'forward');
    s(2, t('osi.in.apBridge'), 'forward');
    return steps;
  }
  if (sw) {
    let svi = -1;
    if (port) {
      const v = sw.isTrunk(to.port) ? (f.vlan ?? sw.nativeVlan(to.port)) : sw.accessVlan(to.port);
      s(
        2,
        sw.isTrunk(to.port)
          ? t('osi.in.vlanTrunk', { port: port.name, vlan: v, how: f.vlan === undefined ? t('osi.in.untaggedNative') : t('osi.in.tagged') })
          : t('osi.in.vlanAccess', { port: port.name, vlan: v }),
      );
      if (dev instanceof L3SwitchDevice) svi = dev.sviIndex(v);
    }
    s(2, t('osi.in.learn', { mac: f.src, port: port?.name ?? '?' }));
    const sviCfg = svi >= 0 ? cfg.ports[svi] : undefined;
    if (sviCfg && f.dst === sviCfg.mac) {
      // An die eigene VLAN-Schnittstelle: ab hier arbeitet der Router-Teil (wie eine Router-Schnittstelle)
      s(2, t('osi.in.toSvi', { svi: sviCfg.name, mac: sviCfg.mac }), 'up');
      port = sviCfg;
    } else {
      const group = (parseInt(f.dst.slice(0, 2), 16) & 1) === 1;
      if (f.dst === BROADCAST_MAC) s(2, t('osi.in.flood'), 'forward');
      else s(2, t('osi.in.lookup', { mac: f.dst }), 'forward');
      // Broadcast/Multicast: Der Router-Teil bekommt eine Kopie. Ist er gemeint (z. B. ARP nach dem Gateway,
      // DHCP für das Relay), packt er sie weiter aus – sonst bleibt es beim Weiterleiten auf Schicht 2.
      const copy = sviCfg && group ? inbound(topo, engine, f, to, svi) : [];
      const used = copy.length > 0 && copy[copy.length - 1].verdict !== 'drop';
      if (!used) s(2, t('osi.in.switchSealed'), 'forward');
      else {
        s(2, t('osi.in.sviCopy', { svi: sviCfg!.name }), 'up');
        steps.push(...copy);
      }
      return steps;
    }
  }
  if (!port) return steps;
  const multicastMac = f.dst.toUpperCase().startsWith('33:33:');
  // IPv6-Multicast-MAC einer Gruppe, in der die Karte nicht Mitglied ist (z. B. DAD für eine fremde Adresse)
  if (multicastMac && dev instanceof L3Device && engine.topo.ipv6 && !dev.joinsMulticastMac(f.dst, sviCopy ?? to.port)) {
    s(2, t('osi.in.mcastMacNotJoined', { mac: f.dst }), 'drop');
    return steps;
  }
  if (f.dst !== port.mac && f.dst !== BROADCAST_MAC && !multicastMac) {
    s(2, t('osi.in.notMyMac', { mac: f.dst, own: port.mac }), 'drop');
    return steps;
  }
  s(
    2,
    t('osi.in.macOk', { what: f.dst === BROADCAST_MAC ? t('osi.in.isBroadcast') : multicastMac ? t('osi.in.isMcastMac') : t('osi.in.isMine'), kind: f.payload.kind }),
    'up',
  );
  const p = f.payload;
  if (p.kind === 'ARP') {
    if (p.senderIp === '0.0.0.0') {
      s(
        3,
        port.ip && p.targetIp === port.ip
          ? t('osi.in.probeMine', { ip: p.targetIp })
          : t('osi.in.probeOther', { ip: p.targetIp }),
        port.ip && p.targetIp === port.ip ? 'deliver' : 'drop',
      );
      return steps;
    }
    if (port.ip && p.targetIp === port.ip && p.senderIp !== p.targetIp) {
      s(3, t('osi.in.arpForMe', { ip: port.ip, sender: p.senderIp, mac: p.senderMac }), 'deliver');
      if (p.op === 'request') s(3, t('osi.in.arpReply', { mac: port.mac, to: p.senderMac }), 'deliver');
    } else if (p.senderIp === p.targetIp) {
      s(3, t('osi.in.gratuitous', { ip: p.senderIp }), 'deliver');
    } else {
      s(3, t('osi.in.arpOther', { ip: p.targetIp }), 'drop');
    }
    return steps;
  }
  if (p.kind === 'IPv6') {
    const m = p.payload;
    const mine = dev instanceof L3Device && dev.isLocalIp6(p.dst);
    if (!mine) {
      if (isRouting(cfg.type) && !isMulticast6(p.dst)) {
        s(3, t('osi.in.v6Forward', { dst: p.dst }), 'forward');
      } else {
        s(3, t('osi.in.v6NotMine', { dst: p.dst }), 'drop');
      }
      return steps;
    }
    s(3, t('osi.in.v6Mine', { dst: p.dst, what: isMulticast6(p.dst) ? t('osi.in.mcastMember') : t('osi.in.belongsToMe'), kind: m.kind }), 'up');
    if (m.kind !== 'ICMPv6') {
      s(4, t('osi.in.l4', { kind: m.kind, port: m.dstPort }), 'up');
      s(7, summarize(f), 'deliver');
      return steps;
    }
    switch (m.type) {
      case 'ns':
        s(3, t('osi.in.ns', { target: m.target }), 'deliver');
        break;
      case 'na':
        s(3, t('osi.in.na', { target: m.target, mac: m.mac }), 'deliver');
        break;
      case 'rs':
        if (isRouting(cfg.type)) s(3, t('osi.in.rsRouter'), 'deliver');
        else s(3, t('osi.in.rsOther'), 'drop');
        break;
      case 'ra':
        {
          // Was das Gerät tatsächlich damit gemacht hat: neue Adresse, schon vorhanden oder statisch
          const prefix = `${m.prefix}/${m.prefixLen}`;
          const r = dev instanceof HostDevice ? dev.raResult.get(f) : undefined;
          const text =
            r?.kind === 'known'
              ? t('osi.in.raKnown', { prefix, addr: r.addr ?? '' })
              : r?.kind === 'new'
                ? t('osi.in.raNew', { prefix, addr: r.addr ?? '' })
                : r?.kind === 'static'
                  ? t('osi.in.raStatic', { prefix })
                  : t('osi.in.ra', { prefix });
          s(3, text, 'deliver');
        }
        break;
      case 'echo-request':
        s(3, t('osi.in.echo6'), 'deliver');
        break;
      default:
        s(3, t('osi.in.icmp6Result', { summary: summarize(f) }), 'deliver');
    }
    return steps;
  }
  if (dev instanceof RouterDevice) {
    // VPN: IKE und ESP an die eigene WAN-Adresse übernimmt der Tunnel bzw. die Einwahl (an NAT und Firewall vorbei)
    const own = to.port === 2 ? dev.vpnOwner(p) : null;
    if (own?.esp) {
      const esp = own.esp;
      if (own.udp) {
        s(3, t('osi.in.v4Mine', { dst: p.dst, what: t('osi.in.belongsToMe'), kind: 'UDP' }), 'up');
        s(4, t('osi.in.espNatt', { port: own.udp.dstPort }), 'up');
      } else {
        s(3, t('osi.in.espMine', { dst: p.dst }), 'up');
      }
      const user = own.kind === 'ra' ? [...dev.ra.sessions.values()].find((x) => x.childIn === esp.spi)?.user : undefined;
      s(3, user ? t('osi.in.espDecryptRa', { spi: esp.spi, user }) : t('osi.in.espDecrypt', { spi: esp.spi, peer: p.src }));
      s(3, t('osi.in.espForward', { src: esp.inner.src, dst: esp.inner.dst }), 'forward');
      return steps;
    }
    if (own?.ike) {
      s(3, t('osi.in.v4Mine', { dst: p.dst, what: t('osi.in.belongsToMe'), kind: 'UDP' }), 'up');
      s(4, t('osi.in.l4', { kind: 'UDP', port: own.udp?.dstPort ?? 500 }), 'up');
      s(7, own.kind === 'ra' ? t('osi.in.ikeRa', { exchange: own.ike.exchange }) : t('osi.in.ike', { exchange: own.ike.exchange }), 'deliver');
      return steps;
    }
    const fw = dev.firewallPreview(p, to.port);
    const rule = fw && fw.rule >= 0 ? cfg.firewall?.rules[fw.rule] : undefined;
    // Regeln mit Port oder TCP/UDP schauen bis in Schicht 4
    const fwLayer = rule && (rule.port.trim() || rule.proto === 'tcp' || rule.proto === 'udp') ? 4 : 3;
    if (fw && !fw.allow) {
      s(fwLayer, t('osi.in.fwDrop', { reason: fw.reason }), 'drop');
      return steps;
    }
    if (fw) s(3, t('osi.in.fwPass', { reason: fw.reason }));
  }
  const local = p.dst === BROADCAST_IP || (dev instanceof L3Device && dev.isLocalIp(p.dst));
  if (!local) {
    if (isRouting(cfg.type)) {
      s(3, t('osi.in.v4Forward', { dst: p.dst }), 'forward');
      const client = dev instanceof RouterDevice ? dev.ra.sessionFor(p.dst) : null;
      if (client) s(3, t('osi.in.vpnOutRa', { user: client.user, ip: client.peerIp }), 'forward');
      else if (dev instanceof RouterDevice && to.port !== 2 && dev.tunnel.matches(p)) s(3, t('osi.in.vpnOut', { peer: cfg.vpn?.peer ?? '' }), 'forward');
      else if (cfg.nat && to.port !== 2) s(3, t('osi.in.natOut'), 'forward');
    } else if (cfg.type === 'internet') {
      s(3, t('osi.in.internetDrop', { dst: p.dst }), 'drop');
    } else {
      s(3, t('osi.in.hostDrop', { dst: p.dst }), 'drop');
    }
    return steps;
  }
  // Endgerät mit VPN-Verbindung: ESP (direkt oder in UDP 4500) vom Gateway entschlüsseln
  const hostEsp = dev instanceof HostDevice ? espOf(p) : null;
  if (hostEsp && dev instanceof HostDevice && dev.vpnClient.state === 'up' && p.src === dev.vpnClient.gateway) {
    const udp = p.payload.kind === 'UDP';
    s(3, udp ? t('osi.in.v4Mine', { dst: p.dst, what: t('osi.in.belongsToMe'), kind: 'UDP' }) : t('osi.in.espMine', { dst: p.dst }), 'up');
    if (udp) s(4, t('osi.in.espNatt', { port: NATT_PORT }), 'up');
    s(3, t('osi.in.espDecryptHost', { spi: hostEsp.spi }));
    s(3, t('osi.in.espHost', { src: hostEsp.inner.src, dst: hostEsp.inner.dst }), 'deliver');
    return steps;
  }
  if (cfg.type === 'router' && cfg.nat && to.port === 2 && p.dst === port.ip && p.payload.kind !== 'ICMP' && p.payload.kind !== 'ESP') {
    const l4 = p.payload;
    const fwd = cfg.portForwards?.find((x) => x.proto.toUpperCase() === l4.kind && x.port === l4.dstPort);
    if (fwd) s(3, t('osi.in.dnat', { from: `${p.dst}:${l4.dstPort}`, to: `${fwd.insideIp}:${fwd.insidePort}` }), 'forward');
    else s(3, t('osi.in.natBack'), 'forward');
    return steps;
  }
  s(3, t('osi.in.v4Mine', { dst: p.dst, what: p.dst === BROADCAST_IP ? t('osi.in.isBroadcast') : t('osi.in.belongsToMe'), kind: p.payload.kind }), 'up');
  const x = p.payload;
  if (x.kind === 'ICMP') {
    if (x.type === 'echo-request') s(3, t('osi.in.echo'), 'deliver');
    else s(3, t('osi.in.icmpResult', { summary: summarize(f) }), 'deliver');
  } else if (x.kind === 'ESP') {
    s(3, t('l3.noEsp'), 'drop');
  } else {
    s(4, t('osi.in.l4', { kind: x.kind, port: x.dstPort }), 'up');
    s(7, summarize(f), 'deliver');
  }
  return steps;
}

// ---------- Vorheriger Hop: Was hat sich am Zwischengerät geändert? ----------

/** Gehören zwei Frames zum selben (weitergeleiteten) Paket? */
/** Ist `res` die Antwort eines Geräts auf das empfangene `req`? (ping, ARP, NDP, DNS, DHCP, DHCPv6, TCP/HTTP) */
export function isResponse(req: Frame, res: Frame): boolean {
  const q = req.payload;
  const r = res.payload;
  if (q.kind === 'ARP' && r.kind === 'ARP') return q.op === 'request' && r.op === 'reply' && r.senderIp === q.targetIp && r.targetIp === q.senderIp;
  if ((q.kind !== 'IPv4' || r.kind !== 'IPv4') && (q.kind !== 'IPv6' || r.kind !== 'IPv6')) return false;
  const a = q.payload;
  const b = r.payload;
  const same = (s: string, t: string) => (q.kind === 'IPv6' ? eq6(s, t) : s === t);
  if ((a.kind === 'ICMP' && b.kind === 'ICMP') || (a.kind === 'ICMPv6' && b.kind === 'ICMPv6')) {
    if (a.type === 'echo-request') return b.type === 'echo-reply' && a.id === b.id && a.seq === b.seq && same(r.dst, q.src);
    if (a.kind === 'ICMPv6' && b.kind === 'ICMPv6') {
      if (a.type === 'ns') return b.type === 'na' && !!a.target && b.target === a.target;
      if (a.type === 'rs') return b.type === 'ra';
    }
    return false;
  }
  if (a.kind === 'UDP' && b.kind === 'UDP') {
    const m = a.payload;
    const n = b.payload;
    if (m.kind === 'DNS' && n.kind === 'DNS') return !m.response && n.response && m.id === n.id && m.name === n.name;
    if (m.kind === 'DHCP' && n.kind === 'DHCP') {
      const next: Record<string, string> = { DISCOVER: 'OFFER', REQUEST: 'ACK' };
      return m.xid === n.xid && (next[m.op] === n.op || (m.op === 'REQUEST' && n.op === 'NAK'));
    }
    if (m.kind === 'DHCPv6' && n.kind === 'DHCPv6') {
      const next: Record<string, string> = { SOLICIT: 'ADVERTISE', REQUEST: 'REPLY', 'INFORMATION-REQUEST': 'REPLY' };
      return m.xid === n.xid && next[m.op] === n.op;
    }
    return false;
  }
  if (a.kind === 'TCP' && b.kind === 'TCP') {
    // Antwortsegment: Ports und Adressen vertauscht, bestätigt das empfangene Segment
    if (a.srcPort !== b.dstPort || a.dstPort !== b.srcPort || !same(q.src, r.dst) || !same(q.dst, r.src)) return false;
    if (a.flags.includes('SYN') && !a.flags.includes('ACK')) return b.flags.includes('SYN') && b.flags.includes('ACK');
    if (a.http?.method) return !!b.http?.status;
    if (a.flags.includes('SYN') && a.flags.includes('ACK')) return !b.flags.includes('SYN') && b.ack === a.seq + 1;
    // Download: ACK bestätigt die Daten bis hinter dieses Segment; FIN wird mit FIN bzw. ACK beantwortet
    if (a.data) return !b.data && b.flags.includes('ACK') && b.ack >= a.seq + tcpLen(a);
    // ACK des Clients schiebt das Fenster weiter: Der Server schickt die nächsten Daten ab der bestätigten Nummer
    if (b.data && !a.http && !a.flags.includes('FIN')) return b.seq === a.ack;
    if (a.flags.includes('FIN')) return b.ack === a.seq + 1;
    return false;
  }
  return false;
}

/** ESP im Tunnel: das innere Paket als eigener Frame (mit den MAC-Adressen des äußeren) */
function espInner(f: Frame): Frame | null {
  const esp = frameEsp(f);
  return esp ? { ...f, payload: esp.inner } : null;
}

/**
 * Für den Vergleich über einen VPN-Router: Ist genau einer der Frames ESP, wird dessen inneres Paket verglichen
 * (LAN-Paket rein → ESP raus bzw. ESP rein → inneres Paket raus).
 */
export function unwrapTunnel(a: Frame, b: Frame): [Frame, Frame] {
  const ia = espInner(a);
  const ib = espInner(b);
  if (ia && !ib) return [ia, b];
  if (ib && !ia) return [a, ib];
  return [a, b];
}

export function samePacket(a0: Frame, b0: Frame): boolean {
  const [a, b] = unwrapTunnel(a0, b0);
  const x = a.payload;
  const y = b.payload;
  if (x.kind === 'ARP' && y.kind === 'ARP') return x.op === y.op && x.senderIp === y.senderIp && x.targetIp === y.targetIp && x.senderMac === y.senderMac;
  if ((x.kind !== 'IPv4' || y.kind !== 'IPv4') && (x.kind !== 'IPv6' || y.kind !== 'IPv6')) return false;
  const l4a = x.payload;
  const l4b = y.payload;
  if (l4a.kind !== l4b.kind) return false;
  const same = (s: string, t: string) => (x.kind === 'IPv6' ? eq6(s, t) : s === t);
  const srcSame = same(x.src, y.src);
  const dstSame = same(x.dst, y.dst);
  // DHCP über Relay: Adressen ändern sich komplett, Transaktion bleibt gleich
  if (l4a.kind === 'UDP' && l4b.kind === 'UDP' && l4a.payload.kind === 'DHCP' && l4b.payload.kind === 'DHCP') {
    return l4a.payload.xid === l4b.payload.xid && l4a.payload.op === l4b.payload.op;
  }
  if (!srcSame && !dstSame) return false;
  const routed = srcSame && dstSame; // ohne NAT bleiben Ports/IDs gleich
  if ((l4a.kind === 'ICMP' && l4b.kind === 'ICMP') || (l4a.kind === 'ICMPv6' && l4b.kind === 'ICMPv6')) {
    if (l4a.type !== l4b.type || l4a.seq !== l4b.seq) return false;
    if (l4a.kind === 'ICMPv6' && l4b.kind === 'ICMPv6' && l4a.target !== l4b.target) return false;
    return !routed || l4a.id === l4b.id;
  }
  if (l4a.kind === 'TCP' && l4b.kind === 'TCP') {
    if (l4a.flags.join() !== l4b.flags.join() || l4a.seq !== l4b.seq || l4a.ack !== l4b.ack) return false;
    return !routed || (l4a.srcPort === l4b.srcPort && l4a.dstPort === l4b.dstPort);
  }
  if (l4a.kind === 'UDP' && l4b.kind === 'UDP') {
    const m = l4a.payload;
    const n = l4b.payload;
    if (m.kind !== n.kind) return false;
    if (m.kind === 'DNS' && n.kind === 'DNS' && (m.id !== n.id || m.response !== n.response)) return false;
    if (m.kind === 'DHCPv6' && n.kind === 'DHCPv6' && (m.xid !== n.xid || m.op !== n.op)) return false;
    // NAT-Traversal: ESP in UDP – dasselbe Paket, auch wenn ein NAT Adresse und Port geändert hat
    if (m.kind === 'ESP' && n.kind === 'ESP') return m.spi === n.spi && m.seq === n.seq;
    if (m.kind === 'IKE' && n.kind === 'IKE' && (m.exchange !== n.exchange || m.response !== n.response || m.msgId !== n.msgId || m.spiI !== n.spiI)) return false;
    return !routed || (l4a.srcPort === l4b.srcPort && l4a.dstPort === l4b.dstPort);
  }
  // ESP (beide außen): dieselbe Security Association und Sequenznummer = dasselbe Paket
  if (l4a.kind === 'ESP' && l4b.kind === 'ESP') return l4a.spi === l4b.spi && l4a.seq === l4b.seq;
  return false;
}

/**
 * Den Frame suchen, den der Absender kurz vorher empfangen und weitergeleitet hat.
 * sentAt = Zeitpunkt, zu dem der betrachtete Frame losgeschickt wurde.
 */
export function previousHop(log: readonly LogEntry[], frame: Frame, link: { from: Endpoint; to: Endpoint }, sentAt: number): LogEntry | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (!e.frame || !e.link || e.time > sentAt) continue;
    if (e.link.to.device !== link.from.device) continue;
    if (e.frame.payload.kind === 'BPDU') continue;
    if (e.frame === frame) continue;
    if (samePacket(e.frame, frame)) return e;
  }
  return null;
}

export interface FieldChange {
  layer: number;
  /** Sprachunabhängiger Schlüssel des Felds */
  key: FieldKey;
  /** Anzeigename des Felds */
  field: string;
  before: string;
  after: string;
  changed: boolean;
  why?: string;
}

type FieldKey = 'srcMac' | 'dstMac' | 'vlanTag' | 'srcIp' | 'dstIp' | 'ttl' | 'hopLimit' | 'proto' | 'espSpi' | 'srcPort' | 'dstPort' | 'icmpId';

function fieldsOf(f: Frame, tunnel = false): { layer: number; key: FieldKey; value: string }[] {
  const out: { layer: number; key: FieldKey; value: string }[] = [
    { layer: 2, key: 'srcMac', value: f.src },
    { layer: 2, key: 'dstMac', value: f.dst },
    { layer: 2, key: 'vlanTag', value: f.vlan !== undefined ? `VLAN ${f.vlan}` : t('osi.field.none') },
  ];
  const p = f.payload;
  if (p.kind === 'IPv4' || p.kind === 'IPv6') {
    out.push(
      { layer: 3, key: 'srcIp', value: p.src },
      { layer: 3, key: 'dstIp', value: p.dst },
      { layer: 3, key: p.kind === 'IPv4' ? 'ttl' : 'hopLimit', value: String(p.kind === 'IPv4' ? p.ttl : p.hopLimit) },
    );
    const x = p.payload;
    // Am VPN-Tunnelende zusätzlich das Protokoll im IP-Header (ICMP/TCP/UDP ↔ ESP) und die SPI
    const esp = frameEsp(f);
    if (tunnel) out.push({ layer: 3, key: 'proto', value: x.kind === 'ESP' ? 'ESP (50)' : esp ? 'UDP 4500 (ESP)' : x.kind });
    if (esp) out.push({ layer: 3, key: 'espSpi', value: `0x${esp.spi}` });
    if (x.kind === 'ESP') {
      // keine Ports
    } else if (x.kind === 'TCP' || x.kind === 'UDP') {
      out.push({ layer: 4, key: 'srcPort', value: String(x.srcPort) }, { layer: 4, key: 'dstPort', value: String(x.dstPort) });
    } else if (x.kind === 'ICMP') {
      out.push({ layer: 3, key: 'icmpId', value: String(x.id) });
    }
  }
  return out;
}

/** Feldweiser Vergleich mit Begründung, warum sich etwas geändert hat */
export function hopChanges(before: Frame, after: Frame, senderType: string): FieldChange[] {
  const isEsp = (f: Frame) => frameEsp(f) !== null;
  // VPN-Tunnelende: Der Router packt ein (wrap) oder aus (unwrap) – der IP-Header auf dem Kabel ist ein anderer
  const wrap = isEsp(after) && !isEsp(before);
  const unwrap = isEsp(before) && !isEsp(after);
  const tunnel = wrap || unwrap;
  const a = fieldsOf(before, tunnel);
  const b = fieldsOf(after, tunnel);
  // Felder, die es nur auf einer Seite gibt (z. B. Ports im verschlüsselten Teil), auch zeigen
  const fields = [...b];
  for (const f of a) if (!fields.some((x) => x.key === f.key)) fields.push({ ...f, value: '' });
  const order: FieldKey[] = ['srcMac', 'dstMac', 'vlanTag', 'srcIp', 'dstIp', 'ttl', 'hopLimit', 'proto', 'espSpi', 'srcPort', 'dstPort', 'icmpId'];
  fields.sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key));
  const hidden = t('osi.field.encrypted');
  const isRouter = senderType === 'router' || senderType === 'internet';
  return fields.map((f) => {
    const oldRaw = a.find((x) => x.key === f.key)?.value;
    const old = oldRaw ?? (tunnel ? (wrap ? '–' : hidden) : '–');
    const now = f.value || (wrap ? hidden : '–');
    const changed = old !== now;
    let why: string | undefined;
    if (changed && tunnel && f.key !== 'srcMac' && f.key !== 'dstMac' && f.key !== 'vlanTag') {
      // NAT-Traversal: Die Ports auf der ESP-Seite sind die des äußeren UDP-Kopfs (4500)
      const outer = (wrap ? after : before).payload;
      const natt = outer.kind === 'IPv4' && outer.payload.kind === 'UDP';
      const k =
        f.key === 'srcIp' || f.key === 'dstIp'
          ? 'ip'
          : f.key === 'ttl'
            ? 'ttl'
            : f.key === 'proto'
              ? 'proto'
              : f.key === 'espSpi'
                ? 'spi'
                : natt && (f.key === 'srcPort' || f.key === 'dstPort')
                  ? 'natt'
                  : 'l4';
      why = tDyn(`osi.why.${wrap ? 'wrap' : 'unwrap'}.${k}`);
    } else if (changed) {
      switch (f.key) {
        case 'srcMac':
          why = isRouter ? t('osi.why.srcMac') : undefined;
          break;
        case 'dstMac':
          why = isRouter ? t('osi.why.dstMac') : undefined;
          break;
        case 'vlanTag':
          why = after.vlan !== undefined ? t('osi.why.vlanAdd') : t('osi.why.vlanRemove');
          break;
        case 'ttl':
        case 'hopLimit':
          why = t('osi.why.ttl');
          break;
        case 'srcIp':
          why = t('osi.why.srcIp');
          break;
        case 'dstIp':
          why = t('osi.why.dstIp');
          break;
        case 'srcPort':
        case 'dstPort':
        case 'icmpId':
          why = t('osi.why.pat');
          break;
      }
      // DHCP-Relay: Broadcast wird zu Unicast an den Server (bzw. zurück)
      const p = after.payload;
      if ((f.key === 'srcIp' || f.key === 'dstIp') && (p.kind === 'IPv4' && p.payload.kind === 'UDP' && p.payload.payload.kind === 'DHCP')) {
        why = t('osi.why.relay');
      }
    }
    return { layer: f.layer, key: f.key, field: tDyn(`osi.field.${f.key}`), before: old, after: now, changed, why };
  });
}
