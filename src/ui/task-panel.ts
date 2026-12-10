// Aufgabenbereich: Schüleransicht mit Live-Checkliste, Editor für Lehrkräfte, Regel-Editor, Vorschläge.
import type { App } from './app';
import { h } from './dom';
import { openModal } from './modal';
import {
  BOOLEAN_FIELDS,
  CHECK_TYPE_LABELS,
  CONFIG_FIELD_LABELS,
  describeCheck,
  findRef,
  newId,
  normalizeRefs,
  passwordHash,
  type Check,
  type CheckType,
  type ConfigField,
  type Task,
} from '../model/task';
import { DEVICE_LABELS, DEVICE_TYPES, isEndDevice, type DeviceType, type Topology } from '../model/topology';
import { evaluate, score, suggestChecks, type CheckResult } from '../task/checker';

function defaultCheck(type: CheckType, topo: Topology): Check {
  const hosts = topo.devices.filter((d) => isEndDevice(d.type));
  const first = hosts[0]?.id ?? topo.devices[0]?.id ?? '';
  const second = hosts[1]?.id ?? topo.devices[1]?.id ?? first;
  const base = { id: newId(), points: 1, hint: '' };
  switch (type) {
    case 'ping':
      return { ...base, type, from: first, to: second, expect: true };
    case 'dhcp':
      return { ...base, type, device: first, network: '' };
    case 'dns':
      return { ...base, type, from: first, name: '', expectIp: '' };
    case 'http':
      return { ...base, type, from: first, url: '', contains: '', expect: true };
    case 'config':
      return { ...base, type, device: first, field: 'ip', port: 0, value: '' };
    case 'devices':
      return { ...base, type, deviceType: 'pc', min: 1 };
    case 'link':
      return { ...base, type, a: first, b: second };
  }
}

// ---------- Formular-Helfer ----------

function row(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, label), control);
}

