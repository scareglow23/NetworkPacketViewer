# NetworkPacketViewer

Leichtgewichtiger Netzwerk-Simulator für den Unterricht.
Läuft komplett im Browser als **eine einzige HTML-Datei**, ohne Installation und offline.

**Online ausprobieren:** https://scareglow23.github.io/NetworkPacketViewer/
(Beispielaufgaben direkt: `…/NetworkPacketViewer/#beispiel=1` bis `#beispiel=11`)

**Offline:** `npm install && npm run build`, danach `dist/index.html` per Doppelklick öffnen (Details unter „Entwicklung“).

**Alle Befehle auf einen Blick** (Start, Build, Schülerversionen, Tests, MCP): [ANLEITUNG.md](ANLEITUNG.md) – oder `ANLEITUNG.html` per Doppelklick im Browser öffnen

## Funktionen

- **Geräte:** Router, Switch, Layer-3-Switch, Hub, Access Point, PC, Notebook, Handy, Server, Internet-Wolke. Es gibt einen Kabeltyp. Der Hub arbeitet nur auf Schicht 1 und gibt jeden Frame an alle Ports weiter – gut für den Vergleich mit dem Switch.
- **Beispielnetze:** kleines Netz, **DHCP** (Router verteilt Adressen an PC, Notebook und Handy – DISCOVER/OFFER/REQUEST/ACK im Simulationsmodus verfolgen), **DHCP mit Lease-Zeit** (Lease von 2 Minuten: Erneuern nach der Hälfte per Unicast, Rebinding nach 7/8 per Broadcast, Ablauf; dazu NAK nach geändertem Bereich und RELEASE mit `ipconfig /release`), **DNS** (drei Clients: Schul-DNS mit Weiterleitung an 8.8.8.8, direkt 8.8.8.8, kein DNS-Server), **DNS iterativ** (Resolver im LAN fragt Root-Server, TLD-Server .de oder .com und einen von drei autoritativen Servern nacheinander; je nach Name ein anderer Weg, beim zweiten Mal hilft der Cache; die autoritativen Server liefern nur DNS, die Webseiten kommen von drei eigenen Webservern), **Router, Server, DHCP, DNS, Internet** (Schulnetz), **Drei Subnetze** (192.168.1.0/24 in drei /26-Subnetze aufgeteilt, ein Router mit je einem Gateway pro Subnetz), **Statisches Routing** (zwei LANs über drei Router mit statischen Routen), **VLANs über drei Switches** (Management, Entwicklung und Sekretariat als VLAN 10/20/30 über drei Switches verteilt, Trunks zwischen den Switches, Router-on-a-Stick mit Subinterfaces und NAT ins Internet), **Layer-3-Switch** (routet selbst zwischen VLAN 10, 20 und 30 über VLAN-Schnittstellen, DHCP per Relay vom Server in VLAN 30, geroutete Schnittstelle zum Router ins Internet), **Dynamisches Routing (RIP)** (vier Router im Ring – Kabel löschen und zusehen, wie RIP den anderen Weg findet; Router1 gibt seine Default-Route ins Internet per RIP weiter), **Hub vs. Switch**, **WLAN** (Access Point mit Passwort; Notebook und Handy verbinden sich per Funk, ein Handy hat absichtlich das falsche Passwort), **DMZ mit Firewall** (Webserver in der DMZ ist aus dem Internet per HTTP erreichbar, das LAN nicht; der Webserver selbst darf nicht ins LAN), **NAT und PAT nachvollziehen** (drei Clients im privaten LAN teilen sich eine öffentliche Adresse; der Wer-bin-ich-Server im Internet zeigt, mit welcher Adresse und welchem Port die Anfrage ankommt – zum Vergleich mit der NAT-Tabelle des Routers; Bereiche und Notizen erklären innen/außen), **DMZ mit Destination NAT** (DMZ privat, Portweiterleitung TCP 80 von der WAN-Adresse zum Webserver), **VPN (Site-to-Site)** (Zentrale und Filiale über einen IPsec-Tunnel durchs Internet; das erste Paket ins andere Netz baut den Tunnel per IKEv2 auf), **VPN (End-to-Site)** (Anna im Homeoffice hinter dem NAT ihres Heimrouters hat eine eingerichtete VPN-Verbindung: „Verbinden“ im Gerätedialog oder `vpn connect` im Terminal, danach erreicht sie das Intranet; die Tunnel-Röhre folgt den Kabeln durch Heimrouter und Internet) **Firmennetz mit Layer-3-Core** (fertig konfiguriert: VLAN 10/20/30/40 aus 172.16.0.0/12 in /14-Netzen, VLAN 99 = 10.0.0.0/8, Core-Switch als Layer-3-Switch mit Trunks zu den Etagen und geroutetem Port zum Router, DHCP-Relay zu Server1, DNS-Einträge mit CNAME), **Broadcast-Sturm** (vier vermaschte Switches ohne Spanning Tree – ein Ping löst den Sturm aus; mit STP an den Switches läuft alles sauber) und **Datei-Download mit TCP** (Fileserver mit bericht.pdf und foto.jpg, erreichbar über den Namen dateien.schule.lan, den ein DNS-Server auflöst; die Startseite listet die Dateien als Links, der Download läuft in Segmenten zu 1000 Byte, der PC bestätigt jedes zweite).
- **Sprache:** Deutsch oder Englisch, umschaltbar unter „Einstellungen“ → „Sprache“ (beim ersten Start gilt die Browsersprache). Alle Texte stehen in `src/i18n/de.json` und `src/i18n/en.json`; die Konsolenausgaben (ping, ipconfig …) bleiben unübersetzt.
- **Editor:** Geräte platzieren, verschieben und löschen, Geräte verbinden (freier Port wird automatisch gewählt). IP-Adressen, Port-Namen und IPv6 im Menü „Einstellungen“. Mehrfachauswahl (Rahmen aufziehen, Strg/Umschalt+Klick, Strg+A; Ansicht verschieben mit gedrückter rechter Maustaste, Alt+Ziehen oder mittlerer Maustaste; Rechtsklick ohne Bewegung öffnet das Kontextmenü), gemeinsam verschieben und löschen, Kopieren/Einfügen/Duplizieren (Strg+C/V/D). Schnell Adressen vergeben (Kontextmenü eines Geräts): „Freie IP aus 192.168.1.0/24“ für das Gerät bzw. die Auswahl, „Freie IP für alle ohne IP“ für alle statisch eingestellten PCs, Notebooks, Handys und Server ohne Adresse (Geräte mit DHCP holen ihre Adresse selbst und bleiben unverändert, ebenso Router), sind aber Gateway, wenn sie schon eine Adresse im Netz haben.
- **Notizen und Bereiche:** Beschriftungen direkt im Netzplan, ohne Einfluss auf das Netz – ganz ohne zusätzliche Menüs. Doppelklick auf freie Fläche legt eine Notiz an (Umschalt+Enter = neue Zeile). Rechtsklick auf freie Fläche → „Bereich hier einfügen“; sind mehrere Geräte ausgewählt, legt „Bereich um die Auswahl“ einen passenden Rahmen mit Titel um sie (z. B. „Verwaltung“, „DMZ“). Doppelklick bearbeitet den Text, Rechtsklick wählt eine von sechs Farben, die Ecke unten rechts ändert die Größe eines Bereichs. Auswählen, Verschieben, Kopieren, Löschen und Rückgängig wie bei Geräten. Notizen werden mit dem Netz gespeichert, sind in Aufgaben-Startnetzen enthalten (z. B. als Hinweis für Schüler) und erscheinen im PNG/SVG-Export.
- **Protokolle:** Ethernet, ARP, IPv4, ICMP, UDP, TCP (vereinfacht), DHCP, DNS (mit Weiterleitung oder iterativ über Root, TLD und autoritative Server) und HTTP.
- **Router:** IP-Adresse pro Schnittstelle, Default-Route, statische Routen (wie bei echten Routern gewinnt die passendste Route – Longest Prefix Match –, auch gegenüber direkt verbundenen Netzen), **dynamisches Routing mit RIP**, NAT/PAT am WAN-Port (übersetzt nur private Adressen, öffentliche wie in einer DMZ gehen unverändert hinaus; die Internet-Wolke routet die Antworten an solche öffentlichen Kundennetze wie ein Provider zum Kunden-Router zurück), DHCP-Server und eine **Firewall** (Regeln von oben nach unten: erlauben/sperren nach Protokoll, Quelle, Ziel, Zielport und Eingangs-Schnittstelle, Standardaktion, stateful; Trefferzähler im Status-Reiter) sowie **VPN** Site-to-Site und End-to-Site (IPsec im Tunnelmodus).
- **VPN (IPsec):** Router-Abschnitt „VPN (IPsec)“ mit Gegenstelle, eigenem und entferntem Netz und Pre-Shared Key. Beim ersten Paket ins entfernte Netz handeln die Router den Tunnel mit **IKEv2** aus (IKE_SA_INIT, IKE_AUTH – vier Nachrichten). Der Schlüssel entsteht per **Diffie-Hellman** (echte Rechnung mit Gruppe 14, 2048 Bit) auf beiden Seiten gleich, ohne übertragen zu werden. Danach reisen die Pakete als **ESP** (verschlüsselt, mit neuem IP-Header zwischen den WAN-Adressen); in der PDU-Ansicht lässt sich der Inhalt aufklappen. Falscher Schlüssel oder nicht passende Netze schlagen wie in echt fehl (AUTHENTICATION_FAILED, TS_UNACCEPTABLE). Im Netzplan zeigt eine Röhre mit Schloss entlang der Kabel den Tunnel (grau: eingerichtet, farbig: steht, rot: fehlgeschlagen). Konsole: `show crypto ikev2 sa`, `show crypto ipsec sa`.
- **VPN-Einwahl (End-to-Site):** Im selben Router-Abschnitt „Einwahl“ mit Adresspool, erreichbarem Netz und Benutzern. Am Notebook wird die VPN-Verbindung im Abschnitt „VPN“ eingerichtet (Server, Benutzer, Passwort; im Netzplan dann als graue Röhre) und per „Verbinden“ oder `vpn connect` aufgebaut – auch ohne Profil mit `vpn connect <Gateway> <Benutzer> <Passwort>`. Das läuft wie bei einem Windows-VPN-Client: IKEv2 mit **EAP-MSCHAPv2** (acht Nachrichten: IKE_SA_INIT, dann IKE_AUTH mit Zertifikat des Gateways, EAP-Challenge, Antwort, Success und der Adresse aus dem Pool per Configuration Payload). Das Passwort selbst geht nie übers Netz. Steckt ein NAT dazwischen, erkennen beide Seiten das an den NAT_DETECTION-Hashes und wechseln auf **NAT-Traversal** (IKE und ESP in UDP 4500); ohne NAT läuft ESP direkt. Erreichbares Netz `0.0.0.0/0` = Full Tunnel (auch Internetverkehr geht über die Zentrale und wird dort per NAT übersetzt). Fehler wie in echt: falsches Passwort (Fehler 691), Gateway antwortet nicht (809), Pool voll. `ipconfig` zeigt den PPP-Adapter, `vpn status` und `vpn disconnect` am Notebook, die Einwahlen im Status-Reiter des Routers.
- **Server:** DHCP-, DNS- und Webserver lassen sich einzeln zuschalten. DNS-Einträge: `Name Adresse` (A bzw. AAAA), `Name CNAME Zielname` (Alias) oder `Zone NS Nameserver` (Delegation, z. B. `de NS a.nic.de` plus `a.nic.de 198.51.100.20` als Glue; Anfragen nach Namen in der Zone beantwortet der Server mit einem Verweis). Der Server folgt CNAME-Ketten, fragt ein unbekanntes Ziel beim eigenen DNS-Server nach (Weiterleitung) oder löst es als **iterativer Resolver** selbst auf: Er fragt den eingetragenen Root-Server ohne Rekursionswunsch (RD), folgt den Verweisen zu TLD- und autoritativem Server und merkt sich Antworten und Verweise im DNS-Cache (Status-Reiter, geleert beim Zurücksetzen), und `nslookup` zeigt wie unter Windows den kanonischen Namen und darunter die „Aliases“. In der Webseite des Servers werden `{{client-ip}}` und `{{client-port}}` durch Absenderadresse und -port der Anfrage ersetzt, so wie sie beim Server ankommen (z. B. nach NAT). Der Webserver kann außerdem **Dateien zum Herunterladen** anbieten (Name und Größe, höchstens 20 000 Byte), erreichbar unter `http://<Server>/<Name>`.
- **Datei-Download mit TCP:** Der Server zerlegt HTTP-Kopf und Datei in Segmente zu höchstens 1000 Byte (MSS). Sequenz- und Bestätigungsnummern zählen Bytes, relativ ab 0 wie in Wireshark. Endgeräte kündigen ein Fenster von 2000 Byte an: Der Server schickt zwei Segmente und wartet auf das ACK; das Endgerät bestätigt jedes zweite Segment (und das letzte sofort). Danach Abbau mit FIN, FIN/ACK, ACK. Die Paketansicht zeigt Seq, Ack, Nutzdatenlänge, Fenster und welchen Teil der Datei das Segment trägt. Webseiten kommen weiterhin in einem Segment.
- **Endgeräte:** Eingabeaufforderung mit `ipconfig [/all|/renew|/release]`, `ping [-n N]`, `tracert`, `nslookup`, `arp -a|-d`, `download <URL>`, `vpn connect|disconnect|status` und `cls`, dazu ein Browser (öffnet auch Dateien als Download).
- **Router-Konsole** (Cisco-Stil, Prompt `Router0#`): `ping <Adresse> [repeat N] [source <Schnittstelle|Adresse>]`, `traceroute`, `show ip route`, `show arp`, `show ip nat translations`. Ohne `source` ist der Absender die Ausgangsschnittstelle – wie beim echten Router muss das Ziel dann auch das Transfernetz kennen.
- **Einfaches Paket:** Quelle und Ziel anklicken, dann wird ein einzelner Ping gesendet.
- **Angekommene Pakete** bleiben kurz am Ziel liegen (grüner Haken; im Simulationsmodus bis zum nächsten Schritt) und lassen sich anklicken.
- **Echtzeit- und Simulationsmodus:** Im Simulationsmodus lassen sich die Pakete abspielen, pausieren und in Einzelschritten (Leertaste) verfolgen. Dazu gibt es eine Ereignisliste mit Protokollfiltern und einer Spalte, bis zu welcher Schicht der Empfänger ausgepackt hat, sowie eine Paket-Detailansicht nach Schichten. **Breakpoints:** Rechtsklick auf ein Gerät → „Breakpoint setzen“ (rote Markierung am Gerät). Erreicht ein Paket, dessen Protokoll im Filter eingeschaltet ist, dieses Gerät, hält die Simulation an: Aus Echtzeit wechselt sie in den Simulationsmodus, beim Abspielen pausiert sie. Breakpoints gelten nur für die laufende Sitzung und werden nicht mit dem Netz gespeichert.
- **OSI-Ansicht im Paket-Popup:** Kapselung beim Absender und Entkapselung beim Empfänger zum Durchschalten; an Switch, Router und antwortenden Geräten **In/Out** nebeneinander; Vergleich mit dem vorigen Hop (was hat der Router geändert?); umschaltbar zwischen OSI- (7) und TCP/IP-Modell (4).
- **Status-Reiter:** zeigt ARP-, MAC-, Routing- und NAT-Tabelle, die DHCP-Vergaben und den VPN-Tunnel.
- **Speichern und Laden:** als `.json`-Datei. Zusätzlich wird automatisch im Browser zwischengespeichert.
- **Export** (Menü „Einstellungen“): Netzplan als Bild (PNG) oder Vektorgrafik (SVG) für Arbeitsblätter, ohne Pakete und Auswahl. „App herunterladen (offline)“ speichert NetworkPacketViewer als eine HTML-Datei, die per Doppelklick ohne Internet läuft.
- **Fenster** lassen sich verschieben und an allen vier Ecken in der Größe ändern.
- **Präsentationsmodus** (Taste P oder „Einstellungen“): Vollbild für den Beamer, ohne Werkzeugleiste, größere Schrift, Netz bildfüllend. Die Werkzeugleiste lässt sich bei Bedarf mit T oder dem Knopf „▼ Werkzeugleiste“ oben links einblenden. Die Simulation lässt sich über die schwebenden Knöpfe bedienen oder mit S einblenden; P oder Esc beendet ihn. Fenster (Gerätedialog, Paket-Informationen) erscheinen dort größer (150 %); die **Fenstergröße** lässt sich mit Strg+Mausrad oder Strg + / − / 0 über einem Fenster ändern, getrennt für Präsentation und normale Ansicht gemerkt.
- **Dunkler Modus** („Einstellungen“ → „Dunkler Modus“): an- und abschaltbar, beim ersten Start wie im Betriebssystem eingestellt. Exportierte Netzpläne sind immer hell.

