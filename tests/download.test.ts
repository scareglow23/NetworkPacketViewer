// Datei-Download mit TCP: Zerlegen in Segmente, Sequenznummern in Byte, ACK für jedes zweite Segment, Abbau mit FIN.
import { describe, expect, it } from 'vitest';
import { createDownloadDemo, DOWNLOAD_FILES, DOWNLOAD_HOST } from '../src/model/example';
import { Engine } from '../src/sim/engine';
import type { BrowseResult, HostDevice } from '../src/sim/devices/host';
import { httpText, byteLength, tcpLen, type Frame, type TcpSegment } from '../src/net/packets';
import { TCP_MSS } from '../src/sim/services';
import { l4Length } from '../src/ui/pdu-length';
import { isResponse } from '../src/ui/osi';
import { parseFiles } from '../src/model/topology';
import { specToTopology, topologyToSpec } from '../src/model/spec';
import { runCommands } from '../src/sim/headless';
import { resolveLink, siteRoot } from '../src/ui/browser-url';
import { originName } from '../src/ui/sim-panel';
import { t } from '../src/i18n';

const PC = '192.168.1.10';
const SRV = '192.168.1.20';

function setup() {
  const topo = createDownloadDemo();
  const engine = new Engine(topo);
  engine.runUntilIdle();
  const dev = (name: string) => engine.device(topo.devices.find((d) => d.name === name)!.id) as HostDevice;
  const download = (url: string) => {
    const start = engine.log.length;
    let r: BrowseResult | null = null;
    dev('PC0').browse(url, (x) => (r = x));
    engine.runUntilIdle();
    // TCP-Segmente in der Reihenfolge, in der sie ankommen (je Frame nur einmal, am Empfänger)
    const segs = engine.log
      .slice(start)
      .filter((e) => e.frame && e.frame.payload.kind === 'IPv4' && e.frame.payload.payload.kind === 'TCP' && e.link)
      .filter((e) => {
        const p = e.frame!.payload as { dst: string };
        return engine.device(e.link!.to.device)?.cfg.ports[0]?.ip === p.dst;
      })
      .map((e) => ({ frame: e.frame as Frame, seg: (e.frame!.payload as { payload: TcpSegment }).payload, fromPc: (e.frame!.payload as { src: string }).src === PC }));
    return { r: r as BrowseResult | null, segs };
  };
  return { topo, engine, dev, download };
}

const flags = (s: TcpSegment) => s.flags.join(',');

