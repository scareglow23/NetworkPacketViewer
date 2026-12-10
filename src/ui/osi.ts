// OSI-Sicht auf ein Paket: Kapselung beim Absender, Entkapselung beim Empfänger, Vergleich mit dem vorigen Hop.
// Reine Logik (ohne DOM) – wird von pdu-view.ts dargestellt und ist testbar.
import type { Endpoint, Engine, LogEntry } from '../sim/engine';
import type { Frame } from '../net/packets';
import { isNdp, shortBridge, summarize } from '../net/packets';
import { BROADCAST_IP, BROADCAST_MAC } from '../net/addr';
import { eq6, isMulticast6 } from '../net/ipv6';
import { L3Device } from '../sim/l3';
import { SwitchDevice } from '../sim/devices/switch';
import { RouterDevice } from '../sim/devices/router';
import type { Topology } from '../model/topology';

export const LAYER_NAMES: Record<number, string> = {
  7: 'Anwendung',
  6: 'Darstellung',
  5: 'Sitzung',
  4: 'Transport',
  3: 'Vermittlung',
  2: 'Sicherung',
  1: 'Bitübertragung',
};

/** TCP/IP-Modell: Schicht → Name */
export const TCPIP_NAMES: Record<number, string> = { 7: 'Anwendung', 6: 'Anwendung', 5: 'Anwendung', 4: 'Transport', 3: 'Internet', 2: 'Netzzugang', 1: 'Netzzugang' };

/** OSI-Schicht → Schicht im TCP/IP-Modell (4 Schichten) */
const TCPIP_NUM: Record<number, number> = { 7: 4, 6: 4, 5: 4, 4: 3, 3: 2, 2: 1, 1: 1 };

export type LayerModel = 'osi' | 'tcpip';

/** Beschriftung einer (OSI-)Schicht im gewählten Modell */
export function layerLabel(layer: number, model: LayerModel): { num: number; name: string } {
  if (model === 'osi') return { num: layer, name: LAYER_NAMES[layer] };
  return { num: TCPIP_NUM[layer] ?? layer, name: layer === 1 ? 'Netzzugang (Bits)' : TCPIP_NAMES[layer] };
}

