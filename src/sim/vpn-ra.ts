// IPsec-VPN End-to-Site („Remote Access“): Ein einzelnes Gerät wählt sich mit Benutzer und Passwort ins Firmennetz ein.
//
// Ablauf wie bei Windows, macOS oder strongSwan mit IKEv2 und EAP-MSCHAPv2 (RFC 7296, Abschnitt 2.16), 8 Nachrichten:
//   1/2  IKE_SA_INIT  Verfahren, Diffie-Hellman, Nonces, NAT-Erkennung (NAT_DETECTION_*)
//   3/4  IKE_AUTH     Client: Benutzer-ID, bittet um eine Adresse (CFG_REQUEST), kein AUTH → EAP
//                     Gateway: Zertifikat + Signatur, EAP-Challenge
//   5/6  IKE_AUTH     Client: EAP-Antwort (aus Passwort und Challenge), Gateway: EAP Success/Failure
//   7/8  IKE_AUTH     beide: AUTH aus dem EAP-Schlüssel; Gateway: zugeteilte Adresse (CFG_REPLY), Netze, Child SA
// Liegt ein NAT dazwischen (typisch: Heimrouter), wechseln beide ab Nachricht 3 auf UDP 4500 und verpacken ESP in UDP
// (NAT-Traversal, RFC 3948) – ESP allein hat keine Ports, ein NAT könnte es nicht zuordnen.
//
// Vereinfacht wie beim Site-to-Site-Tunnel: nicht wirklich verschlüsselt, Prüfsummen statt echter Kryptografie
// (das Zertifikat wird nicht geprüft). Der Diffie-Hellman wird aber echt gerechnet.
import type { EspPacket, IkeMessage, Ipv4Packet, UdpDatagram } from '../net/packets';
import { IKE_PORT, NATT_PORT } from '../net/packets';
import type { RemoteAccessConfig } from '../model/topology';
import { intToIp, parseIp } from '../net/addr';
import { addrMatches } from './firewall';
import { IKE_TIMEOUT, MODP14_G, MODP14_P, PROPOSAL, Rng, modPow, normNet, prfHex, toHex } from './vpn';
import { t } from '../i18n';

const ZERO_SPI = '0000000000000000';
/** Erste Adresse, die aus dem Pool vergeben wird (.1 bis .9 bleiben z. B. für das Gateway frei) */
const POOL_FIRST = 10;

/** NAT_DETECTION: Prüfsumme über SPIs, Adresse und Port (RFC 7296: SHA-1, hier vereinfacht) */
export function natHash(spiI: string, spiR: string, ip: string, port: number): string {
  return prfHex(20, 'natd', spiI, spiR, ip, String(port));
}

/** EAP-MSCHAPv2: Antwort aus Passwort, Challenge und Benutzer – das Passwort selbst geht nie übers Netz */
export function mschapResponse(password: string, challenge: string, user: string): string {
  return prfHex(24, 'mschapv2', password, challenge, user);
}

export function raConfigured(c: RemoteAccessConfig | undefined): c is RemoteAccessConfig {
  return !!c?.enabled && normNet(c.pool) !== '' && normNet(c.nets) !== '';
}

/** IKE-Grundlagen beider Seiten: SPIs, Nonces, Diffie-Hellman */
class IkeSa {
  spiI = '';
  spiR = '';
  nonceI = '';
  nonceR = '';
  keLocal = '';
  keRemote = '';
  keyFingerprint = '';
  dhPriv = 0n;
  /** Liegt ein NAT dazwischen? Dann IKE ab IKE_AUTH und ESP über UDP 4500 */
  natT = false;
  childIn = '';
  childOut = '';
  seqOut = 0;
  packetsOut = 0;
  packetsIn = 0;

  newDh(rng: Rng): void {
    this.dhPriv = BigInt('0x' + rng.hex(32));
    this.keLocal = toHex(modPow(MODP14_G, this.dhPriv, MODP14_P), 256);
  }

  computeShared(): void {
    const shared = modPow(BigInt('0x' + this.keRemote), this.dhPriv, MODP14_P);
    this.keyFingerprint = prfHex(8, toHex(shared, 256), this.nonceI, this.nonceR);
  }

