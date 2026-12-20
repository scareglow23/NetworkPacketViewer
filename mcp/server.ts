// NetworkPacketViewer MCP-Server (stdio): Netze und Aufgaben per KI bauen, simulieren und prüfen.
// Start: node dist-mcp/packetviewer-mcp.cjs   (Ausgabeordner: Umgebungsvariable PACKETVIEWER_DIR oder aktuelles Verzeichnis)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';

import { specToTopology, topologyToSpec, describeTopology, type NetworkSpec } from '../src/model/spec';
import { fromJson, toJson } from '../src/model/serialize';
import { decodeFile, describeCheck, encodeTaskFile, refName, resultHash, type Check } from '../src/model/task';
import type { Topology } from '../src/model/topology';
import { evaluate, score } from '../src/task/checker';
import { buildTask } from '../src/task/build';
import { runCommands } from '../src/sim/headless';
import { EXAMPLE_TASKS, dhcpRelay } from '../src/task/examples';

const BASE_DIR = process.env.PACKETVIEWER_DIR ? resolve(process.env.PACKETVIEWER_DIR) : process.cwd();

function outPath(p: string, allowed: string[]): string {
  const full = isAbsolute(p) ? p : resolve(BASE_DIR, p);
  const ext = extname(full).toLowerCase();
  if (!allowed.includes(ext)) throw new Error(`Dateiendung muss ${allowed.join(' oder ')} sein (ist „${ext || 'keine'}“).`);
  mkdirSync(dirname(full), { recursive: true });
  return full;
}

function inPath(p: string): string {
  return isAbsolute(p) ? p : resolve(BASE_DIR, p);
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: `Fehler: ${(e as Error).message}` }], isError: true });

/** Lädt ein Netz aus Spezifikation oder Datei (.json Netz, .pva Aufgabe: Arbeitsstand/Lösung bzw. Startnetz). */
function loadNetwork(spec: unknown, path: string | undefined): { topo: Topology; warnings: string[] } {
  if (spec) return specToTopology(spec as NetworkSpec);
  if (!path) throw new Error('Bitte entweder "spec" oder "path" angeben.');
  const raw = readFileSync(inPath(path), 'utf8');
  const d = decodeFile(raw);
  if (d.kind === 'task') return { topo: d.file.work ?? d.file.task.start, warnings: [] };
  if (d.kind === 'result') return { topo: d.file.work, warnings: [] };
  return { topo: fromJson(raw), warnings: [] };
}

