// Layer-2-Switch: MAC-Lernen, gezieltes Weiterleiten/Fluten und Spanning Tree
// (802.1D, vereinfacht – mit einem eigenen Spanning Tree je VLAN wie Ciscos PVST+).
import { SimDevice, type StatusTable } from '../device';
import { STP_MAC, shortBridge, type BpduPacket, type Frame } from '../../net/packets';
import { BROADCAST_MAC } from '../../net/addr';
import { parseVlanList } from '../../model/topology';
import { t, tDyn } from '../../i18n';

/** MAC-Tabelle wird pro VLAN geführt */
const macKey = (vlan: number, mac: string) => `${vlan}|${mac}`;

/** Pfadkosten pro Link (FastEthernet = 19 nach 802.1D) */
export const STP_PORT_COST = 19;
/** Zeit in Simulationsschritten, die ein Port in "Learning" bleibt, bevor er weiterleitet */
export const FORWARD_DELAY = 10;
export const DEFAULT_PRIORITY = 32768;

export type PortRole = 'root' | 'designated' | 'alternate' | 'edge' | 'disabled';
export type PortState = 'blocking' | 'learning' | 'forwarding';

export const ROLE_LABELS: Readonly<Record<PortRole, string>> = new Proxy({} as Record<PortRole, string>, {
  get: (_, role) => tDyn(`sim.switch.roles.${String(role)}`),
});

export const STATE_LABELS: Readonly<Record<PortState, string>> = new Proxy({} as Record<PortState, string>, {
  get: (_, state) => tDyn(`sim.switch.states.${String(state)}`),
});

interface Vector {
  root: string;
  cost: number;
  bridge: string;
  port: number;
}

interface PortStp {
  role: PortRole;
  state: PortState;
  received: Vector | null;
  timer: number | null;
}

/** Eigener Spanning Tree je VLAN (wie PVST+): Root-Wahl, Rollen und Zustände gelten nur für dieses VLAN. */
interface StpInstance {
  vlan: number;
  ports: PortStp[];
  rootId: string;
  rootCost: number;
  rootPort: number | null;
}

/** Vergleich von BPDU-Vektoren: kleiner = besser (Root-ID, Kosten, Bridge-ID, Port) */
function cmp(a: Vector, b: Vector): number {
  if (a.root !== b.root) return a.root < b.root ? -1 : 1;
  if (a.cost !== b.cost) return a.cost - b.cost;
  if (a.bridge !== b.bridge) return a.bridge < b.bridge ? -1 : 1;
  return a.port - b.port;
}

const STATE_RANK: Record<PortState, number> = { blocking: 0, learning: 1, forwarding: 2 };

export class SwitchDevice extends SimDevice {
  readonly macTable = new Map<string, number>();
  /** Spanning-Tree-Instanzen je VLAN */
  private stp = new Map<number, StpInstance>();
  private stpReady = false;

  get stpEnabled(): boolean {
    return this.cfg.stp !== false;
  }

  /** Bridge-ID = Priorität (5-stellig) + "." + MAC – lexikografisch vergleichbar */
  bridgeId(): string {
    const prio = this.cfg.stpPriority ?? DEFAULT_PRIORITY;
    return `${String(prio).padStart(5, '0')}.${this.cfg.ports[0]?.mac ?? ''}`;
  }

  /** VLANs mit eigenem Spanning Tree (aufsteigend) */
  stpVlans(): number[] {
    return [...this.stp.keys()].sort((a, b) => a - b);
  }

  /** Hat der Spanning Tree des VLANs Verbindungen zu anderen Switches? */
  private linked(x: StpInstance): boolean {
    return x.ports.some((p, i) => p.role !== 'disabled' && this.isSwitchLink(i));
  }

  /**
   * Instanz für Anzeige und Aufgabenprüfung ohne VLAN-Angabe: VLAN 1, sofern es dort Verbindungen zu
   * anderen Switches gibt, sonst das kleinste VLAN mit solchen Verbindungen.
   */
  private mainInstance(): StpInstance | undefined {
    const list = this.stpVlans().map((v) => this.stp.get(v)!);
    return list.find((x) => x.vlan === 1 && this.linked(x)) ?? list.find((x) => this.linked(x)) ?? this.stp.get(1) ?? list[0];
  }

  get rootId(): string {
    return this.mainInstance()?.rootId ?? this.bridgeId();
  }

  get rootCost(): number {
    return this.mainInstance()?.rootCost ?? 0;
  }

  get rootPort(): number | null {
    return this.mainInstance()?.rootPort ?? null;
  }