  /** AUTH nach erfolgreichem EAP: aus dem EAP-Schlüssel (MSK) und den Daten der IKE SA */
  authEap(who: 'I' | 'R', msk: string): string {
    return prfHex(32, 'eap-auth', who, msk, this.spiI, this.spiR, this.nonceI, this.nonceR);
  }
}

/** Gemeinsame Umgebung (Router bzw. Endgerät) */
interface VpnEnv {
  sendIp(pkt: Ipv4Packet): boolean;
  deliverInner(pkt: Ipv4Packet): void;
  note(text: string): void;
  drop(reason: string): void;
  setTimer(delay: number, fn: () => void): number;
  clearTimer(id: number): void;
}

/** ESP verpacken: direkt (Protokoll 50) oder bei NAT in UDP 4500 */
function outerPacket(src: string, dst: string, dstPort: number, natT: boolean, esp: EspPacket): Ipv4Packet {
  return natT
    ? { kind: 'IPv4', src, dst, ttl: 64, payload: { kind: 'UDP', srcPort: NATT_PORT, dstPort, payload: esp } }
    : { kind: 'IPv4', src, dst, ttl: 64, payload: esp };
}

// ======================= Gateway (Router der Zentrale) =======================

export type RaSessionState = 'init' | 'eap' | 'auth' | 'up' | 'failed';

export interface RaSession extends IkeSa {
  state: RaSessionState;
  user: string;
  /** öffentliche Adresse und Port des Clients, wie sie am Gateway ankommen (nach einem NAT: die des Heimrouters) */
  peerIp: string;
  peerPort: number;
  challenge: string;
  msk: string;
  /** zugeteilte (virtuelle) Adresse */
  virtIp: string;
  error: string;
}

export interface RaServerHost extends VpnEnv {
  wanIp(): string;
  /** Kennung des Gateways (steht im Zertifikat) */
  name(): string;
  config(): RemoteAccessConfig | undefined;
}

export class RaServer {
  /** Einwahlen, nach Initiator-SPI */
  readonly sessions = new Map<string, RaSession>();
  private rng: Rng;

  constructor(
    private readonly host: RaServerHost,
    seed: string,
  ) {
    this.rng = new Rng(seed + '/ra');
  }

  reset(): void {
    this.sessions.clear();
  }

  private cfg(): RemoteAccessConfig | null {
    const c = this.host.config();
    return raConfigured(c) ? c : null;
  }

  get enabled(): boolean {
    return this.cfg() !== null;
  }

  /** Kennung und Zertifikat des Gateways */
  gatewayId(): string {
    return `vpn.${this.host.name().toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'gateway'}.example`;
  }

  /** Eingewählter Client mit dieser (virtuellen) Adresse */
  sessionFor(ip: string): RaSession | null {
    for (const s of this.sessions.values()) if (s.state === 'up' && s.virtIp === ip) return s;
    return null;
  }

  /** Paket an einen eingewählten Client: verschlüsseln und zu seiner öffentlichen Adresse schicken */
  send(s: RaSession, pkt: Ipv4Packet): void {
    s.packetsOut++;
    const esp: EspPacket = { kind: 'ESP', spi: s.childOut, seq: ++s.seqOut, inner: pkt };
    this.host.note(t('sim.ra.encrypt', { src: pkt.src, dst: pkt.dst, user: s.user, peer: s.peerIp }));
    this.host.sendIp(outerPacket(this.host.wanIp(), s.peerIp, s.peerPort, s.natT, esp));
  }

  /** Gehört das ESP-Paket zu einer Einwahl? */
  ownsSpi(spi: string): boolean {
    for (const s of this.sessions.values()) if (s.childIn === spi) return true;
    return false;
  }

  /** Gehört die IKE-Nachricht zu einer Einwahl (oder ist sie ein neuer Verbindungsaufbau)? */
  ownsIke(m: IkeMessage): boolean {
    return this.sessions.has(m.spiI) || (m.exchange === 'IKE_SA_INIT' && !m.response);
  }