function select(options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

function input(value: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const i = h('input', { type: 'text', value, placeholder, spellcheck: 'false' });
  i.addEventListener('input', () => onChange(i.value));
  return i;
}

// ---------- Panel ----------

export class TaskPanel {
  results: CheckResult[] = [];
  private evalKey = '';
  private timer = 0;
  private staticKey = '';
  private readonly head: HTMLElement;
  private readonly checklist: HTMLElement;

  constructor(
    private readonly app: App,
    private readonly el: HTMLElement,
  ) {
    this.head = h('div', { class: 'task-static' });
    this.checklist = h('div', { class: 'task-checks' });
    el.append(this.head, this.checklist);
  }

  /** Bei jeder Änderung aufrufen: zeigt/versteckt das Panel, startet bei Bedarf die Live-Prüfung. */
  update(): void {
    const { task, taskMode } = this.app;
    this.el.hidden = !task || !this.app.view.taskPanel;
    if (!task) {
      this.staticKey = '';
      return;
    }
    const sKey = `${taskMode}|${task.title}|${task.start.devices.length}|${this.app.topo.devices.map((d) => d.id + d.name).join()}`;
    if (sKey !== this.staticKey) {
      this.staticKey = sKey;
      this.renderStatic();
    }
    const key = JSON.stringify(this.app.topo) + JSON.stringify(task.checks);
    if (key !== this.evalKey) {
      this.evalKey = key;
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.evaluateNow(), 300);
    }
  }

  evaluateNow(): CheckResult[] {
    const task = this.app.task;
    if (!task) return [];
    this.results = evaluate(task.checks, this.app.topo);
    this.renderChecklist();
    return this.results;
  }

  /** Erzwingt den Neuaufbau (z. B. nach Moduswechsel). */
  invalidate(): void {
    this.staticKey = '';
    this.evalKey = '';
    this.update();
  }

  // ---------- statischer Teil ----------

  private renderStatic(): void {
    const { task, taskMode } = this.app;
    if (!task) return;
    const collapse = h('button', { class: 'icon-btn', title: 'Aufgabenbereich einklappen (A)', onClick: () => this.app.setView({ taskPanel: false }) }, '⟨');
    if (taskMode === 'author') {
      this.head.replaceChildren(
        h('div', { class: 'task-top' }, h('span', { class: 'badge author' }, 'Aufgaben-Editor'), collapse),
        ...this.authorForm(task),
      );
    } else {
      this.head.replaceChildren(
        h('div', { class: 'task-top' }, h('span', { class: 'badge' }, 'Aufgabe'), collapse),
        h('h2', { class: 'task-title' }, task.title),
        h('div', { class: 'task-text' }, task.text),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { class: 'primary', onClick: () => this.app.submitResult(), title: 'Ergebnis als Datei speichern und abgeben' }, '📤 Ergebnis abgeben'),
          h('button', { onClick: () => this.app.restartTask(), title: 'Mit dem Startnetz von vorn beginnen' }, '↺ Neu beginnen'),
        ),
      );
    }
  }

  private authorForm(task: Task): HTMLElement[] {
    const app = this.app;
    const title = input(task.title, (v) => {
      task.title = v;
      app.saveTaskState();
    });
    const text = h('textarea', { rows: '7', spellcheck: 'true' });
    text.value = task.text;
    text.addEventListener('input', () => {
      task.text = text.value;
      app.saveTaskState();
    });

    const locks = task.locks;
    const lockCheck = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
      const i = h('input', { type: 'checkbox', checked });
      i.addEventListener('change', () => {
        onChange(i.checked);
        app.saveTaskState();
      });
      return h('label', { class: 'check' }, i, ` ${label}`);
    };
    const readonlyList = h(
      'div',
      { class: 'lock-list' },
      ...task.start.devices.map((d) =>
        lockCheck(d.name, locks.readonly.includes(d.id), (v) => {
          locks.readonly = v ? [...locks.readonly, d.id] : locks.readonly.filter((x) => x !== d.id);
        }),
      ),
    );
    const pw = h('input', { type: 'password', placeholder: locks.passwordHash ? '(gesetzt – neu eingeben zum Ändern)' : 'optional', autocomplete: 'new-password' });
    pw.addEventListener('change', () => {
      locks.passwordHash = passwordHash(pw.value, task.salt);
      app.saveTaskState();
      app.toast(pw.value ? 'Lehrer-Passwort gesetzt.' : 'Lehrer-Passwort entfernt.');
    });

    return [
      row('Titel', title),
      row('Aufgabentext für Schüler', text),
      h(
        'fieldset',
        {},
        h('legend', {}, 'Startnetz'),
        h('p', { class: 'muted' }, `${task.start.devices.length} Geräte, ${task.start.links.length} Kabel. Damit beginnen die Schüler.`),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { onClick: () => app.setTaskStart(), title: 'Das Netz auf der Arbeitsfläche wird zum Startnetz' }, '📌 Aktuelles Netz als Start'),
          h('button', { onClick: () => app.loadTaskStart(), title: 'Startnetz auf die Arbeitsfläche laden' }, 'Start anzeigen'),
        ),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, 'Prüfregeln'),
        h('p', { class: 'muted' }, 'Tipp: Baue die Lösung auf der Arbeitsfläche und lass dir Regeln vorschlagen. Die Checkliste unten prüft live gegen die Arbeitsfläche.'),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { class: 'primary', onClick: () => this.editCheck(null) }, '+ Regel'),
          h('button', { onClick: () => this.suggest() }, '💡 Vorschläge'),
        ),
      ),
      h(
        'details',
        {},
        h('summary', {}, 'Sperren & Passwort'),
        lockCheck('Schüler dürfen Geräte hinzufügen', locks.allowAdd, (v) => (locks.allowAdd = v)),
        lockCheck('Schüler dürfen Geräte des Startnetzes löschen', locks.allowDelete, (v) => (locks.allowDelete = v)),
        h('p', { class: 'muted' }, 'Schreibgeschützte Geräte (Konfiguration nicht änderbar, nicht löschbar):'),
        readonlyList,
        row('Lehrer-Passwort zum Bearbeiten', pw),
      ),
      h(
        'div',
        { class: 'task-actions' },
        h('button', { class: 'primary', onClick: () => app.exportTask(), title: 'Aufgabe ohne Lösung als .pva-Datei speichern' }, '📤 Für Schüler exportieren'),
        h('button', { onClick: () => app.testAsStudent(), title: 'Schüleransicht ausprobieren (zurück über Aufgabe → bearbeiten)' }, '👁 Als Schüler testen'),
      ),
    ];
  }

  // ---------- Checkliste ----------

  private renderChecklist(): void {
    const { task, taskMode } = this.app;
    if (!task) return;
    const author = taskMode === 'author';
    const { points, max } = score(this.results);
    const pct = max ? Math.round((points / max) * 100) : 0;
    const items = this.results.map((r, i) =>
      h(
        'li',
        { class: r.ok ? 'ok' : 'fail' },
        h('span', { class: 'mark' }, r.ok ? '✔' : '✘'),
        h(
          'div',
          { class: 'check-body' },
          h('div', {}, r.label),
          h('div', { class: 'muted' }, r.detail),
          !r.ok && r.check.hint && !author ? h('div', { class: 'check-hint' }, `💡 ${r.check.hint}`) : null,
        ),
        h('span', { class: 'pts' }, `${r.check.points} P.`),
        author
          ? h(
              'span',
              { class: 'check-tools' },
              h('button', { class: 'icon-btn', title: 'Bearbeiten', onClick: () => this.editCheck(task.checks[i]) }, '✎'),
              h(
                'button',
                {
                  class: 'icon-btn',
                  title: 'Löschen',
                  onClick: () => {
                    task.checks = task.checks.filter((c) => c.id !== r.check.id);
                    this.app.saveTaskState();
                    this.update();
                  },
                },
                '🗑',
              ),
            )
          : null,
      ),
    );
    const done = pct === 100 && max > 0 && !author ? h('p', { class: 'task-done' }, '🎉 Alle Anforderungen erfüllt!') : h('span');
    this.checklist.replaceChildren(
      h(
        'div',
        { class: 'progress-line' },
        h('span', {}, author ? 'Prüfung gegen die Arbeitsfläche' : 'Fertigstellung'),
        h('b', {}, `${pct} %`),
        h('span', { class: 'muted' }, `${points} / ${max} Punkte`),
      ),
      h('div', { class: 'progress' }, h('div', { class: 'bar' + (pct === 100 ? ' done' : ''), style: `width:${pct}%` })),
      items.length ? h('ol', { class: 'checklist' }, ...items) : h('p', { class: 'muted' }, 'Noch keine Prüfregeln.'),
      done,
    );
  }

  // ---------- Regel-Editor ----------

  editCheck(existing: Check | null): void {
    const app = this.app;
    const task = app.task;
    if (!task) return;
    const topo = app.topo;
    let draft: Check = existing ? structuredClone(existing) : defaultCheck('ping', topo);
    // Gerätereferenzen auf IDs der Arbeitsfläche abbilden, damit die Auswahllisten passen
    const toId = (ref: string) => findRef(topo, ref)?.id ?? ref;
    const deviceOpts = (filter?: (t: DeviceType) => boolean): [string, string][] =>
      topo.devices.filter((d) => !filter || filter(d.type)).map((d) => [d.id, `${d.name} (${DEVICE_LABELS[d.type]})`]);
    const hostOpts = () => deviceOpts(isEndDevice);
    const form = h('div', { class: 'check-form' });
    const preview = h('div', { class: 'check-preview' });

    const updatePreview = () => {
      const res = evaluate([draft], topo)[0];
      preview.replaceChildren(
        h('div', {}, h('b', {}, 'Regel: '), describeCheck(draft, topo)),
        h('div', { class: res.ok ? 'ok' : 'fail' }, `Auf der Arbeitsfläche aktuell: ${res.ok ? '✔ erfüllt' : '✘ nicht erfüllt'} (${res.detail})`),
      );
    };

    const build = () => {
      const d = draft;
      const set = <K extends string>(k: K, v: unknown) => {
        (d as unknown as Record<string, unknown>)[k] = v;
        updatePreview();
      };
      const fields: HTMLElement[] = [
        row(
          'Art der Prüfung',
          select(
            (Object.keys(CHECK_TYPE_LABELS) as CheckType[]).map((t) => [t, CHECK_TYPE_LABELS[t]]),
            d.type,
            (v) => {
              draft = { ...defaultCheck(v as CheckType, topo), points: d.points, hint: d.hint };
              build();
            },
          ),
        ),
      ];
      const expectSel = (val: boolean, yes: string, no: string) => select([['true', yes], ['false', no]], String(val), (v) => set('expect', v === 'true'));
      switch (d.type) {
        case 'ping': {
          const isDev = !!findRef(topo, d.to);
          fields.push(
            row('Von (Endgerät)', select(hostOpts(), toId(d.from), (v) => set('from', v))),
            row('Ziel (Gerät)', select([['', '– IP-Adresse/Name unten –'], ...deviceOpts()], isDev ? toId(d.to) : '', (v) => { set('to', v); build(); })),
            isDev ? h('span') : row('… oder Ziel als IP-Adresse / Hostname', input(d.to, (v) => set('to', v.trim()), 'z. B. 8.8.8.8 oder www.example.com')),
            row('Erwartung', expectSel(d.expect, 'erreichbar', 'NICHT erreichbar (z. B. Gastnetz)')),
          );
          break;
        }
        case 'dhcp':
          fields.push(
            row('Endgerät', select(hostOpts(), toId(d.device), (v) => set('device', v))),
            row('Adresse muss im Netz liegen (CIDR, optional)', input(d.network, (v) => set('network', v.trim()), 'z. B. 192.168.1.0/24')),
          );
          break;
        case 'dns':
          fields.push(
            row('Von (Endgerät)', select(hostOpts(), toId(d.from), (v) => set('from', v))),
            row('Name', input(d.name, (v) => set('name', v.trim()), 'www.schule.lan')),
            row('Erwartete IP (optional)', input(d.expectIp, (v) => set('expectIp', v.trim()))),
          );
          break;
        case 'http':
          fields.push(
            row('Von (Endgerät)', select(hostOpts(), toId(d.from), (v) => set('from', v))),
            row('Adresse', input(d.url, (v) => set('url', v.trim()), 'www.schule.lan')),
            row('Seite muss enthalten (optional)', input(d.contains, (v) => set('contains', v))),
            row('Erwartung', expectSel(d.expect, 'Seite lädt', 'Seite lädt NICHT')),
          );
          break;
        case 'config': {
          const dev = findRef(topo, d.device);
          const fieldOpts = (Object.keys(CONFIG_FIELD_LABELS) as ConfigField[]).map((f): [string, string] => [f, CONFIG_FIELD_LABELS[f]]);
          const isBool = BOOLEAN_FIELDS.includes(d.field);
          fields.push(
            row('Gerät', select(deviceOpts(), toId(d.device), (v) => { set('device', v); build(); })),
            row('Eigenschaft', select(fieldOpts, d.field, (v) => { set('field', v); set('value', BOOLEAN_FIELDS.includes(v as ConfigField) ? 'true' : ''); build(); })),
          );
          if ((d.field === 'ip' || d.field === 'mask' || d.field === 'dhcpRelay') && dev) {
            fields.push(row('Schnittstelle', select(dev.ports.map((p, i): [string, string] => [String(i), p.name]), String(d.port), (v) => set('port', Number(v)))));
          }
          fields.push(
            isBool
              ? row('Soll-Wert', select([['true', 'ja / aktiv'], ['false', 'nein / aus']], d.value || 'true', (v) => set('value', v)))
              : row('Soll-Wert', input(d.value, (v) => set('value', v), d.field === 'dnsRecord' ? 'www.schule.lan 192.168.1.10' : '')),
          );
          break;
        }
        case 'devices':
          fields.push(
            row('Gerätetyp', select(DEVICE_TYPES.map((t): [string, string] => [t, DEVICE_LABELS[t]]), d.deviceType, (v) => set('deviceType', v))),
            row('Mindestanzahl', input(String(d.min), (v) => set('min', Math.max(0, parseInt(v, 10) || 0)))),
          );
          break;
        case 'link':
          fields.push(
            row('Gerät A', select(deviceOpts(), toId(d.a), (v) => set('a', v))),
            row('Gerät B', select(deviceOpts(), toId(d.b), (v) => set('b', v))),
          );
          break;
      }
      fields.push(
        h(
          'div',
          { class: 'grid2' },
          row('Punkte', input(String(d.points), (v) => set('points', Math.max(1, parseInt(v, 10) || 1)))),
          row('Hinweis für Schüler bei Fehler (optional)', input(d.hint ?? '', (v) => set('hint', v))),
        ),
      );
      form.replaceChildren(...fields);
      updatePreview();
    };
    build();

    openModal(
      existing ? 'Prüfregel bearbeiten' : 'Neue Prüfregel',
      [form, preview],
      [
        { label: 'Abbrechen' },
        {
          label: 'Übernehmen',
          primary: true,
          onClick: () => {
            const c = normalizeRefs(draft, task, topo);
            if (existing) task.checks = task.checks.map((x) => (x.id === existing.id ? c : x));
            else task.checks.push(c);
            app.saveTaskState();
            this.update();
          },
        },
      ],
    );
  }

  // ---------- Vorschläge ----------

  suggest(): void {
    const app = this.app;
    const task = app.task;
    if (!task) return;
    const topo = app.topo;
    const existing = new Set(task.checks.map((c) => describeCheck(c, topo)));
    const sugg = suggestChecks(topo).filter((c) => !existing.has(describeCheck(c, topo)));
    if (!sugg.length) {
      app.toast('Keine weiteren Vorschläge – baue zuerst die Lösung auf der Arbeitsfläche.');
      return;
    }
    const chosen = new Set(sugg.map((c) => c.id));
    const boxes = sugg.map((c) => {
      const i = h('input', { type: 'checkbox', checked: true });
      i.addEventListener('change', () => (i.checked ? chosen.add(c.id) : chosen.delete(c.id)));
      return { i, el: h('label', { class: 'check sugg' }, i, ` ${describeCheck(c, topo)}`, h('span', { class: 'muted' }, `  (${c.points} P.)`)) };
    });
    const all = (v: boolean) => boxes.forEach((b, k) => {
      b.i.checked = v;
      if (v) chosen.add(sugg[k].id);
      else chosen.delete(sugg[k].id);
    });
    openModal(
      'Vorschläge aus dem aktuellen Netz',
      [
        h('p', { class: 'muted' }, 'Diese Regeln sind auf der Arbeitsfläche erfüllt. Wähle aus, was die Schüler erreichen sollen.'),
        h('div', { class: 'task-actions' }, h('button', { onClick: () => all(true) }, 'Alle'), h('button', { onClick: () => all(false) }, 'Keine')),
        h('div', { class: 'sugg-list' }, ...boxes.map((b) => b.el)),
      ],
      [
        { label: 'Abbrechen' },
        {
          label: 'Übernehmen',
          primary: true,
          onClick: () => {
            const add = sugg.filter((c) => chosen.has(c.id)).map((c) => normalizeRefs(c, task, topo));
            task.checks.push(...add);
            app.saveTaskState();
            this.update();
            app.toast(`${add.length} Regel(n) übernommen.`);
          },
        },
      ],
      true,
    );
  }
}
