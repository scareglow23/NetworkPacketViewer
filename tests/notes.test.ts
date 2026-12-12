import { describe, expect, it } from 'vitest';
import { fromJson, parseNotes, toJson } from '../src/model/serialize';
import { AREA_MIN, cloneNotes, createNote, removeNote, type Topology } from '../src/model/topology';

describe('Notizen und Bereiche', () => {
  it('werden gespeichert und wieder geladen', () => {
    const topo: Topology = { devices: [], links: [], notes: [createNote('note', 10, 20, 'Hallo\nWelt'), createNote('area', 0, 0, 'DMZ', { w: 300, h: 200 })] };
    const back = fromJson(toJson(topo));
    expect(back.notes).toEqual(topo.notes);
    expect(back.notes?.[0].color).toBe('yellow');
    expect(back.notes?.[1]).toMatchObject({ kind: 'area', w: 300, h: 200, color: 'blue' });
  });

  it('ohne Notizen bleibt die Datei wie bisher', () => {
    const json = toJson({ devices: [], links: [], notes: [] });
    expect(JSON.parse(json)).not.toHaveProperty('notes');
    expect(fromJson(json).notes).toBeUndefined();
  });

  it('Unbrauchbares wird beim Laden aussortiert', () => {
    const notes = parseNotes([
      null,
      { id: 'a', kind: 'quatsch', x: 1, y: 1, text: 'x' },
      { id: 'b', kind: 'note', x: '5', y: 'abc', text: 7, color: 'pink' },
      { id: 'c', kind: 'area', x: 0, y: 0, w: 10, text: 'klein' },
    ]);
    expect(notes).toEqual([
      { id: 'b', kind: 'note', x: 5, y: 0, text: '' },
      { id: 'c', kind: 'area', x: 0, y: 0, w: AREA_MIN.w, h: AREA_MIN.h, text: 'klein' },
    ]);
    expect(parseNotes('nein')).toEqual([]);
  });

  it('Kopieren vergibt neue IDs und verschiebt, Löschen entfernt', () => {
    const n = createNote('note', 10, 10, 'A');
    const [c] = cloneNotes([n], 5, -5);
    expect(c.id).not.toBe(n.id);
    expect(c).toMatchObject({ x: 15, y: 5, text: 'A' });
    const topo: Topology = { devices: [], links: [], notes: [n, c] };
    removeNote(topo, n.id);
    expect(topo.notes?.map((x) => x.id)).toEqual([c.id]);
  });
});