  /** Root-Bridge im VLAN (ohne Angabe: VLAN 1 bzw. das erste VLAN mit Switch-Verbindungen) */
  isRoot(vlan?: number): boolean {
    const x = vlan === undefined ? this.mainInstance() : this.stp.get(vlan);
    return this.stpEnabled && !!x && x.rootId === this.bridgeId() && x.ports.some((p) => p.role === 'designated');
  }

  /**
   * STP-Zustand des Ports – mit VLAN für genau diesen Spanning Tree, ohne VLAN zusammengefasst
   * (bester Zustand über alle VLANs des Ports, wie die Port-LED eines Cisco-Switches).
   */
  portState(i: number, vlan?: number): PortState {
    if (!this.stpEnabled) return 'forwarding';
    if (vlan !== undefined) return this.instance(vlan).ports[i]?.state ?? 'forwarding';
    let best: PortState | null = null;
    for (const x of this.stp.values()) {
      const p = x.ports[i];
      if (!p || p.role === 'disabled') continue;
      if (best === null || STATE_RANK[p.state] > STATE_RANK[best]) best = p.state;
    }
    return best ?? 'forwarding';
  }

  /** STP-Rolle des Ports – mit VLAN für diesen Spanning Tree, ohne VLAN im Haupt-VLAN bzw. im ersten VLAN des Ports */
  portRole(i: number, vlan?: number): PortRole {
    if (vlan !== undefined) return this.stp.get(vlan)?.ports[i]?.role ?? 'disabled';
    const mainRole = this.mainInstance()?.ports[i]?.role;
    if (mainRole && mainRole !== 'disabled') return mainRole;
    for (const v of this.stpVlans()) {
      const r = this.stp.get(v)!.ports[i]?.role;
      if (r && r !== 'disabled') return r;
    }
    return 'disabled';
  }

  /** Rolle und Zustand des Ports in jedem VLAN, an dessen Spanning Tree er teilnimmt */
  portVlanStates(i: number): { vlan: number; role: PortRole; state: PortState }[] {
    const out: { vlan: number; role: PortRole; state: PortState }[] = [];
    for (const vlan of this.stpVlans()) {
      const p = this.stp.get(vlan)!.ports[i];
      if (p && p.role !== 'disabled') out.push({ vlan, role: p.role, state: this.stpEnabled ? p.state : 'forwarding' });
    }
    return out;
  }

  private peerType(i: number): string | null {
    const peer = this.engine.peerOf(this.cfg.id, i);
    if (!peer) return null;
    return this.engine.topo.devices.find((d) => d.id === peer.device)?.type ?? null;
  }

  /** Hängt an Port i ein Switch (oder Hub)? Nur dort laufen BPDUs. */
  protected isSwitchLink(i: number): boolean {
    const peer = this.peerType(i);
    return peer === 'switch' || peer === 'l3switch' || peer === 'hub';
  }

  /** Ist Port i ein Switch-Port (Layer 2)? Der Layer-3-Switch hat auch geroutete Ports und VLAN-Schnittstellen. */
  isL2(_i: number): boolean {
    return true;
  }

  /**
   * Gehört der Frame (im VLAN v) dem Gerät selbst? Der Layer-3-Switch übernimmt hier Frames an seine
   * VLAN-Schnittstellen. true = nicht weiterleiten.
   */
  protected local(_frame: Frame, _vlan: number): boolean {
    return false;
  }

  /** STP-Zustand für alle Ports bereithalten (neu angelegte Ports eines Layer-3-Switches: ohne Neustart) */
  protected ensureStp(): void {
    if (!this.stpReady) this.stpRestart();
    for (const x of this.stp.values()) {
      while (x.ports.length < this.cfg.ports.length) x.ports.push(freshPort());
      if (x.ports.length > this.cfg.ports.length) x.ports.length = this.cfg.ports.length;
    }
  }

  // ---------- STP (ein Spanning Tree je VLAN) ----------

  /**
   * VLANs, die es im Netz gibt (Access-VLANs, Native VLANs, VLAN-Schnittstellen, Subinterfaces – auf allen Geräten)
   * und die dieser Switch auf mindestens einem verbundenen Port transportiert.
   */
  private initialVlans(): number[] {
    const all = new Set<number>([1]);
    for (const d of this.engine.topo.devices) {
      for (const p of d.ports) {
        if (p.vlan) all.add(p.vlan);
        if (p.native) all.add(p.native);
      }
    }
    return [...all].sort((a, b) => a - b).filter((v) => this.cfg.ports.some((_, i) => this.member(i, v)));
  }