## Aufgaben für den Unterricht

- **Schüler:** öffnen eine Aufgabe (`.pva`) oder eine Beispielaufgabe (Knopf „Aufgabe“ oder Direktlink `index.html#beispiel=1`). Links stehen der Aufgabentext und eine Checkliste, die live prüft (Fortschritt in %, Hinweise bei Fehlern). „Ergebnis abgeben“ erzeugt eine `.pvr`-Datei, „Speichern“ sichert den Arbeitsstand.
- **Menü „Aufgabe“ nach Themen:** In der Vollversion sind Beispielaufgaben und Einzelaufgaben (kleines blaues Kästchen) und Sammlungen (📚) nach Themen gegliedert: 1 Erste Schritte, 2 Switch und VLAN, 3 IP-Adressen und Subnetting, 4 Routing, 5 Dienste, 6 Internet und Sicherheit, 7 IPv6, 8 Gesamtprojekte. Ein Klick klappt ein Thema auf; darin stehen die Aufgaben ohne Zwischenüberschriften in der Reihenfolge Lernen, Üben und Projekte, Fehlersuche. Beim Öffnen ist das Thema der gerade offenen Sammlung aufgeklappt. Das Menü „Beispiel“ ist genauso nach denselben Themen gegliedert (Themen ohne Beispielnetz fehlen, die Nummern bleiben gleich). Die Zuordnung steht in `src/task/catalog.json` unter `topics` (ein Test prüft, dass jede Aufgabe und Sammlung genau einmal vorkommt, ebenso jedes Beispielnetz). Schülerversionen zeigen weiterhin eine flache Liste.
- **Aufgabensammlungen:** Zusammengehörige Aufgaben (Menü „Aufgabe → Aufgabensammlungen“; im Menü steht nur die Sammlung, sie beginnt mit Aufgabe 1). Bei aufbauenden Sammlungen beginnt jede Aufgabe mit dem Netz, in dem die vorige gelöst ist; alles andere ist schon vorbereitet. Oben im Aufgabenbereich stehen alle Aufgaben der Sammlung zum Springen, nach dem Lösen führt „Weiter“ zur nächsten. Beim Springen bleibt der Stand jeder Teilaufgabe erhalten (gelöste mit Haken). Wer die Sammlung über das Menü neu startet, beginnt wieder ganz von vorn. Mitgeliefert (in dieser Reihenfolge im Menü): **Fehlersuche Einstieg** (fünf kleine Netze mit je einem Fehler, von leicht bis etwas kniffliger: fehlende IP-Adresse, PC im falschen Netz, fehlendes Gateway, falscher DNS-Server, Switch-Port im falschen VLAN – die Texte beschreiben nur das Problem; Verbindungen müssen die Schüler selbst testen), **Fehlersuche IPv4-Subnetting** (falsche Maske am PC, Adresse im falschen /26, Router-Schnittstelle mit falscher Maske, Transfernetz /30, überschneidende Subnetze mit VLSM – ebenfalls selbst testen), **Statisches Routing Schritt für Schritt** (Grundlagen in kleinen Schritten mit Fragen: 1 ein Router zwischen zwei Netzen, Netzanteil und Router-Schnittstellen, 2 Standardgateway, Routingtabelle, tracert, was der Router am Paket ändert, 3 zwei Router mit Transfernetz /30, erste statische Route, Hin- und Rückweg, 4 drei Router, zwei Routen in der Mitte und Default-Routen am Rand), **Fehlersuche Routing** (fehlende Rückroute, falscher Next Hop, Default-Route im Kreis, RIP an einem Router aus, alte statische Route schlägt RIP), **Der Switch** (Einstieg in kleinen Schritten, nur Anweisungen: 1 Hub verkabeln und beobachten, dass er an alle sendet, OSI-Schicht am Paket, 2 Hub durch Switch ersetzen, OSI-Schicht im Vergleich, MAC-Adresstabelle und Fluten, 3 VLANs an einem Switch, Broadcast-Domäne, neuer PC im VLAN, 4 VLANs über zwei Switches, Trunk mit 802.1Q-Tag und erlaubten VLANs), **Fehlersuche VLAN und Layer-3-Switch** (VLAN fehlt auf dem Trunk, Native-VLAN-Mismatch, Subinterface mit falscher VLAN-ID, Port versehentlich „geroutet“, fehlendes DHCP-Relay), **Subnetting planen** (/24 halbieren, reservierte /26, VLSM, Transfernetz mit Routen, Firmennetz aus Hostzahlen planen), **Firewall, NAT und DMZ** (LAN schützen, Standard „sperren“, DMZ-Server darf ins Internet, aber nicht ins LAN, Portweiterleitung, Fehlersuche in der Regelreihenfolge) **Firmennetz einrichten** (1 VLANs und Trunks, 2 IP-Netze und Gateways, 3 Fehlersuche DHCP, 4 Default-Route und NAT, 5 Fehlersuche DNS-Weiterleitung) und **Filialen vernetzen** (Zentrale und drei Filialen über /30-Standleitungen; 1 Schnittstellen des Routers Essen, 2 statische Routen zu den Filialen, 3 Default-Route ins Internet – danach ist die Routing-Tabelle des Routers Essen vollständig –, 4 neue Leitung Bochum–Duisburg und RIP, Ausfallsicherheit selbst testen, Denkfrage Distance Vector gegen Link State), **Netzwerk-Erweiterung mit VLAN** (drei Etagen mit je einer Abteilung als VLAN, Trunks und Router-on-a-Stick; 1 Sekretariats-PC im 2. OG, 2 IT-PC im EG, jeweils mit dem VLAN der Abteilung statt der Etage am Switch-Port). Alle Sammlungen außer „Firmennetz einrichten“ und „Filialen vernetzen“ verlangen, dass die Schüler selbst testen.

