// Aufgabenbereich: Schüleransicht mit Live-Checkliste, Editor für Lehrkräfte, Regel-Editor, Vorschläge.
import type { App } from './app';
import { h, select } from './dom';
import { openModal } from './modal';
import {
  answerKey,
  BOOLEAN_FIELDS,
  CHECK_TYPE_LABELS,
  CONFIG_FIELD_LABELS,
  describeCheck,
  findRef,
  newId,
  normalizeRefs,
  passwordHash,
  type AnswerCheck,
  type Check,
  type CheckType,
  type ConfigField,
  type Task,
  usesSelfTest,
} from '../model/task';
import { DEVICE_LABELS, DEVICE_TYPES, isEndDevice, type DeviceType, type Topology } from '../model/topology';
import { applySelfTests, cleanSnapshot, evaluate, score, suggestChecks, type CheckResult } from '../task/checker';
import { CATALOG_FOLDERS } from '../task/catalog';
import { t } from '../i18n';
import { PROTOS } from '../net/packets';

function defaultCheck(type: CheckType, topo: Topology, start?: Topology): Check {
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
    case 'packet':
      return { ...base, type, device: first, proto: 'ESP' };
    case 'answer':
      return { ...base, type, question: '', answers: '' };
    case 'clean':
      // Das Netz auf der Arbeitsfläche (die Lösung der Lehrkraft) ist die saubere Lösung
      return { ...base, type, ...cleanSnapshot(topo, start) };
  }
}

// ---------- Formular-Helfer ----------

