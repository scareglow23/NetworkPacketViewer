// Endgerät (PC, Notebook, Handy): Ping, Tracert, DHCP-Client, DNS-Resolver, Browser (HTTP über TCP).
import { ARP_TIMEOUT, L3Device } from '../l3';
import type { StatusTable } from '../device';
import type { ArpPacket, Dhcp6Message, DhcpMessage, DnsMessage, EspPacket, HttpMessage, Icmp6Message, IcmpMessage, IpPacket, Ipv4Packet, Ipv6Packet, TcpFlag, TcpSegment, UdpDatagram } from '../../net/packets';
import { RaClient } from '../vpn-ra';
import { DHCP6_GROUP, TCP_CLIENT_WINDOW } from '../services';
import { byteLength, httpText, tcpLen } from '../../net/packets';
import { BROADCAST_IP, BROADCAST_MAC, ZERO_MAC, isValidIp } from '../../net/addr';
import { ALL_ROUTERS, eq6, isValidIp6, multicastMac, norm6, slaacAddress, solicitedNode, stripZone, UNSPECIFIED } from '../../net/ipv6';
import { t, tDyn } from '../../i18n';
import { DEFAULT_LEASE } from '../../model/topology';
import { formatClock, formatDuration } from '../engine';

export type Print = (line: string) => void;

export { PING_TIMEOUT } from '../l3';
export const DNS_TIMEOUT = 40;
/** Rekursive Anfrage (Client an Resolver): länger warten, ein iterativer Resolver fragt dafür mehrere Server nacheinander */
export const DNS_RECURSIVE_TIMEOUT = 240;
export const DHCP_TIMEOUT = 60;
export const HTTP_TIMEOUT = 80;
export const TRACERT_MAX_HOPS = 15;
/** Wartezeit bei DAD: Kommt bis dahin kein Neighbor Advertisement, ist die neue IPv6-Adresse frei */
export const DAD_WAIT = 8;
export const APIPA_MASK = '255.255.0.0';

export function isApipa(ip: string): boolean {
  return ip.startsWith('169.254.');
}

/** Stabile APIPA-Adresse aus der MAC (169.254.1.1 – 169.254.254.254). */
export function apipaAddress(mac: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < mac.length; i++) h = Math.imul(h ^ mac.charCodeAt(i), 0x01000193) >>> 0;
  return `169.254.${1 + (h % 254)}.${1 + ((h >>> 8) % 254)}`;
}

export interface BrowseResult {
  ok: boolean;
  status?: number;
  body?: string;
  error?: string;
  ip?: string;
  /** Download einer Datei: Name, Größe und Anzahl der Segmente */
  file?: { name: string; size: number; segments: number };
}

interface TcpConn {
  remoteIp: string;
  remotePort: number;
  host: string;
  path: string;
  state: 'syn-sent' | 'established';
  timer: number;
  finish: (r: BrowseResult) => void;
  /** nächste eigene Sequenznummer und nächste erwartete des Servers (relativ ab 0) */
  mySeq: number;
  rcvNext: number;
  /** empfangene, noch nicht bestätigte Segmente (bestätigt wird jedes zweite) */
  unacked: number;
  received: number;
  segments: number;
}

/** Verbindung, die nach dem Download abgebaut wird (FIN gesendet, warten auf FIN des Servers) */
interface TcpClosing {
  remoteIp: string;
  remotePort: number;
  mySeq: number;
}

interface DhcpState {
  xid: number;
  state: 'discover' | 'request' | 'probe';
  timer: number;
  print: Print;
  done: () => void;
  attempt: number;
  /** Bestätigtes Angebot, das gerade per ARP-Probe geprüft wird */
  offer?: DhcpMessage;
  /** Neustart (INIT-REBOOT): Der Client fragt nur, ob er seine bisherige Adresse behalten darf */
  reboot?: boolean;
}

/** Bezogene DHCP-Adresse mit Laufzeit (Uhrzeiten in Sekunden, siehe Engine.clock) */
interface DhcpLease {
  ip: string;
  server: string;
  obtained: number;
  expires: number;
  seconds: number;
  /** Termine auf der Uhr: T1, Wiederholung, T2, Wiederholung, Ablauf */
  timers: number[];
  /** Laufende Erneuerung: Renew (Unicast an den Server) oder Rebind (Broadcast an alle Server) */
  phase?: 'renew' | 'rebind';
  xid?: number;
}

/** Wartezeit auf eine Antwort auf die ARP-Probe (RFC 5227), bevor die Adresse übernommen wird */
export const ARP_PROBE_WAIT = 12;

/** Zeile der ipconfig-Ausgabe, noch ohne Auffüllen: Bezeichnung und Wert (formatIpRows richtet alle Zeilen gemeinsam aus) */
const ROW = '\u0000';
function ipRow(label: IpconfigLabel, value: string): string {
  return `${ROW}${t(`ipconfig.${label}`)}${ROW}${value}`;
}

/**
 * ipconfig-Zeilen wie unter Windows: Bezeichnung, mit „. “ aufgefüllt, Doppelpunkt, Wert. Die Spalte ist nur so breit,
 * wie die längste Bezeichnung dieser Ausgabe es braucht (passt so auch in die schmale Seitenleiste).
 * Die Bezeichnungen stehen in den Sprachdateien (ipconfig.*), damit die Ausgabe auf Englisch die echten Begriffe zeigt.
 */
function formatIpRows(lines: string[]): string[] {
  const head = (label: string) => {
    const s = `${label} `;
    return s.length % 2 ? `${s} ` : s;
  };
  const rows = lines.map((l) => (l.startsWith(ROW) ? l.slice(1).split(ROW) : null));
  const width = Math.max(0, ...rows.map((r) => (r ? head(r[0]).length : 0)));
  return lines.map((l, i) => {
    const r = rows[i];
    if (!r) return l;
    let s = head(r[0]);
    while (s.length < width) s += '. ';
    return `   ${s}: ${r[1]}`;
  });
}
type IpconfigLabel =
  | 'hostName' | 'ssid' | 'media' | 'config' | 'mac' | 'dhcpEnabled' | 'apipa' | 'ipv4' | 'mask' | 'leaseObtained' | 'leaseExpires'
  | 'gateway' | 'dhcpServer' | 'dns' | 'ip6Config' | 'linkLocal' | 'ipv6' | 'gateway6' | 'dns6' | 'vpnServer' | 'tunnel' | 'natT';
const DHCP_MAX_ATTEMPTS = 4;
const newXid = () => Math.floor(Math.random() * 0xffffff) + 1;

export class HostDevice extends L3Device {
  private dnsWaiters = new Map<number, (msg: DnsMessage | null) => void>();
  private tcpConns = new Map<number, TcpConn>();
  private tcpClosing = new Map<number, TcpClosing>();
  private dhcp: DhcpState | null = null;
  private lease: DhcpLease | null = null;
  /** VPN-Client (End-to-Site): Einwahl ins Firmennetz per „vpn connect“ */
  readonly vpnClient = new RaClient(
    {
      myIp: () => this.ip,
      sendIp: (pkt) => this.sendIp(pkt),
      // Entschlüsseltes Paket: als wäre es an der Netzwerkkarte angekommen (Ziel ist die VPN-Adresse)
      deliverInner: (pkt) => this.handleIp(pkt, 0),
      note: (text) => this.note(text),
      drop: (reason) => this.drop(reason),
      setTimer: (delay, fn) => this.engine.setTimer(delay, fn),
      clearTimer: (id) => this.engine.clearTimer(id),
    },
    this.cfg.id,
  );

  get ip(): string {
    return this.cfg.ports[0]?.ip ?? '';
  }

  hasIp(): boolean {
    return this.portConfigured(0);
  }

  get dhcpRunning(): boolean {
    return this.dhcp !== null;
  }

  reset(): void {
    super.reset();
    this.dnsWaiters.clear();
    this.tcpConns.clear();
    this.tcpClosing.clear();
    this.dhcp = null;
    this.lease = null; // die Termine auf der Uhr löscht engine.reset()
    this.vpnClient.reset();
  }

