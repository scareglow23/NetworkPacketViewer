// Seitenleiste: Echtzeit-/Simulationsmodus, Steuerung, Ereignisliste (einfach/Detail) mit Protokollfiltern.
import type { App } from './app';
import { h } from './dom';
import { FILTER_PROTOS, frameColor, IPV6_PROTOS, PROTO_COLORS, type Proto } from '../net/packets';
import type { LogEntry } from '../sim/engine';
import { inbound, LAYER_NAMES } from './osi';

export class SimPanel {
  private readonly modeRt: HTMLButtonElement;
  private readonly modeSim: HTMLButtonElement;
  private readonly simControls: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly timeEl: HTMLElement;
  private readonly logWrap: HTMLElement;
  private readonly logBody: HTMLElement;
  private readonly logHeadRow: HTMLElement;
  private readonly filtersEl: HTMLElement;
  private readonly filterBtns = new Map<Proto, HTMLButtonElement>();
  private readonly detailBtn: HTMLButtonElement;
  private readonly simpleBtn: HTMLButtonElement;
  private readonly maxBtn: HTMLButtonElement;
  private allBtn!: HTMLButtonElement;

  /** Sind alle (sichtbaren) Protokolle eingeschaltet? */
  private allOn(): boolean {
    return [...this.filterBtns.keys()].filter((p) => !this.filterBtns.get(p)!.hidden).every((p) => this.app.filters.has(p));
  }
  private readonly logSection: HTMLElement;
  private readonly logHead: HTMLButtonElement;
  private logKey = '';
  /** Schicht, bis zu der der Empfänger ausgepackt hat – je Ereignis einmal berechnet (Zustand zum Zeitpunkt des Empfangs) */
  private layerCache = new Map<number, { layer: number; verdict: string }>();
  /** Ereignisliste vergrößert (schwebend über der Arbeitsfläche) */
  private maximized = false;

