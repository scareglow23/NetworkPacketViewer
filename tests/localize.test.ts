// Standard-Webseiten werden beim Laden in die aktuelle Sprache übersetzt, eigene Seiten und Namen bleiben.
import { describe, expect, it } from 'vitest';
import { createDmzDemo, createExample, createIterativeDnsWebDemo, createDownloadDemo, dmzPage } from '../src/model/example';
import { localizeDefaults } from '../src/model/localize';
import { createDevice, defaultPage } from '../src/model/topology';
import { getLang, inLang } from '../src/i18n';

describe('Standardtexte übersetzen', () => {
  it('englisch angelegtes DMZ-Netz bekommt beim Laden die deutsche Seite', () => {
    expect(getLang()).toBe('de');
    const topo = inLang('en', createDmzDemo);
    const web = topo.devices.find((d) => d.type === 'server')!;
    const name = web.name;
    expect(web.services!.http.page).toContain('web server in the DMZ');
    localizeDefaults(topo);
    expect(web.services!.http.page).toBe(dmzPage());
    expect(web.services!.http.page).toContain('Webserver in der DMZ');
    expect(web.name).toBe(name); // Namen bleiben
  });

  it('Standardseite eines neuen Servers und Schulnetz-Seite', () => {
    const topo = inLang('en', createExample);
    const srv = inLang('en', () => createDevice('server', 0, 0, topo));
    topo.devices.push(srv);
    localizeDefaults(topo);
    expect(srv.services!.http.page).toBe(defaultPage());
    expect(topo.devices.filter((d) => d.services?.http.page.includes('Welcome'))).toHaveLength(0);
  });

  it('selbst geschriebene Seiten bleiben unverändert', () => {
    const topo = inLang('en', createDmzDemo);
    const web = topo.devices.find((d) => d.type === 'server')!;
    web.services!.http.page = '<h1>My own page</h1>';
    localizeDefaults(topo);
    expect(web.services!.http.page).toBe('<h1>My own page</h1>');
  });

  it('Notizen, Bereiche und Webseiten der Beispiele werden übersetzt, geänderte bleiben', () => {
    for (const build of [createIterativeDnsWebDemo, createDownloadDemo]) {
      const topo = inLang('en', build);
      const de = build();
      topo.notes![0].text += ' (eigene Ergänzung)';
      const own = topo.notes![0].text;
      localizeDefaults(topo);
      expect(topo.notes![0].text).toBe(own);
      expect(topo.notes!.slice(1).map((n) => n.text)).toEqual(de.notes!.slice(1).map((n) => n.text));
      expect(topo.devices.map((d) => d.services?.http.page)).toEqual(de.devices.map((d) => d.services?.http.page));
    }
  });
});