  /** Die VPN-Adresse gehört (bei bestehender Verbindung) auch zu diesem Gerät */
  isLocalIp(ip: string): boolean {
    return super.isLocalIp(ip) || (this.vpnClient.state === 'up' && ip === this.vpnClient.virtIp);
  }

  /** Ziele im Firmennetz gehen durch den VPN-Tunnel – mit der VPN-Adresse als Absender (wie über einen eigenen Adapter) */
  protected tunnelOut(pkt: Ipv4Packet): boolean {
    if (!this.vpnClient.matches(pkt)) return false;
    if (!pkt.src || pkt.src === this.ip) pkt.src = this.vpnClient.virtIp;
    this.vpnClient.send(pkt);
    return true;
  }

  protected onEsp(pkt: Ipv4Packet, esp: EspPacket): void {
    this.vpnClient.receiveEsp(pkt, esp);
  }

  /** VPN-Verbindung herstellen (Terminal: vpn connect [<Gateway> <Benutzer> <Passwort>] – ohne Angaben das eingerichtete Profil) */
  vpnConnect(gateway: string | undefined, user: string | undefined, password: string | undefined, print: Print, done: () => void): void {
    const prof = this.cfg.vpnProfile;
    if (!gateway && prof?.gateway) ({ gateway, user, password } = prof);
    if (!gateway || !user || password === undefined) {
      print('Keine VPN-Verbindung eingerichtet. Syntax: vpn connect <Gateway-IP> <Benutzer> <Passwort>');
      done();
      return;
    }
    if (!isValidIp(gateway)) {
      print('Fehler: Bitte die IP-Adresse des VPN-Gateways angeben.');
      done();
      return;
    }
    if (!this.hasIp()) {
      print('Fehler: Keine gültige IP-Adresse konfiguriert.');
      done();
      return;
    }
    this.vpnClient.connect(gateway, user, password, print, done);
  }

  /** Status-Reiter: VPN-Verbindung */
  private vpnStatus(): StatusTable[] {
    const c = this.vpnClient;
    if (c.state === 'down' && !c.error) return [];
    const dash = (x: string) => x || '–';
    return [
      {
        title: t('host.vpnTitle'),
        head: [t('host.stProperty'), t('host.stValue')],
        rows: [
          [t('sim.vpn.colState'), tDyn(`host.vpnState.${c.state}`) + (c.error && c.state === 'failed' ? ` – ${c.error}` : '')],
          [t('host.vpnServer'), `${dash(c.gateway)}${c.gatewayId ? ` (${c.gatewayId})` : ''}`],
          [t('host.vpnUser'), dash(c.user)],
          [t('host.vpnAddress'), dash(c.virtIp)],
          [t('sim.vpn.colNets'), dash(c.remoteNet)],
          ['NAT-Traversal', c.state === 'down' ? '–' : c.natT ? t('host.vpnNatYes') : t('host.vpnNatNo')],
          [t('sim.vpn.colKey', { group: 14 }), dash(c.keyFingerprint)],
          ['ESP SPI (ein / aus)', c.childIn ? `0x${c.childIn} / 0x${dash(c.childOut)}` : '–'],
          [t('sim.vpn.colPackets'), `${c.packetsOut} / ${c.packetsIn}`],
        ],
      },
    ];
  }

  /** VPN-Zustand für ipconfig */
  private vpnLines(): string[] {
    const c = this.vpnClient;
    if (c.state === 'down' && !c.error) return [];
    const st = t(c.state === 'up' ? 'ipconfig.vpnUp' : c.state === 'failed' ? 'ipconfig.vpnFailed' : 'ipconfig.vpnConnecting');
    return [
      '',
      t('ipconfig.vpnAdapter'),
      '',
      ipRow('media', st),
      ipRow('vpnServer', c.gateway),
      ...(c.state === 'up'
        ? [
            ipRow('ipv4', c.virtIp),
            ipRow('mask', c.virtMask),
            ipRow('tunnel', c.remoteNet === '0.0.0.0/0' ? t('ipconfig.fullTunnel') : c.remoteNet),
            ipRow('natT', t(c.natT ? 'ipconfig.natYes' : 'ipconfig.natNo')),
          ]
        : []),
    ];
  }

  /** ipconfig bzw. mit all = true ipconfig /all (zusätzlich Hostname, DHCP aktiviert, Lease und DHCP-Server wie unter Windows) */
  ipconfigLines(all = false): string[] {
    const p = this.cfg.ports[0];
    const w = this.cfg.wlan;
    const st = w ? this.engine.wlan.stations.get(this.cfg.id) : undefined;
    const l = all && this.lease && this.lease.ip === p.ip ? this.lease : null;
    const none = (x: string, k: 'noneF' | 'noneN' | 'noneM' = 'noneF') => x || t(`ipconfig.${k}`);
    return formatIpRows([
      ...(all ? [t('ipconfig.title'), '', ipRow('hostName', this.cfg.name), ''] : []),
      t(w ? 'ipconfig.wlan' : 'ipconfig.ethernet', { name: p.name }),
      '',
      ...(w
        ? [
            ipRow('ssid', none(w.ssid)),
            ipRow('media', st?.ap ? t('ipconfig.connectedTo', { ap: this.engine.name(st.ap) }) : t('ipconfig.disconnected', { why: st?.problem ? t(`ipconfig.${st.problem}`) : '?' })),
          ]
        : []),
      ipRow('config', t(this.cfg.dhcpClient ? (isApipa(p.ip) ? 'ipconfig.dhcpApipa' : 'ipconfig.dhcp') : 'ipconfig.static')),
      ipRow('mac', p.mac),
      ...(all ? [ipRow('dhcpEnabled', t(this.cfg.dhcpClient ? 'ipconfig.yes' : 'ipconfig.no'))] : []),
      isApipa(p.ip) ? ipRow('apipa', `${p.ip} (APIPA)`) : ipRow('ipv4', none(p.ip)),
      ipRow('mask', p.ip ? p.mask : t('ipconfig.noneF')),
      ...(l ? [ipRow('leaseObtained', formatClock(l.obtained)), ipRow('leaseExpires', formatClock(l.expires))] : []),
      ipRow('gateway', none(this.cfg.gateway, 'noneN')),
      ...(l ? [ipRow('dhcpServer', l.server)] : []),
      ipRow('dns', none(this.cfg.dns, 'noneM')),
      ...(this.v6
        ? [
            ipRow('ip6Config', t(this.ip6Mode === 'slaac' ? 'ipconfig.auto' : 'ipconfig.static')),
            ipRow('linkLocal', this.linkLocalOf(0)),
            ipRow('ipv6', this.global6(0) ? `${this.global6(0)}/${this.prefixLen6(0)}` : t('ipconfig.noneF')),
            ipRow('gateway6', none(this.cfg.gateway6 ?? '', 'noneN')),
            ipRow('dns6', none(this.cfg.dns6 ?? '', 'noneM')),
          ]
        : []),
      ...this.vpnLines(),
    ]);
  }

  // ---------- ICMP: ping / tracert ----------

  /** Kann das Gerät dieses Ziel überhaupt ansprechen? (Fehlermeldung oder null) */
  private cannotReach(target: string): string | null {
    if (isValidIp6(target.trim())) return this.v6 ? null : 'Fehler: IPv6 ist in diesem Netz ausgeschaltet.';
    if (this.hasIp() || (this.v6 && this.global6(0))) return null; // Name: per A oder AAAA auflösbar
    return 'Fehler: Keine gültige IP-Adresse konfiguriert.';
  }