function row(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, label), control);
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
    const key = JSON.stringify(this.app.topo) + JSON.stringify(task.checks) + `|${task.selfTest}|${this.app.userTests.length}`;
    if (key !== this.evalKey) {
      this.evalKey = key;
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.evaluateNow(), 300);
    }
  }

  evaluateNow(): CheckResult[] {
    const task = this.app.task;
    if (!task) return [];
    const results = evaluate(task.checks, this.app.topo);
    this.results = usesSelfTest(task) && this.app.taskMode === 'student' ? applySelfTests(results, this.app.userTests, this.app.topo, !!task.selfTest) : results;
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
    const collapse = h('button', { class: 'icon-btn', title: t('taskPanel.collapse'), onClick: () => this.app.setView({ taskPanel: false }) }, '⟨');
    if (taskMode === 'author') {
      this.head.replaceChildren(
        h('div', { class: 'task-top' }, h('span', { class: 'badge author' }, t('taskPanel.editorBadge')), collapse),
        ...this.authorForm(task),
      );
    } else {
      this.head.replaceChildren(
        h('div', { class: 'task-top' }, h('span', { class: 'badge' }, t('taskPanel.taskBadge')), collapse),
        this.folderNav() ?? h('span'),
        h('h2', { class: 'task-title' }, task.title),
        h('div', { class: 'task-text' }, task.text),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { class: 'primary', onClick: () => this.app.submitResult(), title: t('taskPanel.submitTitle') }, t('taskPanel.submit')),
          h('button', { onClick: () => this.app.restartTask(), title: t('taskPanel.restartTitle') }, t('taskPanel.restart')),
        ),
      );
    }
  }

  /** Aufgabenordner: Titel und alle Aufgaben zum Springen; die aktuelle ist hervorgehoben */
  private folderNav(): HTMLElement | null {
    const pos = this.app.folder;
    const folder = pos ? CATALOG_FOLDERS[pos.folder] : undefined;
    if (!pos || !folder) return null;
    return h(
      'div',
      { class: 'task-folder' },
      h('div', { class: 'task-folder-title' }, `📚 ${folder.title}`, h('span', { class: 'muted' }, t('taskPanel.folderPos', { n: pos.index + 1, total: folder.tasks.length }))),
      h(
        'ol',
        { class: 'task-steps' },
        ...folder.tasks.map((ex, i) =>
          h(
            'li',
            { class: [i === pos.index ? 'current' : '', this.app.folderTaskDone({ folder: pos.folder, index: i }) ? 'done' : ''].filter(Boolean).join(' ') },
            h('button', { onClick: () => i !== pos.index && this.app.loadFolderTask(pos.folder, i), title: ex.task.title }, ex.task.title),
          ),
        ),
      ),
    );
  }

  private nextInFolder(): { folder: number; index: number; title: string } | null {
    const pos = this.app.folder;
    const next = pos ? CATALOG_FOLDERS[pos.folder]?.tasks[pos.index + 1] : undefined;
    return pos && next ? { folder: pos.folder, index: pos.index + 1, title: next.task.title } : null;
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
    const solved = h('textarea', { rows: '3', spellcheck: 'true', placeholder: t('taskPanel.solvedTextPh') });
    solved.value = task.solvedText ?? '';
    solved.addEventListener('input', () => {
      task.solvedText = solved.value.trim() ? solved.value : undefined;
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
    const pw = h('input', { type: 'password', placeholder: locks.passwordHash ? t('taskPanel.pwSet') : t('taskPanel.optional'), autocomplete: 'new-password' });
    pw.addEventListener('change', () => {
      locks.passwordHash = passwordHash(pw.value, task.salt);
      app.saveTaskState();
      app.toast(pw.value ? t('taskPanel.pwSetToast') : t('taskPanel.pwRemovedToast'));
    });

    return [
      row(t('taskPanel.title'), title),
      row(t('taskPanel.text'), text),
      row(t('taskPanel.solvedText'), solved),
      h(
        'fieldset',
        {},
        h('legend', {}, t('taskPanel.start')),
        h('p', { class: 'muted' }, t('taskPanel.startInfo', { devices: task.start.devices.length, links: task.start.links.length })),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { onClick: () => app.setTaskStart(), title: t('taskPanel.setStartTitle') }, t('taskPanel.setStart')),
          h('button', { onClick: () => app.loadTaskStart(), title: t('taskPanel.showStartTitle') }, t('taskPanel.showStart')),
        ),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, t('taskPanel.checks')),
        h(
          'div',
          { class: 'task-actions' },
          h('button', { class: 'primary', onClick: () => this.editCheck(null) }, t('taskPanel.addCheck')),
          h('button', { onClick: () => this.suggest() }, t('taskPanel.suggestions')),
        ),
        lockCheck(t('taskPanel.selfTest'), !!task.selfTest, (v) => {
          task.selfTest = v || undefined;
          this.invalidate();
        }),
      ),
      h(
        'details',
        {},
        h('summary', {}, t('taskPanel.locks')),
        lockCheck(t('taskPanel.allowAdd'), locks.allowAdd, (v) => (locks.allowAdd = v)),
        lockCheck(t('taskPanel.allowDelete'), locks.allowDelete, (v) => (locks.allowDelete = v)),
        h('p', { class: 'muted' }, t('taskPanel.readonlyInfo')),
        readonlyList,
        row(t('taskPanel.teacherPw'), pw),
      ),
      h(
        'div',
        { class: 'task-actions' },
        h('button', { class: 'primary', onClick: () => app.exportTask(), title: t('taskPanel.exportTitle') }, t('taskPanel.export')),
        h('button', { onClick: () => app.testAsStudent(), title: t('taskPanel.testTitle') }, t('taskPanel.test')),
      ),
    ];
  }

  // ---------- Checkliste ----------

  /** Eingabefeld unter einer Antwortfeld-Regel; gespeichert wird beim Verlassen des Felds oder mit Enter */
  private answerField(c: AnswerCheck): HTMLElement {
    const key = answerKey(c);
    const last = [...this.app.userTests].reverse().find((x) => x.kind === 'answer' && x.from === key);
    const field = h('input', { type: 'text', class: 'answer-input', value: last?.target ?? '', spellcheck: 'false', placeholder: t('taskPanel.answerPlaceholder') }) as HTMLInputElement;
    const save = () => {
      if (field.value.trim() === (last?.target ?? '').trim()) return;
      this.app.engine.userTest({ kind: 'answer', from: key, target: field.value.trim(), ok: true });
    };
    field.addEventListener('change', save);
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
    });
    return field;
  }

  private renderChecklist(): void {
    const { task, taskMode } = this.app;
    if (!task) return;
    const author = taskMode === 'author';
    const { points, max } = score(this.results);
    const pct = max ? Math.round((points / max) * 100) : 0;
    // Teilaufgabe einer Sammlung gelöst? Dann bekommt sie in der Liste einen Haken
    if (!author && this.app.setFolderTaskDone(pct === 100 && max > 0)) this.renderStatic();
    const items = this.results.map((r, i) =>
      h(
        'li',
        { class: r.ok ? 'ok' : 'fail' },
        h('span', { class: 'mark' }, r.ok ? '✔' : '✘'),
        h(
          'div',
          { class: 'check-body' },
          h('div', {}, r.label),
          r.check.type === 'answer' && !author ? this.answerField(r.check) : null,
          h('div', { class: 'muted' }, r.detail),
          !r.ok && !r.untested && r.check.hint && !author ? h('div', { class: 'check-hint' }, `💡 ${r.check.hint}`) : null,
        ),
        h('span', { class: 'pts' }, t('app.pointsShort', { n: r.check.points })),
        author
          ? h(
              'span',
              { class: 'check-tools' },
              h('button', { class: 'icon-btn', title: t('taskPanel.edit'), onClick: () => this.editCheck(task.checks[i]) }, '✎'),
              h(
                'button',
                {
                  class: 'icon-btn',
                  title: t('taskPanel.delete'),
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
    const next = this.nextInFolder();
    const done =
      pct === 100 && max > 0 && !author
        ? h(
            'div',
            { class: 'task-done' },
            h('div', {}, t('taskPanel.allDone')),
            task.solvedText?.trim() ? h('div', { class: 'task-explain' }, task.solvedText.trim()) : null,
            next
              ? h('button', { class: 'primary', onClick: () => this.app.loadFolderTask(next.folder, next.index) }, t('taskPanel.nextTask', { title: next.title }))
              : this.app.folder && CATALOG_FOLDERS[this.app.folder.folder]?.tasks.length > 1
                ? h('div', { class: 'muted' }, t('taskPanel.folderDone'))
                : null,
          )
        : h('span');
    this.checklist.replaceChildren(
      h(
        'div',
        { class: 'progress-line' },
        h('span', {}, author ? t('taskPanel.checkAgainst') : t('taskPanel.progress')),
        h('b', {}, `${pct} %`),
        h('span', { class: 'muted' }, t('app.points', { points, max })),
      ),
      h('div', { class: 'progress' }, h('div', { class: 'bar' + (pct === 100 ? ' done' : ''), style: `width:${pct}%` })),
      task.selfTest ? h('p', { class: 'self-test-note' }, author ? t('taskPanel.selfTestAuthor') : t('taskPanel.selfTestNote')) : h('span'),
      h('ol', { class: 'checklist' }, ...items),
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
        h('div', {}, h('b', {}, t('taskPanel.rule')), describeCheck(draft, topo)),
        h('div', { class: res.ok ? 'ok' : 'fail' }, t('taskPanel.currently', { state: res.ok ? t('taskPanel.met') : t('taskPanel.notMet'), detail: res.detail })),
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
          t('taskPanel.kind'),
          select(
            (Object.keys(CHECK_TYPE_LABELS) as CheckType[]).map((ct) => [ct, CHECK_TYPE_LABELS[ct]]),
            d.type,
            (v) => {
              draft = { ...defaultCheck(v as CheckType, topo, task.start), points: d.points, hint: d.hint, label: d.label };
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
            row(t('taskPanel.fromPinger'), select(deviceOpts((ty) => isEndDevice(ty) || ty === 'router' || ty === 'l3switch'), toId(d.from), (v) => set('from', v))),
            row(t('taskPanel.toDevice'), select([['', t('taskPanel.ipBelow')], ...deviceOpts()], isDev ? toId(d.to) : '', (v) => { set('to', v); build(); })),
            isDev ? h('span') : row(t('taskPanel.orTarget'), input(d.to, (v) => set('to', v.trim()), t('taskPanel.egTarget'))),
            row(t('taskPanel.expectation'), expectSel(d.expect, t('taskPanel.reachable'), t('taskPanel.notReachable'))),
            row(t('taskPanel.testTool'), select([['ping', 'ping'], ['tracert', 'tracert']], d.tool ?? 'ping', (v) => set('tool', v === 'tracert' ? 'tracert' : undefined))),
          );
          break;
        }
        case 'dhcp':
          fields.push(
            row(t('taskPanel.host'), select(hostOpts(), toId(d.device), (v) => set('device', v))),
            row(t('taskPanel.inNetwork'), input(d.network, (v) => set('network', v.trim()), t('taskPanel.egNetwork'))),
          );
          break;
        case 'dns':
          fields.push(
            row(t('taskPanel.fromHost'), select(hostOpts(), toId(d.from), (v) => set('from', v))),
            row(t('taskPanel.name'), input(d.name, (v) => set('name', v.trim()))),
            row(t('taskPanel.expectedIp'), input(d.expectIp, (v) => set('expectIp', v.trim()))),
          );
          break;
        case 'http':
          fields.push(
            row(t('taskPanel.fromHost'), select(hostOpts(), toId(d.from), (v) => set('from', v))),
            row(t('taskPanel.address'), input(d.url, (v) => set('url', v.trim()))),
            row(t('taskPanel.mustContain'), input(d.contains, (v) => set('contains', v))),
            row(t('taskPanel.expectation'), expectSel(d.expect, t('taskPanel.loads'), t('taskPanel.notLoads'))),
          );
          break;
        case 'config': {
          const dev = findRef(topo, d.device);
          const fieldOpts = (Object.keys(CONFIG_FIELD_LABELS) as ConfigField[]).map((f): [string, string] => [f, CONFIG_FIELD_LABELS[f]]);
          const isBool = BOOLEAN_FIELDS.includes(d.field);
          fields.push(
            row(t('taskPanel.device'), select(deviceOpts(), toId(d.device), (v) => { set('device', v); build(); })),
            row(t('taskPanel.property'), select(fieldOpts, d.field, (v) => { set('field', v); set('value', BOOLEAN_FIELDS.includes(v as ConfigField) ? 'true' : ''); build(); })),
          );
          if ((d.field === 'ip' || d.field === 'mask' || d.field === 'dhcpRelay' || d.field === 'portVlan' || d.field === 'ip6') && dev) {
            fields.push(row(t('taskPanel.iface'), select(dev.ports.map((p, i): [string, string] => [String(i), p.name]), String(d.port), (v) => set('port', Number(v)))));
          }
          fields.push(
            isBool
              ? row(t('taskPanel.target'), select([['true', t('taskPanel.yesActive')], ['false', t('taskPanel.noOff')]], d.value || 'true', (v) => set('value', v)))
              : row(t('taskPanel.target'), input(d.value, (v) => set('value', v), d.field === 'dnsRecord' ? 'www.schule.lan 192.168.1.10' : '')),
          );
          break;
        }
        case 'devices':
          fields.push(
            row(t('taskPanel.deviceType'), select(DEVICE_TYPES.map((dt): [string, string] => [dt, DEVICE_LABELS[dt]]), d.deviceType, (v) => set('deviceType', v))),
            row(t('taskPanel.minCount'), input(String(d.min), (v) => set('min', Math.max(0, parseInt(v, 10) || 0)))),
          );
          break;
        case 'link':
          fields.push(
            row(t('taskPanel.deviceA'), select(deviceOpts(), toId(d.a), (v) => set('a', v))),
            row(t('taskPanel.deviceB'), select(deviceOpts(), toId(d.b), (v) => set('b', v))),
          );
          break;
        case 'answer':
          fields.push(
            row(t('taskPanel.question'), input(d.question, (v) => set('question', v))),
            row(t('taskPanel.answers'), input(d.answers, (v) => set('answers', v))),
            h('p', { class: 'muted' }, t('taskPanel.answerInfo')),
          );
          break;
        case 'packet':
          fields.push(
            row(t('taskPanel.atDevice'), select(deviceOpts(), toId(d.device), (v) => set('device', v))),
            row(t('taskPanel.protocol'), select(['ESP', ...PROTOS].map((p): [string, string] => [p, p === 'ESP' ? t('taskPanel.espProto') : p]), d.proto, (v) => set('proto', v))),
            h('p', { class: 'muted' }, t('taskPanel.packetInfo')),
          );
          break;
        case 'clean':
          fields.push(
            h('p', { class: 'muted' }, t('taskPanel.cleanInfo')),
            h('button', { type: 'button', onClick: () => { Object.assign(d, cleanSnapshot(topo, task.start)); updatePreview(); } }, t('taskPanel.cleanTake')),
          );
          break;
      }
      fields.push(
        h(
          'div',
          { class: 'grid2' },
          row(t('taskPanel.points'), input(String(d.points), (v) => set('points', Math.max(1, parseInt(v, 10) || 1)))),
          row(t('taskPanel.hint'), input(d.hint ?? '', (v) => set('hint', v))),
        ),
        row(t('taskPanel.label'), input(d.label ?? '', (v) => set('label', v), t('taskPanel.labelPh'))),
      );
      // Einzelne Regel „selbst testen“ (wenn nicht ohnehin die ganze Aufgabe es verlangt)
      if ((d.type === 'ping' || d.type === 'http' || d.type === 'dns') && !app.task?.selfTest) {
        const box = h('input', { type: 'checkbox', checked: !!d.selfTest });
        box.addEventListener('change', () => set('selfTest', box.checked || undefined));
        fields.push(h('label', { class: 'check' }, box, ` ${t('taskPanel.checkSelfTest')}`));
      }
      form.replaceChildren(...fields);
      updatePreview();
    };
    build();

    openModal(
      existing ? t('taskPanel.editCheck') : t('taskPanel.newCheck'),
      [form, preview],
      [
        { label: t('common.cancel') },
        {
          label: t('common.apply'),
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
      app.toast(t('taskPanel.noSuggestions'));
      return;
    }
    const chosen = new Set(sugg.map((c) => c.id));
    const boxes = sugg.map((c) => {
      const i = h('input', { type: 'checkbox', checked: true });
      i.addEventListener('change', () => (i.checked ? chosen.add(c.id) : chosen.delete(c.id)));
      return { i, el: h('label', { class: 'check sugg' }, i, ` ${describeCheck(c, topo)}`, h('span', { class: 'muted' }, t('taskPanel.pointsParen', { n: c.points }))) };
    });
    const all = (v: boolean) => boxes.forEach((b, k) => {
      b.i.checked = v;
      if (v) chosen.add(sugg[k].id);
      else chosen.delete(sugg[k].id);
    });
    openModal(
      t('taskPanel.suggestTitle'),
      [
        h('p', { class: 'muted' }, t('taskPanel.suggestInfo')),
        h('div', { class: 'task-actions' }, h('button', { onClick: () => all(true) }, t('taskPanel.all')), h('button', { onClick: () => all(false) }, t('taskPanel.none'))),
        h('div', { class: 'sugg-list' }, ...boxes.map((b) => b.el)),
      ],
      [
        { label: t('common.cancel') },
        {
          label: t('common.apply'),
          primary: true,
          onClick: () => {
            const add = sugg.filter((c) => chosen.has(c.id)).map((c) => normalizeRefs(c, task, topo));
            task.checks.push(...add);
            app.saveTaskState();
            this.update();
            app.toast(t('taskPanel.added', { n: add.length }));
          },
        },
      ],
      true,
    );
  }
}
