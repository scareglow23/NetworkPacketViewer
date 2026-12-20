// Befehlsinterpreter der Eingabeaufforderung auf Endgeräten und Servern sowie der Router-Konsole (Cisco-Stil).
import type { App } from './app';
import { HostDevice } from '../sim/devices/host';
import { RouterDevice } from '../sim/devices/router';
import { TCP_MSS } from '../sim/services';

const HELP = [
  'Verfügbare Befehle:',
  '  ipconfig              IP-Konfiguration anzeigen',
  '  ipconfig /all         ausführlich, mit DHCP-Server und Lease',
  '  ipconfig /renew       Adresse per DHCP anfordern',
  '  ipconfig /release     DHCP-Adresse freigeben',
  '  lease                 DHCP-Lease anzeigen (Server, T1, T2, Ablauf)',
  '  ping [-n Anzahl] <Ziel>   Erreichbarkeit testen (IPv4/IPv6-Adresse oder Name)',
  '  tracert [-d] <Ziel>   Weg zum Ziel verfolgen (-d: ohne Gerätenamen)',
  '  nslookup <Name> [Server]  Namen per DNS auflösen (optional bei einem bestimmten Server)',
  '  arp -a                ARP-Tabelle anzeigen',
  '  arp -d                ARP-Tabelle leeren',
  '  download <URL>        Datei per HTTP herunterladen, z. B. download 192.168.1.20/bericht.pdf',
  '  vpn connect [<Gateway> <Benutzer> <Passwort>]',
  '                        VPN-Verbindung herstellen (IKEv2)',
  '  vpn disconnect        VPN-Verbindung trennen',
  '  vpn status            VPN-Verbindung anzeigen',
  '  cls                   Bildschirm leeren',
];

const ROUTER_HELP = [
  'Exec commands:',
  '  ping <address> [repeat <n>] [source <interface|address>]',
  '                                Send echo messages (IPv4/IPv6 address)',
  '  traceroute <address> [source <interface|address>]',
  '                                Trace route to destination',
  '  show ip route                 IP routing table',
  '  show arp                      ARP table',
  '  show ip nat translations      NAT translations',
  '  show crypto ikev2 sa          VPN: IKEv2 security association',
  '  show crypto ipsec sa          VPN: IPsec (ESP) counters',
  '  clear                         Clear the screen',
];

/** Layer-3-Switch: wie der Router, dazu die Switch-Befehle (ohne NAT und VPN) */
const L3SWITCH_HELP = [
  ...ROUTER_HELP.filter((l) => !/nat|crypto|clear/.test(l)),
  '  show ip interface brief       Interfaces (VLAN interfaces, routed ports) and status',
  '  show vlan brief               VLANs and their access ports',
  '  show interfaces trunk         Trunk ports',
  '  show mac address-table        MAC address table',
  '  clear                         Clear the screen',
];