  ping(target: string, print: Print, done: () => void, count = 4): void {
    target = stripZone(target); // ping fe80::…%11 wie unter Windows
    const err = this.cannotReach(target);
    const test = (ok: boolean, ip?: string) => this.engine.userTest({ kind: 'ping', from: this.cfg.id, target, ip, ok });
    if (err) {
      print(err);
      test(false);
      done();
      return;
    }
    this.resolve(target, (ip) => {
      if (!ip) {
        print(`Ping-Anforderung konnte Host "${target}" nicht finden.`);
        this.engine.result(this.cfg.id, t('host.pingDnsFail', { target }), 'fail', 'DNS');
        test(false);
        done();
        return;
      }
      print(`Ping wird ausgeführt für ${ip !== target ? `${target} [${ip}]` : ip} mit 32 Bytes Daten:`);
      const id = this.nextEchoId();
      let seq = 0;
      let received = 0;
      const next = () => {
        if (seq < count) {
          this.engine.setTimer(1, sendOne);
        } else {
          const lost = count - received;
          print('');
          print(`Ping-Statistik für ${ip}:`);
          print(`    Pakete: Gesendet = ${count}, Empfangen = ${received}, Verloren = ${lost} (${Math.round((lost / count) * 100)}% Verlust)`);
          test(received > 0, ip);
          done();
        }
      };
      const sendOne = () => {
        seq++;
        this.echo(ip, id, seq, 128, (r) => {
          const res = (text: string, kind: 'ok' | 'fail') => this.engine.result(this.cfg.id, text, kind, isValidIp6(ip) ? 'ICMPv6' : 'ICMP');
          if (r.kind === 'reply') {
            received++;
            print(`Antwort von ${r.from}: Bytes=32 Zeit=${r.time}ms TTL=${r.ttl}`);
            res(t('host.pingOk', { target }), 'ok');
          } else if (r.kind === 'unreachable') {
            print(`Antwort von ${r.from}: Zielnetz nicht erreichbar.`);
            res(t('host.pingUnreachable', { target, from: r.from }), 'fail');
          } else if (r.kind === 'ttl') {
            print(`Antwort von ${r.from}: TTL beim Transport abgelaufen.`);
            res(t('host.pingTtl', { target, from: r.from }), 'fail');
          } else if (r.kind === 'noroute') {
            print('Allgemeiner Fehler: Keine Route zum Ziel (Gateway prüfen).');
            res(t('host.pingNoRoute', { target }), 'fail');
          } else {
            print('Zeitüberschreitung der Anforderung.');
            res(t('host.pingTimeout', { target }), 'fail');
          }
          next();
        });
      };
      sendOne();
    });
  }

  /**
   * Name zu einer Hop-Adresse – wie die Namensauflösung (PTR) bei Windows-tracert:
   * Gerät mit dieser Adresse, sonst ein öffentlicher DNS-Eintrag der Internet-Wolke.
   */
  private hopName(ip: string): string {
    const v6 = ip.includes(':');
    const same = (a: string | undefined) => !!a && (v6 ? eq6(a, ip) : a === ip);
    const topo = this.engine.topo;
    const dev = topo.devices.find((d) => d.ports.some((p) => same(p.ip) || same(p.ip6)));
    if (dev) return dev.name;
    for (const d of topo.devices) {
      if (d.type !== 'internet') continue;
      const rec = d.services?.dns.records.find((r) => same(r.ip));
      if (rec) return rec.name;
    }
    return '';
  }

  /** tracert [-d] <Ziel>: -d = Adressen nicht in Namen auflösen */
  tracert(target: string, print: Print, done: () => void, names = true): void {
    target = stripZone(target);
    // „Selbst testen“: ok = das Ziel hat geantwortet
    const test = (ok: boolean, ip?: string) => this.engine.userTest({ kind: 'tracert', from: this.cfg.id, target, ip, ok });
    const err = this.cannotReach(target);
    if (err) {
      print(err);
      test(false);
      done();
      return;
    }
    this.resolve(target, (ip) => {
      if (!ip) {
        print(`Zielsystem "${target}" konnte nicht aufgelöst werden.`);
        test(false);
        done();
        return;
      }
      const named = (addr: string) => {
        const n = names ? this.hopName(addr) : '';
        return n ? `${n} [${addr}]` : addr;
      };
      const dest = ip === target.trim() ? named(ip) : `${target.trim()} [${ip}]`;
      print(`Routenverfolgung zu ${dest} über maximal ${TRACERT_MAX_HOPS} Hops:`);
      print('');
      const id = this.nextEchoId();
      let hop = 0;
      const step = () => {
        hop++;
        this.echo(ip, id, hop, hop, (r) => {
          const n = String(hop).padStart(3);
          if (r.kind === 'noroute') {
            print('Allgemeiner Fehler: Keine Route zum Ziel.');
            test(false, ip);
            done();
            return;
          }
          if (r.kind === 'timeout') print(`${n}     *      Zeitüberschreitung der Anforderung.`);
          else print(`${n}  ${String(r.time).padStart(3)} ms   ${named(r.from)}${r.kind === 'unreachable' ? '  (Ziel nicht erreichbar)' : ''}`);
          if (r.kind === 'reply' || r.kind === 'unreachable' || hop >= TRACERT_MAX_HOPS) {
            print('');
            print('Ablaufverfolgung beendet.');
            test(r.kind === 'reply', ip);
            done();
          } else {
            this.engine.setTimer(1, step);
          }
        });
      };
      step();
    });
  }

  protected onIcmp(pkt: Ipv4Packet, msg: IcmpMessage): void {
    if (!this.matchEcho(pkt, msg)) this.drop(t('host.icmpNoRequest'));
  }

  protected onIcmp6(pkt: Ipv6Packet, m: Icmp6Message): void {
    if (!this.matchEcho(pkt, m)) this.drop(t('host.icmp6NoRequest'));
  }

  // ---------- IPv6: SLAAC ----------

  /** Adresse per SLAAC (Standard) oder statisch? */
  get ip6Mode(): 'slaac' | 'static' {
    return this.cfg.ip6Mode ?? 'slaac';
  }

  // ---------- IPv6: Duplicate Address Detection (DAD) ----------

  /** Vorläufige Adresse („tentative“): Erst wenn niemand sie beansprucht, wird sie gültig. */
  private readonly tentative6 = new Map<string, { addr: string; prefixLen: number; timer: number; linkLocal: boolean; then?: () => void }>();
  /** Link-Local-Adresse per DAD geprüft? (einmal je Start der Simulation) */
  private llChecked = false;

  protected ownAddrs6(i: number): string[] {
    const own = super.ownAddrs6(i);
    return i === 0 ? [...own, ...[...this.tentative6.values()].map((x) => x.addr)] : own;
  }

  /**
   * DAD: Neighbor Solicitation von :: an die Solicited-Node-Gruppe der eigenen neuen Adresse.
   * Antwortet niemand, ist die Adresse frei. Antwortet jemand (NA), ist sie doppelt vergeben.
   */
  private startDad(addr: string, prefixLen: number, linkLocal: boolean, then?: () => void): void {
    const key = norm6(addr);
    if (this.tentative6.has(key)) return;
    // Eine ältere vorläufige globale Adresse (neues Präfix) wird ersetzt; die Link-Local-Prüfung läuft weiter
    if (!linkLocal) {
      for (const [k, x] of this.tentative6) {
        if (x.linkLocal) continue;
        this.engine.clearTimer(x.timer);
        this.tentative6.delete(k);
      }
    }
    const timer = this.engine.setTimer(DAD_WAIT, () => {
      const tn = this.tentative6.get(key);
      if (!tn) return;
      this.tentative6.delete(key);
      // Inzwischen auf „Statisch“ umgestellt: die automatisch gebildete Adresse nicht mehr eintragen
      if (!tn.linkLocal && this.ip6Mode === 'slaac') {
        const p = this.cfg.ports[0];
        p.ip6 = addr;
        p.prefix6 = prefixLen;
        this.engine.changed();
      }
      // Zum Protokoll NDP: erscheint mit dessen Farbe und verschwindet, wenn NDP im Filter aus ist
      this.engine.note(this.cfg.id, t('host.dadOk', { ip: addr }), 'NDP', 'good');
      tn.then?.();
    });
    this.tentative6.set(key, { addr, prefixLen, timer, linkLocal, then });
    const sn = solicitedNode(addr);
    this.sendFrame(0, multicastMac(sn), {
      kind: 'IPv6',
      src: UNSPECIFIED,
      dst: sn,
      hopLimit: 255,
      payload: { kind: 'ICMPv6', type: 'ns', target: norm6(addr) },
    });
  }