**Schülerversion mit ausgewählten Aufgaben:** Eine einzige HTML-Datei, die nur die gewählten Aufgaben enthält – alle anderen (samt Musterlösungen) sind nicht in der Datei. Einstellungen pro Unterrichtseinheit in `schueler/<name>.json` (Vorlage: `schueler/beispiel.json`):

```json
{
  "titel": "Fehlersuche Klasse 10a",
  "aufgaben": ["fehlersuche-1", "dhcp", "dns"],
  "dateien": ["meine-aufgabe.pva"],
  "beispielnetze": false,
  "lehrkraft": false,
  "start": "aufgabe"
}
```

Am einfachsten legt `npm run packagebuild` die Datei per Assistent an: Titel eingeben, Aufgaben und Sammlungen per Nummer wählen (in der eingegebenen Reihenfolge, z. B. „13,2,3“; so stehen sie später im Menü, Einzelaufgaben und Sammlungen gemischt), eigene `.pva`-Dateien angeben (auch per Drag & Drop ins Terminal), Optionen beantworten – danach baut er auf Wunsch gleich die Schülerdatei. `npm run packagebuild -- --liste` zeigt alle Kürzel, `npm run packagebuild -- <name>` baut `schueler/dist/<titel>.html`. Eigene Aufgaben (`dateien`, Pfad relativ zur Einstellungsdatei) erscheinen direkt im Menü. `"beispielnetze"` ist `false` (Menü „Beispiel“ ausgeblendet), `true` (alle) oder eine Liste wie `["dhcp", "dns"]` – auch das fragt der Assistent ab. Ohne `beispielnetze` fehlt das Menü „Beispiel“, ohne `lehrkraft` der Bereich „Für Lehrkräfte“. Mit `"start": "aufgabe"` (Standard) öffnet die Datei beim ersten Mal gleich die erste Aufgabe, mit `"leer"` startet sie mit einer leeren Arbeitsfläche und die Schüler wählen die Aufgabe im Menü „Aufgabe“. Mit `"beispiel"` startet sie mit dem ersten der gewählten Beispielnetze. Die Datei speichert ihren Stand getrennt von anderen Versionen im selben Browser. Die Regeln der enthaltenen Aufgaben stecken zwangsläufig in der Datei (die Checkliste braucht sie).

