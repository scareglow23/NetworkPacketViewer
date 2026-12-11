import { describe, expect, it } from 'vitest';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import { getLang, setLang, t } from '../src/i18n';

type Dict = { [key: string]: string | Dict };

function flatten(d: Dict, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'string') out.set(prefix + k, v);
    else flatten(v, `${prefix}${k}.`, out);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

describe('Sprachdateien', () => {
  const fde = flatten(de);
  const fen = flatten(en);

  it('haben dieselben Schlüssel', () => {
    expect([...fen.keys()].sort()).toEqual([...fde.keys()].sort());
  });

  it('haben dieselben Platzhalter', () => {
    const wrong = [...fde].filter(([k, v]) => placeholders(v) !== placeholders(fen.get(k) ?? ''));
    expect(wrong.map(([k]) => k)).toEqual([]);
  });

  it('haben keine leeren Texte', () => {
    expect([...fde, ...fen].filter(([k, v]) => !v.trim() && !k.endsWith('colLayer')).map(([k]) => k)).toEqual([]);
  });
});

describe('t()', () => {
  it('setzt Platzhalter ein und wechselt die Sprache', () => {
    const before = getLang();
    setLang('de');
    expect(t('app.noIp', { name: 'PC0' })).toBe('PC0 hat keine IP-Adresse.');
    setLang('en');
    expect(t('app.noIp', { name: 'PC0' })).toBe('PC0 has no IP address.');
    setLang(before);
  });
});

describe('Englische Oberfläche', () => {
  it('Beispielaufgaben lassen sich auf Englisch erzeugen und lösen', async () => {
    setLang('en');
    // Neu laden, damit die Aufgaben mit englischen Gerätenamen und Texten entstehen
    const { vi } = await import('vitest');
    vi.resetModules();
    const i18n = await import('../src/i18n');
    i18n.setLang('en');
    const { EXAMPLE_TASKS } = await import('../src/task/examples');
    const { evaluate, score } = await import('../src/task/checker');
    expect(EXAMPLE_TASKS[0].task.title).toBe('1 · First network');
    for (const ex of EXAMPLE_TASKS) {
      const { points, max } = score(evaluate(ex.task.checks, ex.solution()));
      expect(points, ex.task.title).toBe(max);
    }
    i18n.setLang('de');
    setLang('de');
  });
});
