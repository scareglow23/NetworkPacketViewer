// Layer-3-Switch (Multilayer-Switch): ein Switch mit eingebautem Router.
// Die Switch-Ports arbeiten wie beim Layer-2-Switch (VLANs, Trunks, STP, MAC-Tabelle). Zusätzlich hat jedes VLAN
// optional eine VLAN-Schnittstelle (SVI, Cisco: interface Vlan10) mit IP-Adresse – das Gateway der Geräte im VLAN.
// Zwischen den SVIs (und gerouteten Ports, Cisco: no switchport) routet der Switch wie ein Router.
import type { StatusTable } from '../device';
import type { Engine, Endpoint } from '../engine';
import { RouterDevice } from './router';
import { SwitchDevice } from './switch';
import { BROADCAST_MAC } from '../../net/addr';
import type { Frame } from '../../net/packets';
import type { DeviceConfig } from '../../model/topology';
import { t } from '../../i18n';

/** Gruppenadresse (Broadcast/Multicast): niedrigstes Bit des ersten Bytes gesetzt */
function isGroupMac(mac: string): boolean {
  return (parseInt(mac.slice(0, 2), 16) & 1) === 1;
}

/** Der Switch-Teil: wie ein Layer-2-Switch, nur gehören die VLAN-Schnittstellen und gerouteten Ports nicht dazu. */
export class L3Fabric extends SwitchDevice {
  constructor(
    cfg: DeviceConfig,
    engine: Engine,
    private readonly owner: L3SwitchDevice,
  ) {
    super(cfg, engine);
  }

  isL2(i: number): boolean {
    const p = this.cfg.ports[i];
    return !!p && !p.svi && p.parent === undefined && p.mode !== 'routed';
  }

  isRouted(i: number): boolean {
    return this.cfg.ports[i]?.mode === 'routed';
  }

  protected isSwitchLink(i: number): boolean {
    return this.isL2(i) && super.isSwitchLink(i);
  }

  carries(i: number, v: number): boolean {
    return this.isL2(i) && super.carries(i, v);
  }

  /** Frames an die eigene VLAN-Schnittstelle gehen an den Router-Teil; Broadcasts bekommt er als Kopie. */
  protected local(frame: Frame, vlan: number): boolean {
    const svi = this.owner.sviIndex(vlan);
    if (svi < 0) return false;
    const { vlan: _tag, ...untagged } = frame;
    if (frame.dst === this.cfg.ports[svi].mac) {
      this.owner.fromFabric(untagged, svi, false);
      return true;
    }
    if (frame.dst === BROADCAST_MAC || isGroupMac(frame.dst)) this.owner.fromFabric(untagged, svi, true);
    return false;
  }

  /** Frame des Router-Teils ins VLAN geben: gezielt an den gelernten Port oder an alle Ports des VLANs. */
  inject(frame: Frame, vlan: number): boolean {
    this.ensureStp();
    const ok = (i: number) => this.carries(i, vlan) && !!this.engine.peerOf(this.cfg.id, i) && this.portState(i, vlan) === 'forwarding';
    const known = isGroupMac(frame.dst) ? undefined : this.macTable.get(`${vlan}|${frame.dst}`);
    if (known !== undefined && ok(known)) return this.send(known, this.egress(known, vlan, frame));
    let sent = false;
    for (let i = 0; i < this.cfg.ports.length; i++) if (ok(i)) sent = this.send(i, this.egress(i, vlan, frame)) || sent;
    return sent;
  }

  portState(i: number, vlan?: number): ReturnType<SwitchDevice['portState']> {
    // Geroutete Ports nehmen nicht am Spanning Tree teil
    return this.isRouted(i) ? 'forwarding' : super.portState(i, vlan);
  }

  /** Ist das VLAN auf mindestens einem verbundenen Port vorhanden? (SVI „up“) */
  vlanUp(vlan: number): boolean {
    return this.cfg.ports.some((_, i) => this.carries(i, vlan) && !!this.engine.peerOf(this.cfg.id, i));
  }
}

export class L3SwitchDevice extends RouterDevice {
  readonly fabric: L3Fabric;
  /** Broadcast-Kopie für den Router-Teil: der Switch hat den Frame ohnehin weitergeleitet → nicht als verworfen markieren */
  private copyOnly = false;

  constructor(cfg: DeviceConfig, engine: Engine) {
    super(cfg, engine);
    this.fabric = new L3Fabric(cfg, engine, this);
  }

  private l2Sig = this.l2Signature();

  /** Fingerabdruck der Switch-Einstellungen (STP, VLANs der Ports) */
  private l2Signature(): string {
    const c = this.cfg;
    return JSON.stringify([c.stp, c.stpPriority, c.ports.filter((p) => !p.svi).map((p) => [p.mode, p.vlan, p.allowed, p.native])]);
  }

  /** Haben sich STP- oder VLAN-Einstellungen geändert? (dann Spanning Tree neu starten, MAC-Tabelle leeren) */
  l2Changed(): boolean {
    const sig = this.l2Signature();
    if (sig === this.l2Sig) return false;
    this.l2Sig = sig;
    return true;
  }