  protected onNeighborAdvert(target: string): void {
    const tn = isValidIp6(target) ? this.tentative6.get(norm6(target)) : undefined;
    if (!tn) return;
    // Jemand anderes hat diese Adresse schon: nicht benutzen
    this.engine.clearTimer(tn.timer);
    this.tentative6.delete(norm6(target));
    if (tn.linkLocal) this.llChecked = true;
    this.engine.result(this.cfg.id, t('host.dadDuplicate', { ip: tn.addr }), 'fail', 'NDP');
    if (tn.linkLocal) tn.then?.();
  }

  /** Router Solicitation senden: "Gibt es hier einen Router?" – die Antwort (RA) liefert das Präfix für SLAAC. */
  solicitRouter(): void {
    if (!this.v6 || !this.engine.peerOf(this.cfg.id, 0)) return;
    // Zuerst die eigene Link-Local-Adresse per DAD prüfen, dann nach dem Router fragen
    if (!this.llChecked) {
      this.startDad(this.linkLocalOf(0), 64, true, () => {
        this.llChecked = true;
        this.solicitRouter();
      });
      return;
    }
    this.sendIp6(
      { kind: 'IPv6', src: this.linkLocalOf(0), dst: ALL_ROUTERS, hopLimit: 255, payload: { kind: 'ICMPv6', type: 'rs', mac: this.cfg.ports[0].mac } },
      0,
    );
  }

  /** Was dieses Gerät mit einem empfangenen Router Advertisement gemacht hat (für die OSI-Ansicht), je Frame der Ereignisliste */
  readonly raResult = new WeakMap<object, { kind: 'known' | 'new' | 'static'; addr?: string }>();

  private noteRa(r: { kind: 'known' | 'new' | 'static'; addr?: string }): void {
    const f = this.engine.loggedFrame;
    if (f) this.raResult.set(f, r);
  }

  protected onRouterAdvert(pkt: Ipv6Packet, m: Icmp6Message, port: number): void {
    super.onRouterAdvert(pkt, m, port);
    if (this.ip6Mode !== 'slaac') {
      this.noteRa({ kind: 'static' });
      return;
    }
    if (!m.managed && m.prefix) {
      const addr = slaacAddress(m.prefix, this.cfg.ports[0].mac);
      this.noteRa({ kind: eq6(this.cfg.ports[0].ip6, addr) ? 'known' : 'new', addr });
    }
    const p = this.cfg.ports[0];
    let changed = !eq6(this.cfg.gateway6, pkt.src);
    this.cfg.gateway6 = norm6(pkt.src);
    if (m.managed) {
      // M-Flag: Adresse (und DNS) per DHCPv6 holen – stateful
      if (!this.dhcp6 && !this.global6(0)) this.startDhcp6('stateful');
    } else if (m.prefix) {
      const addr = slaacAddress(m.prefix, p.mac);
      // Neue Adresse erst nach DAD benutzen (vorläufig, bis niemand widerspricht)
      if (!eq6(p.ip6, addr)) this.startDad(addr, m.prefixLen ?? 64, false);
      // O-Flag: weitere Infos (DNS) per DHCPv6 holen – stateless
      if (m.other && !this.dhcp6 && !isValidIp6(this.cfg.dns6)) this.startDhcp6('stateless');
    }
    if (changed) this.engine.changed();
  }

  // ---------- DHCPv6-Client ----------

  private dhcp6: { xid: number; mode: 'stateful' | 'stateless'; state: 'solicit' | 'request' | 'info'; timer: number } | null = null;

  /** DHCPv6 starten: stateful (Adresse + DNS) oder stateless (nur DNS) */
  startDhcp6(mode: 'stateful' | 'stateless'): void {
    if (!this.v6 || !this.engine.peerOf(this.cfg.id, 0)) return;
    if (this.dhcp6) this.engine.clearTimer(this.dhcp6.timer);
    const xid = Math.floor(Math.random() * 0xffffff) + 1;
    const timer = this.engine.setTimer(DHCP_TIMEOUT, () => {
      if (this.dhcp6?.xid !== xid) return;
      this.dhcp6 = null;
      this.note(t('host.dhcp6NoServer'));
    });
    const state = mode === 'stateful' ? 'solicit' : 'info';
    this.dhcp6 = { xid, mode, state, timer };
    this.sendDhcp6({ kind: 'DHCPv6', op: mode === 'stateful' ? 'SOLICIT' : 'INFORMATION-REQUEST', xid, clientMac: this.cfg.ports[0].mac });
  }

  private sendDhcp6(msg: Dhcp6Message): void {
    this.sendIp6(
      { kind: 'IPv6', src: this.linkLocalOf(0), dst: DHCP6_GROUP, hopLimit: 1, payload: { kind: 'UDP', srcPort: 546, dstPort: 547, payload: msg } },
      0,
    );
  }

  private onDhcp6Reply(m: Dhcp6Message): void {
    const d = this.dhcp6;
    const p = this.cfg.ports[0];
    if (!d || m.xid !== d.xid || m.clientMac !== p.mac) {
      this.drop(t('host.dhcp6Other', { op: m.op }));
      return;
    }
    if (m.op === 'ADVERTISE' && d.state === 'solicit') {
      d.state = 'request';
      this.sendDhcp6({ kind: 'DHCPv6', op: 'REQUEST', xid: d.xid, clientMac: p.mac, serverId: m.serverId, address: m.address });
      return;
    }
    if (m.op === 'REPLY' && (d.state === 'request' || d.state === 'info')) {
      this.engine.clearTimer(d.timer);
      this.dhcp6 = null;
      if (this.ip6Mode !== 'slaac') return;
      if (d.mode === 'stateful' && m.address) {
        p.ip6 = norm6(m.address);
        p.prefix6 = m.prefixLen ?? 64;
      }
      if (m.dns) this.cfg.dns6 = norm6(m.dns);
      this.engine.changed();
      return;
    }
    this.drop(t('host.dhcp6Unexpected', { op: m.op }));
  }

  // ---------- DNS ----------

  /** DNS-Server: bevorzugt IPv4, sonst (bei IPv6) der IPv6-DNS-Server */
  dnsServer(): string | null {
    if (isValidIp(this.cfg.dns) && this.hasIp()) return this.cfg.dns;
    if (this.v6 && isValidIp6(this.cfg.dns6)) return norm6(this.cfg.dns6);
    return null;
  }

  /**
   * Name auflösen. qtype "A" = IPv4, "AAAA" = IPv6, "any" = zuerst A, bei fehlendem Eintrag (und IPv6) AAAA.
   */
  /** Name auflösen; cname = gefolgte CNAMEs (kanonische Namen), falls der Name ein Alias war */
  resolve(name: string, cb: (ip: string | null, cname?: string[]) => void, qtype: 'A' | 'AAAA' | 'any' = 'any'): void {
    const n = name.trim();
    if (isValidIp(n)) {
      cb(n);
      return;
    }
    if (isValidIp6(n)) {
      cb(norm6(n));
      return;
    }
    if (qtype === 'any') {
      // Ohne IPv4-Adresse nützt ein A-Eintrag nichts → direkt AAAA; sonst A, bei fehlendem Eintrag AAAA
      if (!this.hasIp()) this.resolve(n, this.v6 ? cb : () => cb(null), 'AAAA');
      else this.resolve(n, (ip, cname) => (ip || !this.v6 || !this.global6(0) ? cb(ip, cname) : this.resolve(n, cb, 'AAAA')), 'A');
      return;
    }
    const dns = this.dnsServer();
    if (!dns) {
      cb(null);
      return;
    }
    this.queryDns(dns, n, qtype, true, (m) => cb(m?.answer ?? null, m?.cname));
  }

