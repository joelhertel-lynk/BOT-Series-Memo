/**
 * XlsWriter.gs — genera archivos Excel 97-2003 (.xls, BIFF8) en JavaScript puro.
 *
 * Reemplaza al "Insigneo Portable Converter" (Excel + PowerShell en Windows):
 * el .xls se arma directamente desde Apps Script, sin Excel ni Drive Desktop.
 *
 * Uso:
 *   const bytes = XlsWriter.build({
 *     sheetName: 'Trades to Deliver',
 *     colWidths: [4664, 5377, ...],            // ancho en 1/256 de carácter (opcional)
 *     rows: [[{ v: 'B/S', fill: '#FFFF00', font: 'Aptos', size: 12, border: true, align: 'center' }, ...], ...],
 *   });
 *   // celda: v = string | number | '' ; fmt = '0' | '0.000' | ... ; bold = true/false
 *   const blob = Utilities.newBlob(XlsWriter.toSignedBytes(bytes), 'application/vnd.ms-excel', 'x.xls');
 *
 * Sin dependencias de Google: también corre en Node (ver test/).
 */
var XlsWriter = (function () {
  'use strict';

  // Paleta por defecto de BIFF8 (índices 8..63).
  var DEFAULT_PALETTE = [
    '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
    '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
    '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
    '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
    '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
    '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
    '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
  ];
  var BUILTIN_FORMATS = { 'General': 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '@': 49 };
  var MAX_RECORD = 8224;

  // ---------- bytes ----------
  function Buf() { this.b = []; }
  Buf.prototype.u8 = function (v) { this.b.push(v & 0xFF); return this; };
  Buf.prototype.u16 = function (v) { this.b.push(v & 0xFF, (v >>> 8) & 0xFF); return this; };
  Buf.prototype.u32 = function (v) {
    v = v >>> 0;
    this.b.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF);
    return this;
  };
  Buf.prototype.f64 = function (v) {
    var dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, v, true);
    for (var i = 0; i < 8; i++) this.b.push(dv.getUint8(i));
    return this;
  };
  Buf.prototype.raw = function (arr) { for (var i = 0; i < arr.length; i++) this.b.push(arr[i]); return this; };
  Buf.prototype.len = function () { return this.b.length; };

  function isLatin1(s) {
    for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xFF) return false;
    return true;
  }
  function chars(buf, s, compressed) {
    for (var i = 0; i < s.length; i++) {
      if (compressed) buf.u8(s.charCodeAt(i)); else buf.u16(s.charCodeAt(i));
    }
  }
  /** XLUnicodeString: longitud de 16 bits. */
  function str16(buf, s) { var c = isLatin1(s); buf.u16(s.length).u8(c ? 0 : 1); chars(buf, s, c); return buf; }
  /** ShortXLUnicodeString: longitud de 8 bits. */
  function str8(buf, s) { var c = isLatin1(s); buf.u8(s.length).u8(c ? 0 : 1); chars(buf, s, c); return buf; }

  function rec(out, id, body) {
    var data = body instanceof Buf ? body.b : (body || []);
    if (data.length > MAX_RECORD) throw new Error('Registro BIFF demasiado largo: 0x' + id.toString(16));
    out.u16(id).u16(data.length).raw(data);
  }

  function hexToRgb(hex) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)];
  }
  function normColor(c) {
    if (!c) return null;
    var h = String(c).replace('#', '').toUpperCase();
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9A-F]{6}$/.test(h) || h === 'FFFFFF') return null; // blanco = sin relleno
    return h;
  }

  // ---------- estilos ----------
  function Styles() {
    this.palette = DEFAULT_PALETTE.slice();
    this.colorIdx = {};      // 'RRGGBB' -> índice de paleta
    this.nextSlot = 1;       // se reemplazan slots desde el índice 9 (el 8 queda negro para bordes)
    this.fonts = [];         // {name,size,bold}
    this.fontIdx = {};
    this.formats = [];       // {code, idx}
    this.formatIdx = {};
    this.xfs = [];           // {font, fmt, fill, border, align}
    this.xfIdx = {};
    this.font({ name: 'Calibri', size: 11, bold: false }); // fuente por defecto (índice 0)
  }
  Styles.prototype.color = function (hex) {
    if (this.colorIdx[hex] !== undefined) return this.colorIdx[hex];
    if (this.nextSlot >= 56) throw new Error('Demasiados colores distintos (máx. 55)');
    var slot = this.nextSlot++;
    this.palette[slot] = hex;
    this.colorIdx[hex] = slot + 8;
    return slot + 8;
  };
  Styles.prototype.font = function (f) {
    var key = f.name + '|' + f.size + '|' + (f.bold ? 1 : 0);
    if (this.fontIdx[key] === undefined) {
      var i = this.fonts.length;
      this.fonts.push(f);
      // El índice de fuente 4 no existe en BIFF: a partir de la 5.ª fuente se suma 1.
      this.fontIdx[key] = i >= 4 ? i + 1 : i;
    }
    return this.fontIdx[key];
  };
  Styles.prototype.format = function (code) {
    if (!code || code === 'General') return 0;
    if (BUILTIN_FORMATS[code] !== undefined) return BUILTIN_FORMATS[code];
    if (this.formatIdx[code] === undefined) {
      var idx = 164 + this.formats.length;
      this.formats.push({ code: code, idx: idx });
      this.formatIdx[code] = idx;
    }
    return this.formatIdx[code];
  };
  Styles.prototype.xf = function (cell) {
    var font = this.font({ name: cell.font || 'Calibri', size: cell.size || 11, bold: !!cell.bold });
    var fmt = this.format(cell.fmt);
    var fillHex = normColor(cell.fill);
    var fill = fillHex ? this.color(fillHex) : 0;
    var align = { left: 1, center: 2, right: 3 }[cell.align] || 0;
    var border = cell.border ? 1 : 0;
    var key = [font, fmt, fill, align, border].join('|');
    if (this.xfIdx[key] === undefined) {
      this.xfIdx[key] = 16 + this.xfs.length; // 0..14 = style XFs, 15 = celda por defecto
      this.xfs.push({ font: font, fmt: fmt, fill: fill, align: align, border: border });
    }
    return this.xfIdx[key];
  };

  function xfBody(o) {
    var b = new Buf();
    b.u16(o.font).u16(o.fmt).u16(o.style ? 0xFFF5 : 0x0001);
    b.u8((o.align || 0) | 0x20);          // horizontal + vertical abajo
    b.u8(0).u8(0);                         // rotación, indent/shrink
    b.u8(o.style ? (o.used === undefined ? 0xF4 : o.used) : 0xFC);
    var bs = o.border ? 1 : 0, bc = o.border ? 8 : 0;
    var border1 = bs | (bs << 4) | (bs << 8) | (bs << 12) | (bc << 16) | (bc << 23);
    var border2 = bc | (bc << 7) | ((o.fill ? 1 : 0) << 26);
    b.u32(border1).u32(border2);
    b.u16((o.fill ? o.fill : 0x40) | (0x41 << 7));
    return b;
  }

  // ---------- workbook ----------
  function build(spec) {
    var rows = spec.rows || [];
    var sheetName = String(spec.sheetName || 'Sheet1').substr(0, 31);
    var st = new Styles();

    // 1) Celdas -> XF / SST
    var sst = [], sstIdx = {}, sstTotal = 0;
    var cells = [];   // {r, c, xf, kind, val}
    var ncols = 0;
    rows.forEach(function (row, r) {
      ncols = Math.max(ncols, row.length);
      row.forEach(function (cell, c) {
        if (cell === null || cell === undefined) return;
        if (typeof cell !== 'object') cell = { v: cell };
        var xf = st.xf(cell);
        var v = cell.v;
        if (typeof v === 'number' && isFinite(v)) {
          cells.push({ r: r, c: c, xf: xf, kind: 'num', val: v });
        } else if (v === '' || v === null || v === undefined) {
          cells.push({ r: r, c: c, xf: xf, kind: 'blank' });
        } else {
          var s = String(v);
          if (sstIdx[s] === undefined) { sstIdx[s] = sst.length; sst.push(s); }
          sstTotal++;
          cells.push({ r: r, c: c, xf: xf, kind: 'str', val: sstIdx[s] });
        }
      });
    });

    // 2) Hoja (substream). Se arma primero para conocer su tamaño.
    var sh = new Buf();
    rec(sh, 0x0809, new Buf().u16(0x0600).u16(0x0010).u16(0x0DBB).u16(0x07CC).u32(0).u32(6)); // BOF
    rec(sh, 0x0055, new Buf().u16(8)); // DEFCOLWIDTH
    (spec.colWidths || []).forEach(function (w, c) {
      if (!w) return;
      rec(sh, 0x007D, new Buf().u16(c).u16(c).u16(Math.min(w, 0xFFFF)).u16(15).u16(0).u16(0)); // COLINFO
    });
    rec(sh, 0x0200, new Buf().u32(0).u32(rows.length).u16(0).u16(ncols).u16(0)); // DIMENSIONS
    rows.forEach(function (row, r) {
      rec(sh, 0x0208, new Buf().u16(r).u16(0).u16(row.length).u16(0x00FF).u16(0).u16(0).u16(0x0100).u16(0x000F)); // ROW
    });
    cells.forEach(function (x) {
      if (x.kind === 'num') rec(sh, 0x0203, new Buf().u16(x.r).u16(x.c).u16(x.xf).f64(x.val));        // NUMBER
      else if (x.kind === 'str') rec(sh, 0x00FD, new Buf().u16(x.r).u16(x.c).u16(x.xf).u32(x.val));   // LABELSST
      else rec(sh, 0x0201, new Buf().u16(x.r).u16(x.c).u16(x.xf));                                      // BLANK
    });
    rec(sh, 0x023E, new Buf().u16(0x06B6).u16(0).u16(0).u16(0x40).u16(0).u16(0).u16(0).u32(0)); // WINDOW2
    rec(sh, 0x000A, []); // EOF

    // 3) Globals
    var g = new Buf();
    rec(g, 0x0809, new Buf().u16(0x0600).u16(0x0005).u16(0x0DBB).u16(0x07CC).u32(0).u32(6)); // BOF
    rec(g, 0x00E1, new Buf().u16(0x04B0)); // INTERFACEHDR
    rec(g, 0x00C1, new Buf().u16(0));      // MMS
    rec(g, 0x00E2, []);                    // INTERFACEEND
    var wa = str16(new Buf(), 'LYNK Markets');
    while (wa.len() < 112) wa.u8(0x20);
    rec(g, 0x005C, wa);                    // WRITEACCESS
    rec(g, 0x0042, new Buf().u16(0x04B0)); // CODEPAGE (UTF-16)
    rec(g, 0x0161, new Buf().u16(0));      // DSF
    rec(g, 0x013D, new Buf().u16(1));      // TABID
    rec(g, 0x009C, new Buf().u16(0x0E));   // FNGROUPCOUNT
    rec(g, 0x0019, new Buf().u16(0));      // WINDOWPROTECT
    rec(g, 0x0012, new Buf().u16(0));      // PROTECT
    rec(g, 0x0013, new Buf().u16(0));      // PASSWORD
    rec(g, 0x01AF, new Buf().u16(0));      // PROT4REV
    rec(g, 0x01BC, new Buf().u16(0));      // PROT4REVPASS
    rec(g, 0x0040, new Buf().u16(0));      // BACKUP
    rec(g, 0x008D, new Buf().u16(0));      // HIDEOBJ
    rec(g, 0x003D, new Buf().u16(0x01E0).u16(0x005A).u16(0x3FCF).u16(0x2A4E).u16(0x0038)
      .u16(0).u16(0).u16(1).u16(0x0258)); // WINDOW1
    rec(g, 0x0022, new Buf().u16(0));      // DATEMODE (1900)
    rec(g, 0x000E, new Buf().u16(1));      // PRECISION
    rec(g, 0x01B7, new Buf().u16(0));      // REFRESHALL
    rec(g, 0x00DA, new Buf().u16(0));      // BOOKBOOL

    // FONT: se escriben al menos 5 (la 5.ª ocupa el índice 5; el 4 no existe).
    var fonts = st.fonts.slice();
    while (fonts.length < 4) fonts.push(fonts[0]);
    fonts.forEach(function (f) {
      var b = new Buf();
      b.u16(Math.round(f.size * 20)).u16(f.bold ? 1 : 0).u16(0x7FFF).u16(f.bold ? 700 : 400)
        .u16(0).u8(0).u8(2).u8(0).u8(0);
      str8(b, f.name);
      rec(g, 0x0031, b);
    });
    st.formats.forEach(function (f) { rec(g, 0x041E, str16(new Buf().u16(f.idx), f.code)); }); // FORMAT

    // XF: 15 de estilo + 1 de celda por defecto + los de las celdas.
    rec(g, 0x00E0, xfBody({ font: 0, fmt: 0, style: true, used: 0 }));
    for (var i = 1; i < 15; i++) rec(g, 0x00E0, xfBody({ font: 0, fmt: 0, style: true }));
    rec(g, 0x00E0, (function () { var b = xfBody({ font: 0, fmt: 0 }); b.b[7] = 0; return b; })());
    st.xfs.forEach(function (x) { rec(g, 0x00E0, xfBody(x)); });

    rec(g, 0x0293, new Buf().u16(0x8000).u8(0).u8(0xFF)); // STYLE "Normal"
    var pal = new Buf().u16(56);
    st.palette.forEach(function (hex) { var c = hexToRgb(hex); pal.u8(c[0]).u8(c[1]).u8(c[2]).u8(0); });
    rec(g, 0x0092, pal);                                 // PALETTE
    rec(g, 0x0160, new Buf().u16(1));                    // USESELFS

    var bsPos = g.len() + 4;                             // posición del campo lbPlyPos
    rec(g, 0x0085, str8(new Buf().u32(0).u8(0).u8(0), sheetName)); // BOUNDSHEET
    rec(g, 0x008C, new Buf().u16(1).u16(1));             // COUNTRY

    writeSst(g, sst, sstTotal);
    rec(g, 0x000A, []);                                  // EOF

    // Offset de la hoja dentro del stream
    var off = g.len();
    g.b[bsPos] = off & 0xFF; g.b[bsPos + 1] = (off >>> 8) & 0xFF;
    g.b[bsPos + 2] = (off >>> 16) & 0xFF; g.b[bsPos + 3] = (off >>> 24) & 0xFF;

    return compoundFile(g.b.concat(sh.b));
  }

  /** SST + CONTINUE + EXTSST (los strings nunca se cortan entre registros). */
  function writeSst(g, sst, total) {
    var bucket = Math.max(8, Math.ceil(sst.length / 128));
    var ext = [];             // [streamPos, offsetInRecord]
    var recStart = g.len();
    var cur = new Buf().u32(total).u32(sst.length);
    var curId = 0x00FC;
    function flush() { rec(g, curId, cur); curId = 0x003C; recStart = g.len(); cur = new Buf(); }
    sst.forEach(function (s, i) {
      var sb = str16(new Buf(), s);
      if (sb.len() > MAX_RECORD) throw new Error('Texto demasiado largo para una celda .xls');
      if (cur.len() + sb.len() > MAX_RECORD) flush();
      if (i % bucket === 0) ext.push([recStart + 4 + cur.len(), 4 + cur.len()]);
      cur.raw(sb.b);
    });
    rec(g, curId, cur);
    var e = new Buf().u16(bucket);
    ext.forEach(function (x) { e.u32(x[0]).u16(x[1]).u16(0); });
    rec(g, 0x00FF, e);
  }

  // ---------- contenedor OLE2 / Compound File Binary ----------
  function compoundFile(stream) {
    var SECTOR = 512, ENDCHAIN = 0xFFFFFFFE, FREE = 0xFFFFFFFF, FATSECT = 0xFFFFFFFD, NOSTREAM = 0xFFFFFFFF;
    var data = stream.slice();
    while (data.length < 4096) data.push(0);   // evita el mini-stream (< 4096 bytes)
    var nWb = Math.ceil(data.length / SECTOR);
    var nFat = 1;
    while (nWb + 1 + nFat > nFat * 128) nFat++;
    if (nFat > 109) throw new Error('Archivo demasiado grande');
    var dirSector = nWb, fatStart = nWb + 1;

    var out = new Buf();
    // Header
    out.raw([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
    for (var i = 0; i < 16; i++) out.u8(0);         // CLSID
    out.u16(0x003E).u16(0x0003).u16(0xFFFE).u16(9).u16(6);
    for (i = 0; i < 6; i++) out.u8(0);
    out.u32(0).u32(nFat).u32(dirSector).u32(0).u32(4096)
      .u32(ENDCHAIN).u32(0).u32(ENDCHAIN).u32(0);
    for (i = 0; i < 109; i++) out.u32(i < nFat ? fatStart + i : FREE);

    // Workbook
    out.raw(data);
    while (out.len() % SECTOR) out.u8(0);

    // Directorio (4 entradas de 128 bytes)
    function dirEntry(name, type, child, start, size) {
      var d = new Buf();
      for (var k = 0; k < 32; k++) d.u16(k < name.length ? name.charCodeAt(k) : 0);
      d.u16(name ? (name.length + 1) * 2 : 0).u8(type).u8(type ? 1 : 0);
      d.u32(NOSTREAM).u32(NOSTREAM).u32(child);
      for (k = 0; k < 16; k++) d.u8(0);
      d.u32(0);
      for (k = 0; k < 16; k++) d.u8(0);
      d.u32(start).u32(size).u32(0);
      return d.b;
    }
    out.raw(dirEntry('Root Entry', 5, 1, ENDCHAIN, 0));
    out.raw(dirEntry('Workbook', 2, NOSTREAM, 0, data.length));
    out.raw(dirEntry('', 0, NOSTREAM, 0, 0));
    out.raw(dirEntry('', 0, NOSTREAM, 0, 0));

    // FAT
    var fat = [];
    for (i = 0; i < nWb; i++) fat.push(i === nWb - 1 ? ENDCHAIN : i + 1);
    fat.push(ENDCHAIN);                              // directorio
    for (i = 0; i < nFat; i++) fat.push(FATSECT);
    while (fat.length < nFat * 128) fat.push(FREE);
    fat.forEach(function (v) { out.u32(v); });
    return out.b;
  }

  /** Apps Script (Utilities.newBlob) necesita bytes con signo (-128..127). */
  function toSignedBytes(bytes) {
    return bytes.map(function (b) { return b > 127 ? b - 256 : b; });
  }

  return { build: build, toSignedBytes: toSignedBytes };
})();
