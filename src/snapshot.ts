// Unveränderte Seite beim Start festhalten: Daraus entsteht "App herunterladen (offline)".
// Muss als erstes Modul laufen, bevor die Oberfläche das DOM verändert. Im Build ist alles (Skript, CSS)
// in dieser einen HTML-Datei enthalten, die Kopie läuft also per Doppelklick ohne Internet.
export const ORIGINAL_HTML = '<!doctype html>\n' + document.documentElement.outerHTML;