  /**
   * Eine DNS-Anfrage an einen bestimmten Server; cb bekommt die ganze Antwort (null bei Zeitüberschreitung).
   * rd = Recursion Desired: Clients fragen rekursiv, ein iterativer Resolver ohne (er will Verweise).
   */
  queryDns(server: string, name: string, qtype: 'A' | 'AAAA', rd: boolean, cb: (msg: DnsMessage | null) => void): void {
    const id = this.nextEchoId();
    let finished = false;
    let timer = 0;
    const finish = (m: DnsMessage | null) => {
      if (finished) return;
      finished = true;
      this.dnsWaiters.delete(id);
      this.engine.clearTimer(timer);
      cb(m);
    };
    timer = this.engine.setTimer(rd ? DNS_RECURSIVE_TIMEOUT : DNS_TIMEOUT, () => finish(null));
    this.dnsWaiters.set(id, finish);
    const ok = this.sendL4(server, { kind: 'UDP', srcPort: this.nextEphemeral(), dstPort: 53, payload: { kind: 'DNS', id, name, qtype, rd, response: false } }, this.ip);
    if (!ok) finish(null);
  }

  /**
   * nslookup wie unter Windows: „nslookup Name [Server]“. Ohne Server fragt es den eingetragenen DNS-Server.
   * Kommt die Antwort nicht vom zuständigen (autoritativen) Server, sondern z. B. von einem Resolver
   * oder aus dessen Cache, steht wie bei Windows „Nicht autorisierende Antwort:“ davor.
   */
  nslookup(name: string, print: Print, done: () => void, server?: string): void {
    if (server && !isValidIp(server) && !isValidIp6(server)) {
      print(t('host.nslookupBadServer', { server }));
      done();
      return;
    }
    const dns = server ? (isValidIp6(server) ? norm6(server) : server) : this.dnsServer();
    if (!dns) {
      print('Kein DNS-Server konfiguriert.');
      done();
      return;
    }
    print(`Server:  ${dns}`);
    print('');
    const n = name.trim();
    const literal = isValidIp(n) || isValidIp6(n);
    const ask = (qtype: 'A' | 'AAAA', cb: (m: DnsMessage | null) => void) => {
      if (literal) cb(null);
      else this.queryDns(dns, n, qtype, true, cb);
    };
    ask('A', (m4) => {
      const finish = (m6: DnsMessage | null) => {
        const ip4 = literal && isValidIp(n) ? n : m4?.answer ?? null;
        const ip6 = literal && isValidIp6(n) ? norm6(n) : m6?.answer ?? null;
        if (ip4 || ip6) {
          // Autoritativ nur, wenn der zuständige Server selbst geantwortet hat (AA-Flag)
          const aa = literal || (ip4 ? !!m4?.aa : !!m6?.aa);
          if (!aa) print(t('host.nslookupNonAuth'));
          // Alias (CNAME): Windows zeigt den kanonischen Namen unter „Name“ und den gefragten unter „Aliases“
          const chain = m4?.cname?.length ? m4.cname : m6?.cname ?? [];
          const canonical = chain.length ? chain[chain.length - 1] : n;
          print(`Name:    ${canonical}`);
          const addrs = [ip4, ip6].filter((x): x is string => !!x);
          print(`Address${addrs.length > 1 ? 'es' : ''}: ${addrs.join('\n          ')}`);
          if (chain.length) print(`Aliases:  ${[n, ...chain.slice(0, -1)].join('\n          ')}`);
        } else {
          const ref = m4?.authority?.length ? m4 : m6?.authority?.length ? m6 : null;
          if (ref?.authority) {
            // Direkt bei Root oder TLD gefragt: keine Adresse, nur ein Verweis auf den zuständigen Server
            const glue = (ns: string) => ref.additional?.find((g) => g.name.toLowerCase() === ns.toLowerCase())?.ip;
            print(t('host.nslookupReferral', { server: dns, name: n, zone: ref.authority[0].zone }));
            for (const a of ref.authority) print(`    ${a.zone}  nameserver = ${a.ns}${glue(a.ns) ? `  (${glue(a.ns)})` : ''}`);
          } else {
            print(`*** ${dns} findet ${n} nicht (kein Eintrag oder keine Antwort).`);
          }
        }
        this.engine.userTest({ kind: 'dns', from: this.cfg.id, target: n, ip: ip4 || ip6 || undefined, ok: !!(ip4 || ip6) });
        done();
      };
      if (this.v6 && !literal) ask('AAAA', finish);
      else finish(null);
    });
  }

  // ---------- DHCP-Client ----------

  renew(print: Print, done: () => void): void {
    if (!this.cfg.dhcpClient) {
      print('Die Schnittstelle ist statisch konfiguriert. Stelle in der Konfiguration auf "DHCP" um.');
      done();
      return;
    }
    const port = this.cfg.ports[0];
    this.stopLease();
    port.ip = '';
    this.cfg.gateway = '';
    this.cfg.dns = '';
    this.configUpdated();
    this.startDiscover(print, done, 1);
  }

  private startDiscover(print: Print, done: () => void, attempt: number): void {
    if (this.dhcp) this.engine.clearTimer(this.dhcp.timer);
    const port = this.cfg.ports[0];
    const xid = newXid();
    const timer = this.engine.setTimer(DHCP_TIMEOUT, () => {
      if (this.dhcp?.xid !== xid) return;
      this.dhcp = null;
      print('DHCP-Anfrage fehlgeschlagen: Kein DHCP-Server hat geantwortet.');
      this.useApipa(print);
      done();
    });
    this.dhcp = { xid, state: 'discover', timer, print, done, attempt };
    print(attempt > 1 ? `Neuer Versuch ${attempt}: DHCP DISCOVER …` : 'DHCP-Anfrage (DISCOVER) wird gesendet …');
    this.sendDhcp({ kind: 'DHCP', op: 'DISCOVER', xid, clientMac: port.mac });
    // Wie echte Clients: DISCOVER wiederholen, solange kein Angebot kam (z. B. Switch-Ports noch in STP-Learning)
    for (const delay of [15, 30, 45]) {
      this.engine.setTimer(delay, () => {
        if (this.dhcp?.xid === xid && this.dhcp.state === 'discover') {
          this.sendDhcp({ kind: 'DHCP', op: 'DISCOVER', xid, clientMac: port.mac });
        }
      });
    }
    this.engine.changed();
  }

  /** Wie Windows: Ohne DHCP-Server wird eine APIPA-Adresse (169.254.0.0/16) selbst vergeben. */
  private useApipa(print: Print): void {
    const port = this.cfg.ports[0];
    port.ip = apipaAddress(port.mac);
    port.mask = APIPA_MASK;
    this.cfg.gateway = '';
    this.cfg.dns = '';
    this.configUpdated();
    print(`Es wurde eine APIPA-Adresse automatisch konfiguriert: ${port.ip} / ${APIPA_MASK}`);
    this.engine.result(this.cfg.id, t('host.dhcpApipa', { ip: port.ip }), 'fail', 'DHCP');
    print('Hinweis: Damit sind nur Geräte im selben Netz mit APIPA-Adresse erreichbar – kein Gateway, kein Internet.');
    this.engine.changed();
  }

  /** ARP-Probe: "Wer hat <IP>?" mit Absender 0.0.0.0 – prüft, ob die Adresse schon benutzt wird. */
  private sendArpProbe(ip: string): void {
    const p = this.cfg.ports[0];
    this.send(0, {
      src: p.mac,
      dst: BROADCAST_MAC,
      payload: { kind: 'ARP', op: 'request', senderMac: p.mac, senderIp: '0.0.0.0', targetMac: ZERO_MAC, targetIp: ip },
    });
  }

  protected handleArp(a: ArpPacket, port: number): void {
    const d = this.dhcp;
    const me = this.cfg.ports[0];
    if (d?.state === 'probe' && d.offer?.yourIp && a.senderIp === d.offer.yourIp && a.senderMac !== me.mac) {
      // Jemand benutzt die angebotene Adresse schon → DHCPDECLINE und neu versuchen
      this.engine.clearTimer(d.timer);
      const ip = d.offer.yourIp;
      d.print(`Adresskonflikt: ${ip} wird bereits von ${a.senderMac} verwendet → DHCPDECLINE an ${d.offer.serverIp}.`);
      this.sendDhcp({ kind: 'DHCP', op: 'DECLINE', xid: d.xid, clientMac: me.mac, yourIp: ip, serverIp: d.offer.serverIp });
      if (d.attempt >= DHCP_MAX_ATTEMPTS) {
        this.dhcp = null;
        d.print('Zu viele Adresskonflikte – gib auf.');
        this.useApipa(d.print);
        d.done();
      } else {
        this.startDiscover(d.print, d.done, d.attempt + 1);
      }
      return;
    }
    super.handleArp(a, port);
  }

