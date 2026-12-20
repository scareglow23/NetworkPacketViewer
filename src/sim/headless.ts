// Simulation ohne Oberfläche: Befehle auf Geräten ausführen und Ausgaben sammeln (für MCP und Tests).
import { Engine, formatClock } from './engine';
import { HostDevice } from './devices/host';
import { TCP_MSS } from './services';
import type { Topology } from '../model/topology';

export interface CommandSpec {
  device: string;
  command: string;
}

export interface CommandResult {
  device: string;
  command: string;
  output: string[];
}

export interface HeadlessResult {
  results: CommandResult[];
  events: string[];
}

/**
 * Führt Befehle nacheinander in einer Kopie des Netzes aus.
 * Unterstützt: ipconfig, ipconfig /all, ipconfig /renew, ipconfig /release, lease, wait <Sekunden> (Uhr für DHCP-Leases), ping [-n N] <ziel>, tracert [-d] <ziel>, nslookup <name> [server], arp -a, browse <url>.
 */
export function runCommands(topo: Topology, commands: CommandSpec[], opts: { maxEvents?: number } = {}): HeadlessResult {
  const engine = new Engine(structuredClone(topo));
  const t = engine.topo;
  // DHCP-Clients holen sich zuerst ihre Adressen (wie beim Öffnen im Tool)
  for (const dev of engine.devices.values()) {
    if (dev instanceof HostDevice && dev.cfg.dhcpClient && !dev.hasIp() && engine.peerOf(dev.cfg.id, 0)) dev.renew(() => {}, () => {});
  }
  engine.startIpv6(); // SLAAC: Router Advertisements / Router Solicitations
  engine.runUntilIdle();
  const startLog = engine.log.length;

  const results: CommandResult[] = commands.map(({ device, command }) => {
    const output: string[] = [];
    const print = (l: string) => output.push(l);
    const done = () => {};
    const cfg = t.devices.find((d) => d.name.toLowerCase() === device.trim().toLowerCase() || d.id === device);
    const dev = cfg ? engine.device(cfg.id) : undefined;
    // "status" auf jedem Gerät: Tabellen wie im Reiter „Status“ (ARP, MAC, Routing, NAT, STP …)
    if (dev && command.trim().toLowerCase() === 'status') {
      engine.runUntilIdle();
      for (const tbl of dev.status()) {
        output.push(`[${tbl.title}]`);
        output.push(`  ${tbl.head.join(' | ')}`);
        if (!tbl.rows.length) output.push('  (leer)');
        for (const r of tbl.rows) output.push(`  ${r.join(' | ')}`);
      }
      return { device: cfg?.name ?? device, command, output };
    }
    if (!(dev instanceof HostDevice)) {
      output.push(cfg ? `${cfg.name} ist kein Endgerät – hier gibt es nur „status“. Andere Befehle laufen auf PC, Notebook, Handy, Server.` : `Gerät „${device}“ nicht gefunden.`);
      return { device, command, output };
    }
    const [cmdRaw = '', ...args] = command.trim().split(/\s+/);
    const cmd = cmdRaw.toLowerCase();
    switch (cmd) {
      case 'ipconfig':
        if ((args[0] ?? '').toLowerCase() === '/renew') dev.renew(print, done);
        else if ((args[0] ?? '').toLowerCase() === '/release') dev.release(print);
        else dev.ipconfigLines((args[0] ?? '').toLowerCase() === '/all').forEach(print);
        break;
      case 'lease':
        dev.leaseLines().forEach(print);
        break;
      case 'ping': {
        let count = 4;
        const n = args.findIndex((a) => a.toLowerCase() === '-n');
        if (n >= 0) {
          count = Math.max(1, Math.min(20, parseInt(args[n + 1] ?? '', 10) || 4));
          args.splice(n, 2);
        }
        if (args[0]) dev.ping(args[0], print, done, count);
        else print('Syntax: ping [-n N] <ziel>');
        break;
      }
      case 'tracert':
      case 'traceroute':
        {
          // -d / -n: Hops nur als Adresse, ohne Gerätenamen
          const noNames = args.some((a) => /^[-/](d|n)$/i.test(a));
          const target = args.find((a) => !/^[-/](d|n)$/i.test(a));
          if (target) dev.tracert(target, print, done, !noNames);
          else print('Syntax: tracert [-d] <ziel>');
        }
        break;
      case 'nslookup':
        if (args[0]) dev.nslookup(args[0], print, done, args[1]);
        else print('Syntax: nslookup <name>');
        break;
      case 'arp':
        engine.runUntilIdle();
        if (!dev.arp.size) print('Keine ARP-Einträge.');
        for (const [ip, e] of dev.arp) print(`${ip.padEnd(18)} ${e.mac}`);
        break;
      case 'browse':
      case 'http':
      case 'browser':
        dev.browse(args.join(' '), (r) => {
          if (r.file) {
            print(`HTTP ${r.status} von ${r.ip}: Datei ${r.file.name} (${r.file.size} Byte in ${r.file.segments} TCP-Segmenten)`);
          } else if (r.body !== undefined) {
            print(`HTTP ${r.status} von ${r.ip}`);
            const text = r.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            print(text.length > 300 ? text.slice(0, 300) + ' …' : text);
          } else {
            print(`Fehler: ${r.error}`);
          }
        });
        break;
      case 'download':
      case 'curl':
      case 'wget':
        dev.browse(args.filter((a) => !a.startsWith('-'))[0] ?? '', (r) => {
          if (r.file) print(`HTTP ${r.status} von ${r.ip}: ${r.file.name}, ${r.file.size} Byte in ${r.file.segments} TCP-Segmenten (MSS ${TCP_MSS} Byte)`);
          else if (r.status === 404) print(`HTTP 404 von ${r.ip} – Datei nicht gefunden`);
          else if (r.body !== undefined) print(`HTTP ${r.status} von ${r.ip} – Webseite, keine Datei`);
          else print(`Fehler: ${r.error}`);
        });
        break;
      case 'vpn': {
        const sub = (args[0] ?? '').toLowerCase();
        if (sub === 'connect' && (args[3] !== undefined || !args[1])) dev.vpnConnect(args[1], args[2], args[3], print, done);
        else if (sub === 'disconnect') print(dev.vpnClient.disconnect(done) ? 'VPN getrennt.' : 'Keine VPN-Verbindung.');
        else print('Syntax: vpn connect <Gateway-IP> <Benutzer> <Passwort> | vpn disconnect');
        break;
      }
      case 'wait':
      case 'warte': {
        // Uhr weiterdrehen (Sekunden), z. B. bis eine DHCP-Lease erneuert wird oder abläuft
        const sec = Number(args[0]);
        if (!(sec > 0)) {
          print('Syntax: wait <Sekunden>');
          break;
        }
        // Termine einzeln abarbeiten: Die Pakete eines Termins laufen durch, bevor der nächste kommt
        const end = engine.clock + sec;
        for (let next = engine.nextClockEvent(); next && next.at <= end; next = engine.nextClockEvent()) {
          engine.advanceClock(next.at - engine.clock);
          engine.runUntilIdle();
        }
        engine.advanceClock(end - engine.clock);
        print(`Uhr jetzt ${formatClock(engine.clock)}`);
        break;
      }
      default:
        print(`Unbekannter Befehl „${cmdRaw}“. Erlaubt: ipconfig, ipconfig /all, ipconfig /renew, ipconfig /release, lease, ping, tracert, nslookup, arp -a, browse <url>, download <url>, vpn connect|disconnect, wait <Sekunden>.`);
    }
    engine.runUntilIdle();
    return { device: cfg?.name ?? device, command, output };
  });

  const max = opts.maxEvents ?? 150;
  const events = engine.log.slice(startLog).map((e) => `${String(e.time).padStart(4)}  ${e.from ? `${e.from} → ${e.at}` : e.at}: ${e.info}`);
  return { results, events: events.length > max ? [...events.slice(0, max), `… (${events.length - max} weitere Ereignisse)`] : events };
}
