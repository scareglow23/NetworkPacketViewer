// Regel „IP-Adresse“ mit Wert Netz/Präfix: beliebige Host-Adresse aus dem Netz mit passender Maske
import { describe, expect, it } from 'vitest';
import { evaluate, isHostIn } from '../src/task/checker';
import { createDevice, type Topology } from '../src/model/topology';
import type { Check } from '../src/model/task';

describe('IP-Adresse im Netz', () => {
  it('isHostIn: nur Host-Adressen, Netz muss auf der Grenze liegen', () => {
    expect(isHostIn('192.168.1.130', '192.168.1.128', 25)).toBe(true);
    expect(isHostIn('192.168.1.128', '192.168.1.128', 25)).toBe(false); // Netzadresse
    expect(isHostIn('192.168.1.255', '192.168.1.128', 25)).toBe(false); // Broadcast
    expect(isHostIn('192.168.1.10', '192.168.1.128', 25)).toBe(false); // anderes Netz
    expect(isHostIn('192.168.1.10', '192.168.1.5', 24)).toBe(false); // keine Netzgrenze
    expect(isHostIn('10.0.0.1', '10.0.0.0', 31)).toBe(true);
  });

  it('die Regel prüft Netz und Maske', () => {
    const topo: Topology = { devices: [], links: [] };
    const pc = createDevice('pc', 0, 0, topo);
    topo.devices.push(pc);
    const check = { id: 'x', type: 'config', device: pc.id, field: 'ip', port: 0, value: '172.16.5.64/26', points: 1 } as Check;
    const ok = () => evaluate([check], topo)[0];
    Object.assign(pc.ports[0], { ip: '172.16.5.70', mask: '255.255.255.192' });
    expect(ok().ok).toBe(true);
    expect(ok().label).toMatch(/im Netz 172\.16\.5\.64\/26/);
    pc.ports[0].mask = '255.255.255.0'; // Adresse passt, Maske nicht
    expect(ok().ok).toBe(false);
    expect(ok().detail).toMatch(/172\.16\.5\.70\/24/);
    Object.assign(pc.ports[0], { ip: '172.16.5.130', mask: '255.255.255.192' }); // drittes /26
    expect(ok().ok).toBe(false);
  });
});
