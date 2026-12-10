import type { Engine } from './engine';
import type { DeviceConfig } from '../model/topology';
import type { Frame } from '../net/packets';

export interface StatusTable {
  title: string;
  head: string[];
  rows: string[][];
}

/** Basisklasse aller simulierten Geräte. Die Konfiguration (cfg) ist das gespeicherte Datenmodell. */
export abstract class SimDevice {
  constructor(
    public readonly cfg: DeviceConfig,
    protected readonly engine: Engine,
  ) {}

  abstract receive(frame: Frame, port: number): void;

  /** Setzt den Laufzeitzustand zurück (Tabellen, Warteschlangen). */
  reset(): void {}

  /** Tabellen für den Reiter "Status" (ARP, MAC, Routing, NAT …). */
  status(): StatusTable[] {
    return [];
  }

  protected send(port: number, frame: Frame): boolean {
    return this.engine.transmit(this.cfg.id, port, frame);
  }

  note(text: string): void {
    this.engine.note(this.cfg.id, text);
  }

  alert(text: string): void {
    this.engine.alert(this.cfg.id, text);
  }

  /** Der gerade empfangene Frame wird verworfen (wird in Animation und Ereignisliste gekennzeichnet). */
  drop(reason: string): void {
    this.engine.markDropped(reason);
  }
}
