// Was diese Version von NetworkPacketViewer an Aufgaben und Beispielnetzen enthält.
// Für eine Schülerversion (npm run packagebuild -- <einheit>) ersetzt der Build diese Datei durch die
// Auswahl aus schueler/<einheit>.json – nicht gewählte Aufgaben sind dann gar nicht in der Datei.
// Kürzel und Funktionsnamen: catalog.json.
import { EXAMPLE_TASKS, type ExampleTask } from './examples';
import { TASK_FOLDERS, type TaskFolder } from './folders';
import { EXAMPLE_NETWORKS } from '../model/example';

export interface UnitInfo {
  /** Kürzel der Einheit (Dateiname der Einstellungen), trennt auch den Browserspeicher */
  id: string;
  title: string;
  /** Bereich „Für Lehrkräfte“ (eigene Aufgaben erstellen, Aufgabe bearbeiten) anzeigen? */
  teacher: boolean;
  /** Beim ersten Öffnen: erste Aufgabe ('task'), leere Arbeitsfläche ('empty') oder erstes Beispielnetz ('example') */
  start: 'task' | 'empty' | 'example';
}

/** null = Vollversion */
export const UNIT: UnitInfo | null = null;
export const CATALOG_TASKS: ExampleTask[] = EXAMPLE_TASKS;
export const CATALOG_FOLDERS: TaskFolder[] = TASK_FOLDERS;
/** Schülerversion: Einzelaufgaben und Sammlungen in der gewählten Reihenfolge; null = Vollversion (Menü nach Themen) */
export const CATALOG_ORDER: { kind: 'task' | 'folder'; index: number }[] | null = null;
/** Beispielnetze im Menü „Beispiel“; null = Menü ausblenden */
export const CATALOG_NETWORKS: Partial<typeof EXAMPLE_NETWORKS> | null = EXAMPLE_NETWORKS;