**Selbst testen:** Im Aufgaben-Editor lässt sich einstellen, dass Verbindungsregeln (Ping, Webseite, DNS) erst zählen, wenn die Schüler sie selbst getestet haben – mit ping, dem Werkzeug „Paket“, im Browser oder mit nslookup. Gezählt wird der letzte eigene Test zu einer Regel; vorher steht dort nur „noch nicht selbst getestet“, das tatsächliche Ergebnis wird nicht verraten. Ohne die Einstellung prüft die Checkliste wie bisher automatisch.
- **Lehrkräfte:**
  1. „Aufgabe → Neue Aufgabe aus aktuellem Netz“ wählen, das Startnetz festlegen und die Lösung auf der Arbeitsfläche bauen.
  2. Prüfregeln anlegen: „💡 Vorschläge“ erzeugt nur Regeln, die die Lösung erfüllt; mit „+ Regel“ kommen eigene dazu. Ein eigener „Anzeigetext“ ersetzt die automatische Beschreibung in der Checkliste, damit sie die Lösung nicht verrät.
  3. Optional Sperren setzen (schreibgeschützte Geräte, kein Hinzufügen oder Löschen) und ein Lehrer-Passwort vergeben.
  4. „Für Schüler exportieren“ erzeugt die `.pva` ohne Lösung. „Speichern“ im Editor sichert den Entwurf *mit* Lösung, diese Datei nicht weitergeben.
  5. Abgaben (`.pvr`) einfach öffnen: Das Tool prüft die Prüfsumme und bewertet das abgegebene Netz neu.
