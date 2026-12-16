// Sprachwechsel bei geöffneter Aufgabe: Texte kommen in der neuen Sprache, der Rest bleibt
import { describe, expect, it } from 'vitest';
import { inLang } from '../src/i18n';
import { retranslateTask } from '../src/model/task';
import { dhcpStepsFolder } from '../src/task/folders';

describe('retranslateTask', () => {
  it('übernimmt Titel, Text und Hinweise der anderen Sprache, behält Regeln und Prüfsummen-Basis', () => {
    const de = inLang('de', () => dhcpStepsFolder()).tasks[0].task;
    const en = inLang('en', () => dhcpStepsFolder()).tasks[0].task;
    const saved = structuredClone(de);
    retranslateTask(saved, en);
    expect(saved.title).toBe(en.title);
    expect(saved.text).toBe(en.text);
    expect(saved.checks.map((c) => c.hint)).toEqual(en.checks.map((c) => c.hint));
    expect(saved.title).not.toBe(de.title);
    expect(saved.salt).toBe(de.salt);
    expect(saved.checks.map((c) => c.id)).toEqual(de.checks.map((c) => c.id));
  });

  it('lässt die Aufgabe unverändert, wenn die Regeln nicht mehr zusammenpassen', () => {
    const de = inLang('de', () => dhcpStepsFolder()).tasks[0].task;
    const other = inLang('en', () => dhcpStepsFolder()).tasks[2].task;
    const saved = structuredClone(de);
    retranslateTask(saved, other);
    expect(saved).toEqual(de);
  });
});