  constructor(
    private readonly app: App,
    el: HTMLElement,
  ) {
    this.modeRt = h('button', { onClick: () => app.setMode('realtime') }, '⏱ Echtzeit');
    this.modeSim = h('button', { onClick: () => app.setMode('simulation') }, '🔍 Simulation');
    this.playBtn = h('button', { onClick: () => app.togglePlay() }, '▶ Abspielen');
    const stepBtn = h('button', { onClick: () => app.step(), title: 'Einen Schritt weiter (Leertaste)' }, '⏭ Schritt');
    const speed = h('input', {
      type: 'range',
      min: '0.25',
      max: '4',
      step: '0.25',
      value: String(app.speed),
      title: 'Abspielgeschwindigkeit',
    });
    speed.addEventListener('input', () => {
      app.speed = Number(speed.value);
    });
    this.simControls = h('div', { class: 'sim-controls' }, this.playBtn, stepBtn, h('label', { class: 'speed' }, 'Tempo ', speed));
    this.timeEl = h('div', { class: 'muted' });
    const resetBtn = h(
      'button',
      {
        onClick: () => app.resetSim(),
        title: 'Laufende Pakete abbrechen, ARP-, MAC-, NAT- und DHCP-Tabellen sowie Ereignisliste leeren',
      },
      '↺ Alles zurücksetzen',
    );

    // Protokollfilter als Umschalt-Knöpfe
    this.filtersEl = h(
      'div',
      { class: 'filters', title: 'Nur eingeschaltete Protokolle werden animiert und in der Ereignisliste gezeigt' },
      ...FILTER_PROTOS.map((p) => {
        const b = h(
          'button',
          { class: 'proto-toggle', style: `--pc:${PROTO_COLORS[p]}`, onClick: () => app.setFilter(p, !app.filters.has(p)) },
          h('span', { class: 'dot' }),
          p,
        ) as HTMLButtonElement;
        this.filterBtns.set(p, b);
        return b;
      }),
      h(
        'span',
        { class: 'filter-all' },
        (this.allBtn = h('button', { class: 'proto-toggle all-toggle active', title: 'Alle Protokolle ein- bzw. ausschalten', onClick: () => app.setAllFilters(!this.allOn()) }, 'Alle') as HTMLButtonElement),
      ),
    );

    this.logBody = h('tbody');
    this.logHeadRow = h('tr');
    this.logWrap = h('div', { class: 'log' }, h('table', {}, h('thead', {}, this.logHeadRow), this.logBody));

    const setSimple = (v: boolean) => {
      app.setView({ logSimple: v });
      this.logKey = '';
      this.render();
    };
    this.simpleBtn = h('button', { onClick: () => setSimple(true), title: 'Nur Ergebnisse: Ping erfolgreich, DHCP-Adresse erhalten, Webseite geladen …' }, 'Einfach') as HTMLButtonElement;
    this.detailBtn = h('button', { onClick: () => setSimple(false), title: 'Jedes einzelne Paket mit Protokollfiltern' }, 'Detail') as HTMLButtonElement;
    this.maxBtn = h('button', { class: 'mini-btn log-max-btn', onClick: () => this.toggleMax() }) as HTMLButtonElement;

    this.logSection = h(
      'div',
      { class: 'section grow log-section' },
      h('div', { class: 'log-toolbar' }, h('span', { class: 'seg-toggle' }, this.simpleBtn, this.detailBtn), this.maxBtn),
      this.filtersEl,
      this.logWrap,
    );
    this.logHead = h('button', { class: 'section-head', onClick: () => app.setView({ logOpen: !app.view.logOpen }) });

    el.append(
      h('div', { class: 'segmented' }, this.modeRt, this.modeSim),
      this.simControls,
      h('div', { class: 'sim-row' }, this.timeEl, resetBtn),
      this.logHead,
      this.logSection,
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.maximized) this.toggleMax();
    });
  }

  private toggleMax(): void {
    this.maximized = !this.maximized;
    this.logSection.classList.toggle('maximized', this.maximized);
    this.logKey = '';
    this.render();
  }

  render(): void {
    const app = this.app;
    const sim = app.mode === 'simulation';
    this.modeRt.classList.toggle('active', !sim);
    this.modeSim.classList.toggle('active', sim);
    this.simControls.hidden = !sim;
    this.playBtn.textContent = app.playing ? '⏸ Pause' : '▶ Abspielen';
    this.timeEl.textContent = `Zeit: ${app.engine.time}  ·  unterwegs: ${app.engine.inFlight().length} Paket(e)`;
    const simple = !!app.view.logSimple;
    this.simpleBtn.classList.toggle('active', simple);
    this.detailBtn.classList.toggle('active', !simple);

    // Beschriftung zeigt, was ein Klick bewirkt: alle an → „Keine“, sonst → „Alle“
    queueMicrotask(() => {
      const on = this.allOn();
      this.allBtn.textContent = on ? 'Keine' : 'Alle';
      this.allBtn.title = on ? 'Alle Protokolle ausschalten' : 'Alle Protokolle einschalten';
    });
    for (const [p, b] of this.filterBtns) {
      b.classList.toggle('active', app.filters.has(p));
      // ICMPv6/NDP/DHCPv6 nur anzeigen, wenn IPv6 im Netz eingeschaltet ist
      b.hidden = IPV6_PROTOS.includes(p) && !app.topo.ipv6;
    }
    this.maxBtn.textContent = this.maximized ? '✕ Verkleinern' : '⤢ Vergrößern';
    this.maxBtn.title = this.maximized ? 'Ereignisliste wieder in die Seitenleiste (Esc)' : 'Ereignisliste groß anzeigen';
    const { logOpen } = app.view;
    this.logHead.textContent = `${logOpen ? '▾' : '▸'} Ereignisliste`;
    this.logSection.hidden = !logOpen && !this.maximized;
    this.renderLog();
  }

  private renderLog(): void {
    const app = this.app;
    const log = app.engine.log;
    const simple = !!app.view.logSimple;
    const key = `${simple}:${log.length}:${log[log.length - 1]?.id ?? 0}:${[...app.filters].join(',')}:${app.selected?.logId ?? ''}`;
    if (key === this.logKey) return;
    this.logKey = key;
    const atBottom = this.logWrap.scrollTop + this.logWrap.clientHeight >= this.logWrap.scrollHeight - 8;
    if (simple) {
      // Einfach: nur Ergebnisse (Ping erfolgreich, Adresse erhalten, Webseite geladen …) und Warnungen
      this.logHeadRow.replaceChildren(h('th', {}, 'Zeit'), h('th', {}, 'Gerät'), h('th', {}, 'Ergebnis'));
      const rows = log
        .filter((e) => e.result && (!e.proto || app.filters.has(e.proto)))
        .slice(-250)
        .map((e) =>
          h(
            'tr',
            { class: `result ${e.result === 'ok' ? 'ok' : e.result === 'fail' ? 'fail' : 'info'}` },
            h('td', { class: 'mono' }, String(e.time)),
            h('td', {}, e.at),
            h('td', {}, h('span', { class: 'res-icon' }, e.result === 'ok' ? '✓' : e.result === 'fail' ? '✗' : '⚠'), ' ', e.info),
          ),
        );
      this.logBody.replaceChildren(...rows);
      if (atBottom) this.logWrap.scrollTop = this.logWrap.scrollHeight;
      return;
    }
    this.logHeadRow.replaceChildren(
      h('th', {}, 'Zeit'),
      h('th', {}, 'Von → Bei'),
      h('th', { class: 'layer-col', title: 'Bis zu welcher OSI-Schicht der Empfänger ausgepackt hat' }, 'S'),
      h('th', {}, 'Ereignis'),
    );
    // Gleiche Frames, die zur selben Zeit vom selben Gerät an mehrere Empfänger gehen (Fluten),
    // werden zu einer Zeile zusammengefasst – sonst verdrängen die Kopien den eigentlichen Ablauf.
    const groups: { e: LogEntry; members: LogEntry[] }[] = [];
    for (const e of log.filter((x) => !x.result && (!x.proto || app.filters.has(x.proto)))) {
      const g = groups[groups.length - 1];
      if (g && e.frame && g.e.frame && g.e.time === e.time && g.e.from === e.from && g.e.info === e.info) {
        g.members.push(e);
      } else {
        groups.push({ e, members: [e] });
      }
    }
    const rows = groups.slice(-250).map(({ e, members }) => {
      const ids = members.map((m) => m.id);
      const selected = !!app.selected?.logId && ids.includes(app.selected.logId) && !!e.frame;
      // Empfänger, die den Frame verworfen haben, werden durchgestrichen
      const dropped = members.filter((m) => m.dropped);
      const allDropped = dropped.length === members.length && dropped.length > 0;
      const receivers = members.map((m) => (m.dropped ? h('s', { class: 'drop-name', title: `verworfen: ${m.dropped}` }, m.at) : h('span', {}, m.at)));
      const toCell: (Node | string)[] = [];
      receivers.forEach((r, i) => {
        if (i) toCell.push(', ');
        toCell.push(r);
      });
      const toText = members.map((m) => m.at).join(', ');
      const tr = h(
        'tr',
        { class: (e.frame ? '' : 'note') + (selected ? ' sel' : '') + (allDropped ? ' dropped' : '') },
        h('td', { class: 'mono' }, String(e.time)),
        h(
          'td',
          {},
          e.from ? `${e.from} → ` : '',
          ...(e.from ? toCell : [e.at]),
          members.length > 1 ? h('span', { class: 'flood', title: 'An mehrere Ports geflutet' }, ` ×${members.length}`) : null,
        ),
        h('td', { class: 'layer-col' }, this.layerBadge(members)),
        h(
          'td',
          {},
          e.proto ? h('span', { class: 'chip', style: `background:${e.frame ? frameColor(e.frame) : PROTO_COLORS[e.proto]}` }) : null,
          e.info,
          dropped.length
            ? h(
                'div',
                { class: 'drop-reason', title: dropped.map((m) => `${m.at}: ${m.dropped}`).join('\n') },
                `✕ ${members.length > 1 ? `${dropped.length} verworfen` : 'verworfen'}: ${dropped[0].dropped}${dropped.length > 1 && new Set(dropped.map((m) => m.dropped)).size > 1 ? ' …' : ''}`,
              )
            : null,
        ),
      );
      const frame = e.frame;
      if (frame) {
        tr.title = 'Klicken: Header und Inhalt anzeigen';
        tr.addEventListener('click', () => app.selectFrame(`Zeit ${e.time}: ${e.from ?? ''} → ${toText}`, frame, e.id, e.link));
      }
      return tr;
    });
    this.logBody.replaceChildren(...rows);
    if (atBottom) this.logWrap.scrollTop = this.logWrap.scrollHeight;
  }

  private layerOf(e: LogEntry): { layer: number; verdict: string } | null {
    if (!e.frame || !e.link) return null;
    let r = this.layerCache.get(e.id);
    if (!r) {
      const steps = inbound(this.app.topo, this.app.engine, e.frame, e.link.to);
      const last = steps[steps.length - 1];
      r = { layer: last?.layer ?? 1, verdict: e.dropped ? 'drop' : (last?.verdict ?? 'deliver') };
      this.layerCache.set(e.id, r);
      if (this.layerCache.size > 3000) this.layerCache.delete(this.layerCache.keys().next().value!);
    }
    // Verwerfen kann der Empfänger auch erst später melden
    return e.dropped ? { ...r, verdict: 'drop' } : r;
  }

  /** Abzeichen: höchste ausgepackte Schicht (bei gefluteten Frames über alle Empfänger) */
  private layerBadge(members: LogEntry[]): HTMLElement | null {
    const all = members.map((m) => ({ m, r: this.layerOf(m) })).filter((x): x is { m: LogEntry; r: { layer: number; verdict: string } } => !!x.r);
    if (!all.length) return null;
    const kept = all.filter((x) => x.r.verdict !== 'drop');
    const best = (kept.length ? kept : all).reduce((a, b) => (b.r.layer > a.r.layer ? b : a));
    const drop = !kept.length;
    const what = drop ? 'verworfen' : best.r.verdict === 'forward' ? 'weitergeleitet' : 'verarbeitet';
    const title = all
      .map((x) => `${x.m.at}: bis Schicht ${x.r.layer} (${LAYER_NAMES[x.r.layer]}) ausgepackt – ${x.r.verdict === 'drop' ? 'verworfen' : x.r.verdict === 'forward' ? 'weitergeleitet' : 'verarbeitet'}`)
      .join('\n');
    return h('span', { class: `layer-badge l${best.r.layer}${drop ? ' dropped' : ''}`, title: title || what }, `${drop ? '✕' : ''}${best.r.layer}`);
  }
}