/** Eingabeaufforderung: Windows bei Endgeräten, Cisco-Stil („Router0#“) beim Router */
export function promptFor(app: App, id: string): string {
  const dev = app.engine.device(id);
  return dev instanceof RouterDevice ? `${dev.cfg.name}#` : 'C:\\>';
}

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
  if (!(dev instanceof HostDevice || dev instanceof RouterDevice) || term.busy) return;
  const trimmed = line.trim();
  term.lines.push(`${promptFor(app, id)}${trimmed}`);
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
  if (dev instanceof RouterDevice) {
    routerCommand(dev, cmd, args, print, start, done, () => (term.lines = []));
    if (!started && cmd !== 'cls' && cmd !== 'clear' && cmd !== '') term.lines.push('');
    app.scheduleUi();
    return;
  }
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
        dev.ipconfigLines(opt === '/all').forEach(print);
      }
      break;
    }
    case 'lease':
      dev.leaseLines().forEach(print);
      break;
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
    case 'traceroute': {
      // -d (Windows) bzw. -n (Linux): Hops nur als Adresse, ohne Namen
      const noNames = args.some((a) => /^[-/](d|n)$/i.test(a));
      const target = args.find((a) => !/^[-/](d|n)$/i.test(a));
      if (!target) {
        print('Syntax: tracert [-d] <IP-Adresse oder Name>');
        break;
      }
      start();
      dev.tracert(target, print, done, !noNames);
      break;
    }
    case 'nslookup':
      if (!args[0]) {
        print('Syntax: nslookup <Name> [DNS-Server]');
        break;
      }
      start();
      dev.nslookup(args[0], print, done, args[1]);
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
    case 'download':
    case 'curl':
    case 'wget': {
      const url = args.filter((a) => !a.startsWith('-'))[0];
      if (!url) {
        print('Syntax: download <URL>   (z. B. download 192.168.1.20/bericht.pdf)');
        break;
      }
      start();
      downloadLines(dev, url, print, done);
      if (term.busy && app.mode === 'simulation' && !app.playing) print('(Simulation pausiert – „Abspielen“ oder „Schritt“ drücken)');
      break;
    }
    case 'vpn': {
      const sub = (args[0] ?? '').toLowerCase();
      if (sub === 'connect') {
        const [, gw, user, password] = args;
        if (gw && (!user || password === undefined)) {
          print('Syntax: vpn connect <Gateway-IP> <Benutzer> <Passwort>  (ohne Angaben: eingerichtete Verbindung)');
          break;
        }
        start();
        dev.vpnConnect(gw, user, password, print, () => {
          app.scheduleUi();
          done();
        });
      } else if (sub === 'disconnect') {
        if (dev.vpnClient.disconnect(() => {})) print('Der Befehl wurde erfolgreich ausgeführt.');
        else print('Keine VPN-Verbindung.');
      } else if (sub === 'status' || sub === '') {
        const c = dev.vpnClient;
        if (c.state === 'up') {
          print(`Verbunden mit ${c.gateway}${c.gatewayId ? ` (${c.gatewayId})` : ''} als ${c.user}`);
          print(`  VPN-Adresse:      ${c.virtIp}`);
          print(`  Durch den Tunnel: ${c.remoteNet === '0.0.0.0/0' ? 'alles (Full Tunnel)' : c.remoteNet}`);
          print(`  NAT-Traversal:    ${c.natT ? 'ja (UDP 4500)' : 'nein (ESP direkt)'}`);
          print(`  Pakete:           ${c.packetsOut} gesendet, ${c.packetsIn} empfangen`);
        } else if (c.active) {
          print(`Verbindung mit ${c.gateway} wird hergestellt …`);
        } else {
          print('Keine VPN-Verbindung.');
        }
      } else {
        print('Syntax: vpn connect <Gateway-IP> <Benutzer> <Passwort>  |  vpn disconnect  |  vpn status');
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

/** Datei herunterladen und das Ergebnis ausgeben (auch für den MCP-Server) */
export function downloadLines(dev: HostDevice, url: string, print: (s: string) => void, done: () => void): void {
  print(`Lade ${url.replace(/^https?:\/\//i, '')} …`);
  dev.browse(url, (r) => {
    if (r.file) {
      print(`HTTP ${r.status} von ${r.ip}`);
      print(`${r.file.name}: ${r.file.size} Byte in ${r.file.segments} TCP-Segmenten empfangen (MSS ${TCP_MSS} Byte).`);
    } else if (r.status === 404) {
      print(`HTTP 404 von ${r.ip} – Datei nicht gefunden. Name prüfen (Groß-/Kleinschreibung egal) oder die Startseite im Browser öffnen.`);
    } else if (r.body !== undefined) {
      print(`HTTP ${r.status} von ${r.ip} – das ist eine Webseite, keine Datei (im Browser öffnen).`);
    } else {
      print(`Fehler: ${r.error}`);
    }
    done();
  });
}

/** Entfernt „<Schlüsselwort> <Wert>“ aus den Argumenten und liefert den Wert */
function takeOption(args: string[], key: RegExp): string | undefined {
  const i = args.findIndex((a) => key.test(a));
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
}

/** Befehle der Router-Konsole (Ausgaben wie Cisco IOS) */
function routerCommand(
  dev: RouterDevice,
  cmd: string,
  args: string[],
  print: (s: string) => void,
  start: () => void,
  done: () => void,
  clear: () => void,
): void {
  switch (cmd) {
    case '':
      break;
    case '?':
    case 'help':
      (dev.cfg.type === 'l3switch' ? L3SWITCH_HELP : ROUTER_HELP).forEach(print);
      break;
    case 'cls':
    case 'clear':
      clear();
      break;
    case 'ping': {
      const rest = [...args];
      const count = Math.max(1, Math.min(20, parseInt(takeOption(rest, /^(repeat|-n)$/i) ?? '', 10) || 5));
      const source = takeOption(rest, /^source$/i);
      if (!rest[0]) {
        print('% Incomplete command. Usage: ping <address> [repeat <n>] [source <interface|address>]');
        break;
      }
      start();
      dev.ping(rest[0], print, done, count, source);
      break;
    }
    case 'traceroute':
    case 'tracert':
    case 'trace': {
      const rest = [...args];
      const source = takeOption(rest, /^source$/i);
      if (!rest[0]) {
        print('% Incomplete command. Usage: traceroute <address> [source <interface|address>]');
        break;
      }
      start();
      dev.traceroute(rest[0], print, done, source);
      break;
    }
    case 'show':
    case 'sh': {
      const out = dev.show(args.join(' '));
      if (out) out.forEach(print);
      else if (dev.cfg.type === 'l3switch') print('% Incomplete or unknown command. Try: show ip route | show ip interface brief | show vlan brief | show mac address-table');
      else print('% Incomplete or unknown command. Try: show ip route | show arp | show ip nat translations | show crypto ipsec sa');
      break;
    }
    default:
      print(`% Unknown command "${cmd}". Type "?" for a list of commands.`);
  }
}
