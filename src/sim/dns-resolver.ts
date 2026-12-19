// Iterativer DNS-Resolver: fragt selbst nacheinander Root-, TLD- und autoritativen Server (ohne Rekursion, rd: false)
// und merkt sich Antworten und gelernte Delegationen in einem Cache.
import type { DnsMessage, Proto } from '../net/packets';
import type { NoteTone } from './engine';
import { isValidIp } from '../net/addr';
import { isValidIp6, norm6 } from '../net/ipv6';
import { inZone } from './services';
import { t } from '../i18n';

/** Was der Resolver von seinem Gerät braucht (ServerDevice) */
export interface ResolverHost {
  queryDns(server: string, name: string, qtype: 'A' | 'AAAA', rd: boolean, cb: (msg: DnsMessage | null) => void): void;
  note(text: string, proto?: Proto, tone?: NoteTone): void;
}

/** Höchstens so viele Anfragen je Auflösung (Schutz vor Schleifen) */
const MAX_STEPS = 12;

interface CachedAnswer {
  ip: string | null;
  chain: string[];
}

interface CachedZone {
  /** Nameserver (Name) und ihre Adresse */
  servers: { name: string; ip: string }[];
}

const norm = (n: string) => n.trim().toLowerCase().replace(/\.$/, '');

export class IterativeResolver {
  /** Antworten: "name|A" → Adresse (oder null = gibt es nicht) */
  private readonly answers = new Map<string, CachedAnswer>();
  /** Gelernte Delegationen: Zone → zuständige Nameserver */
  private readonly zones = new Map<string, CachedZone>();

  constructor(private readonly host: ResolverHost) {}

  reset(): void {
    this.answers.clear();
    this.zones.clear();
  }

  /** Nächstgelegene bekannte Zone für den Namen (längste passende), sonst null = beim Root beginnen */
  private closestZone(name: string): { zone: string; ip: string } | null {
    let best: { zone: string; ip: string } | null = null;
    for (const [zone, z] of this.zones) {
      if (z.servers.length && inZone(name, zone) && (!best || zone.length > best.zone.length)) best = { zone, ip: z.servers[0].ip };
    }
    return best;
  }

  /** Name auflösen; cb bekommt Adresse (oder null) und die gefolgten CNAMEs */
  resolve(rootHint: string, name: string, qtype: 'A' | 'AAAA', cb: (ip: string | null, chain: string[]) => void): void {
    let steps = 0;
    const done = (ip: string | null, chain: string[]) => cb(ip, chain);

    const start = (n: string, chain: string[]) => {
      const cached = this.answers.get(`${norm(n)}|${qtype}`);
      if (cached) {
        this.host.note(t('sim.dns.cacheHit', { name: n, answer: cached.ip ?? t('sim.dns.notExisting') }), 'DNS', 'neutral');
        if (cached.ip || !cached.chain.length) {
          done(cached.ip, [...chain, ...cached.chain]);
          return;
        }
        const next = cached.chain[cached.chain.length - 1];
        start(next, [...chain, ...cached.chain]);
        return;
      }
      const known = this.closestZone(n);
      if (known) {
        this.host.note(t('sim.dns.askKnownZone', { zone: known.zone, server: known.ip, name: n }), 'DNS', 'neutral');
        ask(known.ip, n, chain, known.zone);
      } else {
        this.host.note(t('sim.dns.askRoot', { server: rootHint, name: n }), 'DNS', 'neutral');
        ask(rootHint, n, chain, '');
      }
    };

    /** Einen Server fragen; zone = Zone, für die dieser Server zuständig ist ('' = Root) */
    const ask = (server: string, n: string, chain: string[], zone: string) => {
      if (++steps > MAX_STEPS) {
        this.host.note(t('sim.dns.tooManySteps', { name: n }), 'DNS');
        done(null, chain);
        return;
      }
      this.host.queryDns(server, n, qtype, false, (m) => {
        if (!m) {
          this.host.note(t('sim.dns.noAnswer', { server, name: n }), 'DNS');
          done(null, chain);
          return;
        }
        if (m.answer) {
          this.answers.set(`${norm(n)}|${qtype}`, { ip: m.answer, chain: m.cname ?? [] });
          this.host.note(t('sim.dns.gotAnswer', { server, name: n, ip: m.answer }), 'DNS', 'good');
          done(m.answer, [...chain, ...(m.cname ?? [])]);
          return;
        }
        if (m.cname?.length) {
          // Alias auf einen Namen in einer anderen Zone: mit dem Zielnamen weitersuchen
          this.answers.set(`${norm(n)}|${qtype}`, { ip: null, chain: m.cname });
          const next = m.cname[m.cname.length - 1];
          this.host.note(t('sim.dns.followCname', { name: n, target: next }), 'DNS', 'neutral');
          start(next, [...chain, ...m.cname]);
          return;
        }
        if (m.authority?.length) {
          const next = m.authority[0].zone;
          // Nur ein Verweis auf eine genauere Zone bringt weiter (sonst Schleife)
          if (zone && (norm(next) === norm(zone) || !inZone(next, zone))) {
            this.host.note(t('sim.dns.badReferral', { server, zone: next }), 'DNS');
            done(null, chain);
            return;
          }
          const servers: { name: string; ip: string }[] = [];
          for (const a of m.authority) {
            const ns = a.ns.trim();
            if (isValidIp(ns) || isValidIp6(ns)) servers.push({ name: ns, ip: isValidIp6(ns) ? norm6(ns) : ns });
            for (const g of m.additional ?? []) if (norm(g.name) === norm(ns) && (qtype === 'AAAA' || isValidIp(g.ip))) servers.push({ name: ns, ip: g.ip });
          }
          if (servers.length) {
            this.zones.set(norm(next), { servers });
            this.host.note(t('sim.dns.referral', { server, zone: next, ns: servers[0].name, ip: servers[0].ip }), 'DNS', 'neutral');
            ask(servers[0].ip, n, chain, norm(next));
            return;
          }
          // Verweis ohne Adresse (kein Glue): zuerst die Adresse des Nameservers auflösen
          const nsName = m.authority[0].ns;
          this.host.note(t('sim.dns.noGlue', { zone: next, ns: nsName }), 'DNS', 'neutral');
          this.resolve(rootHint, nsName, 'A', (ip) => {
            if (!ip) {
              done(null, chain);
              return;
            }
            this.zones.set(norm(next), { servers: [{ name: nsName, ip }] });
            ask(ip, n, chain, norm(next));
          });
          return;
        }
        // Kein Eintrag und kein Verweis: Name gibt es nicht
        this.answers.set(`${norm(n)}|${qtype}`, { ip: null, chain: [] });
        this.host.note(t('sim.dns.nxdomain', { server, name: n }), 'DNS');
        done(null, chain);
      });
    };

    start(name.trim().replace(/\.$/, ''), []);
  }

  /** Cache für den Status-Reiter: Zeilen Name, Typ, Wert */
  rows(): string[][] {
    const rows: string[][] = [];
    for (const [zone, z] of this.zones) for (const s of z.servers) rows.push([zone, 'NS', `${s.name}${s.name !== s.ip ? ` (${s.ip})` : ''}`]);
    for (const [key, a] of this.answers) {
      const [name, qtype] = key.split('|');
      if (a.chain.length) rows.push([name, 'CNAME', a.chain.join(' → ')]);
      if (a.ip || !a.chain.length) rows.push([name, qtype, a.ip ?? t('sim.dns.notExisting')]);
    }
    return rows;
  }
}
