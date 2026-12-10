// Internet-Wolke: Gateway des Providers mit öffentlichen "virtuellen" Servern (DNS 8.8.8.8 und Webseiten).
import { L3Device } from '../l3';
import type { StatusTable } from '../device';
import type { Ipv4Packet, TcpSegment, UdpDatagram } from '../../net/packets';
import type { DnsRecord } from '../../model/topology';
import { BROADCAST_IP } from '../../net/addr';
import { escapeHtml, lookupRecord, replyDns, serveHttp } from '../services';

export const PUBLIC_DNS = '8.8.8.8';

export class InternetDevice extends L3Device {
  protected defaultTtl = 64;

  private records(): DnsRecord[] {
    return this.cfg.services?.dns.records ?? [];
  }

  isLocalIp(ip: string): boolean {
    return super.isLocalIp(ip) || ip === PUBLIC_DNS || this.records().some((r) => r.ip === ip);
  }

  protected handleIp(pkt: Ipv4Packet, port: number): void {
    if (pkt.dst !== BROADCAST_IP && !this.isLocalIp(pkt.dst)) {
      this.note(`Ziel ${pkt.dst} ist im Internet nicht erreichbar – Paket verworfen`);
      this.drop(`Ziel ${pkt.dst} gibt es im Internet nicht`);
      return;
    }
    super.handleIp(pkt, port);
  }

  protected noRoute(dst: string): void {
    this.note(`Antwort an ${dst} nicht zustellbar: Private Adressen werden im Internet nicht geroutet (NAT am Router aktivieren?)`);
  }

  protected onUdp(pkt: Ipv4Packet, udp: UdpDatagram): void {
    const m = udp.payload;
    if (udp.dstPort === 53 && m.kind === 'DNS' && !m.response) replyDns(this, pkt, udp, m, lookupRecord(this.records(), m.name));
    else this.drop(`kein Dienst auf UDP-Port ${udp.dstPort}`);
  }

  protected onTcp(pkt: Ipv4Packet, seg: TcpSegment, port: number): void {
    if (seg.dstPort === 80 && pkt.dst !== PUBLIC_DNS) {
      serveHttp(this, pkt, seg, (host) => this.page(host, pkt.dst));
      return;
    }
    super.onTcp(pkt, seg, port);
  }

  private page(host: string, ip: string): string {
    const rec =
      this.records().find((r) => r.name.toLowerCase() === host.toLowerCase()) ?? this.records().find((r) => r.ip === ip);
    const name = escapeHtml(rec?.name ?? host);
    return `<!doctype html>
<html>
<body style="font-family: sans-serif">
  <h1>${name}</h1>
  <p>Diese Seite kommt aus dem simulierten Internet (Server ${escapeHtml(ip)}).</p>
</body>
</html>`;
  }

  status(): StatusTable[] {
    return [
      {
        title: 'Öffentliche Server (DNS-Einträge)',
        head: ['Name', 'IP-Adresse'],
        rows: [['(DNS-Server)', PUBLIC_DNS], ...this.records().map((r) => [r.name, r.ip])],
      },
      ...super.status(),
    ];
  }
}