  /** Spanning Tree eines VLANs (wird bei Bedarf angelegt, z. B. wenn eine BPDU für ein neues VLAN ankommt) */
  private instance(vlan: number): StpInstance {
    let x = this.stp.get(vlan);
    if (!x) {
      x = { vlan, ports: this.cfg.ports.map(freshPort), rootId: '', rootCost: 0, rootPort: null };
      this.stp.set(vlan, x);
      this.recompute(x, true);
    }
    return x;
  }

  /** Startet STP neu (nach jeder Änderung an Kabeln, Geräten, VLANs oder STP-Einstellungen). */
  stpRestart(): void {
    for (const x of this.stp.values()) for (const p of x.ports) if (p.timer !== null) this.engine.clearTimer(p.timer);
    this.stp.clear();
    this.stpReady = true;
    this.macTable.clear();
    for (const v of this.initialVlans()) this.instance(v);
  }

  private setRole(p: PortStp, role: PortRole): void {
    p.role = role;
    if (p.timer !== null) {
      this.engine.clearTimer(p.timer);
      p.timer = null;
    }
    if (role === 'alternate' || role === 'disabled') {
      p.state = 'blocking';
    } else if (role === 'edge' || !this.stpEnabled) {
      p.state = 'forwarding';
    } else if (p.state !== 'forwarding') {
      // Root-/Designated-Port: erst nach dem Forward-Delay weiterleiten (Schleifen vermeiden)
      p.state = 'learning';
      p.timer = this.engine.setTimer(FORWARD_DELAY, () => {
        p.timer = null;
        if (p.role === 'root' || p.role === 'designated') {
          p.state = 'forwarding';
          this.engine.changed();
        }
      });
    }
  }

  /** Nimmt Port i am Spanning Tree des VLANs teil? (verbunden und transportiert das VLAN) */
  private member(i: number, vlan: number): boolean {
    return !!this.engine.peerOf(this.cfg.id, i) && this.carries(i, vlan);
  }

  private recompute(x: StpInstance, force = false): void {
    const myId = this.bridgeId();
    let best: { v: Vector; port: number } | null = null;
    for (let i = 0; i < x.ports.length; i++) {
      const r = x.ports[i].received;
      if (!r || !this.isSwitchLink(i) || !this.member(i, x.vlan)) continue;
      const v: Vector = { ...r, cost: r.cost + STP_PORT_COST };
      if (!best || cmp(v, best.v) < 0) best = { v, port: i };
    }
    const amRoot = !this.stpEnabled || !best || myId < best.v.root;
    const rootId = amRoot || !best ? myId : best.v.root;
    const rootCost = amRoot || !best ? 0 : best.v.cost;
    const rootPort = amRoot || !best ? null : best.port;
    let changed = force || rootId !== x.rootId || rootCost !== x.rootCost || rootPort !== x.rootPort;
    x.rootId = rootId;
    x.rootCost = rootCost;
    x.rootPort = rootPort;

    const sendOn: number[] = [];
    for (let i = 0; i < x.ports.length; i++) {
      const p = x.ports[i];
      let role: PortRole;
      if (!this.member(i, x.vlan)) role = 'disabled';
      else if (!this.stpEnabled || !this.isSwitchLink(i)) role = 'edge';
      else if (i === rootPort) role = 'root';
      else {
        const mine: Vector = { root: rootId, cost: rootCost, bridge: myId, port: i };
        role = !p.received || cmp(mine, p.received) < 0 ? 'designated' : 'alternate';
      }
      if (role !== p.role) {
        changed = true;
        this.setRole(p, role);
      }
      if (role === 'designated' && this.stpEnabled && this.isSwitchLink(i)) sendOn.push(i);
    }
    if (changed) {
      // Topologie-Änderung: in diesem VLAN gelernte MACs können falsch sein
      const prefix = `${x.vlan}|`;
      for (const key of [...this.macTable.keys()]) if (key.startsWith(prefix)) this.macTable.delete(key);
      for (const i of sendOn) this.sendBpdu(x, i);
    }
  }

  private sendBpdu(x: StpInstance, i: number): void {
    const p = this.cfg.ports[i];
    const bpdu: BpduPacket = { kind: 'BPDU', root: x.rootId, cost: x.rootCost, bridge: this.bridgeId(), port: i, portName: p.name, vlan: x.vlan };
    // Access-Port: ungetaggt; Trunk: mit 802.1Q-Tag des VLANs (außer Native VLAN) – wie bei PVST+
    this.send(i, this.egress(i, x.vlan, { src: p.mac, dst: STP_MAC, payload: bpdu }));
  }