  receiveEsp(pkt: Ipv4Packet, udp: UdpDatagram | null, esp: EspPacket): void {
    const s = [...this.sessions.values()].find((x) => x.childIn === esp.spi && x.state === 'up');
    if (!s) {
      this.host.drop(t('sim.vpn.unknownSpi', { spi: esp.spi }));
      return;
    }
    // Der Client darf nur mit seiner zugeteilten Adresse senden
    if (esp.inner.src !== s.virtIp) {
      this.host.drop(t('sim.ra.wrongSource', { src: esp.inner.src, ip: s.virtIp }));
      return;
    }
    // Hinter einem NAT kann sich der Port ändern – immer an den zuletzt gesehenen antworten
    s.peerIp = pkt.src;
    if (udp) s.peerPort = udp.srcPort;
    s.packetsIn++;
    this.host.note(t('sim.ra.decrypt', { src: esp.inner.src, dst: esp.inner.dst, user: s.user }));
    this.host.deliverInner(structuredClone(esp.inner));
  }

  private sendIke(s: RaSession, m: Omit<IkeMessage, 'kind' | 'spiI' | 'spiR'>, init = false): void {
    // IKE_SA_INIT immer über 500; danach bei NAT über 4500 (vom Gateway aus an den Port, den das NAT zeigt)
    const port = init || !s.natT ? IKE_PORT : NATT_PORT;
    this.host.sendIp({
      kind: 'IPv4',
      src: this.host.wanIp(),
      dst: s.peerIp,
      ttl: 64,
      payload: { kind: 'UDP', srcPort: port, dstPort: s.peerPort, payload: { kind: 'IKE', spiI: s.spiI, spiR: s.spiR, ...m } },
    });
  }

  receiveIke(pkt: Ipv4Packet, udp: UdpDatagram, m: IkeMessage): void {
    const c = this.cfg();
    if (!c) {
      this.host.drop(t('sim.ra.off'));
      return;
    }
    if (m.exchange === 'IKE_SA_INIT' && !m.response) {
      this.onInit(pkt, udp, m);
      return;
    }
    const s = this.sessions.get(m.spiI);
    if (!s || m.response || m.spiR !== s.spiR) {
      this.host.drop(t('sim.vpn.unexpected'));
      return;
    }
    s.peerIp = pkt.src;
    s.peerPort = udp.srcPort;
    if (m.exchange === 'INFORMATIONAL') {
      if (m.del) {
        this.host.note(t('sim.ra.deleted', { user: s.user || '?', ip: s.virtIp || '–' }));
        this.sendIke(s, { exchange: 'INFORMATIONAL', response: true, msgId: m.msgId });
        this.sessions.delete(s.spiI);
      }
      return;
    }
    if (m.msgId === 1 && s.state === 'init') this.onAuthStart(s, m);
    else if (m.msgId === 2 && s.state === 'eap') this.onEapResponse(s, m, c);
    else if (m.msgId === 3 && s.state === 'auth') this.onAuthFinal(s, m, c);
    else this.host.drop(t('sim.vpn.unexpected'));
  }

  /** 1 → 2: IKE_SA_INIT beantworten, NAT erkennen */
  private onInit(pkt: Ipv4Packet, udp: UdpDatagram, m: IkeMessage): void {
    // Ein Client, der neu startet: alte Einwahl von derselben Adresse aufgeben
    for (const old of this.sessions.values()) if (old.peerIp === pkt.src && old.peerPort === udp.srcPort) this.sessions.delete(old.spiI);
    const s: RaSession = Object.assign(new IkeSa(), {
      state: 'init' as RaSessionState,
      user: '',
      peerIp: pkt.src,
      peerPort: udp.srcPort,
      challenge: '',
      msk: '',
      virtIp: '',
      error: '',
    });
    s.spiI = m.spiI;
    s.spiR = this.rng.hex(8);
    s.nonceI = m.nonce ?? '';
    s.nonceR = this.rng.hex(32);
    s.keRemote = m.ke ?? '';
    s.newDh(this.rng);
    s.computeShared();
    // Stimmen die Prüfsummen des Clients nicht mit dem überein, was hier ankommt, hat ein NAT Adresse oder Port geändert
    s.natT = m.natSrc !== natHash(m.spiI, ZERO_SPI, pkt.src, udp.srcPort) || m.natDst !== natHash(m.spiI, ZERO_SPI, this.host.wanIp(), IKE_PORT);
    this.sessions.set(s.spiI, s);
    this.host.note(s.natT ? t('sim.ra.initNat', { peer: `${pkt.src}:${udp.srcPort}` }) : t('sim.ra.init', { peer: pkt.src }));
    this.sendIke(
      s,
      {
        exchange: 'IKE_SA_INIT',
        response: true,
        msgId: 0,
        proposal: PROPOSAL,
        ke: s.keLocal,
        nonce: s.nonceR,
        natSrc: natHash(s.spiI, s.spiR, this.host.wanIp(), IKE_PORT),
        natDst: natHash(s.spiI, s.spiR, pkt.src, udp.srcPort),
      },
      true,
    );
  }