  /** Wie beim Neustart: per DHCP bezogene Adresse (samt Gateway und DNS) vergessen – statische Adressen bleiben */
  forgetLease(): void {
    if (!this.cfg.dhcpClient) return;
    this.stopLease();
    this.cfg.ports[0].ip = '';
    this.cfg.gateway = '';
    this.cfg.dns = '';
    this.configUpdated();
  }

  release(print: Print): void {
    if (!this.cfg.dhcpClient) {
      print('Die Schnittstelle ist statisch konfiguriert – nichts freizugeben.');
      return;
    }
    // DHCPRELEASE an den Server: Er gibt die Adresse sofort wieder frei
    const l = this.lease;
    if (l && l.ip === this.ip && l.server) {
      this.sendIp({
        kind: 'IPv4',
        src: l.ip,
        dst: l.server,
        ttl: 128,
        payload: { kind: 'UDP', srcPort: 68, dstPort: 67, payload: { kind: 'DHCP', op: 'RELEASE', xid: newXid(), clientMac: this.cfg.ports[0].mac, clientIp: l.ip, serverIp: l.server } },
      });
    }
    this.stopLease();
    const drop = () => {
      this.cfg.ports[0].ip = '';
      this.cfg.gateway = '';
      this.cfg.dns = '';
      this.configUpdated();
      this.engine.changed();
    };
    // Muss für RELEASE erst per ARP die MAC des Servers geholt werden, die Adresse bis zum Absenden behalten
    const ip = this.ip;
    const later = (n: number) =>
      this.engine.setTimer(1, () => {
        if (this.ip !== ip || this.lease) return; // inzwischen neu bezogen oder umgestellt
        if (this.waiting().length && n < ARP_TIMEOUT) later(n + 1);
        else drop();
      });
    if (this.waiting().length) later(0);
    else drop();
    print(l ? `DHCPRELEASE an ${l.server} gesendet. Die IP-Adresse wurde freigegeben.` : 'Die IP-Adresse wurde freigegeben.');
  }

  /**
   * Nach dem Neuladen oder Einstecken des Kabels (INIT-REBOOT): Das Gerät hat noch eine DHCP-Adresse, aber keine
   * bekannte Lease. Es fragt per Broadcast, ob es die Adresse behalten darf: ACK bestätigt, NAK schickt es zu DISCOVER.
   */
  rebootLease(): boolean {
    const ip = this.ip;
    if (!this.cfg.dhcpClient || !ip || isApipa(ip) || this.lease || this.dhcp) return false;
    const xid = newXid();
    const timer = this.engine.setTimer(DHCP_TIMEOUT, () => {
      if (this.dhcp?.xid === xid) this.dhcp = null; // keine Antwort: Adresse vorerst behalten
    });
    this.dhcp = { xid, state: 'request', timer, print: () => {}, done: () => {}, attempt: 1, reboot: true };
    this.sendDhcp({ kind: 'DHCP', op: 'REQUEST', xid, clientMac: this.cfg.ports[0].mac, yourIp: ip });
    this.engine.changed();
    return true;
  }

  /** Lease übernehmen und die Termine T1 (50 %), T2 (87,5 %) und Ablauf auf die Uhr legen */
  private startLease(m: DhcpMessage): void {
    this.stopLease();
    const now = this.engine.clock;
    const seconds = m.leaseTime && m.leaseTime > 0 ? m.leaseTime : DEFAULT_LEASE;
    const lease: DhcpLease = { ip: m.yourIp ?? '', server: m.serverIp ?? '', obtained: now, expires: now + seconds, seconds, timers: [] };
    this.lease = lease;
    this.scheduleLease(lease);
  }

  private stopLease(): void {
    if (this.lease) for (const id of this.lease.timers) this.engine.clearClockTimer(id);
    this.lease = null;
  }

  private scheduleLease(l: DhcpLease): void {
    for (const id of l.timers) this.engine.clearClockTimer(id);
    l.timers = [];
    const t1 = l.obtained + l.seconds * 0.5;
    const t2 = l.obtained + l.seconds * 0.875;
    const name = this.cfg.name;
    const at = (time: number, fn: () => void, label: string) =>
      l.timers.push(
        this.engine.setClockTimer(time - this.engine.clock, () => {
          // Gerät inzwischen gelöscht, neu angelegt oder umgestellt (statisch, andere Adresse): Lease ist hinfällig
          if (this.lease !== l || this.engine.devices.get(this.cfg.id) !== this) return;
          if (!this.cfg.dhcpClient || this.ip !== l.ip) {
            this.stopLease();
            return;
          }
          fn();
        }, label),
      );
    at(t1, () => this.renewLease(l, 'renew'), t('host.leaseT1Label', { name }));
    at(t2, () => this.renewLease(l, 'rebind'), t('host.leaseT2Label', { name }));
    at(l.expires, () => this.leaseExpired(l), t('host.leaseEndLabel', { name }));
  }

  /** Lease verlängern: Renew per Unicast an den eigenen Server, Rebind per Broadcast an alle */
  private renewLease(l: DhcpLease, phase: 'renew' | 'rebind'): void {
    l.phase = phase;
    l.xid = newXid();
    const msg: DhcpMessage = { kind: 'DHCP', op: 'REQUEST', xid: l.xid, clientMac: this.cfg.ports[0].mac, clientIp: l.ip };
    const left = formatDuration(l.expires - this.engine.clock);
    if (phase === 'renew') {
      this.note(t('host.leaseRenew', { ip: l.ip, server: l.server, left }), 'DHCP', 'neutral');
      this.sendIp({ kind: 'IPv4', src: l.ip, dst: l.server, ttl: 128, payload: { kind: 'UDP', srcPort: 68, dstPort: 67, payload: msg } });
    } else {
      this.note(t('host.leaseRebind', { ip: l.ip, server: l.server, left }), 'DHCP');
      this.sendIp({ kind: 'IPv4', src: l.ip, dst: BROADCAST_IP, ttl: 128, payload: { kind: 'UDP', srcPort: 68, dstPort: 67, payload: msg } }, 0);
    }
    this.engine.changed();
  }

  private onRenewReply(l: DhcpLease, m: DhcpMessage): void {
    if (m.op === 'ACK' && m.yourIp === l.ip) {
      const now = this.engine.clock;
      l.server = m.serverIp ?? l.server;
      l.phase = undefined;
      l.xid = undefined;
      l.obtained = now;
      l.seconds = m.leaseTime && m.leaseTime > 0 ? m.leaseTime : l.seconds;
      l.expires = now + l.seconds;
      this.scheduleLease(l);
      this.engine.result(this.cfg.id, t('host.leaseExtended', { ip: l.ip, until: formatClock(l.expires) }), 'ok', 'DHCP');
      this.note(t('host.leaseExtended', { ip: l.ip, until: formatClock(l.expires) }), 'DHCP', 'good');
      this.engine.changed();
    } else if (m.op === 'NAK') {
      this.note(t('host.dhcpNak', { ip: l.ip }), 'DHCP');
      this.loseLease();
    } else {
      this.drop(t('host.dhcpUnexpected', { op: m.op }));
    }
  }

  /** Lease abgelaufen: Adresse aufgeben und neu suchen (DISCOVER, ohne Server am Ende APIPA) */
  private leaseExpired(l: DhcpLease): void {
    this.note(t('host.leaseExpired', { ip: l.ip }), 'DHCP');
    this.engine.result(this.cfg.id, t('host.leaseExpired', { ip: l.ip }), 'fail', 'DHCP');
    this.loseLease();
  }

  private loseLease(): void {
    this.stopLease();
    const port = this.cfg.ports[0];
    port.ip = '';
    this.cfg.gateway = '';
    this.cfg.dns = '';
    this.configUpdated();
    this.startDiscover(() => {}, () => {}, 1);
  }

