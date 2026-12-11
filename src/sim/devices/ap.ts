// Access Point: Bridge zwischen Kabel (Fa0) und Funk (Wlan0). Lernt MAC-Adressen wie ein Switch –
// am Funkteil zusätzlich, über welches verbundene Gerät eine MAC erreichbar ist.
import { SimDevice, type StatusTable } from '../device';
import type { Endpoint } from '../engine';
import type { Frame } from '../../net/packets';
import { BROADCAST_MAC } from '../../net/addr';
import { AP_RADIO, WLAN_RANGE } from '../../model/topology';
import { t } from '../../i18n';

interface MacEntry {
  port: number;
  /** am Funkteil: das verbundene Gerät */
  station?: string;
}

export class AccessPointDevice extends SimDevice {
  readonly macTable = new Map<string, MacEntry>();

  reset(): void {
    this.macTable.clear();
  }

  /** Verbundene WLAN-Geräte (IDs) */
  stations(): string[] {
    return this.engine.peersOf(this.cfg.id, AP_RADIO).map((p) => p.device);
  }

  receive(frame: Frame, port: number, from?: Endpoint): void {
    if (frame.payload.kind === 'BPDU') {
      this.drop(t('sim.ap.noStp'));
      return;
    }
    const station = port === AP_RADIO ? from?.device : undefined;
    this.macTable.set(frame.src, { port, station });
    const known = frame.dst === BROADCAST_MAC ? undefined : this.macTable.get(frame.dst);
    if (known && (known.port !== AP_RADIO || this.stations().includes(known.station ?? ''))) {
      if (known.port === port && known.station === station) {
        this.drop(t('sim.ap.sameSide'));
        return;
      }
      this.send2(known.port, frame, known.station);
      return;
    }
    // Unbekannt oder Broadcast: an alle anderen weitergeben
    if (port !== AP_RADIO) this.send2(AP_RADIO, frame);
    else {
      this.send2(0, frame);
      for (const s of this.stations()) if (s !== station) this.send2(AP_RADIO, frame, s);
    }
  }

  private send2(port: number, frame: Frame, station?: string): void {
    if (port === AP_RADIO && station === undefined) {
      for (const s of this.stations()) this.engine.transmit(this.cfg.id, AP_RADIO, frame, s);
      return;
    }
    this.engine.transmit(this.cfg.id, port, frame, station);
  }

  status(): StatusTable[] {
    const w = this.cfg.wlan;
    const name = (id?: string) => (id ? this.engine.name(id) : '');
    return [
      {
        title: 'WLAN',
        head: [t('sim.common.property'), t('sim.common.value')],
        rows: [
          ['SSID', w?.ssid || '–'],
          [t('sim.ap.security'), w?.key ? 'WPA2' : t('sim.ap.open')],
          [t('sim.ap.range'), String(WLAN_RANGE)],
          [t('sim.ap.uplink'), this.engine.peerOf(this.cfg.id, 0) ? name(this.engine.peerOf(this.cfg.id, 0)?.device) : '–'],
        ],
      },
      {
        title: t('sim.ap.clients'),
        head: [t('sim.ap.device'), t('sim.common.mac')],
        rows: this.stations().map((id) => [name(id), this.engine.topo.devices.find((d) => d.id === id)?.ports[0]?.mac ?? '']),
      },
      {
        title: t('sim.ap.macTable'),
        head: [t('sim.common.mac'), t('sim.common.port')],
        rows: [...this.macTable].map(([mac, e]) => [mac, e.port === AP_RADIO ? `Wlan0 (${name(e.station)})` : (this.cfg.ports[e.port]?.name ?? '?')]),
      },
    ];
  }
}