/** Schichtnummern in Erklärtexten ins TCP/IP-Modell übertragen ("Schicht 4–7" → "Schicht 3–4") */
export function relabel(text: string, model: LayerModel): string {
  if (model === 'osi') return text;
  return text.replace(/(Schicht(?:en)?\s)(\d)(?:\s?([–-])\s?(\d))?/g, (_m, pre: string, a: string, dash?: string, b?: string) => {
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
    return { label: 'DNS', detail: `${m.response ? 'Antwort' : 'Anfrage'} ${m.qtype ?? 'A'} ${m.name}` };
  }
  if (x.kind === 'TCP') {
    if (x.http) return { label: 'HTTP', detail: x.http.method ? `GET ${x.http.path ?? '/'}` : `${x.http.status} + Seite` };
    return null; // reines TCP-Steuersegment (SYN, ACK …) ohne Nutzdaten
  }
  if ((x.kind === 'ICMP' || x.kind === 'ICMPv6') && (x.type === 'echo-request' || x.type === 'echo-reply')) {
    return { label: 'ping-Daten', detail: '32 Byte Testdaten' };
  }
  return null;
}

/** Was ein Zwischengerät unverändert weiterreicht */
function passthrough(f: Frame, role: SenderRole): Segment | null {
  const p = f.payload;
  if (role === 'switch') {
    if (p.kind === 'IPv4' || p.kind === 'IPv6') return { layer: 3, label: `${p.kind}-Paket`, detail: 'unverändert', kept: true };
    if (p.kind === 'ARP') return { layer: 3, label: 'ARP-Nachricht', detail: 'unverändert', kept: true };
    return null;
  }
  if (p.kind !== 'IPv4' && p.kind !== 'IPv6') return null;
  const x = p.payload;
  if (x.kind === 'TCP' || x.kind === 'UDP') {
    const app = appData(f);
    return { layer: 4, label: app ? `${x.kind} + ${app.label}` : `${x.kind}-Segment`, detail: 'unverändert (außer bei NAT)', kept: true };
  }
  const app = appData(f);
  return { layer: 3, label: app ? `${x.kind} + Daten` : x.kind, detail: 'unverändert (außer bei NAT)', kept: true };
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
        pdu: 'Bits',
        add: [],
        note: 'Ein Hub arbeitet nur auf Schicht 1: Er verstärkt das Signal und gibt die Bits unverändert an alle anderen Ports weiter – ohne zu wissen, was darin steht.',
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
    const isPing = app.label === 'ping-Daten';
    steps.push({
      layer: 7,
      pdu: 'Daten',
      add: [{ layer: 7, label: app.label, detail: app.detail }],
      note: isPing
        ? 'Das Programm ping erzeugt die Nutzdaten (32 Byte Testdaten). Darstellung (6) und Sitzung (5) spielen hier keine Rolle.'
        : `Die Anwendung erzeugt die Nutzdaten (${app.label}). Darstellung (6) und Sitzung (5) sind bei TCP/IP in der Anwendung enthalten.`,
    });
  }

  // Schicht 4: Segment
  if (ip && role === 'origin') {
    const x = ip.payload;
    if (x.kind === 'UDP' || x.kind === 'TCP') {
      steps.push({
        layer: 4,
        pdu: 'Segment',
        add: [{ layer: 4, label: `${x.kind}-Header`, detail: `Port ${x.srcPort} → ${x.dstPort}${x.kind === 'TCP' ? ` [${x.flags.join(',')}]` : ''}` }],
        note:
          x.kind === 'TCP'
            ? 'Schicht 4 fügt Ports hinzu (welches Programm?) und bei TCP Sequenznummern und Flags für eine zuverlässige Verbindung.'
            : 'Schicht 4 fügt Ports hinzu, damit der Empfänger weiß, welches Programm gemeint ist. UDP ist schnell, aber ohne Bestätigung.',
      });
    }
  }

  // Schicht 3: Paket (bzw. ARP-Nachricht)
  if (p.kind === 'ARP' && role === 'origin') {
    steps.push({
      layer: 3,
      pdu: 'ARP-Nachricht',
      add: [{ layer: 3, label: `ARP ${p.op === 'request' ? 'Anfrage' : 'Antwort'}`, detail: `${p.senderIp} sucht ${p.targetIp}` }],
      note: 'ARP verbindet Schicht 3 und 2: Es fragt, welche MAC-Adresse zu einer IP-Adresse gehört. Es gibt keinen IP-Header – die ARP-Nachricht kommt direkt in den Ethernet-Rahmen.',
    });
  } else if (ip && role !== 'switch') {
    const x = ip.payload;
    const add: Segment[] = [{ layer: 3, label: `${ip.kind}-Header`, detail: `${ip.src} → ${ip.dst}, ${ip.kind === 'IPv4' ? `TTL ${ip.ttl}` : `Hop Limit ${ip.hopLimit}`}` }];
    let note =
      role === 'router'
        ? `Der Router hat das Paket bis Schicht 3 ausgepackt, das Ziel in der Routingtabelle nachgeschlagen und ${ip.kind === 'IPv4' ? 'die TTL' : 'das Hop Limit'} um 1 verringert. Der Inhalt wird übernommen; die IP-Adressen bleiben (ohne NAT) gleich.`
        : 'Schicht 3 fügt Quell- und Ziel-IP-Adresse hinzu – sie gelten von Ende zu Ende über alle Router hinweg.';
    if (role === 'origin' && (x.kind === 'ICMP' || x.kind === 'ICMPv6')) {
      const ndp = x.kind === 'ICMPv6' && isNdp(x);
      add.push({ layer: 3, label: ndp ? 'NDP' : `${x.kind}-Header`, detail: summarize({ ...f, vlan: undefined }).split(':')[0] });
      note = ndp
        ? 'NDP (Neighbor Discovery, Teil von ICMPv6) ersetzt bei IPv6 ARP. Die Nachricht kommt mit dem IPv6-Header direkt ins Paket – ohne Schicht 4.'
        : `${x.kind} gehört zur Vermittlungsschicht: Die ${x.kind}-Nachricht kommt zusammen mit dem IP-Header (Quell- und Ziel-IP) direkt ins Paket – ohne TCP/UDP und ohne Ports.`;
    }
    if (inner) add.push(inner);
    steps.push({ layer: 3, pdu: 'Paket', add, note });
  }

  // Schicht 2: Frame
  const tag = f.vlan !== undefined ? `, 802.1Q VLAN ${f.vlan}` : '';
  const l2: Segment[] = [{ layer: 2, label: p.kind === 'BPDU' ? '802.3-Header' : 'Ethernet-Header', detail: `${f.src} → ${f.dst}${tag}` }];
  if (p.kind === 'BPDU') l2.push({ layer: 2, label: 'STP-BPDU', detail: `Root ${shortBridge(p.root)}, Kosten ${p.cost}` });
  if (role === 'switch' && inner) l2.push(inner);
  l2.push({ layer: 2, label: 'FCS', detail: 'Prüfsumme', trailer: true });
  steps.push({
    layer: 2,
    pdu: 'Frame',
    add: l2,
    note:
      role === 'switch'
        ? 'Ein Switch packt nur bis Schicht 2 aus: Er liest die Ziel-MAC und gibt den Frame unverändert weiter (höchstens das VLAN-Tag ändert sich).'
        : role === 'router'
          ? 'Der Router baut einen NEUEN Ethernet-Rahmen: Quell-MAC = sein Ausgangsport, Ziel-MAC = nächster Hop. MAC-Adressen gelten nur für eine Teilstrecke.'
          : p.kind === 'BPDU'
            ? 'Spanning Tree ist ein reines Schicht-2-Protokoll der Switches: Die BPDU kommt direkt in den Rahmen – ohne IP-Adressen.'
            : 'Schicht 2 fügt die MAC-Adressen für die nächste Teilstrecke hinzu und hängt eine Prüfsumme (FCS) an.',
  });

  // Schicht 1: Bits
  steps.push({ layer: 1, pdu: 'Bits', add: [], note: 'Schicht 1 überträgt den Frame als Folge von Bits (mit Präambel zur Synchronisation) über das Kabel.' });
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

/** Was macht der Empfänger mit dem Frame? Schicht für Schicht von unten nach oben. */
export function inbound(topo: Topology, engine: Engine, f: Frame, to: Endpoint): InStep[] {
  const cfg = topo.devices.find((d) => d.id === to.device);
  const dev = engine.device(to.device);
  if (!cfg) return [{ layer: 1, text: 'Das Gerät existiert nicht mehr.' }];
  const port = cfg.ports[to.port];
  const steps: InStep[] = [{ layer: 1, text: `Das Signal kommt an Port ${port?.name ?? '?'} an und wird wieder zu einem Frame.`, verdict: 'up' }];
  const s = (layer: number, text: string, verdict?: Verdict) => steps.push({ layer, text, verdict });

  if (f.payload.kind === 'BPDU') {
    if (cfg.type !== 'switch') {
      s(2, 'STP-BPDUs sind nur für Switches bestimmt → wird ignoriert.', 'drop');
      return steps;
    }
    const b = f.payload;
    s(2, `STP: Der Switch vergleicht die BPDU (Root ${shortBridge(b.root)}, Kosten ${b.cost}) mit seinem bisher besten Wissen.`);
    s(
      2,
      'STP: Ist die Root-ID kleiner, wird sie übernommen. Der Port mit dem günstigsten Weg zur Root wird Root-Port; ' +
        'in jedem Segment wird der Port mit der besten BPDU Designated-Port, alle anderen Switch-Ports werden blockiert.',
    );
    s(2, 'BPDUs werden nicht weitergeleitet – jeder Switch erzeugt eigene BPDUs mit seinen Werten.', 'deliver');
    return steps;
  }

  if (cfg.type === 'hub') {
    s(1, 'Hub: Das Signal wird nur verstärkt und an ALLE anderen Ports weitergegeben. Ein Hub liest keine MAC-Adressen – Schicht 2 bis 7 bleiben eingepackt.', 'forward');
    return steps;
  }
  if (cfg.type === 'switch') {
    const sw = dev instanceof SwitchDevice ? dev : null;
    if (sw && port) {
      const v = sw.isTrunk(to.port) ? (f.vlan ?? sw.nativeVlan(to.port)) : sw.accessVlan(to.port);
      s(
        2,
        sw.isTrunk(to.port)
          ? `VLAN: ${port.name} ist ein Trunk → der Frame gehört zu VLAN ${v}${f.vlan === undefined ? ' (ungetaggt = Native VLAN)' : ' (802.1Q-Tag)'}.`
          : `VLAN: ${port.name} ist Access-Port in VLAN ${v} → der Frame gehört zu VLAN ${v}. Er wird nur an Ports dieses VLANs (und passende Trunks) weitergegeben.`,
      );
    }
    s(2, `Die Quell-MAC ${f.src} wird mit Port ${port?.name} in die MAC-Adresstabelle eingetragen.`);
    if (f.dst === BROADCAST_MAC) s(2, 'Die Ziel-MAC ist ein Broadcast → der Frame wird an alle anderen Ports geflutet.', 'forward');
    else s(2, `Die Ziel-MAC ${f.dst} wird in der MAC-Tabelle gesucht → gezielt weiterleiten, falls bekannt, sonst an alle anderen Ports fluten.`, 'forward');
    s(2, 'Ein Switch schaut nicht in die höheren Schichten – Schicht 3 bis 7 bleiben eingepackt.', 'forward');
    return steps;
  }
  if (!port) return steps;
  const multicastMac = f.dst.toUpperCase().startsWith('33:33:');
  if (f.dst !== port.mac && f.dst !== BROADCAST_MAC && !multicastMac) {
    s(2, `Die Ziel-MAC ${f.dst} ist nicht meine (${port.mac}) → der Frame wird verworfen.`, 'drop');
    return steps;
  }
  s(
    2,
    `Die Ziel-MAC ${f.dst === BROADCAST_MAC ? 'ist ein Broadcast' : multicastMac ? 'ist eine IPv6-Multicast-MAC' : 'ist meine'} → Ethernet-Header und FCS werden entfernt, der Inhalt geht an ${f.payload.kind}.`,
    'up',
  );
  const p = f.payload;
  if (p.kind === 'ARP') {
    if (p.senderIp === '0.0.0.0') {
      s(
        3,
        port.ip && p.targetIp === port.ip
          ? `ARP-Probe: Jemand prüft, ob ${p.targetIp} frei ist – das ist meine Adresse → ich antworte, der Prüfende erkennt den Konflikt.`
          : `ARP-Probe: Jemand prüft (z. B. nach DHCP), ob ${p.targetIp} frei ist – nicht meine Adresse → ignorieren.`,
        port.ip && p.targetIp === port.ip ? 'deliver' : 'drop',
      );
      return steps;
    }
    if (port.ip && p.targetIp === port.ip && p.senderIp !== p.targetIp) {
      s(3, `ARP: Die Anfrage gilt meiner IP ${port.ip} → ${p.senderIp} = ${p.senderMac} wird in die ARP-Tabelle eingetragen.`, 'deliver');
      if (p.op === 'request') s(3, `ARP: Eine Antwort mit meiner MAC ${port.mac} wird direkt an ${p.senderMac} gesendet.`, 'deliver');
    } else if (p.senderIp === p.targetIp) {
      s(3, `ARP: Gratuitous ARP – ${p.senderIp} gibt seine Adresse bekannt. Ein vorhandener Eintrag wird aktualisiert.`, 'deliver');
    } else {
      s(3, `ARP: Gesucht wird ${p.targetIp}, nicht meine Adresse → die Anfrage wird ignoriert.`, 'drop');
    }
    return steps;
  }
  if (p.kind === 'IPv6') {
    const m = p.payload;
    const mine = dev instanceof L3Device && dev.isLocalIp6(p.dst);
    if (!mine) {
      if (cfg.type === 'router' && !isMulticast6(p.dst)) {
        s(3, `Die Ziel-IP ${p.dst} gehört nicht dem Router → IPv6-Routingtabelle, Hop Limit um 1 verringern, in einen neuen Frame packen und weiterleiten.`, 'forward');
      } else {
        s(3, `Die Ziel-IP ${p.dst} ist nicht meine (bzw. Multicast-Gruppe nicht abonniert) → verwerfen.`, 'drop');
      }
      return steps;
    }
    s(3, `Die Ziel-IP ${p.dst} ${isMulticast6(p.dst) ? 'ist eine Multicast-Gruppe, in der ich bin' : 'gehört mir'} → IPv6-Header entfernen, weiter an ${m.kind}.`, 'up');
    if (m.kind !== 'ICMPv6') {
      s(4, `${m.kind}: Zielport ${m.dstPort} → ${m.kind}-Header entfernen, Daten an das zuständige Programm bzw. den Dienst.`, 'up');
      s(7, summarize(f), 'deliver');
      return steps;
    }
    switch (m.type) {
      case 'ns':
        s(3, `NDP: Gesucht wird ${m.target}. Ist das meine Adresse, antworte ich mit einem Neighbor Advertisement (meine MAC) – das ersetzt ARP.`, 'deliver');
        break;
      case 'na':
        s(3, `NDP: ${m.target} = ${m.mac} wird in den Neighbor Cache eingetragen; wartende Pakete können jetzt raus.`, 'deliver');
        break;
      case 'rs':
        if (cfg.type === 'router') s(3, 'NDP: Ein Gerät sucht einen Router → ich antworte mit einem Router Advertisement (Präfix für SLAAC).', 'deliver');
        else s(3, 'NDP: Router Solicitation – nur Router antworten darauf.', 'drop');
        break;
      case 'ra':
        s(3, `NDP: Router Advertisement mit Präfix ${m.prefix}/${m.prefixLen} → bei SLAAC bildet das Gerät daraus seine Adresse (Präfix + EUI-64 aus der MAC); der Router wird Standard-Gateway.`, 'deliver');
        break;
      case 'echo-request':
        s(3, 'ICMPv6: Echo-Anfrage → eine Echo-Antwort wird an den Absender gesendet.', 'deliver');
        break;
      default:
        s(3, `ICMPv6: ${summarize(f)} → das Ergebnis wird an ping/tracert gemeldet.`, 'deliver');
    }
    return steps;
  }
  if (dev instanceof RouterDevice) {
    const fw = dev.firewallPreview(p, to.port);
    const rule = fw && fw.rule >= 0 ? cfg.firewall?.rules[fw.rule] : undefined;
    // Regeln mit Port oder TCP/UDP schauen bis in Schicht 4
    const fwLayer = rule && (rule.port.trim() || rule.proto === 'tcp' || rule.proto === 'udp') ? 4 : 3;
    if (fw && !fw.allow) {
      s(fwLayer, `Firewall: ${fw.reason} → das Paket wird verworfen.`, 'drop');
      return steps;
    }
    if (fw) s(3, `Firewall: ${fw.reason} → durchgelassen.`);
  }
  const local = p.dst === BROADCAST_IP || (dev instanceof L3Device && dev.isLocalIp(p.dst));
  if (!local) {
    if (cfg.type === 'router') {
      s(3, `Die Ziel-IP ${p.dst} gehört nicht dem Router → in der Routingtabelle nachsehen, TTL um 1 verringern, in einen neuen Frame packen und weiterleiten.`, 'forward');
      if (cfg.nat && to.port !== 2) s(3, 'NAT: Geht das Paket über den WAN-Port hinaus, wird die private Quelladresse durch die WAN-Adresse ersetzt.', 'forward');
    } else if (cfg.type === 'internet') {
      s(3, `Für die Ziel-IP ${p.dst} gibt es im Internet keinen Server → das Paket wird verworfen.`, 'drop');
    } else {
      s(3, `Die Ziel-IP ${p.dst} ist nicht meine → das Paket wird verworfen (Endgeräte leiten nicht weiter).`, 'drop');
    }
    return steps;
  }
  if (cfg.type === 'router' && cfg.nat && to.port === 2 && p.dst === port.ip && p.payload.kind !== 'ICMP') {
    s(3, 'NAT: Die Antwort an die WAN-Adresse wird über die NAT-Tabelle der inneren Adresse zugeordnet und weitergeleitet.', 'forward');
    return steps;
  }
  s(3, `Die Ziel-IP ${p.dst} ${p.dst === BROADCAST_IP ? 'ist ein Broadcast' : 'gehört mir'} → IP-Header entfernen, weiter an ${p.payload.kind}.`, 'up');
  const x = p.payload;
  if (x.kind === 'ICMP') {
    if (x.type === 'echo-request') s(3, 'ICMP: Echo-Anfrage → eine Echo-Antwort wird an den Absender gesendet.', 'deliver');
    else s(3, `ICMP: ${summarize(f)} → das Ergebnis wird an ping/tracert gemeldet.`, 'deliver');
  } else {
    s(4, `${x.kind}: Zielport ${x.dstPort} → ${x.kind}-Header entfernen, Daten an das zuständige Programm bzw. den Dienst.`, 'up');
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
      return m.xid === n.xid && next[m.op] === n.op;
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
    return false;
  }
  return false;
}

export function samePacket(a: Frame, b: Frame): boolean {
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
    return !routed || (l4a.srcPort === l4b.srcPort && l4a.dstPort === l4b.dstPort);
  }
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
  field: string;
  before: string;
  after: string;
  changed: boolean;
  why?: string;
}

