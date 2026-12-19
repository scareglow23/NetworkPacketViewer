// Server: Endgerät mit zuschaltbaren Diensten (DHCP, DHCPv6, DNS inkl. Weiterleitung, HTTP) – IPv4 und IPv6.
import { HostDevice } from './host';
import type { StatusTable } from '../device';
import type { IpPacket, TcpSegment, UdpDatagram } from '../../net/packets';
import { DhcpServer, Dhcp6Server, FileServer, escapeHtml, lookupDelegation, lookupDns, replyDns, serveDhcp, serveDhcp6, serveHttp } from '../services';
import { IterativeResolver } from '../dns-resolver';
import { BROADCAST_IP, isValidIp } from '../../net/addr';
import { eq6, isValidIp6, norm6 } from '../../net/ipv6';
import { serverPools, type HttpFile } from '../../model/topology';
import { t } from '../../i18n';

/** Platzhalter {{downloads}}: alle Dateien des Webservers als Links (ein Klick im Browser lädt sie herunter) */
export function downloadList(files: HttpFile[] | undefined): string {
  if (!files?.length) return `<p>${escapeHtml(t('sim.server.noFiles'))}</p>`;
  const items = files.map((f) => `<li><a href="/${encodeURI(f.name)}">${escapeHtml(f.name)}</a> (${f.size} Byte)</li>`);
  return `<ul>${items.join('')}</ul>`;
}

export class ServerDevice extends HostDevice {
  readonly dhcpServer = new DhcpServer(() => this.engine.clock);
  readonly dhcp6Server = new Dhcp6Server();
  readonly fileServer = new FileServer(this);
  readonly resolver = new IterativeResolver(this);

  reset(): void {
    super.reset();
    this.dhcpServer.reset();
    this.dhcp6Server.reset();
    this.fileServer.reset();
    this.resolver.reset();
  }

  protected servesDhcp6(): boolean {
    return !!this.cfg.services?.dhcp6?.enabled;
  }

  protected onUdp(pkt: IpPacket, udp: UdpDatagram, port: number): void {
    const s = this.cfg.services;
    const m = udp.payload;
    if (s && udp.dstPort === 67 && m.kind === 'DHCP') {
      const pools = serverPools(s).filter((p) => p.enabled);
      if (pools.length && this.hasIp()) serveDhcp(this, this.dhcpServer, pools, m, port, this.ip, pkt.kind === 'IPv4' && pkt.dst !== BROADCAST_IP);
      else this.drop(t('sim.server.dhcpOff', { op: m.op }));
      return;
    }
    if (s && udp.dstPort === 547 && m.kind === 'DHCPv6' && pkt.kind === 'IPv6') {
      if (s.dhcp6?.enabled) serveDhcp6(this, this.dhcp6Server, s.dhcp6, pkt, m, port);
      else this.drop(t('sim.server.dhcp6Off', { op: m.op }));
      return;
    }
    if (s && udp.dstPort === 53 && m.kind === 'DNS' && !m.response) {
      if (!s.dns.enabled) {
        this.drop(t('sim.server.dnsOff'));
        return;
      }
      const qtype = m.qtype ?? 'A';
      // rd fehlt bei älteren Anfragen: dann wie bisher rekursiv
      const rd = m.rd !== false;
      const local = lookupDns(s.dns.records, m.name, qtype);
      // 1. Eigener Eintrag (auch CNAME): autoritative Antwort
      if (local.answer || (local.chain.length && (!local.pending || !rd))) {
        replyDns(this, pkt, udp, m, local.answer, local.chain, { aa: true });
        return;
      }
      // 2. Delegation (NS-Eintrag) für den Namen: Verweis auf den zuständigen Nameserver
      const deleg = lookupDelegation(s.dns.records, local.pending ?? m.name);
      const toSelf = deleg?.ns.some((n) => this.isMine(n)) || deleg?.glue.some((g) => this.isMine(g.ip));
      if (deleg && !toSelf && !local.chain.length) {
        this.note(t('sim.server.dnsReferral', { name: m.name, zone: deleg.zone, ns: deleg.ns.join(', ') }), 'DNS', 'neutral');
        replyDns(this, pkt, udp, m, null, [], {
          authority: deleg.ns.map((ns) => ({ zone: deleg.zone, ns })),
          ...(deleg.glue.length ? { additional: deleg.glue } : {}),
        });
        return;
      }
      // 3. Iterativer Resolver: selbst über Root, TLD und autoritativen Server auflösen
      const root = s.dns.rootHint?.trim() ?? '';
      if (rd && s.dns.mode === 'iterative') {
        if (!isValidIp(root) && !isValidIp6(root)) {
          this.note(t('sim.server.dnsNoRootHint'), 'DNS');
          replyDns(this, pkt, udp, m, null, local.chain);
          return;
        }
        this.resolver.resolve(isValidIp6(root) ? norm6(root) : root, local.pending ?? m.name, qtype, (ip, chain) =>
          replyDns(this, pkt, udp, m, ip, [...local.chain, ...chain], ip ? {} : { nxdomain: true }),
        );
        return;
      }
      // 4. Weiterleitung (rekursiv) an den eigenen DNS-Server, aber nur wenn der Fragende das will
      const upstream = this.dnsServer();
      const isSelf = !upstream || this.isMine(upstream);
      if (rd && !isSelf) {
        // Unbekannter Name (oder CNAME auf einen fremden Namen): beim eigenen DNS-Server nachfragen (z. B. 8.8.8.8 im Internet)
        this.resolve(local.pending ?? m.name, (ip, chain = []) => replyDns(this, pkt, udp, m, ip, [...local.chain, ...chain]), qtype);
        return;
      }
      // 5. Nicht bekannt, kein Verweis: Name gibt es nicht
      replyDns(this, pkt, udp, m, null, local.chain, rd ? {} : { aa: true, nxdomain: true });
      return;
    }
    super.onUdp(pkt, udp, port);
  }

