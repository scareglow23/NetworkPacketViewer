// Hub (Schicht 1) im Vergleich zum Switch, Broadcast-Sturm-Beispiel.
import { describe, expect, it } from 'vitest';
import { createHubVsSwitch, createStormDemo } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { HostDevice } from '../src/sim/devices/host';
import { encapsulation, inbound } from '../src/ui/osi';
import { specToTopology } from '../src/model/spec';

describe('Hub', () => {
  function run() {
    const topo = createHubVsSwitch();
    const engine = new Engine(topo);
    const byName = (n: string) => topo.devices.find((d) => d.name === n)!;
    const ping = (from: string, to: string) => {
      const lines: string[] = [];
      (engine.device(byName(from).id) as HostDevice).ping(to, (l) => lines.push(l), () => {}, 2);
      engine.runUntilIdle();
      return lines.filter((l) => l.includes('Bytes=')).length;
    };
    return { topo, engine, byName, ping };
  }

  it('Ping über den Hub funktioniert', () => {
    const { ping } = run();
    expect(ping('PC0', '192.168.1.11')).toBe(2);
  });

  it('Hub gibt Unicast an alle weiter, Switch (nach dem Lernen) nur ans Ziel', () => {
    const { engine, byName, ping } = run();
    ping('PC0', '192.168.1.11');
    ping('PC2', '192.168.1.21');
    const echoAt = (dev: string) =>
      engine.log.filter((e) => e.link?.to.device === byName(dev).id && e.frame?.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'ICMP').length;
    // Notebook0 am Hub bekommt jede Echo-Anfrage/-Antwort mit (und verwirft sie)
    expect(echoAt('Notebook0')).toBeGreaterThanOrEqual(4);
    // Notebook1 am Switch sieht keine ICMP-Pakete (Switch kennt die MACs nach ARP)
    expect(echoAt('Notebook1')).toBe(0);
  });

  it('OSI: Hub packt nur Schicht 1 aus und gibt nur Bits weiter', () => {
    const { topo, engine, byName, ping } = run();
    ping('PC0', '192.168.1.11');
    const e = engine.log.find((x) => x.link?.to.device === byName('Hub0').id)!;
    const steps = inbound(topo, engine, e.frame!, e.link!.to);
    expect(Math.max(...steps.map((s) => s.layer))).toBe(1);
    expect(steps[steps.length - 1].verdict).toBe('forward');
    expect(encapsulation(e.frame!, 'hub').map((s) => s.layer)).toEqual([1]);
  });

  it('Spec kennt den Typ hub', () => {
    const { topo, warnings } = specToTopology({
      devices: [{ name: 'H', type: 'hub' }, { name: 'A', type: 'pc', ip: '10.0.0.1' }, { name: 'B', type: 'pc', ip: '10.0.0.2' }],
      links: [['A', 'H'], ['B', 'H']],
    });
    expect(warnings).toEqual([]);
    expect(topo.devices[0].ports[0].name).toBe('Port1');
  });
});

describe('Broadcast-Sturm-Beispiel', () => {
  it('ohne STP: Sturm wird erkannt, Ping kommt nicht sauber durch', () => {
    const topo = createStormDemo();
    const engine = new Engine(topo);
    const pc0 = topo.devices.find((d) => d.name === 'PC0')!;
    expect(topo.devices.find((d) => d.name === 'PC1')).toBeDefined();
    (engine.device(pc0.id) as HostDevice).ping('192.168.1.11', () => {}, () => {}, 1);
    engine.runUntilIdle();
    expect(engine.alerts.some((a) => /Sturm|Schleife/.test(a.text))).toBe(true);
  });

  it('mit STP an allen Switches: kein Sturm, Ping klappt', () => {
    const topo = createStormDemo();
    for (const d of topo.devices) if (d.type === 'switch') d.stp = true;
    const engine = new Engine(topo);
    engine.runUntilIdle(); // STP konvergieren lassen
    const pc0 = topo.devices.find((d) => d.name === 'PC0')!;
    expect(topo.devices.find((d) => d.name === 'PC1')).toBeDefined();
    const lines: string[] = [];
    (engine.device(pc0.id) as HostDevice).ping('192.168.1.11', (l) => lines.push(l), () => {}, 2);
    engine.runUntilIdle();
    expect(engine.alerts.some((a) => /Sturm/.test(a.text))).toBe(false);
    expect(lines.filter((l) => l.includes('Bytes=')).length).toBe(2);
  });
});