describe('Datei-Download mit TCP', () => {
  it('zerlegt bericht.pdf in Segmente zu 1000 Byte mit Sequenznummern in Byte', () => {
    const { download } = setup();
    const { r, segs } = download(`${SRV}/bericht.pdf`);
    expect(r?.ok).toBe(true);
    expect(r?.file).toEqual({ name: 'bericht.pdf', size: 5000, segments: 6 });

    const data = segs.filter((s) => s.seg.data);
    const header = byteLength(httpText({ kind: 'HTTP', status: 200, file: 'bericht.pdf', size: 5000 }));
    expect(data).toHaveLength(Math.ceil((header + 5000) / TCP_MSS));
    expect(data.map((s) => s.seg.seq)).toEqual([1, 1001, 2001, 3001, 4001, 5001]);
    expect(data.slice(0, -1).every((s) => tcpLen(s.seg) === TCP_MSS)).toBe(true);
    expect(tcpLen(data[5].seg)).toBe(header + 5000 - 5 * TCP_MSS);
    // Kopf nur im ersten Segment, PSH nur im letzten
    expect(data[0].seg.http?.file).toBe('bericht.pdf');
    expect(data.slice(1).every((s) => !s.seg.http)).toBe(true);
    expect(data.map((s) => s.seg.flags.includes('PSH'))).toEqual([false, false, false, false, false, true]);
    // Dateibytes ergeben zusammen die ganze Datei
    expect(data.reduce((n, s) => n + s.seg.data!.bytes, 0)).toBe(5000);
    expect(data[1].seg.data!.offset).toBe(TCP_MSS - header);
    // Länge in der Paketansicht: TCP-Kopf + Nutzdaten
    expect(l4Length(data[1].frame.payload as never, data[1].frame)).toBe(20 + TCP_MSS);
  });

  it('Ablauf: Handshake, GET, je zwei Segmente und ein ACK, Abbau mit FIN', () => {
    const { download } = setup();
    const { segs } = download(`${SRV}/bericht.pdf`);
    const get = segs.find((s) => s.seg.http?.method)!.seg;
    const afterGet = 1 + tcpLen(get);
    const total = segs.filter((s) => s.seg.data).reduce((n, s) => n + tcpLen(s.seg), 0);
    const seq = segs.map((s) => `${s.fromPc ? 'PC' : 'S'} ${flags(s.seg)}${s.seg.data ? ` ${s.seg.seq}` : ''} ack=${s.seg.ack}`);
    expect(seq).toEqual([
      'PC SYN ack=0',
      'S SYN,ACK ack=1',
      'PC ACK ack=1',
      'PC PSH,ACK ack=1',
      `S ACK 1 ack=${afterGet}`,
      `S ACK 1001 ack=${afterGet}`,
      'PC ACK ack=2001',
      `S ACK 2001 ack=${afterGet}`,
      `S ACK 3001 ack=${afterGet}`,
      'PC ACK ack=4001',
      `S ACK 4001 ack=${afterGet}`,
      `S PSH,ACK 5001 ack=${afterGet}`,
      `PC ACK ack=${1 + total}`,
      `PC FIN,ACK ack=${1 + total}`,
      `S FIN,ACK ack=${afterGet + 1}`,
      expect.stringMatching(/^PC ACK ack=\d+$/),
    ]);
    // Endgeräte kündigen ein Fenster von zwei Segmenten an
    expect(segs.filter((s) => s.fromPc).every((s) => s.seg.win === 2 * TCP_MSS)).toBe(true);
    // Letztes ACK bestätigt das FIN des Servers
    const finS = segs[segs.length - 2].seg;
    expect(segs[segs.length - 1].seg.ack).toBe(finS.seq + 1);
    expect(segs[segs.length - 1].seg.seq).toBe(afterGet + 1);
  });

  it('ungerade Anzahl: das letzte einzelne Segment wird sofort bestätigt', () => {
    const { download } = setup();
    const { r, segs } = download(`${SRV}/foto.jpg`);
    expect(r?.file?.segments).toBe(13);
    const acks = segs.filter((s) => s.fromPc && flags(s.seg) === 'ACK' && s.seg.ack > 1);
    // 13 Segmente: 6 ACKs für je zwei, eins für das letzte, eins auf das FIN des Servers
    expect(acks).toHaveLength(8);
  });

  it('OSI-Ansicht ordnet ACKs und Daten einander zu', () => {
    const { download } = setup();
    const { segs } = download(`${SRV}/bericht.pdf`);
    const data = segs.filter((s) => s.seg.data);
    const ack2001 = segs.find((s) => s.fromPc && s.seg.ack === 2001)!;
    expect(isResponse(data[1].frame, ack2001.frame)).toBe(true);
    expect(isResponse(ack2001.frame, data[2].frame)).toBe(true);
    expect(isResponse(ack2001.frame, data[4].frame)).toBe(false);
  });

  it('Startseite kommt in einem Segment und listet die Dateien als Links, unbekannte Pfade ergeben 404', () => {
    const { download } = setup();
    const page = download(SRV);
    expect(page.r?.ok).toBe(true);
    expect(page.r?.body).toContain('<a href="/bericht.pdf">bericht.pdf</a> (5000 Byte)');
    expect(page.r?.body).toContain('<a href="/foto.jpg">');
    expect(page.r?.body).not.toContain('{{downloads}}');
    expect(page.segs.some((s) => s.seg.data)).toBe(false);
    expect(download(`${SRV}/index.html`).r?.ok).toBe(true);
    const missing = download(`${SRV}/berichte.pdf`);
    expect(missing.r?.ok).toBe(false);
    expect(missing.r?.status).toBe(404);
    expect(missing.r?.file).toBeUndefined();
  });

  it('Links im Browser: absolut, ab der Wurzel und relativ', () => {
    expect(resolveLink('192.168.1.20/', '/bericht.pdf')).toBe('192.168.1.20/bericht.pdf');
    expect(resolveLink('http://www.schule.lan/a/seite.html', 'b.pdf')).toBe('www.schule.lan/a/b.pdf');
    expect(resolveLink('www.schule.lan', 'b.pdf')).toBe('www.schule.lan/b.pdf');
    expect(resolveLink('192.168.1.20/', 'http://www.example.com/x')).toBe('www.example.com/x');
    expect(resolveLink('[2001:db8::1]/', '/f.zip')).toBe('[2001:db8::1]/f.zip');
    expect(resolveLink('192.168.1.20/', '#oben')).toBeNull();
    expect(resolveLink('192.168.1.20/', 'mailto:a@b.de')).toBeNull();
    expect(siteRoot('http://192.168.1.20/bericht.pdf')).toBe('192.168.1.20/');
  });

  it('Fileserver über den Namen dateien.schule.lan: erst DNS, dann Download; Links der Startseite gehen über den Namen', () => {
    const { download, engine } = setup();
    const start = engine.log.length;
    const { r } = download(`${DOWNLOAD_HOST}/bericht.pdf`);
    expect(r?.ok).toBe(true);
    expect(r?.ip).toBe(SRV);
    expect(r?.file?.segments).toBe(6);
    expect(engine.log.slice(start).some((e) => e.proto === 'DNS')).toBe(true);
    const page = download(`http://${DOWNLOAD_HOST}/`);
    expect(page.r?.body).toContain('href="/foto.jpg"');
    expect(resolveLink(`${DOWNLOAD_HOST}/`, '/foto.jpg')).toBe(`${DOWNLOAD_HOST}/foto.jpg`);
  });

  it('Filter „Nur Endgeräte“: Absender ist das Gerät, das das Paket erzeugt hat', () => {
    const { download, topo } = setup();
    const { segs } = download(`${SRV}/bericht.pdf`);
    const data = segs.find((s) => s.seg.data)!;
    const ack = segs.find((s) => s.fromPc && s.seg.ack === 2001)!;
    expect(originName(topo, data.frame)).toBe(t('examples.dl.server'));
    expect(originName(topo, ack.frame)).toBe('PC0');
  });

  it('ungültige IP-Adresse (293.268.1.20) wird sofort gemeldet, ohne DNS-Anfrage', () => {
    const { download } = setup();
    const { r, segs } = download('http://293.268.1.20');
    expect(r?.ok).toBe(false);
    expect(r?.error).toContain('293.268.1.20');
    expect(r?.error).toContain('IP');
    expect(segs).toHaveLength(0);
  });

  it('Befehl download: Tippfehler im Namen → 404 statt Webseite', () => {
    const { topo } = setup();
    const res = runCommands(topo, [{ device: 'PC0', command: `download ${SRV}/berichte.pdf` }]);
    expect(res.results[0].output.join('\n')).toContain('404');
  });

  it('Dateiliste: Text einlesen, Größe begrenzt, im vereinfachten Format erhalten', () => {
    expect(parseFiles('bericht.pdf 5000\n/foto.jpg 99999\nkaputt\nordner/x 10')).toEqual([
      { name: 'bericht.pdf', size: 5000 },
      { name: 'foto.jpg', size: 20000 },
    ]);
    const { topo } = setup();
    const back = specToTopology(topologyToSpec(topo)).topo;
    const srv = back.devices.find((d) => d.type === 'server' && d.services?.http.files?.length)!;
    expect(srv.services?.http.files).toEqual(DOWNLOAD_FILES);
    // Im Browser von PC0 und Notebook0 ist der Fileserver schon eingetragen
    expect(back.devices.filter((d) => d.browserUrl === DOWNLOAD_HOST).map((d) => d.name)).toEqual(['PC0', 'Notebook0']);
  });

  it('Befehl download (MCP)', () => {
    const { topo } = setup();
    const res = runCommands(topo, [{ device: 'PC0', command: `download ${SRV}/bericht.pdf` }]);
    expect(res.results[0].output.join('\n')).toContain('5000 Byte in 6 TCP-Segmenten');
  });
});