  /** 3 → 4: Benutzer-ID kommt, Gateway weist sich mit Zertifikat aus und stellt die EAP-Challenge */
  private onAuthStart(s: RaSession, m: IkeMessage): void {
    s.user = m.id ?? '';
    s.childOut = m.childSpi ?? '';
    s.challenge = this.rng.hex(16);
    s.state = 'eap';
    const id = this.gatewayId();
    this.host.note(t('sim.ra.eapStart', { user: s.user }));
    this.sendIke(s, {
      exchange: 'IKE_AUTH',
      response: true,
      msgId: 1,
      id,
      cert: `CN=${id}`,
      auth: prfHex(32, 'rsa-sig', id, s.spiI, s.spiR, s.nonceI, s.nonceR),
      eap: { code: 'Request', challenge: s.challenge },
    });
  }

  /** 5 → 6: Passwort prüfen (über die Antwort auf die Challenge) */
  private onEapResponse(s: RaSession, m: IkeMessage, c: RemoteAccessConfig): void {
    const e = m.eap;
    const account = c.users.find((u) => u.user.trim() !== '' && u.user.trim().toLowerCase() === (e?.user ?? s.user).trim().toLowerCase());
    if (!e || e.code !== 'Response' || !account || e.response !== mschapResponse(account.password, s.challenge, e.user ?? '')) {
      s.state = 'failed';
      s.error = t('sim.ra.badLogin', { user: e?.user ?? s.user });
      this.host.note(s.error);
      this.sendIke(s, { exchange: 'IKE_AUTH', response: true, msgId: 2, eap: { code: 'Failure' }, notify: 'AUTHENTICATION_FAILED' });
      this.sessions.delete(s.spiI);
      return;
    }
    s.msk = prfHex(32, 'msk', s.challenge, e.response ?? '');
    s.state = 'auth';
    this.host.note(t('sim.ra.eapOk', { user: s.user }));
    this.sendIke(s, { exchange: 'IKE_AUTH', response: true, msgId: 2, eap: { code: 'Success' } });
  }

  /** 7 → 8: AUTH prüfen, Adresse zuteilen, Child SA und Netze festlegen */
  private onAuthFinal(s: RaSession, m: IkeMessage, c: RemoteAccessConfig): void {
    if (m.auth !== s.authEap('I', s.msk)) {
      s.state = 'failed';
      this.sendIke(s, { exchange: 'IKE_AUTH', response: true, msgId: 3, notify: 'AUTHENTICATION_FAILED' });
      this.sessions.delete(s.spiI);
      return;
    }
    const ip = this.allocate(c);
    if (!ip) {
      this.host.note(t('sim.ra.poolFull', { pool: normNet(c.pool) }));
      this.sendIke(s, { exchange: 'IKE_AUTH', response: true, msgId: 3, notify: 'INTERNAL_ADDRESS_FAILURE' });
      this.sessions.delete(s.spiI);
      return;
    }
    s.virtIp = ip;
    s.childIn = this.rng.hex(4);
    s.state = 'up';
    this.host.note(t('sim.ra.up', { user: s.user, ip }));
    this.sendIke(s, {
      exchange: 'IKE_AUTH',
      response: true,
      msgId: 3,
      auth: s.authEap('R', s.msk),
      cfg: { type: 'CFG_REPLY', ip, mask: '255.255.255.255' },
      childSpi: s.childIn,
      // Aus Sicht des Gateways: eigene Netze (TSr) und die Adresse des Clients (TSi)
      tsLocal: normNet(c.nets),
      tsRemote: `${ip}/32`,
    });
  }

