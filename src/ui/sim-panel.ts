// Seitenleiste: Echtzeit-/Simulationsmodus, Steuerung, Ereignisliste (einfach/Detail) mit Protokollfiltern.
import type { App } from './app';
import { h } from './dom';
import { FILTER_PROTOS, frameColor, shownBy, IPV6_PROTOS, PROTO_COLORS, RIP_PROTOS, STP_PROTOS, VPN_PROTOS, type Frame, type Proto } from '../net/packets';
import { eq6 } from '../net/ipv6';
import { formatClock, formatDuration, type LogEntry } from '../sim/engine';
import type { Topology } from '../model/topology';
import { inbound, LAYER_NAMES } from './osi';
import { t } from '../i18n';

/** Die Uhr erscheint erst, wenn der nächste Termin höchstens so viele Sekunden entfernt ist */
const CLOCK_HORIZON = 3600;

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
  private readonly endsBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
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
  private readonly closeMaxBtn: HTMLButtonElement;
  private readonly logToolbar: HTMLElement;
  private readonly filtersHome: HTMLElement;
  private readonly clockRow: HTMLElement;
  private readonly clockText: HTMLElement;

  constructor(
    private readonly app: App,
    el: HTMLElement,
  ) {
    this.modeRt = h('button', { onClick: () => app.setMode('realtime') }, t('simPanel.realtime'));
    this.modeSim = h('button', { onClick: () => app.setMode('simulation') }, t('simPanel.simulation'));
    this.playBtn = h('button', { onClick: () => app.togglePlay() }, t('simPanel.play'));
    const stepBtn = h('button', { onClick: () => app.step(), title: t('simPanel.stepTitle') }, t('simPanel.step'));
    const speed = h('input', {
      type: 'range',
      min: '0.25',
      max: '4',
      step: '0.25',
      value: String(app.speed),
      title: t('simPanel.speedTitle'),
    });
    speed.addEventListener('input', () => {
      app.speed = Number(speed.value);
    });
    this.simControls = h('div', { class: 'sim-controls' }, this.playBtn, stepBtn, h('label', { class: 'speed' }, t('simPanel.speed'), speed));
    this.timeEl = h('div', { class: 'muted' });
    // Lease-Uhr (Sekunden): nur sichtbar, wenn etwas auf ihr ansteht (z. B. DHCP-Leases)
    this.clockText = h('div', { class: 'muted clock-text' });
    const skipBtn = h('button', { class: 'mini-btn', title: t('simPanel.clockSkipTitle'), onClick: () => app.skipClock() }, t('simPanel.clockSkip'));
    this.clockRow = h('div', { class: 'sim-row clock-row' }, this.clockText, skipBtn);
    const resetBtn = h(
      'button',
      {
        onClick: () => app.resetSim(),
        title: t('simPanel.resetTitle'),
      },
      t('simPanel.reset'),
    );

    // Protokollfilter als Umschalt-Knöpfe
    this.filtersEl = h(
      'div',
      { class: 'filters', title: t('simPanel.filtersTitle') },
      ...FILTER_PROTOS.map((p) => {
        const b = h(
          'button',
          { class: 'proto-toggle', style: `--pc:${PROTO_COLORS[p]}`, title: p === 'STP' ? t('simPanel.stpTitle') : '', onClick: () => app.setFilter(p, !app.filters.has(p)) },
          h('span', { class: 'dot' }),
          p,
        ) as HTMLButtonElement;
        this.filterBtns.set(p, b);
        return b;
      }),
      h(
        'span',
        { class: 'filter-all' },
        (this.allBtn = h('button', { class: 'proto-toggle all-toggle active', title: t('simPanel.allTitle'), onClick: () => app.setAllFilters(!this.allOn()) }, t('simPanel.all')) as HTMLButtonElement),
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
    this.simpleBtn = h('button', { onClick: () => setSimple(true), title: t('simPanel.simpleTitle') }, t('simPanel.simple')) as HTMLButtonElement;
    this.detailBtn = h('button', { onClick: () => setSimple(false), title: t('simPanel.detailTitle') }, t('simPanel.detail')) as HTMLButtonElement;
    // Nur Endgeräte: Weiterleiten an Switch/Router ausblenden, jede Nachricht einmal (Erzeuger → Empfänger)
    this.endsBtn = h(
      'button',
      {
        class: 'check-item ends-toggle',
        title: t('simPanel.endsTitle'),
        onClick: () => {
          app.setView({ logEnds: !app.view.logEnds });
          this.logKey = '';
          this.render();
        },
      },
      h('span', { class: 'check-box' }),
      t('simPanel.ends'),
    ) as HTMLButtonElement;
    // „⤢ Als Fenster“ steht neben der Überschrift: geht auch, wenn die Liste in der Leiste zugeklappt ist
    this.maxBtn = h('button', { class: 'mini-btn log-max-btn', onClick: () => this.toggleMax() }) as HTMLButtonElement;
    // Im großen Fenster: Schließen-Knopf in der eigenen Kopfzeile
    this.closeMaxBtn = h('button', { class: 'mini-btn log-max-btn', title: t('simPanel.shrinkTitle'), onClick: () => this.toggleMax() }, t('simPanel.shrink')) as HTMLButtonElement;
    this.clearBtn = h('button', { class: 'mini-btn log-clear-btn', onClick: () => app.clearLog() }, t('simPanel.clear')) as HTMLButtonElement;
    this.logToolbar = h('div', { class: 'log-toolbar' }, h('span', { class: 'seg-toggle' }, this.simpleBtn, this.detailBtn), this.endsBtn, this.clearBtn, this.closeMaxBtn);

    this.logSection = h('div', { class: 'section grow log-section' }, this.logToolbar, this.logWrap);
    this.logHead = h('button', { class: 'section-head', onClick: () => app.setView({ logOpen: !app.view.logOpen }) });

    // Protokolle bleiben immer in der Leiste, auch wenn die Ereignisliste zugeklappt ist
    this.filtersHome = h('div', { class: 'filters-home' }, h('h3', {}, t('simPanel.protocols')), this.filtersEl);
    el.append(
      h('div', { class: 'segmented' }, this.modeRt, this.modeSim),
      this.simControls,
      h('div', { class: 'sim-row' }, this.timeEl, resetBtn),
      this.clockRow,
      this.filtersHome,
      h('div', { class: 'log-head-row' }, this.logHead, this.maxBtn),
      this.logSection,
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.maximized) {
        // Nur das oberste schließen: Die App soll dieses Esc nicht auch noch für das Gerätefenster nutzen
        e.stopImmediatePropagation();
        this.toggleMax();
      }
    });
  }

  /** Uhrzeit und nächster Termin (wird in Echtzeit jede Sekunde aufgerufen) */
  renderClock(): void {
    const e = this.app.engine;
    const next = e.nextClockEvent();
    // Nur zeigen, wenn bald etwas ansteht: Bei der Standard-Lease (1 Tag) wäre T1 erst in 12 Stunden
    this.clockRow.hidden = !next || next.at - e.clock > CLOCK_HORIZON;
    if (!next || next.at - e.clock > CLOCK_HORIZON) return;
    this.clockText.textContent = t('simPanel.clock', { time: formatClock(e.clock), what: next.label, in: formatDuration(next.at - e.clock) });
  }

  private toggleMax(): void {
    this.maximized = !this.maximized;
    this.logSection.classList.toggle('maximized', this.maximized);
    // Im großen Fenster die Protokollknöpfe mitnehmen, danach zurück in die Leiste
    if (this.maximized) this.logToolbar.after(this.filtersEl);
    else this.filtersHome.append(this.filtersEl);
    this.logKey = '';
    this.render();
  }

  render(): void {
    const app = this.app;
    const sim = app.mode === 'simulation';
    this.modeRt.classList.toggle('active', !sim);
    this.modeSim.classList.toggle('active', sim);
    // In Echtzeit ausgegraut statt ausgeblendet: Die Leiste behält ihre Höhe, nichts springt
    this.simControls.classList.toggle('off', !sim);
    this.simControls.inert = !sim;
    this.playBtn.textContent = app.playing ? t('simPanel.pause') : t('simPanel.play');
    this.timeEl.textContent = t('simPanel.time', { time: app.engine.time, n: app.engine.inFlight().length });
    this.renderClock();
    const simple = !!app.view.logSimple;
    this.simpleBtn.classList.toggle('active', simple);
    this.detailBtn.classList.toggle('active', !simple);
    // Nur in der Detail-Ansicht sinnvoll (die einfache Liste zeigt ohnehin nur Ergebnisse)
    const ends = !!app.view.logEnds;
    this.endsBtn.hidden = simple;
    this.endsBtn.classList.toggle('on', ends);
    this.endsBtn.firstElementChild!.textContent = ends ? '✓' : '';
    // Leeren nur, wenn alles steht: Sonst fehlen mitten in einem Ablauf die ersten Pakete
    const busy = app.engine.inFlight().length > 0;
    this.clearBtn.disabled = !app.canClearLog();
    this.clearBtn.title = busy ? t('simPanel.clearBusy') : t('simPanel.clearTitle');

    // Beschriftung zeigt, was ein Klick bewirkt: alle an → „Keine“, sonst → „Alle“
    queueMicrotask(() => {
      const on = this.allOn();
      this.allBtn.textContent = on ? t('simPanel.none') : t('simPanel.all');
      this.allBtn.title = on ? t('simPanel.allOff') : t('simPanel.allOn');
    });
    for (const [p, b] of this.filterBtns) {
      b.classList.toggle('active', app.filters.has(p));
      // ICMPv6/NDP/DHCPv6 nur anzeigen, wenn IPv6 im Netz eingeschaltet ist
      b.hidden = (IPV6_PROTOS.includes(p) && !app.topo.ipv6) || (RIP_PROTOS.includes(p) && !app.topo.devices.some((d) => d.rip?.enabled)) || (VPN_PROTOS.includes(p) && !app.topo.devices.some((d) => d.vpn?.enabled || d.remoteAccess?.enabled)) || (STP_PROTOS.includes(p) && !switchesLinked(app.topo));
    }
    this.maxBtn.textContent = t('simPanel.enlarge');
    this.maxBtn.title = t('simPanel.enlargeTitle');
    this.maxBtn.hidden = this.maximized;
    this.closeMaxBtn.hidden = !this.maximized;
    const { logOpen } = app.view;
    this.logHead.textContent = `${logOpen ? '▾' : '▸'} ${t('simPanel.eventList')}`;
    this.logSection.hidden = !logOpen && !this.maximized;
    this.renderLog();
  }

  private renderLog(): void {
    const app = this.app;
    const log = app.engine.log;
    const simple = !!app.view.logSimple;
    const ends = !simple && !!app.view.logEnds;
    const key = `${simple}:${ends}:${log.length}:${log[log.length - 1]?.id ?? 0}:${[...app.filters].join(',')}:${app.selected?.logId ?? ''}`;
    if (key === this.logKey) return;
    this.logKey = key;
    const atBottom = this.logWrap.scrollTop + this.logWrap.clientHeight >= this.logWrap.scrollHeight - 8;
    if (simple) {
      // Einfach: nur Ergebnisse (Ping erfolgreich, Adresse erhalten, Webseite geladen …) und Warnungen
      this.logHeadRow.replaceChildren(h('th', {}, t('simPanel.colTime')), h('th', {}, t('simPanel.colDevice')), h('th', {}, t('simPanel.colResult')));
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
      h('th', {}, t('simPanel.colTime')),
      h('th', {}, t('simPanel.colFromAt')),
      h('th', { class: 'layer-col', title: t('simPanel.colLayerTitle') }, t('simPanel.colLayer')),
      h('th', {}, t('simPanel.colEvent')),
    );
    // Gleiche Frames, die zur selben Zeit vom selben Gerät an mehrere Empfänger gehen (Fluten),
    // werden zu einer Zeile zusammengefasst – sonst verdrängen die Kopien den eigentlichen Ablauf.
    // Nur Endgeräte: Pakete, die der Empfänger selbst annimmt (nicht weiterleitet oder verwirft); als Absender der Erzeuger
    const shown = log.filter((x) => !x.result && (!x.proto || (x.frame ? shownBy(app.filters, x.frame) : app.filters.has(x.proto))));
    const entries = ends ? shown.filter((x) => !x.frame || this.layerOf(x)?.verdict === 'deliver') : shown;
    const fromOf = (e: LogEntry) => (ends && e.frame ? originName(app.topo, e.frame) ?? e.from : e.from);
    const groups: { e: LogEntry; members: LogEntry[]; from?: string }[] = [];
    for (const e of entries) {
      const g = groups[groups.length - 1];
      const from = fromOf(e);
      if (g && e.frame && g.e.frame && g.e.time === e.time && g.from === from && g.e.info === e.info) {
        g.members.push(e);
      } else {
        groups.push({ e, members: [e], from });
      }
    }
    const rows = groups.slice(-250).map(({ e, members, from }) => {
      const ids = members.map((m) => m.id);
      const selected = !!app.selected?.logId && ids.includes(app.selected.logId) && !!e.frame;
      // Empfänger, die den Frame verworfen haben, werden durchgestrichen
      const dropped = members.filter((m) => m.dropped);
      const allDropped = dropped.length === members.length && dropped.length > 0;
      const receivers = members.map((m) => (m.dropped ? h('s', { class: 'drop-name', title: t('simPanel.droppedReason', { reason: m.dropped }) }, m.at) : h('span', {}, m.at)));
      const toCell: (Node | string)[] = [];
      receivers.forEach((r, i) => {
        if (i) toCell.push(', ');
        toCell.push(r);
      });
      const toText = members.map((m) => m.at).join(', ');
      const tr = h(
        'tr',
        { class: (e.frame ? '' : e.good ? 'note good' : e.neutral ? 'note neutral' : 'note') + (selected ? ' sel' : '') + (allDropped ? ' dropped' : '') },
        h('td', { class: 'mono' }, String(e.time)),
        h(
          'td',
          {},
          from ? `${from} → ` : '',
          ...(from ? toCell : [e.at]),
          members.length > 1 ? h('span', { class: 'flood', title: t('simPanel.flooded') }, ` ×${members.length}`) : null,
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
                (members.length > 1 ? t('simPanel.droppedN', { n: dropped.length, reason: dropped[0].dropped ?? '' }) : t('simPanel.dropped1', { reason: dropped[0].dropped ?? '' })) +
                  (dropped.length > 1 && new Set(dropped.map((m) => m.dropped)).size > 1 ? ' …' : ''),
              )
            : null,
        ),
      );
      const frame = e.frame;
      if (frame) {
        tr.title = t('simPanel.clickDetails');
        tr.addEventListener('click', () => app.selectFrame(t('simPanel.frameTitle', { time: e.time, from: e.from ?? '', to: toText }), frame, e.id, e.link));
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
    const verdict = (v: string) => (v === 'drop' ? t('simPanel.verdictDrop') : v === 'forward' ? t('simPanel.verdictForward') : t('simPanel.verdictDeliver'));
    const what = verdict(drop ? 'drop' : best.r.verdict);
    const title = all
      .map((x) => t('simPanel.layerTitle', { at: x.m.at, layer: x.r.layer, name: LAYER_NAMES[x.r.layer], verdict: verdict(x.r.verdict) }))
      .join('\n');
    return h('span', { class: `layer-badge l${best.r.layer}${drop ? ' dropped' : ''}`, title: title || what }, `${drop ? '✕' : ''}${best.r.layer}`);
  }
}

/**
 * Gerät, das den Frame erzeugt hat: bei IP über die Absenderadresse, bei ARP über die Absender-IP,
 * sonst über die Absender-MAC. Nach NAT ist das das Gerät mit der übersetzten Adresse (z. B. der Router).
 */
export function originName(topo: Topology, f: Frame): string | undefined {
  const p = f.payload;
  const byIp = (ip: string) => (ip ? topo.devices.find((d) => d.ports.some((pt) => pt.ip === ip) || d.ports.some((pt) => pt.ip6 && eq6(pt.ip6, ip)))?.name : undefined);
  const ip = p.kind === 'ARP' ? p.senderIp : p.kind === 'IPv4' || p.kind === 'IPv6' ? p.src : '';
  return byIp(ip) ?? topo.devices.find((d) => d.ports.some((pt) => pt.mac === f.src))?.name;
}

/** Sind mindestens zwei Switches (oder Switch und Hub) miteinander verbunden? Nur dann gibt es BPDUs. */
function switchesLinked(topo: Topology): boolean {
  const l2 = new Set(topo.devices.filter((d) => d.type === 'switch' || d.type === 'l3switch' || d.type === 'hub').map((d) => d.id));
  return topo.links.some((l) => l2.has(l.a.device) && l2.has(l.b.device) && (topo.devices.find((d) => d.id === l.a.device)?.type !== 'hub' || topo.devices.find((d) => d.id === l.b.device)?.type !== 'hub'));
}