  /** Befehl „lease“: die DHCP-Lease mit allen Zeitpunkten (eigener Befehl des Simulators, kein Windows-Befehl) */
  leaseLines(): string[] {
    const p = this.cfg.ports[0];
    const l = this.lease;
    if (!this.cfg.dhcpClient) return ['Die Schnittstelle ist statisch konfiguriert, es gibt keine DHCP-Lease.'];
    if (!l || l.ip !== p.ip) return [isApipa(p.ip) ? `Keine DHCP-Lease: ${p.ip} ist eine APIPA-Adresse.` : 'Keine DHCP-Lease vorhanden.'];
    const now = this.engine.clock;
    const phase = l.phase === 'renew' ? 'läuft (Renew, Unicast an den Server)' : l.phase === 'rebind' ? 'läuft (Rebind, Broadcast an alle Server)' : '';
    return [
      `DHCP-Lease ${p.name}:`,
      '',
      `   IPv4-Adresse  . . . . . . : ${l.ip}`,
      `   DHCP-Server . . . . . . . : ${l.server}`,
      `   Lease-Dauer . . . . . . . : ${l.seconds} s (${formatDuration(l.seconds)})`,
      `   Lease erhalten  . . . . . : ${formatClock(l.obtained)}`,
      `   Erneuern (T1, 1/2)  . . . : ${formatClock(l.obtained + l.seconds * 0.5)}`,
      `   Rebinding (T2, 7/8) . . . : ${formatClock(l.obtained + l.seconds * 0.875)}`,
      `   Lease läuft ab  . . . . . : ${formatClock(l.expires)} (noch ${formatDuration(l.expires - now)})`,
      ...(phase ? [`   Erneuerung  . . . . . . . : ${phase}`] : []),
      `   Uhr jetzt . . . . . . . . : ${formatClock(now)}`,
    ];
  }

  /** Lease-Daten für Status und Tests */
  leaseInfo(): { ip: string; server: string; obtained: number; expires: number; seconds: number; phase?: 'renew' | 'rebind' } | null {
    const l = this.lease;
    return l ? { ip: l.ip, server: l.server, obtained: l.obtained, expires: l.expires, seconds: l.seconds, phase: l.phase } : null;
  }

  private sendDhcp(msg: DhcpMessage): void {
    this.sendIp(
      { kind: 'IPv4', src: '0.0.0.0', dst: BROADCAST_IP, ttl: 128, payload: { kind: 'UDP', srcPort: 68, dstPort: 67, payload: msg } },
      0,
    );
  }

  private onDhcpReply(m: DhcpMessage): void {
    const d = this.dhcp;
    const port = this.cfg.ports[0];
    const l = this.lease;
    if (l?.xid !== undefined && m.xid === l.xid && m.clientMac === port.mac) {
      this.onRenewReply(l, m);
      return;
    }
    if (d && m.xid === d.xid && m.clientMac === port.mac && m.op === 'NAK') {
      // Server lehnt ab (Adresse passt nicht mehr): ganz von vorn mit DISCOVER
      this.engine.clearTimer(d.timer);
      this.dhcp = null;
      d.print(`Ablehnung (NAK) von ${m.serverIp ?? '?'}: Die Adresse darf nicht verwendet werden.`);
      this.note(t('host.dhcpNak', { ip: d.reboot ? this.ip : (d.offer?.yourIp ?? '') }), 'DHCP');
      port.ip = '';
      this.cfg.gateway = '';
      this.cfg.dns = '';
      this.configUpdated();
      this.startDiscover(d.print, d.done, 1);
      return;
    }
    if (!d || m.xid !== d.xid || m.clientMac !== port.mac) {
      this.drop(t('host.dhcpOther', { op: m.op, mac: m.clientMac }));
      return;
    }
    if (m.op === 'OFFER' && d.state === 'discover') {
      d.state = 'request';
      d.print(`Angebot (OFFER) von ${m.serverIp}: ${m.yourIp}`);
      this.sendDhcp({ kind: 'DHCP', op: 'REQUEST', xid: d.xid, clientMac: port.mac, yourIp: m.yourIp, serverIp: m.serverIp });
    } else if (m.op === 'ACK' && d.state === 'request' && m.yourIp && d.reboot) {
      // Neustart: Die bisherige Adresse ist bestätigt, keine ARP-Probe nötig
      this.engine.clearTimer(d.timer);
      this.applyLease(d, m);
    } else if (m.op === 'ACK' && d.state === 'request' && m.yourIp) {
      // Vor dem Übernehmen per ARP prüfen, ob die Adresse frei ist (RFC 2131 / 5227)
      this.engine.clearTimer(d.timer);
      d.state = 'probe';
      d.offer = m;
      d.print(`Bestätigung (ACK) erhalten. ARP-Probe: Ist ${m.yourIp} noch frei?`);
      this.sendArpProbe(m.yourIp);
      d.timer = this.engine.setTimer(ARP_PROBE_WAIT, () => {
        if (this.dhcp !== d) return;
        this.applyLease(d, m);
      });
    } else {
      this.drop(t('host.dhcpUnexpected', { op: m.op }));
    }
  }

  private applyLease(d: DhcpState, m: DhcpMessage): void {
    const port = this.cfg.ports[0];
    this.dhcp = null;
    port.ip = m.yourIp ?? '';
    port.mask = m.mask ?? port.mask;
    this.cfg.gateway = m.gateway ?? '';
    this.cfg.dns = m.dns ?? '';
    this.configUpdated();
    this.startLease(m);
    d.print(d.reboot ? `Adresse ${port.ip} vom Server bestätigt.` : `Keine Antwort auf die ARP-Probe – Adresse ${port.ip} wird verwendet.`);
    this.engine.result(this.cfg.id, t('host.dhcpOk', { ip: port.ip }), 'ok', 'DHCP');
    d.print('');
    this.ipconfigLines().forEach(d.print);
    d.done();
    this.engine.changed();
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram, _port: number): void {
    const m = udp.payload;
    // VPN: Antworten des Gateways (IKE) und – hinter einem NAT – ESP in UDP 4500
    if (pkt.kind === 'IPv4' && m.kind === 'IKE') {
      this.vpnClient.receiveIke(pkt, udp, m);
      return;
    }
    if (pkt.kind === 'IPv4' && m.kind === 'ESP') {
      this.vpnClient.receiveEsp(pkt, m);
      return;
    }
    if (m.kind === 'DHCP' && udp.dstPort === 68) {
      this.onDhcpReply(m);
    } else if (m.kind === 'DHCP') {
      this.drop(t('host.dhcpNoServerHere', { op: m.op }));
    } else if (m.kind === 'DHCPv6' && udp.dstPort === 546) {
      this.onDhcp6Reply(m);
    } else if (m.kind === 'DHCPv6') {
      this.drop(t('host.dhcp6NoServerHere', { op: m.op }));
    } else if (m.kind === 'DNS' && m.response) {
      const w = this.dnsWaiters.get(m.id);
      if (w) w(m);
      else this.drop(t('host.dnsNoRequest'));
    } else {
      this.drop(t('host.dnsNoServerHere'));
    }
  }

  // ---------- Browser (HTTP über TCP) ----------

