// Hub: Schicht-1-Gerät. Jedes Signal wird verstärkt und an alle anderen Ports weitergegeben –
// ohne MAC-Adressen zu lernen, ohne Spanning Tree. Alle Ports bilden eine Kollisionsdomäne.
import { SimDevice, type StatusTable } from '../device';
import type { Frame } from '../../net/packets';

export class HubDevice extends SimDevice {
  /** Anzahl weitergegebener Frames (für den Status) */
  private repeated = 0;

  reset(): void {
    this.repeated = 0;
  }

  receive(frame: Frame, port: number): void {
    this.cfg.ports.forEach((_, i) => {
      if (i === port || !this.engine.peerOf(this.cfg.id, i)) return;
      this.repeated++;
      this.send(i, frame);
    });
  }

  status(): StatusTable[] {
    const used = this.cfg.ports.filter((_, i) => this.engine.peerOf(this.cfg.id, i)).map((p) => p.name);
    return [
      {
        title: 'Hub',
        head: ['Eigenschaft', 'Wert'],
        rows: [
          ['Arbeitsweise', 'Schicht 1: jedes Signal geht an alle anderen Ports'],
          ['MAC-Tabelle', 'keine – ein Hub kennt keine Adressen'],
          ['Kollisionsdomäne', 'alle Ports gemeinsam (Halbduplex)'],
          ['Belegte Ports', used.join(', ') || '–'],
          ['Weitergegebene Frames', String(this.repeated)],
        ],
      },
    ];
  }
}
