import type { Endpoint, Engine, NoteTone } from './engine';
import type { DeviceConfig } from '../model/topology';
import type { Frame, Proto } from '../net/packets';

export interface StatusTable {
  title: string;
  /** optionaler Erklärtext unter der Überschrift */
  note?: string;
  head: string[];
  rows: string[][];
}

/** Basisklasse aller simulierten Geräte. Die Konfiguration (cfg) ist das gespeicherte Datenmodell. */
export abstract class SimDevice {
  constructor(
    public readonly cfg: DeviceConfig,
    protected readonly engine: Engine,
  ) {}

  /** from: Absender (Gerät und Port), z. B. für Access Points mit mehreren Funkpartnern */
  abstract receive(frame: Frame, port: number, from?: Endpoint): void;

  /** Setzt den Laufzeitzustand zurück (Tabellen, Warteschlangen). */
  reset(): void {}

  /** Tabellen für den Reiter "Status" (ARP, MAC, Routing, NAT …). */
  status(): StatusTable[] {
    return [];
  }

  protected send(port: number, frame: Frame): boolean {
    return this.engine.transmit(this.cfg.id, port, frame);
  }

  /** Meldung ohne Paket; mit proto wird sie mit dem Protokollfilter ausgeblendet */
  note(text: string, proto?: Proto, tone?: NoteTone): void {
    this.engine.note(this.cfg.id, text, proto, tone);
  }

  alert(text: string): void {
    this.engine.alert(this.cfg.id, text);
  }

  /** Der gerade empfangene Frame wird verworfen (wird in Animation und Ereignisliste gekennzeichnet). */
  drop(reason: string): void {
    this.engine.markDropped(reason);
  }
}
