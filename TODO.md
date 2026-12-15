# Todo

## Switching-Verfahren zeigen (Store-and-Forward, Cut-Through, Fragment-Free, Adaptive Cut-Through)

Heute geht jeder Frame in einem Zeitschritt komplett über die Leitung, die Framelänge spielt keine Rolle, Prüfsummen werden nicht berechnet und der Hub erzeugt keine Kollisionsfragmente. Alle vier Verfahren sähen deshalb gleich aus.

Geplant ist die didaktische Variante ohne neues Zeitmodell:

- [ ] Switch, Reiter „Konfiguration“: Verfahren wählbar (Store-and-Forward, Cut-Through, Fragment-Free, Adaptive)
- [ ] Beschädigte Frames: Markierung am Frame (Runt unter 64 Byte oder falsche FCS), im PDU-Fenster sichtbar
- [ ] Störquelle zum Auslösen: z. B. Kabeloption „Störung“ oder Werkzeug „nächsten Frame beschädigen“
- [ ] Verhalten im Switch je Verfahren:
  - Store-and-Forward verwirft beschädigte Frames
  - Cut-Through leitet weiter, erst das Ziel verwirft
  - Fragment-Free filtert nur Runts, spätere FCS-Fehler gehen durch
  - Adaptive zählt Fehler und schaltet ab einer Schwelle auf Store-and-Forward um (Zähler im Reiter „Status“)
- [ ] PDU-Fenster am Switch: Entscheidung nach wie vielen Byte (14, 64 oder ganzer Frame) und rechnerische Verzögerung bei gegebener Übertragungsrate
- [ ] Texte (de/en), Tests
- [ ] Danach: kleine Aufgabe dazu in der Sammlung „Der Switch“

Nicht geplant: echtes Zeitmodell mit Übertragungsdauer, Frames als Balken in der Animation und echten Kollisionen am Hub. Das wäre ein Umbau im Kern der Engine (Takt, Leitungsmodell, Animation, Timer) mit hohem Risiko für STP, ARP, DHCP und vorhandene Aufgaben.