  browse(url: string, done: (r: BrowseResult) => void): void {
    const u = url.trim().replace(/^https?:\/\//i, '');
    // IPv6-Literal in eckigen Klammern: http://[2001:db8::1]/seite
    const lit = /^\[([0-9a-fA-F:]+)\](\/.*)?$/.exec(u);
    const slash = u.indexOf('/');
    const host = lit ? lit[1] : slash < 0 ? u : u.slice(0, slash);
    const path = lit ? lit[2] ?? '/' : slash < 0 ? '/' : u.slice(slash);
    if (!host) {
      done({ ok: false, error: t('host.browseEmpty') });
      return;
    }
    // Nur Ziffern und Punkte, aber keine gültige IPv4-Adresse (z. B. 293.268.1.20): gleich melden statt per DNS zu suchen
    if (/^[\d.]+$/.test(host) && !isValidIp(host)) {
      done({ ok: false, error: t('host.browseBadIp', { host }) });
      return;
    }
    if (!this.hasIp() && !(this.v6 && (this.global6(0) || isValidIp6(host)))) {
      done({ ok: false, error: t('host.browseNoIp') });
      return;
    }
    this.resolve(host, (ip) => {
      if (!ip) {
        this.engine.result(this.cfg.id, t('host.webDnsFail', { host }), 'fail', 'DNS');
        this.engine.userTest({ kind: 'http', from: this.cfg.id, target: host, ok: false });
        done({ ok: false, error: t('host.browseNotFound', { host }) });
        return;
      }
      const lport = this.nextEphemeral();
      const finish = (r: BrowseResult) => {
        const c = this.tcpConns.get(lport);
        if (!c) return;
        this.tcpConns.delete(lport);
        this.engine.clearTimer(c.timer);
        this.engine.result(
          this.cfg.id,
          r.file
            ? t('host.fileOk', { file: r.file.name, host, size: r.file.size, n: r.file.segments })
            : r.ok
              ? t('host.webOk', { host, status: r.status ?? 200 })
              : t('host.webFail', { host, error: r.error ?? `HTTP ${r.status}` }),
          r.ok ? 'ok' : 'fail',
          'HTTP',
        );
        this.engine.userTest({ kind: 'http', from: this.cfg.id, target: host, ip, ok: !!r.ok });
        done({ ...r, ip });
      };
      const timer = this.engine.setTimer(HTTP_TIMEOUT, () =>
        finish({ ok: false, error: t('host.browseTimeout') }),
      );
      this.tcpConns.set(lport, { remoteIp: ip, remotePort: 80, host, path, state: 'syn-sent', timer, finish, mySeq: 1, rcvNext: 0, unacked: 0, received: 0, segments: 0 });
      if (!this.sendTcp(ip, lport, 80, ['SYN'], 0, 0)) finish({ ok: false, error: t('host.browseNoRoute') });
    });
  }

  /** Endgeräte kündigen ein kleines Fenster an (TCP_CLIENT_WINDOW): Der Server schickt dann je zwei Segmente und wartet aufs ACK */
  private sendTcp(dst: string, sport: number, dport: number, flags: TcpFlag[], seq: number, ack: number, http?: HttpMessage): boolean {
    return this.sendL4(dst, { kind: 'TCP', srcPort: sport, dstPort: dport, flags, seq, ack, win: TCP_CLIENT_WINDOW, ...(http ? { http } : {}) }, this.ip);
  }

  /** Datensegment eines Downloads: zählen, jedes zweite Segment bestätigen, am Ende bestätigen und abbauen */
  private onTcpData(c: TcpConn, lport: number, seg: TcpSegment): void {
    const d = seg.data!;
    if (seg.seq !== c.rcvNext) {
      this.drop(t('host.tcpOutOfOrder', { seq: seg.seq, expected: c.rcvNext }));
      return;
    }
    c.rcvNext += tcpLen(seg);
    c.received += d.bytes;
    c.segments++;
    c.unacked++;
    // Jedes neue Segment zeigt, dass der Server noch sendet: Wartezeit neu starten
    this.engine.clearTimer(c.timer);
    c.timer = this.engine.setTimer(HTTP_TIMEOUT, () => c.finish({ ok: false, error: t('host.browseTimeout') }));
    const complete = c.received >= d.size;
    if (c.unacked >= 2 || complete) {
      c.unacked = 0;
      this.sendTcp(c.remoteIp, lport, c.remotePort, ['ACK'], c.mySeq, c.rcvNext);
    }
    if (!complete) return;
    c.finish({ ok: true, status: 200, body: undefined, file: { name: d.file, size: d.size, segments: c.segments } });
    // Download fertig: Verbindung abbauen (FIN, ACK), der Server antwortet mit FIN, ACK
    this.tcpClosing.set(lport, { remoteIp: c.remoteIp, remotePort: c.remotePort, mySeq: c.mySeq + 1 });
    this.sendTcp(c.remoteIp, lport, c.remotePort, ['FIN', 'ACK'], c.mySeq, c.rcvNext);
  }

  protected onTcp(pkt: IpPacket, seg: TcpSegment, port: number): void {
    const from = (ip: string) => (pkt.kind === 'IPv6' ? eq6(pkt.src, ip) : pkt.src === ip);
    const closing = this.tcpClosing.get(seg.dstPort);
    if (closing && from(closing.remoteIp) && seg.srcPort === closing.remotePort) {
      this.tcpClosing.delete(seg.dstPort);
      // FIN des Servers bestätigen – danach ist die Verbindung zu
      if (seg.flags.includes('FIN')) this.sendTcp(closing.remoteIp, seg.dstPort, closing.remotePort, ['ACK'], closing.mySeq, seg.seq + 1);
      return;
    }
    const c = this.tcpConns.get(seg.dstPort);
    if (c && from(c.remoteIp) && seg.srcPort === c.remotePort) {
      if (seg.flags.includes('RST')) {
        c.finish({ ok: false, error: t('host.browseRefused') });
      } else if (c.state === 'syn-sent' && seg.flags.includes('SYN') && seg.flags.includes('ACK')) {
        c.state = 'established';
        c.rcvNext = seg.seq + 1;
        this.sendTcp(c.remoteIp, seg.dstPort, c.remotePort, ['ACK'], c.mySeq, c.rcvNext);
        const get: HttpMessage = { kind: 'HTTP', method: 'GET', host: c.host, path: c.path };
        this.sendTcp(c.remoteIp, seg.dstPort, c.remotePort, ['PSH', 'ACK'], c.mySeq, c.rcvNext, get);
        c.mySeq += byteLength(httpText(get));
      } else if (seg.data) {
        this.onTcpData(c, seg.dstPort, seg);
      } else if (seg.http?.status !== undefined) {
        const status = seg.http.status;
        c.finish({ ok: status < 400, status, body: seg.http.body ?? '' });
      }
      return;
    }
    this.onTcpServer(pkt, seg, port);
  }

  /** Eingehende Verbindungen ohne passenden Client: Endgeräte lehnen ab (Server überschreibt das). */
  protected onTcpServer(pkt: IpPacket, seg: TcpSegment, port: number): void {
    super.onTcp(pkt, seg, port);
  }

  status(): StatusTable[] {
    const p = this.cfg.ports[0];
    const w = this.cfg.wlan;
    const st = w ? this.engine.wlan.stations.get(this.cfg.id) : undefined;
    return [
      ...(w
        ? [
            {
              title: 'WLAN',
              head: [t('host.stProperty'), t('host.stValue')],
              rows: [
                ['SSID', w.ssid || '–'],
                [t('host.stWlanState'), st?.ap ? t('host.stWlanConnected', { ap: this.engine.name(st.ap) }) : st?.problem ? this.engine.wlanProblemText(st.problem) : '–'],
              ],
            },
          ]
        : []),
      {
        title: t('host.stIpConfig'),
        head: [t('host.stProperty'), t('host.stValue')],
        rows: [
          [t('host.stMode'), this.cfg.dhcpClient ? (isApipa(p.ip) ? t('host.stDhcpApipa') : 'DHCP') : t('host.stStatic')],
          [t('host.stMac'), p.mac],
          [t('host.stIp'), p.ip || '–'],
          [t('host.stMask'), p.ip ? p.mask : '–'],
          [t('host.stGateway'), this.cfg.gateway || '–'],
          [t('host.stDns'), this.cfg.dns || '–'],
          ...(this.lease && this.lease.ip === p.ip
            ? [
                [t('host.stDhcpServer'), this.lease.server],
                [t('host.stLeaseObtained'), `${formatClock(this.lease.obtained)} (${formatDuration(this.lease.seconds)})`],
                [t('host.stLeaseExpires'), formatClock(this.lease.expires)],
                ...(this.lease.phase ? [[t('host.stLeasePhase'), t(this.lease.phase === 'renew' ? 'host.stRenewing' : 'host.stRebinding')]] : []),
              ]
            : []),
        ],
      },
      ...this.vpnStatus(),
      ...super.status(),
    ];
  }
}