  /** Nächste freie Adresse aus dem Pool (ab .10) */
  private allocate(c: RemoteAccessConfig): string | null {
    const [net, len] = normNet(c.pool).split('/');
    const base = parseIp(net);
    const bits = Number(len);
    if (base === null || bits > 30) return null;
    const size = 2 ** (32 - bits);
    const used = new Set([...this.sessions.values()].map((x) => x.virtIp));
    for (let i = Math.min(POOL_FIRST, size - 2); i < size - 1; i++) {
      const ip = intToIp((base + i) >>> 0);
      if (!used.has(ip)) return ip;
    }
    return null;
  }
}

// ======================= Client (Notebook, PC …) =======================

export type RaClientState = 'down' | 'connecting' | 'eap' | 'auth' | 'up' | 'failed';

export interface RaClientHost extends VpnEnv {
  /** eigene (physische) Adresse */
  myIp(): string;
}

type Print = (line: string) => void;

export class RaClient extends IkeSa {
  state: RaClientState = 'down';
  error = '';
  gateway = '';
  user = '';
  private password = '';
  /** zugeteilte Adresse und Netze, die durch den Tunnel gehen */
  virtIp = '';
  virtMask = '';
  remoteNet = '';
  gatewayId = '';
  private msk = '';
  private challenge = '';
  private timer = 0;
  private print: Print = () => {};
  private done: () => void = () => {};
  private rng: Rng;

  constructor(
    private readonly host: RaClientHost,
    seed: string,
  ) {
    super();
    this.rng = new Rng(seed + '/client');
  }

  reset(): void {
    this.host.clearTimer(this.timer);
    Object.assign(this, new IkeSa());
    this.state = 'down';
    this.error = '';
    this.gateway = '';
    this.user = '';
    this.password = '';
    this.virtIp = '';
    this.virtMask = '';
    this.remoteNet = '';
    this.gatewayId = '';
    this.msk = '';
    this.challenge = '';
    this.timer = 0;
    this.print = () => {};
    this.done = () => {};
  }

  get active(): boolean {
    return this.state !== 'down' && this.state !== 'failed';
  }

  /** Geht das Paket durch den Tunnel? (Ziel im freigegebenen Netz – nie die Verbindung zum Gateway selbst) */
  matches(pkt: Ipv4Packet): boolean {
    if (this.state !== 'up' || pkt.dst === this.gateway) return false;
    return addrMatches(this.remoteNet, pkt.dst);
  }

  /** Verbindung aufbauen (wie „rasdial“ unter Windows): Ausgaben über print, done am Ende */
  connect(gateway: string, user: string, password: string, print: Print, done: () => void): void {
    if (this.active) this.disconnect(() => {});
    this.reset();
    this.gateway = gateway;
    this.user = user;
    this.password = password;
    this.print = print;
    this.done = done;
    this.state = 'connecting';
    this.spiI = this.rng.hex(8);
    this.spiR = ZERO_SPI;
    this.nonceI = this.rng.hex(32);
    this.newDh(this.rng);
    print(`Verbindung mit ${gateway} wird hergestellt...`);
    this.host.note(t('sim.ra.clientStart', { gw: gateway }));
    this.sendIke({
      exchange: 'IKE_SA_INIT',
      response: false,
      msgId: 0,
      proposal: PROPOSAL,
      ke: this.keLocal,
      nonce: this.nonceI,
      natSrc: natHash(this.spiI, ZERO_SPI, this.host.myIp(), IKE_PORT),
      natDst: natHash(this.spiI, ZERO_SPI, gateway, IKE_PORT),
    });
    this.timer = this.host.setTimer(IKE_TIMEOUT, () => {
      if (this.state !== 'up') this.fail('Fehler 809: Die Netzwerkverbindung zwischen dem Computer und dem VPN-Server konnte nicht hergestellt werden (keine Antwort).', t('sim.ra.noAnswer', { gw: gateway }));
    });
  }