- **Prüfregeln:**
  - Funktionstests: Ping (auch „darf NICHT erreichen“), DHCP, DNS und HTTP. Sie laufen in einer unsichtbaren Kopie des Netzes, deshalb zählt jede funktionierende Lösung.
  - Konfigurationswerte, Mindestanzahl von Geräten und Kabelverbindungen. Bei der IP-Adresse geht statt einer festen Adresse auch ein Netz wie `192.168.1.64/26`: Dann zählt jede Host-Adresse aus diesem Netz mit genau dieser Maske (nicht Netz- oder Broadcast-Adresse) – praktisch für Subnetting-Aufgaben, bei denen die Schüler die Adressen selbst wählen.
- **Hinweis:** Aufgaben- und Abgabedateien sind nur verschleiert, nicht verschlüsselt. Für den Unterricht reicht das, sicher vor gezieltem Auslesen sind sie nicht.

## Spanning Tree, DHCP-Relay, APIPA

- **Spanning Tree (802.1D, vereinfacht, ein Baum je VLAN wie PVST+):** Switches wählen die Root-Bridge (kleinste Priorität/MAC) und blockieren redundante Ports – für jedes VLAN getrennt. Zwei Kabel zwischen zwei Switches als Access-Ports in verschiedenen VLANs sind deshalb keine Schleife; auf Trunks läuft je VLAN eine eigene BPDU (getaggt). Der Status-Reiter zeigt Root und Port-Rollen pro VLAN, der Tooltip an der Port-LED ebenso.
  - LEDs am Kabel: grün = Forwarding, gelb = Learning, orange = Blocking. BPDUs erscheinen als eigenes Protokoll „STP“: Der Filterknopf „STP“ (sichtbar, sobald Switches miteinander verbunden sind) ist anfangs aus – einschalten und „Zurücksetzen“, dann sieht man Schritt für Schritt, wie die Switches die Root-Bridge wählen und die Ports nach dem Forward Delay auf Forwarding gehen.
  - Einstellung am Switch (Konfiguration): STP an/aus. Schon ein Switch ohne STP hebelt den Schutz aus (er verwirft die BPDUs), dann gibt es einen Broadcast-Sturm. Rollen und Zustände zeigt der Reiter „Status“.
  - Ohne STP entsteht bei Schleifen ein Broadcast-Sturm, mit Warnung.
