// Aufgaben aus dem vereinfachten Format bauen (für MCP/KI): Startnetz, Lösung, Regeln, Sperren – inkl. Selbstprüfung.
import { specToTopology, type NetworkSpec } from '../model/spec';
import {
  CHECK_TYPE_LABELS,
  emptyTask,
  findRef,
  newId,
  normalizeRefs,
  passwordHash,
  type Check,
  type CheckType,
  type Task,
} from '../model/task';
import type { Topology } from '../model/topology';
import { cleanSnapshot, evaluate, score, suggestChecks } from './checker';

export interface TaskInput {
  title: string;
  text: string;
  /** Kurze Erklärung nach dem Lösen */
  solvedText?: string;
  start: NetworkSpec;
  solution?: NetworkSpec;
  checks?: Record<string, unknown>[];
  /** Regeln automatisch aus der Lösung vorschlagen */
  suggest?: boolean;
  locks?: { readonly?: string[]; allowAdd?: boolean; allowDelete?: boolean; password?: string };
}

export interface TaskBuild {
  task: Task;
  solution?: Topology;
  report: string[];
  warnings: string[];
}

/** Gibt Geräten der Lösung dieselben IDs wie gleichnamigen Geräten im Startnetz (damit Regeln auf beide passen). */
function alignIds(start: Topology, solution: Topology): void {
  const map = new Map<string, string>();
  for (const d of solution.devices) {
    const s = start.devices.find((x) => x.name.toLowerCase() === d.name.toLowerCase());
    if (s && s.type === d.type) {
      map.set(d.id, s.id);
      d.id = s.id;
      // MAC-Adressen übernehmen, damit es "dasselbe" Gerät ist
      d.ports.forEach((p, i) => {
        if (s.ports[i]) p.mac = s.ports[i].mac;
      });
    }
  }
  for (const l of solution.links) {
    l.a.device = map.get(l.a.device) ?? l.a.device;
    l.b.device = map.get(l.b.device) ?? l.b.device;
  }
}

const DEFAULTS: Record<CheckType, Record<string, unknown>> = {
  ping: { expect: true },
  dhcp: { network: '' },
  dns: { expectIp: '' },
  http: { contains: '', expect: true },
  config: { port: 0 },
  devices: { min: 1 },
  link: {},
  clean: {},
  packet: { proto: 'ESP' },
  answer: { question: '', answers: '' },
};

function toCheck(raw: Record<string, unknown>, i: number): Check {
  const type = raw.type as CheckType;
  if (!(type in CHECK_TYPE_LABELS)) throw new Error(`Regel ${i + 1}: unbekannter Typ „${String(raw.type)}“. Erlaubt: ${Object.keys(CHECK_TYPE_LABELS).join(', ')}.`);
  const c = { ...DEFAULTS[type], ...raw, id: newId(), points: Number(raw.points) > 0 ? Number(raw.points) : 1 } as Record<string, unknown>;
  if (type === 'config' && typeof c.value === 'boolean') c.value = String(c.value);
  if (type === 'config' && typeof c.port === 'string') c.port = 0;
  return c as unknown as Check;
}

export function buildTask(input: TaskInput): TaskBuild {
  const warnings: string[] = [];
  const startBuild = specToTopology(input.start);
  warnings.push(...startBuild.warnings.map((w) => `Startnetz: ${w}`));
  const start = startBuild.topo;
  const task = emptyTask(start);
  task.start = start;
  task.title = input.title || 'Aufgabe';
  task.text = input.text || '';
  if (input.solvedText) task.solvedText = input.solvedText;

  let solution: Topology | undefined;
  if (input.solution) {
    const sb = specToTopology(input.solution);
    warnings.push(...sb.warnings.map((w) => `Lösung: ${w}`));
    solution = sb.topo;
    alignIds(start, solution);
  }

  const checks: Check[] = [];
  const refTopo = solution ?? start;
  (input.checks ?? []).forEach((raw, i) => {
    const c = toCheck(raw, i);
    // Gerätenamen prüfen
    const refs = [c.type === 'ping' || c.type === 'dns' || c.type === 'http' ? c.from : '', c.type === 'dhcp' || c.type === 'config' || c.type === 'packet' ? c.device : '', c.type === 'link' ? c.a : '', c.type === 'link' ? c.b : ''];
    for (const r of refs) if (r && !findRef(refTopo, r) && !findRef(start, r)) warnings.push(`Regel ${i + 1}: Gerät „${r}“ gibt es weder im Start- noch im Lösungsnetz.`);
    // Saubere Lösung: Vergleich mit der Musterlösung
    if (c.type === 'clean') {
      if (!solution) warnings.push(`Regel ${i + 1}: „clean“ braucht eine Lösung ("solution").`);
      Object.assign(c, cleanSnapshot(solution ?? start, start));
    }
    checks.push(normalizeRefs(c, task, refTopo));
  });
  if (input.suggest) {
    if (!solution) warnings.push('„suggest“ braucht eine Lösung ("solution") – keine Vorschläge erzeugt.');
    else checks.push(...suggestChecks(solution).map((c) => normalizeRefs(c, task, solution as Topology)));
  }
  task.checks = checks;

  const l = input.locks ?? {};
  task.locks.readonly = (l.readonly ?? []).map((n) => {
    const d = findRef(start, n);
    if (!d) warnings.push(`Sperre: Gerät „${n}“ ist nicht im Startnetz.`);
    return d?.id ?? '';
  }).filter(Boolean);
  if (l.allowAdd !== undefined) task.locks.allowAdd = l.allowAdd;
  if (l.allowDelete !== undefined) task.locks.allowDelete = l.allowDelete;
  if (l.password) task.locks.passwordHash = passwordHash(l.password, task.salt);

  // Selbstprüfung
  const report: string[] = [];
  const s0 = score(evaluate(task.checks, start));
  report.push(`Startnetz: ${s0.points} / ${s0.max} Punkte${s0.max > 0 && s0.points === s0.max ? ' ⚠ schon vollständig gelöst – die Aufgabe hat nichts zu tun!' : ''}`);
  if (solution) {
    const res = evaluate(task.checks, solution);
    const s1 = score(res);
    report.push(`Lösung: ${s1.points} / ${s1.max} Punkte${s1.points === s1.max ? ' ✔' : ''}`);
    for (const r of res) if (!r.ok) report.push(`  ✘ in der Lösung NICHT erfüllt: ${r.label} (${r.detail})`);
  }
  if (!task.checks.length) warnings.push('Die Aufgabe hat keine Prüfregeln.');
  return { task, solution, report, warnings };
}