function fieldsOf(f: Frame): { layer: number; field: string; value: string }[] {
  const out = [
    { layer: 2, field: 'Quell-MAC', value: f.src },
    { layer: 2, field: 'Ziel-MAC', value: f.dst },
    { layer: 2, field: 'VLAN-Tag', value: f.vlan !== undefined ? `VLAN ${f.vlan}` : '(keins)' },
  ];
  const p = f.payload;
  if (p.kind === 'IPv4' || p.kind === 'IPv6') {
    out.push(
      { layer: 3, field: 'Quell-IP', value: p.src },
      { layer: 3, field: 'Ziel-IP', value: p.dst },
      { layer: 3, field: p.kind === 'IPv4' ? 'TTL' : 'Hop Limit', value: String(p.kind === 'IPv4' ? p.ttl : p.hopLimit) },
    );
    const x = p.payload;
    if (x.kind === 'TCP' || x.kind === 'UDP') {
      out.push({ layer: 4, field: 'Quellport', value: String(x.srcPort) }, { layer: 4, field: 'Zielport', value: String(x.dstPort) });
    } else if (x.kind === 'ICMP') {
      out.push({ layer: 3, field: 'ICMP-ID', value: String(x.id) });
    }
  }
  return out;
}

/** Feldweiser Vergleich mit Begründung, warum sich etwas geändert hat */
export function hopChanges(before: Frame, after: Frame, senderType: string): FieldChange[] {
  const a = fieldsOf(before);
  const b = fieldsOf(after);
  const isRouter = senderType === 'router' || senderType === 'internet';
  return b.map((f) => {
    const old = a.find((x) => x.field === f.field)?.value ?? '–';
    const changed = old !== f.value;
    let why: string | undefined;
    if (changed) {
      switch (f.field) {
        case 'Quell-MAC':
          why = isRouter ? 'Neuer Rahmen: Quell-MAC ist jetzt der Ausgangsport des Routers.' : undefined;
          break;
        case 'Ziel-MAC':
          why = isRouter ? 'Neuer Rahmen: Ziel-MAC ist der nächste Hop (per ARP bzw. NDP ermittelt).' : undefined;
          break;
        case 'VLAN-Tag':
          why = after.vlan !== undefined ? 'Trunk-Port: Der Switch fügt das 802.1Q-Tag ein, damit der Nachbar das VLAN kennt.' : 'Access-Port bzw. Router-Subinterface: Das VLAN-Tag wird entfernt.';
          break;
        case 'TTL':
        case 'Hop Limit':
          why = 'Jeder Router verringert den Wert um 1 – bei 0 wird das Paket verworfen (keine Endlosschleifen).';
          break;
        case 'Quell-IP':
          why = 'NAT: Die private Quelladresse wird durch die öffentliche WAN-Adresse ersetzt.';
          break;
        case 'Ziel-IP':
          why = 'NAT (Rückweg): Die öffentliche Adresse wird wieder in die private Adresse übersetzt.';
          break;
        case 'Quellport':
        case 'Zielport':
        case 'ICMP-ID':
          why = 'PAT: Port bzw. ID werden umgeschrieben, damit mehrere Geräte eine öffentliche Adresse teilen können.';
          break;
      }
      // DHCP-Relay: Broadcast wird zu Unicast an den Server (bzw. zurück)
      const p = after.payload;
      if ((f.field === 'Quell-IP' || f.field === 'Ziel-IP') && (p.kind === 'IPv4' && p.payload.kind === 'UDP' && p.payload.payload.kind === 'DHCP')) {
        why = 'DHCP-Relay: Der Router schickt die DHCP-Nachricht als Unicast zum Server bzw. als Broadcast zurück ins Client-Netz.';
      }
    }
    return { layer: f.layer, field: f.field, before: old, after: f.value, changed, why };
  });
}