- **DHCP-Relay** (`ip helper-address`): Router → Konfiguration → „DHCP-Relay“ an der Schnittstelle zum Client-Netz einschalten und die Server-IP eintragen. Standardmäßig ist es aus.
- **APIPA:** Ohne DHCP-Server vergibt sich ein Client 169.254.x.y/16.
- **DHCP-Konflikte:** Clients prüfen ihre Adresse per ARP-Probe und senden bei einem Konflikt DHCPDECLINE.
- **Lease-Zeit:** Jeder DHCP-Bereich hat eine Lease-Dauer (Standard 1 Tag, einstellbar ab 20 s). Clients erneuern nach der Hälfte (T1) per Unicast bei ihrem Server, nach 7/8 (T2) per Broadcast bei jedem Server und verlieren die Adresse nach Ablauf. Passt die Adresse nicht mehr (z. B. Bereich geändert), antwortet der Server mit NAK. `ipconfig /release` sendet DHCPRELEASE. `ipconfig /all` zeigt wie unter Windows „Lease erhalten“, „Lease läuft ab“ und den DHCP-Server. Der Befehl `lease` (kein Windows-Befehl) zeigt DHCP-Server, Erneuern (T1), Rebinding (T2) und Ablauf. Nach dem Neuladen fragen Clients mit ihrer alten Adresse per REQUEST nach, ob sie sie behalten dürfen (INIT-REBOOT).
- **Uhr:** Lease-Zeiten laufen auf einer eigenen Uhr in Sekunden. Im Echtzeitmodus läuft sie mit der echten Zeit, im Simulationsmodus steht sie; „⏭ Vorspulen“ springt zum nächsten Termin. Die Uhr erscheint unter „Alles zurücksetzen“, sobald der nächste Termin weniger als eine Stunde entfernt ist.

