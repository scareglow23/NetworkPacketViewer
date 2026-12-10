// Befehlsinterpreter der Eingabeaufforderung auf Endgeräten und Servern.
import type { App } from './app';
import { HostDevice } from '../sim/devices/host';

const HELP = [
  'Verfügbare Befehle:',
  '  ipconfig              IP-Konfiguration anzeigen',
  '  ipconfig /renew       Adresse per DHCP anfordern',
  '  ipconfig /release     DHCP-Adresse freigeben',
  '  ping [-n Anzahl] <Ziel>   Erreichbarkeit testen (IPv4/IPv6-Adresse oder Name)',
  '  tracert <Ziel>        Weg zum Ziel verfolgen',
  '  nslookup <Name>       Namen per DNS auflösen',
  '  arp -a                ARP-Tabelle anzeigen',
  '  arp -d                ARP-Tabelle leeren',
  '  cls                   Bildschirm leeren',
];

/**
 * Führt eine Befehlszeile aus. onDone erhält alle Ausgabezeilen dieses Befehls,
 * sobald er (ggf. erst nach der Simulation) abgeschlossen ist.
 */
/** Strg+C: laufenden Befehl abbrechen */
export function abortCommand(app: App, id: string): void {
  const term = app.terminal(id);
  if (!term.busy) return;
  term.runId++;
  term.busy = false;
  term.lines.push('^C', '');
  app.scheduleUi();
}

export function executeCommand(app: App, id: string, line: string, onDone?: (lines: string[]) => void): void {
  const dev = app.engine.device(id);
  const term = app.terminal(id);
  if (!(dev instanceof HostDevice) || term.busy) return;
  const trimmed = line.trim();
  term.lines.push(`C:\\>${trimmed}`);
  // Wie unter Windows: Leerzeile zwischen Befehl und Ausgabe
  if (trimmed && !/^(cls|clear)$/i.test(trimmed)) term.lines.push('');
  if (trimmed && term.history[term.history.length - 1] !== trimmed) term.history.push(trimmed);

  // Jeder Befehl bekommt eine Laufnummer: nach Strg+C werden späte Ausgaben des abgebrochenen Befehls ignoriert
  const run = ++term.runId;
  const output: string[] = [];
  const print = (s: string) => {
    if (term.runId !== run) return;
    output.push(s);
    term.lines.push(s);
    if (term.lines.length > 2000) term.lines.splice(0, term.lines.length - 2000);
    app.scheduleUi();
  };
  let started = false;
  const start = () => {
    started = true;
    term.busy = true;
  };
  const done = () => {
    if (term.runId !== run) return;
    term.busy = false;
    print('');
    onDone?.(output);
  };

  const [cmdRaw = '', ...args] = trimmed.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();
  switch (cmd) {
    case '':
      break;
    case 'help':
    case '?':
      HELP.forEach(print);
      break;
    case 'cls':
    case 'clear':
      term.lines = [];
      break;
    case 'ipconfig': {
      const opt = (args[0] ?? '').toLowerCase();
      if (opt === '/renew') {
        start();
        dev.renew(print, done);
      } else if (opt === '/release') {
        dev.release(print);
        app.configChanged(id);
      } else {
        dev.ipconfigLines().forEach(print);
      }
      break;
    }
    case 'ping': {
      let count = 4;
      const rest = [...args];
      const n = rest.findIndex((a) => a.toLowerCase() === '-n');
      if (n >= 0) {
        count = Math.max(1, Math.min(20, parseInt(rest[n + 1] ?? '', 10) || 4));
        rest.splice(n, 2);
      }
      if (!rest[0]) {
        print('Syntax: ping [-n Anzahl] <IP-Adresse oder Name>');
        break;
      }
      start();
      dev.ping(rest[0], print, done, count);
      break;
    }
    case 'tracert':
    case 'traceroute':
      if (!args[0]) {
        print('Syntax: tracert <IP-Adresse oder Name>');
        break;
      }
      start();
      dev.tracert(args[0], print, done);
      break;
    case 'nslookup':
      if (!args[0]) {
        print('Syntax: nslookup <Name>');
        break;
      }
      start();
      dev.nslookup(args[0], print, done);
      break;
    case 'arp': {
      const opt = (args[0] ?? '').toLowerCase();
      if (opt === '-a') {
        const rows = [...dev.arp];
        if (!rows.length) print('Keine ARP-Einträge gefunden.');
        else {
          print('  Internetadresse      Physische Adresse');
          rows.forEach(([ip, e]) => print(`  ${ip.padEnd(20)} ${e.mac}`));
        }
      } else if (opt === '-d') {
        dev.clearCaches();
        print('ARP-Tabelle wurde geleert.');
      } else {
        print('Syntax: arp -a  |  arp -d');
      }
      break;
    }
    default:
      print(`"${cmdRaw}" ist kein bekannter Befehl. Mit "help" werden alle Befehle angezeigt.`);
  }
  // Sofort erledigte Befehle: Leerzeile zur Abgrenzung (asynchrone Befehle machen das in done())
  if (!started && cmd !== 'cls' && cmd !== 'clear' && cmd !== '') term.lines.push('');
  app.scheduleUi();
}
