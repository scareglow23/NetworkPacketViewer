// catalog.json (Kürzel für Schülerversionen) muss zu den Aufgaben im Code passen.
import { describe, expect, it } from 'vitest';
import catalog from '../src/task/catalog.json';
import * as examples from '../src/task/examples';
import * as folders from '../src/task/folders';
import { tDyn } from '../src/i18n';
import * as model from '../src/model/example';
import { EXAMPLE_NETWORKS } from '../src/model/example';

describe('Katalog für Schülerversionen', () => {
  it('jede mitgelieferte Aufgabe hat ein Kürzel, in derselben Reihenfolge', () => {
    expect(catalog.tasks).toHaveLength(examples.EXAMPLE_TASKS.length);
    catalog.tasks.forEach((e, i) => {
      const fn = (examples as Record<string, unknown>)[e.fn];
      expect(typeof fn, e.fn).toBe('function');
      expect((fn as () => examples.ExampleTask)().task.title).toBe(examples.EXAMPLE_TASKS[i].task.title);
      expect(tDyn(`${e.i18n}.title`)).toBe(examples.EXAMPLE_TASKS[i].task.title);
    });
  });

  it('jeder Aufgabenordner hat ein Kürzel', () => {
    expect(catalog.folders).toHaveLength(folders.TASK_FOLDERS.length);
    catalog.folders.forEach((e, i) => {
      const fn = (folders as Record<string, unknown>)[e.fn];
      expect(typeof fn, e.fn).toBe('function');
      expect(tDyn(`${e.i18n}.title`)).toBe(folders.TASK_FOLDERS[i].title);
    });
  });

  it('jedes Beispielnetz hat ein Kürzel mit passender Funktion und Beschriftung', () => {
    expect(catalog.networks.map((n) => n.id).sort()).toEqual(Object.keys(EXAMPLE_NETWORKS).sort());
    for (const n of catalog.networks) {
      expect((model as Record<string, unknown>)[n.fn], n.fn).toBe(EXAMPLE_NETWORKS[n.id as keyof typeof EXAMPLE_NETWORKS]);
      expect(tDyn(n.label)).not.toBe(n.label);
    }
  });

  it('Kürzel sind eindeutig und dateinamentauglich', () => {
    const ids = [...catalog.tasks, ...catalog.folders].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
  });
});

describe('Themen im Menü „Aufgabe“', () => {
  it('jede Aufgabe und jede Sammlung steht in genau einem Thema, jedes Thema hat einen Namen', () => {
    const listed = catalog.topics.flatMap((tp) => [...tp.learn, ...tp.practice, ...tp.fault]);
    const all = [...catalog.tasks, ...catalog.folders].map((e) => e.id);
    expect([...listed].sort()).toEqual([...all].sort());
    for (const tp of catalog.topics) expect(tDyn(`toolbar.topics.${tp.id}`)).not.toBe(`toolbar.topics.${tp.id}`);
  });
});

describe('Themen im Menü „Beispiel“', () => {
  it('jedes Beispielnetz steht in genau einem Thema', () => {
    const listed = catalog.topics.flatMap((tp) => tp.networks);
    expect([...listed].sort()).toEqual(catalog.networks.map((n) => n.id).sort());
  });
});