  /** Eigene Adresse (IPv4 oder IPv6)? */
  private isMine(ip: string): boolean {
    return this.isLocalIp(ip) || (this.v6 && isValidIp6(ip) && (this.isLocalIp6(ip) || eq6(ip, this.global6(0) ?? undefined)));
  }

  protected onTcpServer(pkt: IpPacket, seg: TcpSegment, port: number): void {
    const s = this.cfg.services;
    if (s && seg.dstPort === 80 && s.http.enabled) {
      // Nur die Startseite gibt es (/ bzw. /index.html), andere Pfade ohne passende Datei: 404.
      // Platzhalter wie bei „Wie ist meine IP?“-Seiten: Absender, so wie er beim Server ankommt (z. B. nach NAT);
      // {{downloads}}: Liste der Dateien als Links
      const page = (_host: string, path: string) =>
        /^\/?(index\.html?)?$/i.test(path.split('?')[0])
          ? s.http.page
              .replace(/\{\{client-ip\}\}/g, pkt.src)
              .replace(/\{\{client-port\}\}/g, String(seg.srcPort))
              .replace(/\{\{downloads\}\}/g, downloadList(s.http.files))
          : null;
      serveHttp(this, pkt, seg, page, { server: this.fileServer, list: s.http.files });
      return;
    }
    super.onTcpServer(pkt, seg, port);
  }

  status(): StatusTable[] {
    const s = this.cfg.services;
    const tables = super.status();
    const pools = serverPools(s).filter((p) => p.enabled);
    if (pools.length) {
      tables.push({
        title: t('sim.server.ranges'),
        head: [t('sim.server.colRange'), t('sim.server.colAddrs'), 'Gateway', 'DNS'],
        rows: pools.map((p, i) => [p.name || t('sim.common.rangeN', { n: i + 1 }), `${p.start} (+${p.count})`, p.gateway || '–', p.dns || '–']),
      });
      tables.push({
        title: t('sim.common.dhcpLeases'),
        head: [t('sim.common.mac'), t('sim.common.ip'), t('sim.common.leaseExpires')],
        rows: this.dhcpServer.rows(),
      });
    }
    if (this.v6 && s?.dhcp6?.enabled) {
      tables.push({ title: t('sim.common.dhcp6Leases'), head: [t('sim.common.clientMac'), t('sim.common.ip6')], rows: [...this.dhcp6Server.leases] });
    }
    if (s?.dns.enabled) {
      tables.push({
        title: t('sim.server.dnsRecords'),
        head: [t('sim.common.name'), t('sim.common.type'), t('sim.common.address')],
        rows: s.dns.records.map((r) => (r.ns ? [r.name, 'NS', r.ns] : r.cname ? [r.name, 'CNAME', r.cname] : [r.name, r.ip.includes(':') ? 'AAAA' : 'A', r.ip])),
      });
      if (s.dns.mode === 'iterative') {
        tables.push({ title: t('sim.server.dnsCache'), head: [t('sim.common.name'), t('sim.common.type'), t('sim.common.address')], rows: this.resolver.rows() });
      }
    }
    if (s?.http.enabled && s.http.files?.length) {
      tables.push({ title: t('sim.server.files'), head: [t('sim.common.name'), t('sim.server.colSize')], rows: s.http.files.map((f) => [f.name, `${f.size} Byte`]) });
      const running = this.fileServer.rows();
      if (running.length) tables.push({ title: t('sim.server.downloads'), head: [t('sim.common.name'), 'Client', t('sim.server.colAcked')], rows: running });
    }
    return tables;
  }
}