  /** Index der VLAN-Schnittstelle (SVI) für ein VLAN, -1 = keine */
  sviIndex(vlan: number): number {
    return this.cfg.ports.findIndex((p) => p.svi && p.vlan === vlan);
  }

  /** MAC-Adressen des Router-Teils (Absender gerouteter Pakete) */
  ownsMac(mac: string): boolean {
    return this.cfg.ports.some((p, i) => (p.svi || this.fabric.isRouted(i)) && p.mac === mac);
  }

  receive(frame: Frame, port: number, _from?: Endpoint): void {
    // Geroutete Ports verhalten sich wie eine Router-Schnittstelle, alle anderen gehen in den Switch-Teil
    if (this.fabric.isRouted(port)) super.receive(frame, port);
    else this.fabric.receive(frame, port);
  }

  /** Frame aus dem Switch-Teil an eine VLAN-Schnittstelle übergeben */
  fromFabric(frame: Frame, svi: number, copy: boolean): void {
    this.copyOnly = copy;
    try {
      super.receive(frame, svi);
    } finally {
      this.copyOnly = false;
    }
  }

  drop(reason: string): void {
    if (!this.copyOnly) super.drop(reason);
  }

  protected send(port: number, frame: Frame): boolean {
    const p = this.cfg.ports[port];
    if (p?.svi) return this.fabric.inject(frame, p.vlan ?? 1);
    return super.send(port, frame);
  }

  portUp(i: number): boolean {
    const p = this.cfg.ports[i];
    if (p?.svi) return this.fabric.vlanUp(p.vlan ?? 1);
    return super.portUp(i);
  }

  reset(): void {
    super.reset();
    this.fabric.reset();
  }

  show(what: string): string[] | null {
    const w = what.toLowerCase().trim().split(/\s+/).join(' ');
    const ports = this.cfg.ports;
    if (/^vlan( brief)?$/.test(w)) {
      const vlans = new Map<number, string[]>();
      ports.forEach((p, i) => {
        if (!this.fabric.isL2(i) || this.fabric.isTrunk(i)) return;
        const v = this.fabric.accessVlan(i);
        vlans.set(v, [...(vlans.get(v) ?? []), p.name]);
      });
      for (const p of ports) if (p.svi && p.vlan && !vlans.has(p.vlan)) vlans.set(p.vlan, []);
      if (!vlans.has(1)) vlans.set(1, []);
      return [
        'VLAN Name                             Status    Ports',
        '---- -------------------------------- --------- -------------------------------',
        ...[...vlans]
          .sort((a, b) => a[0] - b[0])
          .map(([v, list]) => `${String(v).padEnd(5)}${(v === 1 ? 'default' : `VLAN${String(v).padStart(4, '0')}`).padEnd(33)}active    ${list.join(', ')}`),
      ];
    }
    if (/^mac( address-table)?$/.test(w)) {
      return [
        '          Mac Address Table',
        '-------------------------------------------',
        'Vlan    Mac Address       Type        Ports',
        '----    -----------       --------    -----',
        ...[...this.fabric.macTable].map(([key, p]) => {
          const [v, mac] = key.split('|');
          return `${v.padStart(4)}    ${mac.padEnd(18)}DYNAMIC     ${ports[p]?.name ?? '?'}`;
        }),
      ];
    }
    if (/^int(erfaces?)? trunk$/.test(w)) {
      const trunks = ports.map((p, i) => ({ p, i })).filter(({ i }) => this.fabric.isL2(i) && this.fabric.isTrunk(i));
      if (!trunks.length) return [];
      return [
        'Port        Mode         Encapsulation  Status        Native vlan',
        ...trunks.map(({ p, i }) => `${p.name.padEnd(12)}on           802.1q         trunking      ${this.fabric.nativeVlan(i)}`),
        '',
        'Port        Vlans allowed on trunk',
        ...trunks.map(({ p }) => `${p.name.padEnd(12)}${p.allowed?.trim() || '1-4094'}`),
      ];
    }
    if (/^ip int(erface)? br(ief)?$/.test(w)) {
      return [
        'Interface              IP-Address      OK? Method Status                Protocol',
        ...ports.map((p, i) => {
          const up = this.portUp(i) ? 'up' : 'down';
          return `${p.name.padEnd(23)}${(p.ip || 'unassigned').padEnd(16)}YES manual ${up.padEnd(22)}${up}`;
        }),
      ];
    }
    return super.show(what);
  }

  status(): StatusTable[] {
    const ports = this.cfg.ports;
    const svis: StatusTable = {
      title: t('sim.l3switch.svis'),
      head: [t('sim.common.iface'), t('sim.common.ip'), t('sim.l3switch.colState')],
      rows: ports
        .map((p, i) => ({ p, i }))
        .filter(({ p, i }) => p.svi || this.fabric.isRouted(i))
        .map(({ p, i }) => [p.name, p.ip ? `${p.ip} / ${p.mask}` : '–', this.portUp(i) ? 'up' : t('sim.l3switch.down')]),
    };
    return [svis, ...super.status(), ...this.fabric.status()];
  }
}