## Dynamisches Routing (RIP)

- Im Router-Dialog unter **Routing** „RIP aktiv“ einschalten – an allen beteiligten Routern.
- Vereinfachtes RIPv2: Jeder Router meldet die Netze seiner Schnittstellen an die Nachbarn (Multicast 224.0.0.9, UDP 520) und übernimmt deren Netze mit der kleinsten Hop-Anzahl (Split Horizon, max. 15 Hops).
- Updates gehen beim Start und nach jeder Änderung (Kabel, Adressen, RIP an/aus) raus. Auf die regelmäßigen Updates alle 30 Sekunden wird verzichtet, damit die Simulation zur Ruhe kommt.
- Gelernte Routen stehen im Reiter „Status“ mit „R“ und der Hop-Anzahl, dazu die RIP-Nachbarn. Statische Routen haben Vorrang.
- **Default-Route weitergeben:** Hat ein Router eine Default-Route (z. B. ins Internet), kann er sie per RIP an die anderen Router melden („Eigene Default-Route an die anderen Router weitergeben“). Dort erscheint sie als „R*“ 0.0.0.0/0. Eine eigene Default-Route hat Vorrang.
- Der Filterknopf „RIP“ in der Ereignisliste erscheint nur, wenn ein Router RIP spricht.

## WLAN

- **Access Point:** wird per Kabel an Switch oder Router angeschlossen und spannt ein Funknetz auf (SSID, Passwort; leeres Passwort = offenes Netz, sonst WPA2). Er arbeitet wie ein Switch zwischen Funk und Kabel und lernt MAC-Adressen.
- **PC, Notebook, Handy:** im Gerätedialog unter „Verbindung“ von Kabel auf WLAN umschalten, SSID und Passwort eintragen.
- **Verbindung:** Ein Gerät verbindet sich automatisch mit dem nächsten Access Point mit gleicher SSID und richtigem Passwort in Reichweite. Funkverbindungen erscheinen gestrichelt; die Reichweite zeigt ein Kreis, sobald ein Access Point oder ein WLAN-Gerät ausgewählt oder verschoben wird.
- Nach dem Verbinden holt sich das Gerät per DHCP eine Adresse. Gründe für eine fehlende Verbindung (falsches Passwort, außer Reichweite …) stehen in der Ereignisliste, im Reiter „Status“ und bei `ipconfig`.

## VLANs und IPv6

- **VLANs (802.1Q):** Switch-Ports als Access-Port (VLAN-ID) oder Trunk (erlaubte VLANs, Native VLAN). Router-on-a-Stick über Subinterfaces wie `Gi0/0.10`.
- **Weitere Router-Schnittstellen:** Router haben ab Werk fünf Schnittstellen: Gi0/0, Gi0/1, WAN (Port 3, für NAT und VPN), Gi0/2 und Gi0/3; im Gerätedialog fügt „+ Schnittstelle“ weitere hinzu (bis zu acht). Gespeicherte Netze mit älteren Routern (drei Schnittstellen) bleiben unverändert. Eine hinzugefügte Schnittstelle lässt sich wieder entfernen, wenn kein Kabel steckt.
- **Layer-3-Switch:** ein Switch mit eingebautem Router. Die Ports arbeiten wie beim Switch (VLANs, Trunks, Spanning Tree, MAC-Tabelle); zusätzlich bekommt jedes VLAN eine **VLAN-Schnittstelle** (SVI, `Vlan10`) mit IP-Adresse als Gateway. Zwischen den SVIs routet der Switch selbst – ganz ohne Router-on-a-Stick. Ein Port lässt sich auf **„Geroutet“** stellen (Cisco: `no switchport`) und bekommt dann eine eigene IP, z. B. als Verbindung zum Router ins Internet. Dazu statische Routen, RIP, DHCP-Server und DHCP-Relay an den SVIs wie beim Router (NAT, VPN und Firewall bleiben dem Router vorbehalten). Eine SVI ist „up“, sobald ein verbundener Port ihr VLAN transportiert. In der OSI-Ansicht sieht man, ob ein Frame nur geswitcht (gleiches VLAN) oder an die SVI übergeben und geroutet wird. Konsole: `show ip route`, `show ip interface brief`, `show vlan brief`, `show interfaces trunk`, `show mac address-table`.
- **IPv6:** wird pro Netz im Menü **„Einstellungen“** eingeschaltet, standardmäßig ist es aus. Ist es aus, gibt es keine IPv6-Felder und keine IPv6-Pakete.
  - Endgeräte beziehen ihre Adresse automatisch oder bekommen sie statisch. Die Link-Local-Adresse entsteht aus der MAC (EUI-64).
  - Router senden Router Advertisements je Schnittstelle, wahlweise für **SLAAC**, **SLAAC + DNS per DHCPv6** (O-Flag) oder **DHCPv6** (M-Flag). Neue Adressen prüfen die Endgeräte vor der Benutzung per **Duplicate Address Detection** (Neighbor Solicitation von ::). Andere Geräte verwerfen diese Nachricht schon auf Schicht 2, weil sie nicht Mitglied der Solicited-Node-Gruppe sind. Statische IPv6-Routen werden unterstützt.
  - **DHCPv6-Server** am Router oder Server (SOLICIT/ADVERTISE/REQUEST/REPLY bzw. INFORMATION-REQUEST).
  - NDP (Neighbor Solicitation/Advertisement über Solicited-Node-Multicast) ersetzt ARP. `ping` und `tracert` funktionieren mit IPv6-Adressen.
  - **DNS** mit AAAA-Einträgen, `nslookup` zeigt IPv4 und IPv6. **Webseiten** auch über IPv6 (`http://[2001:db8:1::10]/`).
  - **Internet über IPv6** ohne NAT: Die Wolke hat 2001:db8:ffff::1, der öffentliche DNS ist 2001:db8:53::53.

