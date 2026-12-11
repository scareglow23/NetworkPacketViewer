// IPsec-VPN Site-to-Site: IKEv2-Schlüsselaustausch (4 Nachrichten) und ESP im Tunnelmodus.
//
// Realistisch: Ablauf und Felder wie in RFC 7296 (IKE_SA_INIT, IKE_AUTH), echter Diffie-Hellman mit
// der 2048-Bit-Gruppe 14 (RFC 3526) – beide Seiten berechnen denselben Schlüssel, ohne ihn zu übertragen.
// Vereinfacht: Es wird nicht wirklich verschlüsselt (der Inhalt ist nur als verschlüsselt markiert),
// AUTH ist eine nachvollziehbare Prüfsumme über PSK, SPIs, Nonces und Identität statt echtem HMAC.
import type { EspPacket, IkeMessage, IkeNotify, Ipv4Packet } from '../net/packets';
import { IKE_PORT } from '../net/packets';
import type { VpnConfig } from '../model/topology';
import { isValidIp, networkAddress, parseIp, prefixToMask } from '../net/addr';
import { addrMatches } from './firewall';
import { t } from '../i18n';

// ---------- Diffie-Hellman, Gruppe 14 (MODP 2048 Bit, RFC 3526) ----------

export const DH_GROUP = 14;
export const MODP14_P = BigInt(
  '0x' +
    'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
    'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
    '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
    '15728E5A8AACAA68FFFFFFFFFFFFFFFF',
);
export const MODP14_G = 2n;
/** Angebotene Verfahren (wie strongSwan/Cisco: aes256gcm16-prfsha256-modp2048) */
export const PROPOSAL = 'AES-GCM-256 · PRF-HMAC-SHA256 · DH-Gruppe 14 (MODP 2048)';

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
}

export const toHex = (n: bigint, bytes: number): string => n.toString(16).toUpperCase().padStart(bytes * 2, '0');

// ---------- Zufall (reproduzierbar je Router) und Prüfsummen ----------

