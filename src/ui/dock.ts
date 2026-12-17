// Angedocktes Gerätefenster: Es legt sich über die Aufgabenleiste (links) oder die Simulationsleiste (rechts).
// Reiter oben schalten zwischen der Leiste und dem Gerät um; die Leiste darunter läuft weiter.
import { h, storageGet, storageSet } from './dom';

export type DockSide = 'left' | 'right';
/** Ansicht des Gerätefensters: frei verschiebbar, an einer Seite angedockt oder rechts geteilt (Simulation oben, Gerät unten) */
export type DockMode = 'float' | DockSide | 'split';

const STORAGE_SPLIT = 'packetviewer.dockSplit.v1';
/** Anteil der oberen Leiste in der geteilten Ansicht (Prozent), Grenzen beim Ziehen */
const SPLIT_DEFAULT = 45;
const SPLIT_MIN = 15;
const SPLIT_MAX = 85;

export class SideDock {
  /** Spalte der Arbeitsfläche: Reiter, vorhandene Leiste, Platz für das Gerätefenster */
  readonly el: HTMLElement;
  /** Hierhin hängt das Gerätefenster seinen Rahmen, solange es an dieser Seite angedockt ist */
  readonly slot: HTMLElement;
  private readonly tabs: HTMLElement;
  private readonly panelTab: HTMLButtonElement;
  private readonly deviceTab: HTMLButtonElement;
  /** Zuletzt gesetzter Gerätename (null = nichts angedockt) */
  private label: string | null = null;

  /** onChange: Gerät wurde an dieser Seite an- oder abgedockt (z. B. um die Knöpfe auf dem Netz anzupassen) */
  constructor(side: DockSide, panel: HTMLElement, panelLabel: string, private readonly onChange?: () => void) {
    this.panelTab = h('button', { onClick: () => this.showPanel() }, panelLabel);
    this.deviceTab = h('button', { onClick: () => this.showDevice() });
    this.tabs = h('nav', { class: 'tabs dock-tabs' }, this.panelTab, this.deviceTab);
    this.slot = h('div', { class: 'dock-slot' });
    const divider = h('div', { class: 'dock-divider', title: '⇕' });
    this.el = h('div', { class: `side ${side}` }, this.tabs, panel, divider, this.slot);
    const saved = parseFloat(storageGet(STORAGE_SPLIT) ?? '');
    this.setSplitRatio(Number.isFinite(saved) ? saved : SPLIT_DEFAULT);
    // Trennlinie ziehen: Verhältnis zwischen Leiste (oben) und Gerät (unten)
    let dragging = false;
    divider.addEventListener('pointerdown', (e) => {
      dragging = true;
      divider.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    divider.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const r = this.el.getBoundingClientRect();
      this.setSplitRatio(((e.clientY - r.top) / r.height) * 100);
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      storageSet(STORAGE_SPLIT, this.el.style.getPropertyValue('--split').replace('%', ''));
    };
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
  }

  /** Trennlinie zurück auf die Voreinstellung */
  resetSplit(): void {
    this.setSplitRatio(SPLIT_DEFAULT);
    storageSet(STORAGE_SPLIT, String(SPLIT_DEFAULT));
  }

  private setSplitRatio(pct: number): void {
    const v = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, pct));
    this.el.style.setProperty('--split', `${v.toFixed(1)}%`);
  }

  /** Geteilte Ansicht: Leiste oben und Gerät unten gleichzeitig, ohne Reiter */
  setSplit(on: boolean): void {
    this.el.classList.toggle('split', on);
  }

  /** Gerätefenster an dieser Seite anzeigen (label = Gerätename) bzw. entfernen (null) */
  setDevice(label: string | null): void {
    // Läuft bei jedem Simulationstakt: nichts tun, wenn sich nichts ändert
    if (label === this.label) return;
    this.label = label;
    const was = this.isDocked();
    this.el.classList.toggle('docked', label !== null);
    if (label === null) this.el.classList.remove('front-panel', 'split');
    else this.deviceTab.textContent = `🖥 ${label}`;
    this.renderTabs();
    if (was !== this.isDocked()) this.onChange?.();
  }

  isDocked(): boolean {
    return this.el.classList.contains('docked');
  }

  /** Gerätefenster nach vorn holen (z. B. nach einem Klick auf ein Gerät) */
  showDevice(): void {
    this.el.classList.remove('front-panel');
    this.renderTabs();
  }

  /** Die ursprüngliche Leiste (Aufgabe bzw. Simulation) nach vorn holen */
  showPanel(): void {
    this.el.classList.add('front-panel');
    this.renderTabs();
  }

  private renderTabs(): void {
    const panelFront = this.el.classList.contains('front-panel');
    this.panelTab.classList.toggle('active', panelFront);
    this.deviceTab.classList.toggle('active', !panelFront);
  }
}