## KI-Schnittstelle (MCP)

Mit dem MCP-Server kann eine KI (z. B. Claude) Netze und Aufgaben bauen, sie in der echten Simulation testen und als Datei speichern.

```sh
npm run build:mcp          # erzeugt dist-mcp/packetviewer-mcp.cjs (eine Datei, braucht nur Node.js)
```

In Claude Code registrieren (Ausgabeordner für die Dateien per Umgebungsvariable):

```sh
claude mcp add packetviewer -e PACKETVIEWER_DIR=C:/test/Projekte/PacketViewer/beispiele -- node C:/test/Projekte/PacketViewer/dist-mcp/packetviewer-mcp.cjs
```

Für Claude Desktop in `claude_desktop_config.json`:

```json
{ "mcpServers": { "packetviewer": {
    "command": "node",
    "args": ["C:/test/Projekte/PacketViewer/dist-mcp/packetviewer-mcp.cjs"],
    "env": { "PACKETVIEWER_DIR": "C:/test/Projekte/PacketViewer/beispiele" } } } }
```

| Werkzeug | Zweck |
|---|---|
| `packetviewer_format` | beschreibt das vereinfachte Netz-Format und alle Prüfregeln (zuerst aufrufen) |
| `packetviewer_build_network` | Netz aus dem Format bauen und als `.json` speichern |
| `packetviewer_simulate` | Befehle ausführen: ping, tracert, nslookup, ipconfig /renew, browse, vpn connect/disconnect, `status` (ARP/MAC/Routing/NAT/STP) |
| `packetviewer_create_task` | Aufgabe (`.pva`) mit Startnetz, Lösung, Regeln, Sperren; prüft selbst, dass die Lösung alle Regeln erfüllt |
| `packetviewer_check` | Aufgabe oder Abgabe bewerten |
| `packetviewer_read` | vorhandene Datei im vereinfachten Format lesen (zum Weiterbearbeiten) |
| `packetviewer_examples` | eingebaute Beispielaufgaben als Vorlage |

Beispiel-Auftrag an die KI: *„Erstelle mit NetworkPacketViewer eine Aufgabe für die 10. Klasse: zwei Netze, ein Router, der DHCP-Server steht im anderen Netz, die Schüler sollen das DHCP-Relay einschalten. Speichere sie als relay.pva.“*

## Entwicklung

Zum Bauen wird Node.js (LTS) gebraucht. Die Nutzer selbst brauchen es nicht.

```sh
npm install
npm run dev        # Entwicklungsserver, http://localhost:5173
npm test           # Simulations-Tests (Vitest)
npm run typecheck  # TypeScript prüfen
npm run build      # erzeugt dist/index.html (eine einzige Datei, läuft offline per Doppelklick)
npm run packagebuild   # Schülerversion mit ausgewählten Aufgaben (Assistent, siehe ANLEITUNG.md)
```

## Aufbau

```
src/net/      Adressen und Paketformate
src/i18n/     Sprachdateien (de.json, en.json) und t()-Funktion
src/model/    Topologie, Speichern/Laden, Beispielnetz
src/sim/      Engine (diskrete Ereignisse) und Geräte: switch, l3switch, host, server, router, internet
src/ui/       Oberfläche: Arbeitsfläche (SVG), Werkzeugleiste, Simulationsleiste, Gerätedialog, Terminal
tests/        Szenario-Tests
```

## Ideen für später

- WLAN-Router (Router mit eingebautem Access Point), 802.11-Anmeldung als eigene Pakete, weitere Routertypen, OSPF

## Lizenz

Dieses Projekt steht unter der [GNU Affero General Public License v3.0 oder später](LICENSE) (AGPL-3.0-or-later).

Du darfst es nutzen, verändern und weitergeben. Wer eine veränderte Fassung weitergibt oder als Website für andere betreibt, muss den Quellcode dazu ebenfalls unter der AGPL offenlegen.

Stände bis einschließlich Commit `7d6e4ef` wurden unter [The Unlicense](https://unlicense.org) veröffentlicht und bleiben gemeinfrei.