/** FNV-1a über einen Text (32 Bit) */
function fnv(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Pseudozufällige Funktion: aus den Teilen eine Hex-Zahl mit `bytes` Byte (für AUTH und Fingerabdrücke) */
export function prfHex(bytes: number, ...parts: string[]): string {
  const msg = parts.join('|');
  let out = '';
  for (let i = 0; out.length < bytes * 2; i++) out += fnv(msg, fnv(String(i), 0x9e3779b9)).toString(16).toUpperCase().padStart(8, '0');
  return out.slice(0, bytes * 2);
}

/** Reproduzierbarer Zufall (mulberry32), damit Abläufe und Tests stabil sind */
export class Rng {
  private s: number;
  constructor(seed: string) {
    this.s = fnv(seed);
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let x = this.s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  hex(bytes: number): string {
    let s = '';
    for (let i = 0; i < bytes; i++) s += Math.floor(this.next() * 256).toString(16).toUpperCase().padStart(2, '0');
    return s;
  }
}

// ---------- Netze (Traffic Selectors) ----------

/** "192.168.1.7/24" → "192.168.1.0/24" (leer bei ungültiger Angabe) */
export function normNet(s: string): string {
  const [ip, len] = s.trim().split('/');
  const n = Number(len);
  if (!isValidIp(ip) || len === undefined || !Number.isInteger(n) || n < 0 || n > 32) return '';
  return `${networkAddress(ip, prefixToMask(n))}/${n}`;
}

export function isValidNet(s: string): boolean {
  return normNet(s) !== '';
}

export function vpnConfigured(v: VpnConfig | undefined): v is VpnConfig {
  return !!v?.enabled && isValidIp(v.peer) && isValidNet(v.localNet) && isValidNet(v.remoteNet);
}

// ---------- Tunnel ----------

export type TunnelState = 'down' | 'connecting' | 'authenticating' | 'up' | 'failed';

/** Was der Tunnel vom Router braucht */
export interface VpnHost {
  /** eigene WAN-Adresse */
  wanIp(): string;
  vpn(): VpnConfig | undefined;
  sendIp(pkt: Ipv4Packet): boolean;
  /** entschlüsseltes inneres Paket ins eigene Netz weiterleiten */
  deliverInner(pkt: Ipv4Packet): void;
  note(text: string): void;
  drop(reason: string): void;
  setTimer(delay: number, fn: () => void): number;
  clearTimer(id: number): void;
}

/** So lange wartet der Initiator auf Antworten, bevor er aufgibt */
export const IKE_TIMEOUT = 60;
/** Pakete, die während des Aufbaus warten (danach werden sie verworfen) */
const QUEUE_MAX = 8;

export class IpsecTunnel {
  state: TunnelState = 'down';
  error = '';
  role: 'initiator' | 'responder' | '' = '';
  spiI = '';
  spiR = '';
  nonceI = '';
  nonceR = '';
  /** eigener und fremder öffentlicher DH-Wert (hex) */
  keLocal = '';
  keRemote = '';
  /** Fingerabdruck des gemeinsamen Geheimnisses g^ab mod p – auf beiden Seiten gleich */
  keyFingerprint = '';
  /** SPIs der Child SA (ESP): ein = von der Gegenstelle an uns, aus = von uns an die Gegenstelle */
  childIn = '';
  childOut = '';
  seqOut = 0;
  packetsOut = 0;
  packetsIn = 0;
  private dhPriv = 0n;
  private queue: Ipv4Packet[] = [];

  /** Pakete, die auf den Tunnelaufbau warten (werden am Router als Umschlag gezeigt) */
  queued(): readonly Ipv4Packet[] {
    return this.queue;
  }
  private timer = 0;
  private rng: Rng;

  constructor(
    private readonly host: VpnHost,
    seed: string,
  ) {
    this.rng = new Rng(seed);
  }

  reset(): void {
    this.host.clearTimer(this.timer);
    Object.assign(this, {
      state: 'down',
      error: '',
      role: '',
      spiI: '',
      spiR: '',
      nonceI: '',
      nonceR: '',
      keLocal: '',
      keRemote: '',
      keyFingerprint: '',
      childIn: '',
      childOut: '',
      seqOut: 0,
      packetsOut: 0,
      packetsIn: 0,
      dhPriv: 0n,
      queue: [],
      timer: 0,
    });
  }

  private cfg(): VpnConfig | null {
    const v = this.host.vpn();
    return vpnConfigured(v) ? v : null;
  }

  /** Soll das (weitergeleitete) Paket durch den Tunnel? */
  matches(pkt: Ipv4Packet): boolean {
    const v = this.cfg();
    return !!v && addrMatches(normNet(v.localNet), pkt.src) && addrMatches(normNet(v.remoteNet), pkt.dst);
  }

  /** Paket in den Tunnel: verschlüsseln und senden – steht der Tunnel noch nicht, wird er erst aufgebaut */
  send(pkt: Ipv4Packet): void {
    if (this.state === 'up') {
      this.encapsulate(pkt);
      return;
    }
    if (this.queue.length < QUEUE_MAX) this.queue.push(pkt);
    if (this.state === 'down' || this.state === 'failed') this.start();
  }

  private encapsulate(pkt: Ipv4Packet): void {
    const v = this.cfg();
    if (!v) return;
    this.packetsOut++;
    const esp: EspPacket = { kind: 'ESP', spi: this.childOut, seq: ++this.seqOut, inner: pkt };
    this.host.note(t('sim.vpn.encrypt', { src: pkt.src, dst: pkt.dst, peer: v.peer }));
    this.host.sendIp({ kind: 'IPv4', src: this.host.wanIp(), dst: v.peer, ttl: 64, payload: esp });
  }

  // ---------- IKEv2 ----------

  private newDh(): void {
    // 256 Bit privater Exponent (üblich bei Gruppe 14)
    this.dhPriv = BigInt('0x' + this.rng.hex(32));
    this.keLocal = toHex(modPow(MODP14_G, this.dhPriv, MODP14_P), 256);
  }

  private computeShared(): void {
    const shared = modPow(BigInt('0x' + this.keRemote), this.dhPriv, MODP14_P);
    this.keyFingerprint = prfHex(8, toHex(shared, 256), this.nonceI, this.nonceR);
  }

  private authValue(psk: string, who: 'I' | 'R', id: string): string {
    // Vereinfacht: AUTH = prf(PSK, Rolle, SPIs, Nonces, Identität) – wer den PSK nicht kennt, kommt auf einen anderen Wert
    return prfHex(32, psk, who, this.spiI, this.spiR, this.nonceI, this.nonceR, id);
  }

  private sendIke(m: Omit<IkeMessage, 'kind' | 'spiI' | 'spiR'>): void {
    const v = this.cfg();
    if (!v) return;
    this.host.sendIp({
      kind: 'IPv4',
      src: this.host.wanIp(),
      dst: v.peer,
      ttl: 64,
      payload: { kind: 'UDP', srcPort: IKE_PORT, dstPort: IKE_PORT, payload: { kind: 'IKE', spiI: this.spiI, spiR: this.spiR, ...m } },
    });
  }

  private fail(error: string): void {
    this.host.clearTimer(this.timer);
    this.state = 'failed';
    this.error = error;
    if (this.queue.length) this.host.note(t('sim.vpn.queueDropped', { n: this.queue.length }));
    this.queue = [];
  }

  /** Initiator: IKE_SA_INIT-Anfrage */
  start(): void {
    const v = this.cfg();
    if (!v) return;
    const queue = this.queue;
    this.reset();
    this.queue = queue;
    this.role = 'initiator';
    this.state = 'connecting';
    this.spiI = this.rng.hex(8);
    this.spiR = '0000000000000000';
    this.nonceI = this.rng.hex(32);
    this.newDh();
    this.host.note(t('sim.vpn.start', { peer: v.peer }));
    this.sendIke({ exchange: 'IKE_SA_INIT', response: false, msgId: 0, proposal: PROPOSAL, ke: this.keLocal, nonce: this.nonceI });
    this.timer = this.host.setTimer(IKE_TIMEOUT, () => {
      if (this.state !== 'up') this.fail(t('sim.vpn.noAnswer', { peer: v.peer }));
    });
  }

  receiveIke(pkt: Ipv4Packet, m: IkeMessage): void {
    const v = this.cfg();
    if (!v || pkt.src !== v.peer) {
      this.host.drop(t('sim.vpn.unknownPeer', { peer: pkt.src }));
      return;
    }
    if (m.exchange === 'IKE_SA_INIT' && !m.response) this.onInitRequest(m);
    else if (m.exchange === 'IKE_SA_INIT') this.onInitResponse(m);
    else if (!m.response) this.onAuthRequest(m, v);
    else this.onAuthResponse(m, v);
  }

  private onInitRequest(m: IkeMessage): void {
    // Beide Seiten starten gleichzeitig: die Seite mit der kleineren WAN-Adresse bleibt Initiator
    if (this.role === 'initiator' && this.state === 'connecting' && (parseIp(this.host.wanIp()) ?? 0) < (parseIp(this.cfg()!.peer) ?? 0)) {
      this.host.drop(t('sim.vpn.collision'));
      return;
    }
    const queue = this.queue;
    this.reset();
    this.queue = queue;
    this.role = 'responder';
    this.state = 'authenticating';
    this.spiI = m.spiI;
    this.spiR = this.rng.hex(8);
    this.nonceI = m.nonce ?? '';
    this.nonceR = this.rng.hex(32);
    this.keRemote = m.ke ?? '';
    this.newDh();
    this.computeShared();
    this.host.note(t('sim.vpn.initResponder'));
    this.sendIke({ exchange: 'IKE_SA_INIT', response: true, msgId: 0, proposal: PROPOSAL, ke: this.keLocal, nonce: this.nonceR });
  }

  private onInitResponse(m: IkeMessage): void {
    if (this.role !== 'initiator' || this.state !== 'connecting' || m.spiI !== this.spiI) {
      this.host.drop(t('sim.vpn.unexpected'));
      return;
    }
    const v = this.cfg()!;
    this.spiR = m.spiR;
    this.nonceR = m.nonce ?? '';
    this.keRemote = m.ke ?? '';
    this.computeShared();
    this.state = 'authenticating';
    this.childIn = this.rng.hex(4);
    const id = this.host.wanIp();
    this.host.note(t('sim.vpn.keyReady', { key: this.keyFingerprint }));
    this.sendIke({
      exchange: 'IKE_AUTH',
      response: false,
      msgId: 1,
      id,
      auth: this.authValue(v.psk, 'I', id),
      tsLocal: normNet(v.localNet),
      tsRemote: normNet(v.remoteNet),
      childSpi: this.childIn,
    });
  }

  private onAuthRequest(m: IkeMessage, v: VpnConfig): void {
    if (this.role !== 'responder' || m.spiI !== this.spiI || m.spiR !== this.spiR) {
      this.host.drop(t('sim.vpn.unexpected'));
      return;
    }
    const reject = (notify: IkeNotify, error: string) => {
      this.sendIke({ exchange: 'IKE_AUTH', response: true, msgId: 1, notify });
      this.fail(error);
    };
    if (m.auth !== this.authValue(v.psk, 'I', m.id ?? '')) {
      reject('AUTHENTICATION_FAILED', t('sim.vpn.authFailed'));
      return;
    }
    // Traffic Selectors: Was die Gegenstelle „lokal“ nennt, ist bei uns „entfernt“ – und umgekehrt
    if (m.tsLocal !== normNet(v.remoteNet) || m.tsRemote !== normNet(v.localNet)) {
      reject('TS_UNACCEPTABLE', t('sim.vpn.tsMismatch', { local: m.tsLocal ?? '?', remote: m.tsRemote ?? '?' }));
      return;
    }
    this.childOut = m.childSpi ?? '';
    this.childIn = this.rng.hex(4);
    const id = this.host.wanIp();
    this.sendIke({
      exchange: 'IKE_AUTH',
      response: true,
      msgId: 1,
      id,
      auth: this.authValue(v.psk, 'R', id),
      tsLocal: m.tsLocal,
      tsRemote: m.tsRemote,
      childSpi: this.childIn,
    });
    this.up();
  }

  private onAuthResponse(m: IkeMessage, v: VpnConfig): void {
    if (this.role !== 'initiator' || this.state !== 'authenticating' || m.spiI !== this.spiI) {
      this.host.drop(t('sim.vpn.unexpected'));
      return;
    }
    if (m.notify) {
      this.fail(m.notify === 'AUTHENTICATION_FAILED' ? t('sim.vpn.authFailedPeer') : t('sim.vpn.tsRejected'));
      return;
    }
    if (m.auth !== this.authValue(v.psk, 'R', m.id ?? '')) {
      this.fail(t('sim.vpn.authFailed'));
      return;
    }
    this.childOut = m.childSpi ?? '';
    this.up();
  }

  private up(): void {
    this.host.clearTimer(this.timer);
    this.state = 'up';
    this.error = '';
    this.host.note(t('sim.vpn.up', { peer: this.cfg()?.peer ?? '' }));
    const queue = this.queue;
    this.queue = [];
    for (const p of queue) this.encapsulate(p);
  }

  // ---------- ESP empfangen ----------

  receiveEsp(pkt: Ipv4Packet, esp: EspPacket): void {
    const v = this.cfg();
    if (!v || this.state !== 'up' || esp.spi !== this.childIn || pkt.src !== v.peer) {
      this.host.drop(t('sim.vpn.unknownSpi', { spi: esp.spi }));
      return;
    }
    const inner = esp.inner;
    if (!addrMatches(normNet(v.remoteNet), inner.src) || !addrMatches(normNet(v.localNet), inner.dst)) {
      this.host.drop(t('sim.vpn.innerMismatch', { src: inner.src, dst: inner.dst }));
      return;
    }
    this.packetsIn++;
    this.host.note(t('sim.vpn.decrypt', { src: inner.src, dst: inner.dst }));
    this.host.deliverInner(structuredClone(inner));
  }
}
