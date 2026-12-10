// Server: Endgerät mit zuschaltbaren Diensten (DHCP, DNS inkl. Weiterleitung, HTTP).
import { HostDevice } from './host';
import type { StatusTable } from '../device';
import type { Ipv4Packet, TcpSegment, UdpDatagram } from '../../net/packets';
import { DhcpServer, lookupRecord, replyDns, serveDhcp, serveHttp } from '../services';
import { isValidIp } from '../../net/addr';
import { serverPools } from '../../model/topology';

export class ServerDevice extends HostDevice {
  readonly dhcpServer = new DhcpServer();

  reset(): void {
    super.reset();
    this.dhcpServer.reset();
  }

  protected onUdp(pkt: Ipv4Packet, udp: UdpDatagram, port: number): void {
    const s = this.cfg.services;
    const m = udp.payload;
    if (s && udp.dstPort === 67 && m.kind === 'DHCP') {
      const pools = serverPools(s).filter((p) => p.enabled);
      if (pools.length && this.hasIp()) serveDhcp(this, this.dhcpServer, pools, m, port, this.ip);
      else this.drop(`DHCP ${m.op}: DHCP-Dienst ist auf diesem Server aus`);
      return;
    }
    if (s && udp.dstPort === 53 && m.kind === 'DNS' && !m.response) {
      if (!s.dns.enabled) {
        this.drop('DNS-Anfrage: DNS-Dienst ist auf diesem Server aus');
        return;
      }
      const local = lookupRecord(s.dns.records, m.name);
      if (local || !isValidIp(this.cfg.dns) || this.isLocalIp(this.cfg.dns)) {
        replyDns(this, pkt, udp, m, local);
      } else {
        // Unbekannter Name: an den eigenen DNS-Server weiterleiten (z. B. 8.8.8.8 im Internet)
        this.resolve(m.name, (ip) => replyDns(this, pkt, udp, m, ip));
      }
      return;
    }
    super.onUdp(pkt, udp, port);
  }

  protected onTcpServer(pkt: Ipv4Packet, seg: TcpSegment, port: number): void {
    const s = this.cfg.services;
    if (s && seg.dstPort === 80 && s.http.enabled) {
      serveHttp(this, pkt, seg, () => s.http.page);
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
        title: 'DHCP-Bereiche',
        head: ['Bereich', 'Adressen', 'Gateway', 'DNS'],
        rows: pools.map((p, i) => [p.name || `Bereich ${i + 1}`, `${p.start} (+${p.count})`, p.gateway || '–', p.dns || '–']),
      });
      tables.push({
        title: 'DHCP-Vergaben',
        head: ['MAC-Adresse', 'IP-Adresse'],
        rows: [...this.dhcpServer.leases],
      });
    }
    if (s?.dns.enabled) {
      tables.push({ title: 'DNS-Einträge', head: ['Name', 'IP-Adresse'], rows: s.dns.records.map((r) => [r.name, r.ip]) });
    }
    return tables;
  }
}