  private onBpdu(b: BpduPacket, frame: Frame, port: number): void {
    // Zu welchem VLAN gehört die BPDU? Access-Port: sein VLAN; Trunk: Tag bzw. Native VLAN
    const vlan = this.isTrunk(port) ? (frame.vlan ?? this.nativeVlan(port)) : this.accessVlan(port);
    if (!this.isTrunk(port) && frame.vlan !== undefined && frame.vlan !== vlan) return;
    if (!this.carries(port, vlan)) return;
    const x = this.instance(vlan);
    const p = x.ports[port];
    if (!p) return;
    const v: Vector = { root: b.root, cost: b.cost, bridge: b.bridge, port: b.port };
    const changed = !p.received || cmp(v, p.received) !== 0;
    p.received = v;
    if (changed) this.recompute(x);
    // Ist unser Angebot für dieses Segment besser, antwortet der Designated-Port mit einer eigenen BPDU
    const mine: Vector = { root: x.rootId, cost: x.rootCost, bridge: this.bridgeId(), port };
    if (p.role === 'designated' && cmp(mine, v) < 0) this.sendBpdu(x, port);
  }

  // ---------- Weiterleitung ----------

  receive(frame: Frame, port: number): void {
    this.ensureStp();
    if (frame.payload.kind === 'BPDU') {
      // Ohne STP nimmt der Switch nicht teil und reicht BPDUs auch nicht weiter →
      // die anderen Switches erkennen die Schleife nicht mehr (ein Switch reicht, um STP auszuhebeln)
      if (this.stpEnabled) this.onBpdu(frame.payload, frame, port);
      else this.drop(t('sim.switch.stpOffBpdu'));
      return;
    }
    // VLAN des Frames bestimmen (Access-Port: VLAN des Ports; Trunk: 802.1Q-Tag oder Native VLAN)
    const v = this.ingressVlan(port, frame);
    if (v === null) return;
    // Jedes VLAN hat seinen eigenen Spanning Tree
    const state = this.portState(port, v);
    const name = this.cfg.ports[port]?.name ?? '?';
    if (state === 'blocking') {
      this.drop(t('sim.switch.blocked', { port: name, vlan: v }));
      return;
    }
    const key = macKey(v, frame.src);
    this.detectFlapping(key, frame.src, port);
    this.macTable.set(key, port);
    if (state === 'learning') {
      this.drop(t('sim.switch.learning', { port: name, vlan: v }));
      return;
    }
    if (this.local(frame, v)) return;
    // Nur innerhalb desselben VLANs weiterleiten bzw. fluten
    const out = frame.dst === BROADCAST_MAC || frame.dst === STP_MAC ? undefined : this.macTable.get(macKey(v, frame.dst));
    if (out === undefined) {
      for (let i = 0; i < this.cfg.ports.length; i++) {
        if (i !== port && this.carries(i, v) && this.portState(i, v) === 'forwarding') this.send(i, this.egress(i, v, frame));
      }
    } else if (out !== port && this.carries(out, v) && this.portState(out, v) === 'forwarding') {
      this.send(out, this.egress(out, v, frame));
    }
  }

  // ---------- VLANs (802.1Q) ----------

  isTrunk(i: number): boolean {
    return this.cfg.ports[i]?.mode === 'trunk';
  }

  accessVlan(i: number): number {
    return this.cfg.ports[i]?.vlan ?? 1;
  }

  nativeVlan(i: number): number {
    return this.cfg.ports[i]?.native ?? 1;
  }

  /** Transportiert Port i das VLAN v? */
  carries(i: number, v: number): boolean {
    if (!this.isTrunk(i)) return this.accessVlan(i) === v;
    const allowed = parseVlanList(this.cfg.ports[i]?.allowed);
    return allowed === null || allowed.has(v);
  }

  private ingressVlan(port: number, frame: Frame): number | null {
    const name = this.cfg.ports[port]?.name ?? '?';
    if (this.isTrunk(port)) {
      const v = frame.vlan ?? this.nativeVlan(port);
      if (!this.carries(port, v)) {
        this.drop(t('sim.switch.vlanNotAllowed', { vlan: v, port: name }));
        return null;
      }
      return v;
    }
    const av = this.accessVlan(port);
    if (frame.vlan !== undefined && frame.vlan !== av) {
      this.drop(t('sim.switch.taggedOnAccess', { vlan: frame.vlan ?? '', port: name, access: av }));
      return null;
    }
    return av;
  }

