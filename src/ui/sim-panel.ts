// Seitenleiste: Echtzeit-/Simulationsmodus, Steuerung, Ereignisliste mit Filtern, Paket-Details nach Schichten.
import type { App } from './app';
import { h } from './dom';
import { frameColor, IPV6_PROTOS, layers, PROTO_COLORS, PROTOS, type Proto } from '../net/packets';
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
  private readonly detail: HTMLElement;
  private readonly filterInputs = new Map<Proto, HTMLInputElement>();
  private readonly v6Labels: HTMLElement[] = [];
  private logKey = '';
  /** Schicht, bis zu der der Empfänger ausgepackt hat – je Ereignis einmal berechnet (Zustand zum Zeitpunkt des Empfangs) */
  private layerCache = new Map<number, { layer: number; verdict: string }>();
  private detailFor: unknown = undefined;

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
    this.simControls = h(
      'div',
      { class: 'sim-controls' },
      this.playBtn,
      stepBtn,
      h('label', { class: 'speed' }, 'Tempo ', speed),
    );
    this.timeEl = h('div', { class: 'muted' });
    const resetBtn = h(
      'button',
      {
        onClick: () => app.resetSim(),
        title: 'Laufende Pakete abbrechen, ARP-, MAC-, NAT- und DHCP-Tabellen sowie Ereignisliste leeren',
      },
      '↺ Alles zurücksetzen',
    );

    const filters = h(
      'div',
      { class: 'filters', title: 'Nur angehakte Protokolle werden animiert und in der Ereignisliste gezeigt' },
      ...PROTOS.map((p) => {
        const input = h('input', { type: 'checkbox', checked: app.filters.has(p) });
        input.addEventListener('change', () => app.setFilter(p, input.checked));
        this.filterInputs.set(p, input);
        const label = h('label', {}, input, h('span', { class: 'chip', style: `background:${PROTO_COLORS[p]}` }), p);
        if (IPV6_PROTOS.includes(p)) this.v6Labels.push(label);
        return label;
      }),
      h(
        'span',
        { class: 'filter-all' },
        h('button', { class: 'mini-btn', title: 'Alle Protokolle anzeigen', onClick: () => app.setAllFilters(true) }, 'Alle'),
        h('button', { class: 'mini-btn', title: 'Alle Protokolle ausblenden', onClick: () => app.setAllFilters(false) }, 'Keine'),
      ),
    );

    this.logBody = h('tbody');
    this.logWrap = h(
      'div',
      { class: 'log' },
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Zeit'), h('th', {}, 'Von → Bei'), h('th', { class: 'layer-col', title: 'Bis zu welcher OSI-Schicht der Empfänger ausgepackt hat' }, 'S'), h('th', {}, 'Ereignis'))), this.logBody),
    );
    this.detail = h('div', { class: 'detail' });

    this.logSection = h('div', { class: 'section grow' }, filters, this.logWrap);
    this.detailSection = h('div', { class: 'section' }, this.detail);
    this.logHead = h('button', { class: 'section-head', onClick: () => app.setView({ logOpen: !app.view.logOpen }) });
    this.detailHead = h('button', { class: 'section-head', onClick: () => app.setView({ detailOpen: !app.view.detailOpen }) });

    el.append(
      h('div', { class: 'segmented' }, this.modeRt, this.modeSim),
      this.simControls,
      h('div', { class: 'sim-row' }, this.timeEl, resetBtn),
      this.logHead,
      this.logSection,
      this.detailHead,
      this.detailSection,
    );
  }

  private readonly logSection: HTMLElement;
  private readonly detailSection: HTMLElement;
  private readonly logHead: HTMLButtonElement;
  private readonly detailHead: HTMLButtonElement;

  render(): void {
    const app = this.app;
    const sim = app.mode === 'simulation';
    this.modeRt.classList.toggle('active', !sim);
    this.modeSim.classList.toggle('active', sim);
    this.simControls.hidden = !sim;
    this.playBtn.textContent = app.playing ? '⏸ Pause' : '▶ Abspielen';
    this.timeEl.textContent = `Zeit: ${app.engine.time}  ·  unterwegs: ${app.engine.inFlight().length} Paket(e)`;
    for (const [p, input] of this.filterInputs) input.checked = app.filters.has(p);
    // ICMPv6/NDP-Filter nur anzeigen, wenn IPv6 im Netz eingeschaltet ist
    for (const l of this.v6Labels) l.hidden = !app.topo.ipv6;
    const { logOpen, detailOpen } = app.view;
    this.logHead.textContent = `${logOpen ? '▾' : '▸'} Ereignisliste`;
    this.detailHead.textContent = `${detailOpen ? '▾' : '▸'} Paket-Details`;
    this.logSection.hidden = !logOpen;
    this.detailSection.hidden = !detailOpen;
    this.detailSection.classList.toggle('grow', detailOpen && !logOpen);
    this.renderLog();
    this.renderDetail();
  }

  private renderLog(): void {
    const app = this.app;
    const log = app.engine.log;
    const key = `${log.length}:${log[log.length - 1]?.id ?? 0}:${[...app.filters].join(',')}:${app.selected?.logId ?? ''}`;
    if (key === this.logKey) return;
    this.logKey = key;
    const atBottom = this.logWrap.scrollTop + this.logWrap.clientHeight >= this.logWrap.scrollHeight - 8;
    // Gleiche Frames, die zur selben Zeit vom selben Gerät an mehrere Empfänger gehen (Fluten),
    // werden zu einer Zeile zusammengefasst – sonst verdrängen die Kopien den eigentlichen Ablauf.
    const groups: { e: LogEntry; members: LogEntry[] }[] = [];
    for (const e of log.filter((x) => !x.proto || app.filters.has(x.proto))) {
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

  private renderDetail(): void {
    const sel = this.app.selected;
    if (sel === this.detailFor) return;
    this.detailFor = sel;
    if (!sel) {
      this.detail.replaceChildren();
      return;
    }
    this.detail.replaceChildren(
      h(
        'div',
        { class: 'detail-title' },
        h('span', {}, sel.title),
        h('button', { class: 'small-btn', title: 'Header-Diagramme und OSI-Sicht als Popup', onClick: () => this.app.openSelectedPdu() }, '⧉ Popup'),
      ),
      ...layers(sel.frame).map((l) =>
        h(
          'div',
          { class: 'layer' },
          h('h4', {}, l.title),
          h('table', {}, h('tbody', {}, ...l.fields.map(([k, v]) => h('tr', {}, h('td', { class: 'k' }, k), h('td', { class: 'mono' }, v))))),
        ),
      ),
    );
  }
}