const FORMAT_DOC = `# NetworkPacketViewer – Netz-Format (für build_network, simulate, create_task)

{
  "devices": [ { "name": "...", "type": "router|switch|hub|ap|pc|laptop|phone|server|internet", ... } ],
  "links":   [ ["PC1", "Switch1"], ["Switch1:Fa0/8", "R1:Gi0/0"], ["R1", "Internet"] ]
}

Gerätetypen und Felder (alle optional außer name/type; x/y optional → automatisches Layout):
- pc | laptop | phone | server:  "ip", "mask", "gateway", "dns", "dhcp": true (DHCP-Client),
                                  "browser": "dateien.schule.lan" (Adresse, die im Browser schon eingetragen ist)
- server zusätzlich:  "services": { "dhcp": {name,start,count,mask,gateway,dns,leaseTime (Sekunden, Standard 86400)} | [mehrere Bereiche, je Netz einer] | false,
                                    "dns": [ {"name":"www.schule.lan","ip":"192.168.1.10"}, {"name":"x.lan","cname":"www.schule.lan"},
                                             {"name":"de","ns":"a.nic.de"} (Delegation, Adresse von a.nic.de als eigener Eintrag) ] | false,
                                    "dnsMode": "iterative", "rootHint": "198.51.100.10" (Resolver fragt selbst Root, TLD, Auth),
                                    "http": "<h1>HTML der Startseite</h1>" | false,
                                    "files": [ {"name":"bericht.pdf","size":5000} ] }
  (files: Dateien zum Herunterladen unter http://<server>/<name>, höchstens 20000 Byte; der Download läuft in TCP-Segmenten zu 1000 Byte)
  (DHCP-Server vergibt nur, wenn der Pool zum Netz des Servers bzw. zur GIADDR eines Relays passt)
- router (Ports Gi0/0, Gi0/1, WAN, Gi0/2, Gi0/3):
    "interfaces": { "Gi0/0": {"ip":"192.168.1.1","mask":"255.255.255.0"},
                    "Gi0/1": {"ip":"192.168.2.1","relay":"192.168.1.10"},   // relay = DHCP-Relay → Server-IP
                    "WAN":   {"ip":"203.0.113.2"} },
    "defaultRoute": "203.0.113.1" (= statische Route 0.0.0.0 0.0.0.0 203.0.113.1), "routes": [{"network":"10.0.0.0","mask":"255.0.0.0","nextHop":"192.168.2.2"}],
    "nat": true (PAT am WAN-Port), "dhcpPool": {start,count,mask,gateway,dns,leaseTime}
    "portForwards": [ {"proto":"tcp","port":80,"to":"172.16.0.10:80"} ] (mit "nat": Destination NAT/Portweiterleitung –
                 Pakete an WAN-Adresse:port gehen an den inneren Server, Antworten bekommen die WAN-Adresse; die Firewall
                 prüft danach, Regeln also mit der inneren Adresse)
    "vpn": {"peer":"203.0.113.3","local":"192.168.1.0/24","remote":"192.168.2.0/24","psk":"geheim"}
                 (IPsec Site-to-Site mit IKEv2: an beiden Routern spiegelbildlich, gleicher psk; der Tunnel entsteht beim
                  ersten Paket ins entfernte Netz; Zustand in "status", Pakete als IKE/ESP im Protokoll)
    "remoteAccess": {"pool":"10.10.10.0/24","nets":"192.168.1.0/24","users":[{"user":"anna","password":"geheim"}]}
                 (VPN-Einwahl End-to-Site, IKEv2 mit EAP-MSCHAPv2: Clients bekommen eine Adresse aus pool und erreichen nets
                  durch den Tunnel; nets "0.0.0.0/0" = Full Tunnel. Einwählen per simulate: "vpn connect <WAN-IP> <user> <passwort>",
                  hinter einem NAT automatisch NAT-Traversal über UDP 4500)
    Endgerät dazu: "vpnClient": {"gateway":"203.0.113.2","user":"anna","password":"geheim"} – eingerichtetes Profil,
                 dann genügt "vpn connect" ohne Angaben
    "rip": true (dynamisches Routing, RIPv2 vereinfacht: meldet alle eigenen Netze an Nachbarrouter, lernt deren Netze;
                 an allen beteiligten Routern einschalten; statische Routen haben Vorrang; gelernte Routen in "status" mit R)
    "ripDefault": true (mit "rip": eigene defaultRoute per RIP an die anderen Router weitergeben, dort als R* 0.0.0.0/0)
    "firewall": { "rules": [ {"action":"allow","proto":"tcp","dst":"192.168.2.10","port":80},
                             {"action":"deny","proto":"any","src":"any","dst":"192.168.2.0/24","iface":"Gi0/0"} ],
                  "default": "allow", "stateful": true }
      (IPv4-Paketfilter für alle am Router ankommenden Pakete; erste passende Regel entscheidet;
       proto any|icmp|tcp|udp, src/dst any|IP|Netz/Präfix, port = Zielport, iface = Eingangs-Schnittstelle;
       stateful = Antworten auf erlaubte Verbindungen immer durchlassen; geprüft wird nach der NAT-Rückübersetzung)
- router Subinterfaces (Router-on-a-Stick): "interfaces": { "Gi0/0.10": {"ip":"192.168.10.1"}, "Gi0/0.20": {"ip":"192.168.20.1"} }
    (VLAN = Zahl nach dem Punkt; Switch-Port zum Router muss Trunk sein)
- switch VLANs: "ports": { "Fa0/1": {"vlan": 10}, "Fa0/2": {"vlan": 20}, "Fa0/8": {"mode": "trunk", "allowed": "10,20", "native": 1} }
    (Access-Port = ein VLAN ungetaggt; Trunk = 802.1Q-getaggt, "allowed" leer/"all" = alle VLANs)
- l3switch (Layer-3-Switch, Ports Gi0/1 … Gi0/8): Switch mit eingebautem Router – routet selbst zwischen VLANs (ohne Router-on-a-Stick).
    "ports" wie beim switch (Access/Trunk, "stp", "stpPriority"), dazu VLAN-Schnittstellen (SVIs) als Gateways der VLANs:
    "interfaces": { "Vlan10": {"ip":"192.168.10.1"}, "Vlan20": {"ip":"192.168.20.1","relay":"192.168.30.10"},
                    "Gi0/8": {"ip":"10.0.0.2","mask":"255.255.255.252"} }   // physischer Port mit IP = geroutet (no switchport)
    "defaultRoute", "routes", "rip", "ripDefault", "dhcpPool" wie beim Router (kein NAT, kein VPN, keine Firewall – dafür ein Router dahinter).
    Eine SVI ist „up“, wenn mindestens ein verbundener Port ihr VLAN transportiert. Der Router dahinter braucht eine Route zu den VLAN-Netzen.
- hub (Ports Port1 … Port8): Schicht 1, gibt jeden Frame an alle anderen Ports weiter, keine Einstellungen
- ap (Access Point, Kabel-Port Fa0): "wlan": {"ssid": "Schule", "key": "geheim123"} (key leer = offenes Netz). Mit dem Switch/Router per Kabel verbinden.
- WLAN an pc/laptop/phone: "wlan": {"ssid": "...", "key": "..."} statt Kabel (kein Eintrag in "links"). Verbunden wird mit dem nächsten
  Access Point mit gleicher SSID und passendem Passwort in Reichweite (250 Punkte Abstand, x/y angeben oder Ebenen-Layout nutzen).
- switch (Ports Fa0/1 … Fa0/8): "stp": true|false (Spanning Tree, Standard an), "stpPriority": 0…61440 (Vielfache von 4096, Standard 32768;
    kleinste Bridge-ID wird Root). Schleifen zwischen Switches sind mit STP erlaubt (redundanter Port wird blockiert), ohne STP → Broadcast-Sturm.
    STP läuft je VLAN getrennt (wie PVST+): zwei Access-Kabel in verschiedenen VLANs zwischen denselben Switches sind keine Schleife.
- internet (Port Eth0, Standard-IP 203.0.113.1/24): "records": [{"name":"www.example.com","ip":"93.184.216.34"}]
  DNS-Einträge (Server und Internet) können auch Aliase sein: {"name":"ftp.firma.example","cname":"ftp1.firma.example"} (CNAME;
  der Server folgt der Kette, ein unbekanntes Ziel fragt er beim eigenen DNS-Server nach; nslookup zeigt Name + Aliases)
  Öffentlicher DNS 8.8.8.8 ist immer da. Private Adressen werden im Internet nicht geroutet → Router braucht NAT.

IPv6 (Dual-Stack, Link-Local, SLAAC, DHCPv6, NDP, ICMPv6, DNS AAAA, HTTP, statische Routen) – nur mit "ipv6": true auf oberster Ebene:
- Endgeräte: ohne Angabe automatisch (folgt dem Router Advertisement); statisch: "ip6": "2001:db8:1::10/64", "gateway6": "2001:db8:1::1",
  "dns6": "2001:db8:1::10" (DNS-Server über IPv6). Endgeräte ganz ohne "ip" sind reine IPv6-Geräte.
- Router-Schnittstellen: { "ip6": "2001:db8:1::1/64", "ra": true | "slaac" | "slaac-dhcp6" | "dhcp6" }
  true/"slaac" = SLAAC; "slaac-dhcp6" = SLAAC + DNS per DHCPv6 (O-Flag); "dhcp6" = Adresse + DNS per DHCPv6 (M-Flag)
- DHCPv6-Server am Router: "dhcp6Pool": { "prefix": "2001:db8:1::/64", "start": "100", "count": 50, "dns": "2001:db8:1::10" }
  (start = Hex hinter dem Präfix); am Server: "services": { "dhcp6": { …gleich… } }
- DNS-Einträge mit IPv6-Adresse sind AAAA-Records: { "name": "www.schule.lan", "ip": "2001:db8:1::10" }
- Router: "routes6": [{ "prefix": "2001:db8:3::/64", "nextHop": "2001:db8:ff::2" }]  (Default: "::/0")
- Internet: IPv6 2001:db8:ffff::1/64, öffentlicher DNS 2001:db8:53::53, www.example.com hat AAAA 2001:db8:cafe::34.
  IPv6 ins Internet ohne NAT: WAN z. B. "2001:db8:ffff::2/64" und routes6 [{ "prefix": "::/0", "nextHop": "2001:db8:ffff::1" }].
- ping/tracert/Browser erkennen IPv6-Adressen automatisch (Browser: http://[2001:db8:1::10]/).

Links: "Gerät" (erster freier Port; Router→Internet nimmt automatisch WAN) oder "Gerät:Port".
Standardmaske 255.255.255.0.

# Prüfregeln (create_task.checks) – Geräte per Name
- {"type":"ping","from":"PC1","to":"Server1"|"8.8.8.8"|"www.example.com","expect":true|false,"points":2,"hint":"..."}
  (from: Endgerät, Router oder Layer-3-Switch; optional "tool":"tracert": beim Selbsttest zählt nur ein tracert zum Ziel statt ping)
- {"type":"dhcp","device":"Laptop1","network":"192.168.2.0/24"}        // APIPA zählt nicht
- {"type":"dns","from":"PC1","name":"www.schule.lan","expectIp":"192.168.1.10"}
- {"type":"http","from":"PC1","url":"www.schule.lan","contains":"Willkommen","expect":true}
- {"type":"config","device":"R1","field":"ip|mask|gateway|dns|dhcpClient|nat|defaultRoute|dhcpServer|leaseTime|dnsServer|httpServer|dnsRecord|dhcpRelay|stpRoot|rip|portVlan|ip6","port":0,"value":"..."}
    (Ja/Nein-Felder: "true"/"false"; dnsRecord: "name ip"; dhcpRelay: Server-IP, port = Index der Router-Schnittstelle 0=Gi0/0 1=Gi0/1 2=WAN;
     stpRoot: "true" = dieser Switch muss STP-Root-Bridge sein; portVlan: Switch-Port (port = Index, 0 = Fa0/1) hat VLAN "10" bzw. ist "trunk" (oder "trunk 10,20": Trunk, der genau diese VLANs erlaubt))
- {"type":"devices","deviceType":"pc","min":3}
- {"type":"link","a":"PC1","b":"Switch1"}
- {"type":"clean","points":3,"label":"Saubere Lösung"}   // Netz muss genau der "solution" entsprechen (Einstellungen + Kabel, ohne Namen/Positionen) – für Challenges gegen „Unsinn-Lösungen“
- {"type":"packet","device":"Switch Internet","proto":"ESP"}   // Beobachtung: Schüler müssen im Simulationsmodus ein Paket dieses Protokolls (ICMP, ARP, DNS … oder ESP = verschlüsselt) an diesem Gerät anklicken; zählt nur im Schülermodus
- {"type":"answer","question":"Ziel-IP am Switch Internet","answers":"203.0.113.2","label":"Ziel-IP am Switch Internet"}   // Wissens-Check: Schüler tippen die Antwort in die Checkliste; mehrere richtige Antworten mit ; trennen; Groß-/Kleinschreibung und Leerzeichen egal
Funktionstests (ping/dhcp/dns/http) laufen in einer echten Simulation – jede funktionierende Lösung zählt.

# Tipps für gute Aufgaben
- "start" = Ausgangsnetz der Schüler (unvollständig/fehlerhaft), "solution" = Musterlösung (gleiche Gerätenamen!).
- create_task prüft automatisch: Startnetz darf nicht schon gelöst sein, Lösung muss alle Regeln erfüllen.
- Mit "suggest": true werden zusätzlich Regeln aus der Lösung vorgeschlagen (nur erfüllte).
- Zum Testen vorher simulate verwenden (ping, tracert, nslookup, ipconfig /renew, browse).
`;