  /** Ausgehender Frame: Access → ohne Tag; Trunk → mit 802.1Q-Tag (außer Native VLAN) */
  protected egress(i: number, v: number, frame: Frame): Frame {
    const { vlan: _old, ...rest } = frame;
    return this.isTrunk(i) && v !== this.nativeVlan(i) ? { ...rest, vlan: v } : rest;
  }

  private flaps = new Map<string, number>();
  private flapNotedAt = -1000;

  /** Schleifen-Erkennung: Dieselbe Absender-MAC taucht ständig an wechselnden Ports auf (MAC-Flapping). */
  private detectFlapping(key: string, mac: string, port: number): void {
    const prev = this.macTable.get(key);
    if (prev === undefined || prev === port) return;
    const n = (this.flaps.get(key) ?? 0) + 1;
    this.flaps.set(key, n);
    if (n >= 4 && this.engine.time - this.flapNotedAt > 50) {
      this.flapNotedAt = this.engine.time;
      this.alert(
        t('sim.switch.loop', { mac, a: this.cfg.ports[prev]?.name ?? '?', b: this.cfg.ports[port]?.name ?? '?' }) +
          (this.stpEnabled ? t('sim.switch.loopStp') : t('sim.switch.loopNoStp')),
      );
    }
  }

  reset(): void {
    this.flaps.clear();
    this.stpRestart();
  }

  status(): StatusTable[] {
    const tables: StatusTable[] = [];
    if (this.stpEnabled) {
      // Ein Spanning Tree je VLAN; VLANs ohne Verbindung zu anderen Switches sind uninteressant (nur Edge-Ports)
      const all = this.stpVlans().map((v) => this.stp.get(v)!);
      const shown = all.some((x) => this.linked(x)) ? all.filter((x) => this.linked(x)) : all.slice(0, 1);
      const me = this.bridgeId();
      tables.push({
        title: t('sim.switch.stpTitle', { id: shortBridge(me) }),
        head: ['VLAN', t('sim.switch.rootBridge'), t('sim.switch.rootCost'), t('sim.switch.rootPort')],
        rows: shown.map((x) => [
          String(x.vlan),
          x.rootId === me ? t('sim.switch.thisSwitch', { id: shortBridge(x.rootId) }) : shortBridge(x.rootId),
          String(x.rootCost),
          x.rootPort !== null ? this.cfg.ports[x.rootPort].name : '–',
        ]),
      });
      tables.push({
        title: t('sim.switch.stpPorts'),
        head: ['VLAN', t('sim.common.port'), t('sim.switch.colRole'), t('sim.switch.colState')],
        rows: shown.flatMap((x) =>
          x.ports
            .map((p, i): string[] | null => (p.role === 'disabled' || !this.isL2(i) ? null : [String(x.vlan), this.cfg.ports[i].name, ROLE_LABELS[p.role], STATE_LABELS[p.state]]))
            .filter((r): r is string[] => r !== null),
        ),
      });
    } else {
      tables.push({ title: t('sim.switch.stp'), head: [t('sim.common.hint')], rows: [[t('sim.switch.stpOff')]] });
    }
    // VLAN-Übersicht: welche Ports gehören zu welchem VLAN, welche sind Trunks
    const vlans = new Map<number, string[]>();
    const trunks: string[] = [];
    this.cfg.ports.forEach((p, i) => {
      if (!this.isL2(i)) return;
      if (this.isTrunk(i)) trunks.push(t('sim.switch.trunkInfo', { port: p.name, allowed: p.allowed?.trim() || t('sim.common.all'), native: this.nativeVlan(i) }));
      else vlans.set(this.accessVlan(i), [...(vlans.get(this.accessVlan(i)) ?? []), p.name]);
    });
    tables.push({
      title: t('sim.switch.vlans'),
      head: ['VLAN', t('sim.switch.accessPorts')],
      rows: [...vlans].sort((a, b) => a[0] - b[0]).map(([v, ports]) => [String(v), ports.join(', ')]),
    });
    if (trunks.length) tables.push({ title: t('sim.switch.trunks'), head: [t('sim.common.port')], rows: trunks.map((tr) => [tr]) });
    tables.push({
      title: t('sim.switch.macTable'),
      head: ['VLAN', t('sim.common.mac'), t('sim.common.port')],
      rows: [...this.macTable].map(([key, p]) => {
        const [v, mac] = key.split('|');
        return [v, mac, this.cfg.ports[p]?.name ?? '?'];
      }),
    });
    return tables;
  }
}

function freshPort(): PortStp {
  return { role: 'disabled', state: 'blocking', received: null, timer: null };
}