  /** Verbindung trennen: INFORMATIONAL mit Delete an das Gateway */
  disconnect(done: () => void): boolean {
    if (!this.active) {
      done();
      return false;
    }
    this.host.clearTimer(this.timer);
    if (this.state === 'up' || this.state === 'auth' || this.state === 'eap') this.sendIke({ exchange: 'INFORMATIONAL', response: false, msgId: 4, del: true });
    this.host.note(t('sim.ra.clientDown', { gw: this.gateway }));
    const gateway = this.gateway;
    this.reset();
    this.gateway = gateway;
    done();
    return true;
  }

  send(pkt: Ipv4Packet): void {
    this.packetsOut++;
    const esp: EspPacket = { kind: 'ESP', spi: this.childOut, seq: ++this.seqOut, inner: pkt };
    this.host.note(t('sim.ra.clientEncrypt', { src: pkt.src, dst: pkt.dst, gw: this.gateway }));
    this.host.sendIp(outerPacket(this.host.myIp(), this.gateway, NATT_PORT, this.natT, esp));
  }

  private sendIke(m: Omit<IkeMessage, 'kind' | 'spiI' | 'spiR'>): void {
    const port = m.exchange === 'IKE_SA_INIT' || !this.natT ? IKE_PORT : NATT_PORT;
    this.host.sendIp({
      kind: 'IPv4',
      src: this.host.myIp(),
      dst: this.gateway,
      ttl: 128,
      payload: { kind: 'UDP', srcPort: port, dstPort: port, payload: { kind: 'IKE', spiI: this.spiI, spiR: this.spiR, ...m } },
    });
  }

  private fail(line: string, note: string): void {
    this.host.clearTimer(this.timer);
    this.state = 'failed';
    this.error = note;
    this.host.note(note);
    this.print(line);
    const done = this.done;
    this.done = () => {};
    done();
  }

  receiveIke(pkt: Ipv4Packet, udp: UdpDatagram, m: IkeMessage): void {
    if (pkt.src !== this.gateway || m.spiI !== this.spiI || !m.response) {
      // Antwort auf ein Delete nach dem Trennen: nichts mehr zu tun
      if (m.exchange === 'INFORMATIONAL' && m.response && pkt.src === this.gateway) return;
      this.host.drop(t('sim.vpn.unexpected'));
      return;
    }
    if (m.exchange === 'IKE_SA_INIT' && this.state === 'connecting') this.onInitResponse(pkt, udp, m);
    else if (m.exchange === 'IKE_AUTH' && m.msgId === 1 && this.state === 'eap') this.onChallenge(m);
    else if (m.exchange === 'IKE_AUTH' && m.msgId === 2 && this.state === 'eap') this.onEapResult(m);
    else if (m.exchange === 'IKE_AUTH' && m.msgId === 3 && this.state === 'auth') this.onAuthResult(m);
    else if (m.exchange !== 'INFORMATIONAL') this.host.drop(t('sim.vpn.unexpected'));
  }

  /** 2 → 3: Schlüssel steht, NAT erkannt? Dann ab jetzt UDP 4500 */
  private onInitResponse(pkt: Ipv4Packet, udp: UdpDatagram, m: IkeMessage): void {
    this.spiR = m.spiR;
    this.nonceR = m.nonce ?? '';
    this.keRemote = m.ke ?? '';
    this.computeShared();
    const meBehindNat = m.natDst !== natHash(this.spiI, this.spiR, this.host.myIp(), IKE_PORT);
    const gwBehindNat = m.natSrc !== natHash(this.spiI, this.spiR, pkt.src, udp.srcPort);
    this.natT = meBehindNat || gwBehindNat;
    this.host.note(this.natT ? t('sim.ra.natDetected') : t('sim.ra.noNat'));
    this.childIn = this.rng.hex(4);
    this.state = 'eap';
    this.print('Benutzername und Kennwort werden überprüft...');
    // Ohne AUTH: Der Client meldet sich per EAP an (Benutzer und Passwort statt Schlüssel oder Zertifikat)
    this.sendIke({
      exchange: 'IKE_AUTH',
      response: false,
      msgId: 1,
      id: this.user,
      cfg: { type: 'CFG_REQUEST' },
      childSpi: this.childIn,
      tsLocal: '0.0.0.0/0',
      tsRemote: '0.0.0.0/0',
    });
  }