async function main(): Promise<void> {
  const server = new McpServer({ name: 'packetviewer', version: '0.1.0' });

  server.registerTool(
    'packetviewer_format',
    {
      title: 'Format und Prüfregeln',
      description: 'Beschreibt das vereinfachte Netz-Format, alle Gerätefelder und Prüfregel-Typen von NetworkPacketViewer. Zuerst aufrufen, bevor Netze oder Aufgaben gebaut werden.',
      inputSchema: {},
    },
    async () => text(FORMAT_DOC + `\n# Beispiel\n${JSON.stringify(topologyToSpec(dhcpRelay().solution()), null, 1)}`),
  );

  server.registerTool(
    'packetviewer_build_network',
    {
      title: 'Netz bauen',
      description: 'Baut ein NetworkPacketViewer-Netz aus dem vereinfachten Format, prüft es und speichert es optional als .json-Datei (in NetworkPacketViewer über „Öffnen“ ladbar).',
      inputSchema: {
        spec: z.any().describe('Netzbeschreibung {devices, links} – siehe packetviewer_format'),
        path: z.string().optional().describe('Zieldatei .json (relativ zum Ausgabeordner oder absolut)'),
      },
    },
    async ({ spec, path }) => {
      try {
        const { topo, warnings } = specToTopology(spec as NetworkSpec);
        let msg = describeTopology(topo);
        if (warnings.length) msg += `\n\nWarnungen:\n${warnings.map((w) => `- ${w}`).join('\n')}`;
        if (path) {
          const file = outPath(path, ['.json']);
          writeFileSync(file, toJson(topo), 'utf8');
          msg += `\n\nGespeichert: ${file}`;
        }
        return text(msg);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'packetviewer_simulate',
    {
      title: 'Simulieren',
      description:
        'Führt Befehle in der echten NetworkPacketViewer-Simulation aus und liefert die Ausgaben plus die Paket-Ereignisse. Endgeräte: ping [-n N], tracert, nslookup, ipconfig, ipconfig /renew, ipconfig /release, lease (DHCP-Lease mit T1, T2, Ablauf), wait <Sekunden> (Uhr weiterdrehen: DHCP-Leases erneuern oder laufen ab), arp -a, browse <url>, download <url>, vpn connect <gateway> <user> <passwort>, vpn disconnect. Jedes Gerät (auch Switch/Router): status (ARP-, MAC-, Routing-, NAT-, STP-Tabellen). Ideal, um ein Netz vor dem Speichern zu testen.',
      inputSchema: {
        spec: z.any().optional().describe('Netzbeschreibung (alternativ path)'),
        path: z.string().optional().describe('Netz- oder Aufgabendatei (.json/.pva/.pvr)'),
        commands: z.array(z.object({ device: z.string(), command: z.string() })).describe('z. B. [{"device":"PC1","command":"ping 192.168.1.10"}]'),
        events: z.boolean().optional().describe('Paket-Ereignisse mit ausgeben (Standard: false)'),
      },
    },
    async ({ spec, path, commands, events }) => {
      try {
        const { topo, warnings } = loadNetwork(spec, path);
        const r = runCommands(topo, commands);
        let msg = r.results.map((c) => `### ${c.device}> ${c.command}\n${c.output.join('\n')}`).join('\n\n');
        if (warnings.length) msg = `Warnungen:\n${warnings.map((w) => `- ${w}`).join('\n')}\n\n${msg}`;
        if (events) msg += `\n\n### Ereignisse\n${r.events.join('\n')}`;
        return text(msg);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'packetviewer_create_task',
    {
      title: 'Aufgabe erstellen',
      description:
        'Erstellt eine Schüler-Aufgabe (.pva) mit Startnetz, Aufgabentext, Prüfregeln (Live-Checkliste) und optionalen Sperren. Prüft selbstständig, dass das Startnetz noch nicht gelöst ist und die Musterlösung alle Regeln erfüllt. Optional wird zusätzlich ein Lehrer-Entwurf mit Lösung gespeichert.',
      inputSchema: {
        title: z.string(),
        text: z.string().describe('Aufgabentext für Schüler (Zeilenumbrüche erlaubt)'),
        solvedText: z.string().optional().describe('Kurze Erklärung, die nach dem Lösen erscheint (z. B. warum der Fehler auftrat)'),
        start: z.any().describe('Startnetz (Format siehe packetviewer_format)'),
        solution: z.any().optional().describe('Musterlösung – gleiche Gerätenamen wie im Startnetz'),
        checks: z.array(z.record(z.string(), z.any())).optional().describe('Prüfregeln, Geräte per Name'),
        suggest: z.boolean().optional().describe('Zusätzlich Regeln aus der Lösung vorschlagen'),
        locks: z
          .object({
            readonly: z.array(z.string()).optional().describe('Gerätenamen, deren Konfiguration Schüler nicht ändern dürfen'),
            allowAdd: z.boolean().optional(),
            allowDelete: z.boolean().optional(),
            password: z.string().optional().describe('Lehrer-Passwort zum Bearbeiten'),
          })
          .optional(),
        path: z.string().describe('Zieldatei für Schüler (.pva, ohne Lösung)'),
        draftPath: z.string().optional().describe('Optional: Lehrer-Entwurf mit Lösung (.pva) – nicht an Schüler geben'),
      },
    },
    async (args) => {
      try {
        const b = buildTask({
          title: args.title,
          text: args.text,
          solvedText: args.solvedText,
          start: args.start as NetworkSpec,
          solution: args.solution as NetworkSpec | undefined,
          checks: args.checks,
          suggest: args.suggest,
          locks: args.locks,
        });
        const file = outPath(args.path, ['.pva']);
        writeFileSync(file, encodeTaskFile({ format: 'packetviewer-task', version: 1, task: b.task }), 'utf8');
        const lines = [
          `Aufgabe „${b.task.title}“ gespeichert: ${file}`,
          '',
          `Prüfregeln (${b.task.checks.length}):`,
          ...b.task.checks.map((c) => `- [${c.points} P.] ${describeCheck(c, b.solution ?? b.task.start)}`),
          '',
          'Selbstprüfung:',
          ...b.report,
        ];
        if (args.draftPath && b.solution) {
          const draft = outPath(args.draftPath, ['.pva']);
          writeFileSync(draft, encodeTaskFile({ format: 'packetviewer-task', version: 1, task: b.task, work: b.solution, draft: true }), 'utf8');
          lines.push('', `Lehrer-Entwurf mit Lösung: ${draft}`);
        }
        if (b.warnings.length) lines.push('', 'Warnungen:', ...b.warnings.map((w) => `- ${w}`));
        return text(lines.join('\n'));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'packetviewer_check',
    {
      title: 'Aufgabe/Abgabe prüfen',
      description:
        'Bewertet eine Aufgabe (.pva) oder Schülerabgabe (.pvr): Live-Checkliste mit Punkten. Optional gegen ein anderes Netz (workPath oder spec), z. B. um eine Lösung zu testen.',
      inputSchema: {
        path: z.string().describe('.pva oder .pvr'),
        workPath: z.string().optional().describe('Optional: Netz (.json/.pva), das bewertet werden soll'),
        spec: z.any().optional().describe('Optional: Netz im vereinfachten Format, das bewertet werden soll'),
      },
    },
    async ({ path, workPath, spec }) => {
      try {
        const d = decodeFile(readFileSync(inPath(path), 'utf8'));
        if (d.kind === 'other') throw new Error('Keine Aufgaben- oder Abgabedatei.');
        const task = d.file.task;
        const lines: string[] = [`Aufgabe: ${task.title}`];
        let work: Topology = d.kind === 'result' ? d.file.work : (d.file.work ?? task.start);
        if (d.kind === 'result') {
          const { hash, ...rest } = d.file;
          lines.push(`Abgabe von ${d.file.student} (${d.file.date}): angegeben ${d.file.score} / ${d.file.max} – Prüfsumme ${resultHash(rest) === hash ? 'OK' : 'FALSCH (Datei verändert!)'}`);
        }
        if (spec || workPath) work = loadNetwork(spec, workPath).topo;
        const res = evaluate(task.checks, work);
        const s = score(res);
        lines.push(`Ergebnis: ${s.points} / ${s.max} Punkte`, '');
        for (const r of res) lines.push(`${r.ok ? '✔' : '✘'} [${r.check.points} P.] ${r.label} – ${r.detail}`);
        return text(lines.join('\n'));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'packetviewer_read',
    {
      title: 'Datei lesen',
      description: 'Liest ein Netz (.json), eine Aufgabe (.pva) oder Abgabe (.pvr) und gibt sie im vereinfachten Format zurück – zum Ansehen oder Weiterbearbeiten mit build_network/create_task.',
      inputSchema: { path: z.string() },
    },
    async ({ path }) => {
      try {
        const raw = readFileSync(inPath(path), 'utf8');
        const d = decodeFile(raw);
        if (d.kind === 'other') {
          const topo = fromJson(raw);
          return text(`${describeTopology(topo)}\n\nFormat:\n${JSON.stringify(topologyToSpec(topo), null, 1)}`);
        }
        const task = d.file.task;
        const work = d.kind === 'result' ? d.file.work : d.file.work;
        const checks = task.checks.map((c: Check) => ({ ...c, label: describeCheck(c, task.start), refs: refName(task.start, 'from' in c ? c.from : 'device' in c ? c.device : '') }));
        const out = {
          title: task.title,
          text: task.text,
          locks: { ...task.locks, readonly: task.locks.readonly.map((id) => refName(task.start, id)), passwordHash: task.locks.passwordHash ? '(gesetzt)' : '' },
          checks,
          start: topologyToSpec(task.start),
          ...(work ? { work: topologyToSpec(work) } : {}),
        };
        return text(JSON.stringify(out, null, 1));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'packetviewer_examples',
    {
      title: 'Beispielaufgaben',
      description: 'Listet die eingebauten Beispielaufgaben (Titel, Text, Regeln) als Vorlage für eigene Aufgaben.',
      inputSchema: {},
    },
    async () =>
      text(
        EXAMPLE_TASKS.map((ex) => {
          const t = ex.task;
          return `## ${t.title}\n${t.text}\n\nRegeln:\n${t.checks.map((c) => `- [${c.points} P.] ${describeCheck(c, t.start)}`).join('\n')}\n\nStartnetz:\n${JSON.stringify(topologyToSpec(t.start))}`;
        }).join('\n\n---\n\n'),
      ),
  );

  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
