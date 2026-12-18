# Anleitung: die wichtigsten Befehle

Alle Befehle werden im Projektordner in einem Terminal eingegeben (PowerShell, Eingabeaufforderung oder das Terminal in VS Code).

## Einmalig: Vorbereitung

Voraussetzung ist [Node.js](https://nodejs.org) (Version 20 oder neuer).

```
npm install
```

Lädt alles herunter, was das Projekt braucht (Ordner `node_modules`). Nach einem `git pull` mit neuen Abhängigkeiten erneut ausführen.

## NetworkPacketViewer benutzen

| Befehl | Was passiert |
|---|---|
| `npm run dev` | Startet NetworkPacketViewer zum Ausprobieren im Browser unter http://localhost:5173. Änderungen am Code erscheinen sofort. Beenden mit `Strg + C`. |
| `npm run build` | Baut die Vollversion als **eine einzige Datei**: `dist/index.html`. Läuft per Doppelklick ohne Internet. |
| `npm run preview` | Zeigt die gebaute Version (`dist/`) im Browser – zum Kontrollieren nach `npm run build`. |

Hinweis: „App herunterladen (offline)“ im Menü „Einstellungen“ funktioniert nur in der gebauten Version (GitHub Pages oder `dist/index.html`), nicht mit `npm run dev`.

## Schülerversion mit ausgewählten Aufgaben

Eine einzige HTML-Datei, die nur die gewählten Aufgaben, Sammlungen und Beispielnetze enthält.

| Befehl | Was passiert |
|---|---|
| `npm run packagebuild` | **Assistent**: fragt Titel, Aufgaben, eigene `.pva`-Dateien, Beispielnetze, Lehrkraft-Bereich und Start ab, speichert `schueler/<name>.json` und baut auf Wunsch gleich die Datei. |
| `npm run packagebuild -- <name>` | Baut eine vorhandene Einheit neu, z. B. `npm run packagebuild -- klasse10a` für `schueler/klasse10a.json`. |
| `npm run packagebuild -- --liste` | Zeigt alle Kürzel von Aufgaben, Sammlungen und Beispielnetzen (zum Bearbeiten der JSON-Datei von Hand). |

Die fertige Datei liegt in `schueler/dist/<Titel>.html` – diese eine Datei bekommen die Schüler (Moodle, Mail, USB-Stick).

Wichtig: Das `--` vor dem Namen gehört dazu, sonst gibt npm den Namen nicht an das Programm weiter.

Aufbau einer Einstellungsdatei (Vorlage: `schueler/beispiel.json`):

```json
{
  "titel": "Fehlersuche Klasse 10a",
  "aufgaben": ["fehlersuche-1", "dhcp", "dns"],
  "dateien": ["meine-aufgabe.pva"],
  "beispielnetze": ["dhcp", "hub"],
  "lehrkraft": false,
  "start": "aufgabe"
}
```

- `titel`: Dateiname und Titel im Browser (ohne Angabe: NetworkPacketViewer)
- `aufgaben`: Kürzel aus `--liste`, Einzelaufgaben und Sammlungen gemischt. Im Menü „Aufgabe“ erscheinen sie genau in dieser Reihenfolge, die erste ist bei `"start": "aufgabe"` die Startaufgabe. (Ältere Dateien mit `sammlungen` funktionieren weiter, die Sammlungen stehen dann hinter den Einzelaufgaben.)
- `dateien`: eigene Aufgaben (exportiert über „Aufgabe → Bearbeiten → Exportieren“), Pfad relativ zur JSON-Datei
- `beispielnetze`: `false` = Menü „Beispiel“ ausblenden, `true` = alle, oder eine Liste von Kürzeln
- `lehrkraft`: Bereich „Für Lehrkräfte“ anzeigen?
- `start`: `"aufgabe"` (erste Aufgabe), `"leer"` (leere Arbeitsfläche) oder `"beispiel"` (erstes gewähltes Beispielnetz)

## Für Entwicklung und Prüfung

| Befehl | Was passiert |
|---|---|
| `npm test` | Führt alle automatischen Tests aus (Simulation, Aufgaben, Übersetzungen). |
| `npm run typecheck` | Prüft den TypeScript-Code auf Fehler, ohne etwas zu bauen. |

## KI-Schnittstelle (MCP)

| Befehl | Was passiert |
|---|---|
| `npm run build:mcp` | Baut den MCP-Server als eine Datei: `dist-mcp/packetviewer-mcp.cjs`. |
| `npm run mcp` | Startet den MCP-Server (vorher `npm run build:mcp`). Wie man ihn in einem KI-Programm einträgt, steht im README unter „KI-Schnittstelle (MCP)“. |

## Typische Abläufe

**Neue Schülerversion für eine Klasse**
1. `npm run packagebuild`
2. Fragen beantworten, am Ende „Jetzt bauen?“ mit Enter bestätigen
3. Datei aus `schueler/dist/` weitergeben

**Nach Änderungen an Aufgaben eine Einheit neu bauen**
1. `npm run packagebuild -- <name>`

**Offline-Vollversion erzeugen**
1. `npm install` (nur beim ersten Mal)
2. `npm run build`
3. `dist/index.html` weitergeben oder per Doppelklick öffnen