  /** 4 → 5: Zertifikat des Gateways, EAP-Challenge beantworten */
  private onChallenge(m: IkeMessage): void {
    if (m.notify || m.eap?.code !== 'Request') {
      this.fail('Fehler 13801: Die Anmeldeinformationen für die IKE-Authentifizierung sind unzulässig.', t('sim.ra.gwRejected'));
      return;
    }
    this.gatewayId = m.id ?? '';
    this.challenge = m.eap.challenge ?? '';
    this.sendIke({
      exchange: 'IKE_AUTH',
      response: false,
      msgId: 2,
      eap: { code: 'Response', user: this.user, response: mschapResponse(this.password, this.challenge, this.user) },
    });
  }

  /** 6 → 7: EAP erfolgreich? Dann AUTH aus dem EAP-Schlüssel */
  private onEapResult(m: IkeMessage): void {
    if (m.eap?.code !== 'Success') {
      this.fail(
        'Fehler 691: Die Remoteverbindung wurde verweigert, weil die angegebene Kombination aus Benutzername und Kennwort nicht erkannt wird.',
        t('sim.ra.loginRejected', { user: this.user }),
      );
      return;
    }
    const response = mschapResponse(this.password, this.challenge, this.user);
    this.msk = prfHex(32, 'msk', this.challenge, response);
    this.state = 'auth';
    this.sendIke({ exchange: 'IKE_AUTH', response: false, msgId: 3, auth: this.authEap('I', this.msk) });
  }

  /** 8: Adresse und Netze übernehmen, Tunnel steht */
  private onAuthResult(m: IkeMessage): void {
    if (m.notify || !m.cfg?.ip || m.auth !== this.authEap('R', this.msk)) {
      this.fail(
        m.notify === 'INTERNAL_ADDRESS_FAILURE'
          ? 'Fehler 13868: Der VPN-Server hat keine freie Adresse mehr.'
          : 'Fehler 13801: Die Anmeldeinformationen für die IKE-Authentifizierung sind unzulässig.',
        m.notify === 'INTERNAL_ADDRESS_FAILURE' ? t('sim.ra.noAddress') : t('sim.ra.gwRejected'),
      );
      return;
    }
    this.host.clearTimer(this.timer);
    this.print('Computer wird im Netzwerk registriert...');
    this.virtIp = m.cfg.ip;
    this.virtMask = m.cfg.mask ?? '255.255.255.255';
    this.remoteNet = m.tsLocal ?? '';
    this.childOut = m.childSpi ?? '';
    this.state = 'up';
    this.error = '';
    this.host.note(t('sim.ra.clientUp', { ip: this.virtIp, nets: this.remoteNet }));
    this.print(`Verbindung mit ${this.gateway} wurde erfolgreich hergestellt.`);
    this.print(`VPN-Adresse: ${this.virtIp}, durch den Tunnel: ${this.remoteNet === '0.0.0.0/0' ? 'alles (Full Tunnel)' : this.remoteNet}`);
    this.print('Der Befehl wurde erfolgreich ausgeführt.');
    const done = this.done;
    this.done = () => {};
    done();
  }

  receiveEsp(pkt: Ipv4Packet, esp: EspPacket): void {
    if (this.state !== 'up' || esp.spi !== this.childIn || pkt.src !== this.gateway) {
      this.host.drop(t('sim.vpn.unknownSpi', { spi: esp.spi }));
      return;
    }
    if (esp.inner.dst !== this.virtIp) {
      this.host.drop(t('sim.vpn.innerMismatch', { src: esp.inner.src, dst: esp.inner.dst }));
      return;
    }
    this.packetsIn++;
    this.host.note(t('sim.ra.clientDecrypt', { src: esp.inner.src, dst: esp.inner.dst }));
    this.host.deliverInner(structuredClone(esp.inner));
  }
}
