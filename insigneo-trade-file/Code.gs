/**
 * INSIGNEO – TRADES TO DELIVER  (v5 – reglas del rulebook de Andrés + .xls nativo)
 *
 * Fuente: Ledger original, tabs "Trades" y "Orders".
 *  - Semana: lunes a viernes (America/New_York) por Trade Date (TD) del Trades.
 *  - Trades: Broker = Insigneo (excluye internos tipo "BNYM LSxxx"), no Cancelled.
 *  - Orders: Confirmed o Settled (una orden ya liquidada sigue siendo reportable),
 *            join exacto por Trade ID, sin duplicados de Order ID.
 *  - Filas: primero TODAS las de Trade (una por trade), después TODAS las de Order (una por orden).
 *      Suscripción (LYNK SELL):  Trade B / Order S      Redención (LYNK BUY): Trade S / Order B
 *  - Amt (M) = ABS(nominal) / 1.000, entero.
 *  - Trade: precio limpio (3 dec), cuenta LYNKDVPA, TC1 Rate 0.
 *  - Order: cuenta = Sub-account + sufijo Account Type (Cash=1, Margin=2);
 *           comisión:
 *             · Informational Fee (%) p  -> Price = ROUND(limpio * (1 + p/100), 3)
 *             · Placement Fee ($) C fijo -> Price = ROUND(limpio + C / N * 100, 3)
 *             · ambas > 0 -> BLOQUEA (no se aplica dos veces)
 *             · ambas en blanco -> desconocida -> BLOQUEA
 *           TC1 Rate = ROUND(Price - limpio, 3).
 *  - Trader: X-ETN / X-ETNIAS (Service Type). Comisión > 0 obliga X-ETN.
 *            X-ETNIAS solo para XS3376343037 y XS3377444438. Trade hereda si todas sus órdenes coinciden.
 *  - Long Note 2: SOLICITED / UNSOLICITED (Order Origin). Trade hereda si coinciden.
 *  - Fijos: Type A, Sales, 16:00:00, TC1 Code F.
 *  Validación: si algo falla -> "NOT READY TO SEND", celdas en rojo con nota.
 *
 * Exportación: genera el .xls (Excel 97-2003) directamente desde Apps Script
 * (ver XlsWriter.gs) y lo guarda en Trade Desk / Insigneo Trades File.
 * Ya no hace falta el Converter de Windows (Excel + PowerShell).
 */

const CFG = {
  LEDGER_ID: '1f2YNkP3DAJb1r2nSw0hM0bACDuFW4cJk8A-nUST8Gik',
  TRADES_TAB: 'Trades',
  ORDERS_TAB: 'Orders',
  OUTPUT_TAB: 'Trades to Deliver',
  STATUS_TAB: 'Validación',
  EXPORT_FOLDER_ID: '12KNAMMXPs_wHcjI8Ingcfwt-4U9DxrJK', // Trade Desk / Insigneo Trades File
  FILE_PREFIX: 'Insigneo_Trades_to_Deliver_',
  WEEK_TZ: 'America/New_York',
  BROKER: 'Insigneo',
  ORDER_STATUSES: ['confirmed', 'settled'],
  ACCOUNT_LYNK: 'LYNKDVPA',
  IAS_ISINS: ['XS3376343037', 'XS3377444438'],
  ACCOUNT_SUFFIX: { '1': '1', 'cash': '1', '2': '2', 'margin': '2' },
  SERVICE_LABEL: { 'X-ETN': 'brokerage', 'X-ETNIAS': 'advisory' },
  HEADERS: ['B/S', 'Security', 'Amt (M)', 'Price', 'Type', 'Account', 'Settlement',
            'Trader', 'Sales', 'As of Date', 'As of time', 'Long Note 2', 'TC1 Code', 'TC1 Rate'],
  // Formato del template de Insigneo
  HEADER_YELLOW_COLS: [2, 3, 4, 7, 8, 10, 11, 12, 14],
  COL_WIDTHS: [4664, 5377, 5319, 5319, 4353, 7595, 5319, 10838, 4353, 5319, 3329, 4353, 3329, 7595],
  ISIN_COLORS: ['#D9EAF7', '#FCE5CD', '#D9EAD3', '#EAD1DC', '#D0E0E3', '#CFE2F3', '#E6E0F8', '#FDEBD0'],
  TRADE_FILL: '#EEEEEE',
  BLOCK_FILL: '#F4CCCC',
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Insigneo')
    .addItem('Actualizar semana actual', 'updateWeek')
    .addItem('Actualizar otra semana…', 'updateOtherWeek')
    .addSeparator()
    .addItem('Exportar .xls (Excel 97-2003) a Drive', 'exportXls')
    .addItem('Actualizar y exportar .xls (si está READY)', 'updateAndExport')
    .addSeparator()
    .addItem('Instalar actualización automática', 'installTrigger')
    .addToUi();
}

/** Trigger: actualiza y exporta solo si está READY y cambió algo. */
function updateAndExport() {
  const res = updateWeek();
  if (!res.ready || res.rows.length === 0) return;
  const hash = Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.MD5, JSON.stringify(res.rows.map(r => r.values))));
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('lastHash') === hash) return;
  exportXls_();
  props.setProperty('lastHash', hash);
}

/** Menú: pide una fecha y genera la semana (lun–vie) que la contiene. */
function updateOtherWeek() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Otra semana', 'Fecha dentro de la semana (MM/DD/YYYY):', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const d = toDate_(r.getResponseText());
  if (!d) { ui.alert('Fecha inválida. Usá MM/DD/YYYY.'); return; }
  updateWeek(d);
}

function updateWeek(refDate) {
  const { monday, friday } = weekOf_(refDate instanceof Date ? refDate : null);
  const ledger = SpreadsheetApp.openById(CFG.LEDGER_ID);
  const exceptions = [];

  // ---------- Trades ----------
  const tSh = ledger.getSheetByName(CFG.TRADES_TAB);
  const tVals = tSh.getDataRange().getValues();
  const tc = cols_(tVals[0], ['Trade ID', 'ISIN', 'Trade Date', 'Settlement Date',
                              'Quantity of Notes', 'Price', 'Status', 'Trade Type', 'Broker']);
  const n = tVals.length;
  // Fechas como texto visible: el Ledger está en hora de Madrid
  const tdTxt = tSh.getRange(1, tc['Trade Date'] + 1, n, 1).getDisplayValues();
  const sdTxt = tSh.getRange(1, tc['Settlement Date'] + 1, n, 1).getDisplayValues();

  const trades = [];
  const byId = {};
  tVals.forEach((r, i) => {
    if (i === 0) return;
    if (String(r[tc['Broker']]).trim().toLowerCase() !== CFG.BROKER.toLowerCase()) return;
    if (/cancel/i.test(r[tc['Status']])) return;
    const td = toDate_(tdTxt[i][0]);
    if (!td || td < monday || td > friday) return;
    const id = String(r[tc['Trade ID']]).trim();
    if (byId[id]) { exceptions.push('Trade ID duplicado en Trades: ' + id); return; }
    const type = String(r[tc['Trade Type']]).trim().toUpperCase();
    const t = {
      id, isin: String(r[tc['ISIN']]).trim(),
      td: fmt_(td), sd: fmt_(toDate_(sdTxt[i][0])),
      qty: toNum_(r[tc['Quantity of Notes']]),
      clean: round3_(toNum_(r[tc['Price']])),
      subscription: type === 'SELL',
      type, orders: [], skipped: [],
    };
    if (type !== 'SELL' && type !== 'BUY') exceptions.push(id + ': Trade Type desconocido "' + type + '"');
    byId[id] = t;
    trades.push(t);
  });

  // ---------- Orders ----------
  const oSh = ledger.getSheetByName(CFG.ORDERS_TAB);
  const oVals = oSh.getDataRange().getValues();
  const oc = cols_(oVals[0], ['Order ID', 'Trade ID', 'ISIN', 'Quantity of Notes', 'Status',
                              'Sub-account', 'Placement Fee ($)', 'Extra Fields']);
  const infoCol = oVals[0].map(x => String(x).trim()).indexOf('Informational Fee (%)'); // opcional
  // Texto visible: si la columna tiene formato %, getValues() devolvería 0.005 en vez de 0.5
  const infoTxt = infoCol < 0 ? [] : oSh.getRange(1, infoCol + 1, oVals.length, 1).getDisplayValues();
  const seen = {};
  oVals.forEach((r, i) => {
    if (i === 0) return;
    const t = byId[String(r[oc['Trade ID']]).trim()];
    if (!t) return;
    const oid = String(r[oc['Order ID']]).trim();
    const status = String(r[oc['Status']]).trim();
    if (CFG.ORDER_STATUSES.indexOf(status.toLowerCase()) < 0) {
      if (!/cancel/i.test(status)) t.skipped.push(oid + ' (' + status + ')');
      return;
    }
    if (seen[oid]) { exceptions.push('Order ID duplicado: ' + oid); return; }
    seen[oid] = true;
    const ex = extraFields_(r[oc['Extra Fields']]);
    t.orders.push({
      id: oid,
      isin: String(r[oc['ISIN']]).trim(),
      qty: toNum_(r[oc['Quantity of Notes']]),
      sub: String(r[oc['Sub-account']]).trim(),
      fee: optNum_(r[oc['Placement Fee ($)']]),
      pct: infoCol < 0 ? null : optNum_(infoTxt[i][0]),
      extraOk: ex.ok,
      acctType: (ex.value['Account Type'] || ex.label['Account Type'] || '').toLowerCase(),
      acctTypeLabel: (ex.label['Account Type'] || '').toLowerCase(),
      service: (ex.value['Service Type'] || '').toUpperCase(),
      serviceLabel: (ex.label['Service Type'] || '').toLowerCase(),
      origin: (ex.value['Order Origin'] || ex.label['Order Origin'] || '').toUpperCase(),
    });
  });

  // ---------- Construcción + validación ----------
  const tradeRows = [], orderRows = [];
  trades.forEach(t => {
    const tag = t.isin + ' (' + t.td + ')';
    const skippedTxt = t.skipped.length ? ' · no incluidas: ' + t.skipped.join(', ') : '';
    if (t.orders.length === 0) {
      exceptions.push(tag + ': trade sin órdenes Confirmed/Settled en Orders' + skippedTxt);
      return;
    }
    const tradeBS = t.subscription ? 'B' : 'S';
    const orderBS = t.subscription ? 'S' : 'B';
    let sumAbs = 0;
    const traders = new Set(), origins = new Set();

    t.orders.forEach(o => {
      const block = {};
      const oTag = tag + ' / orden ' + o.id;
      const fail = (cols, msg) => { [].concat(cols).forEach(c => { block[c] = msg; }); exceptions.push(oTag + ': ' + msg); };

      if (!o.extraOk) fail([6, 8, 12], 'Extra Fields no es un JSON válido');
      if (o.isin !== t.isin) fail(2, 'ISIN distinto al del trade');
      // Dirección: suscripción -> nominal positivo, redención -> negativo
      if ((t.subscription && o.qty < 0) || (!t.subscription && o.qty > 0)) {
        fail(1, 'signo del nominal no coincide con Trade Type ' + t.type);
      }
      const absQty = Math.abs(o.qty);
      sumAbs += absQty;
      const amt = absQty / 1000;
      if (!absQty) fail(3, 'nominal en cero o vacío');
      else if (amt !== Math.round(amt)) fail(3, 'Amt (M) no entero (' + amt + ')');

      // Comisión: Informational Fee (%) o Placement Fee ($) fijo
      let price = t.clean, tc1 = 0, commission = false;
      if (o.fee === null && o.pct === null) {
        fail([4, 14], 'Placement Fee ($) e Informational Fee (%) en blanco (comisión desconocida)');
      } else if ((o.fee || 0) < 0 || (o.pct || 0) < 0) {
        fail([4, 14], 'comisión negativa');
      } else if (o.fee > 0 && o.pct > 0) {
        fail([4, 14], 'tiene Placement Fee ($) y Informational Fee (%) a la vez');
      } else if (o.pct > 0) {
        commission = true;
        price = round3_(t.clean * (1 + o.pct / 100));
      } else if (o.fee > 0 && absQty) {
        commission = true;
        price = round3_(t.clean + o.fee / absQty * 100);
      }
      tc1 = round3_(price - t.clean);

      // Cuenta
      const suffix = CFG.ACCOUNT_SUFFIX[o.acctType];
      const labelSuffix = CFG.ACCOUNT_SUFFIX[o.acctTypeLabel];
      if (!o.sub) fail(6, 'falta Sub-account');
      if (!suffix) fail(6, 'Account Type inválido o vacío "' + o.acctType + '"');
      else if (labelSuffix && labelSuffix !== suffix) fail(6, 'Account Type: value y valueLabel no coinciden');
      const account = (o.sub || '') + (suffix || '');

      // Trader
      let trader = o.service;
      const expLabel = CFG.SERVICE_LABEL[o.service];
      if (o.serviceLabel && expLabel && o.serviceLabel !== expLabel) {
        fail(8, 'Service Type: value y valueLabel no coinciden');
      }
      if (commission) trader = 'X-ETN'; // comisión > 0 obliga X-ETN
      if (trader !== 'X-ETN' && trader !== 'X-ETNIAS') {
        fail(8, 'Service Type inválido "' + o.service + '"');
      } else if (trader === 'X-ETNIAS' && CFG.IAS_ISINS.indexOf(t.isin) < 0) {
        fail(8, 'X-ETNIAS no permitido para ' + t.isin);
      }
      traders.add(trader);

      // Long Note 2
      if (o.origin !== 'SOLICITED' && o.origin !== 'UNSOLICITED') {
        fail(12, 'Order Origin inválido "' + o.origin + '"');
      }
      origins.add(o.origin);

      orderRows.push({ isin: t.isin, type: 'order', block, values: [
        orderBS, t.isin + ' Corp', amt, price || '', 'A', account, t.sd,
        trader, 'Sales', t.td, '16:00:00', o.origin, 'F', tc1] });
    });

    const tBlock = {};
    const tFail = (col, msg) => { tBlock[col] = msg; exceptions.push(tag + ': ' + msg); };
    if (sumAbs !== Math.abs(t.qty)) {
      tFail(3, 'suma de órdenes (' + sumAbs + ') ≠ nominal del trade (' + Math.abs(t.qty) + ')' + skippedTxt);
    }
    const tAmt = Math.abs(t.qty) / 1000;
    if (tAmt !== Math.round(tAmt)) tFail(3, 'Amt (M) del trade no entero');
    if (!t.clean) tFail(4, 'trade sin precio');
    if (!t.sd) tFail(7, 'trade sin Settlement Date');
    if (traders.size !== 1) tFail(8, 'Traders mixtos entre órdenes -> REVIEW');
    if (origins.size !== 1) tFail(12, 'Order Origin mixto entre órdenes -> REVIEW');

    tradeRows.push({ isin: t.isin, type: 'trade', block: tBlock, values: [
      tradeBS, t.isin + ' Corp', tAmt, t.clean || '', 'A', CFG.ACCOUNT_LYNK, t.sd,
      traders.size === 1 ? [...traders][0] : '', 'Sales', t.td, '16:00:00',
      origins.size === 1 ? [...origins][0] : '', 'F', 0] });
  });

  const rows = tradeRows.concat(orderRows);
  const ready = rows.length > 0 && exceptions.length === 0;
  const status = (rows.length === 0 && exceptions.length === 0) ? 'SIN OPERACIONES'
    : (ready ? 'READY TO SEND' : 'NOT READY TO SEND');
  writeOutput_(rows);
  writeStatus_(status, exceptions, monday, friday);
  PropertiesService.getDocumentProperties().setProperties({ status, week: fmt_(monday) });
  return { rows, ready, status, exceptions };
}

// ---------- Salida en el Sheet ----------
function writeOutput_(rows) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(CFG.OUTPUT_TAB) || ss.insertSheet(CFG.OUTPUT_TAB);
  sh.clear();
  sh.clearNotes();
  const header = sh.getRange(1, 1, 1, 14).setValues([CFG.HEADERS])
    .setFontFamily('Aptos').setFontSize(12).setFontWeight('normal')
    .setHorizontalAlignment('center').setBorder(true, true, true, true, true, true)
    .setBackgrounds([CFG.HEADERS.map((_, c) => CFG.HEADER_YELLOW_COLS.indexOf(c + 1) >= 0 ? '#FFFF00' : null)]);
  CFG.COL_WIDTHS.forEach((w, c) => sh.setColumnWidth(c + 1, Math.round(w / 256 * 7 + 5)));
  if (!rows.length) return header;
  const n = rows.length;
  const rng = sh.getRange(2, 1, n, 14);
  // Texto plano para que Sheets no convierta fechas/horas; números con su formato.
  rng.setNumberFormats(rows.map(() => CFG.HEADERS.map((_, c) =>
    c === 2 ? '0' : (c === 3 || c === 13) ? '0.000' : '@')));
  rng.setValues(rows.map(r => r.values))
    .setFontFamily('Calibri').setFontSize(11)
    .setHorizontalAlignment('center').setBorder(true, true, true, true, true, true);

  const isinColor = {};
  const bg = rows.map(r => {
    if (!isinColor[r.isin]) isinColor[r.isin] = CFG.ISIN_COLORS[Object.keys(isinColor).length % CFG.ISIN_COLORS.length];
    return r.values.map((_, c) => {
      if (r.block[c + 1]) return CFG.BLOCK_FILL;                   // bloqueante
      if (c === 1) return isinColor[r.isin];                       // Security por ISIN
      return r.type === 'trade' ? CFG.TRADE_FILL : null;           // Trade en gris
    });
  });
  rng.setBackgrounds(bg);
  rng.setFontWeights(rows.map(r => r.values.map((_, c) => r.block[c + 1] ? 'bold' : 'normal')));
  rng.setNotes(rows.map(r => r.values.map((_, c) => r.block[c + 1] || '')));
  return rng;
}

function writeStatus_(status, exceptions, monday, friday) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(CFG.STATUS_TAB) || ss.insertSheet(CFG.STATUS_TAB);
  sh.clear();
  const out = [
    ['Estado', status],
    ['Semana (TD)', fmt_(monday) + ' – ' + fmt_(friday)],
    ['Actualizado', Utilities.formatDate(new Date(), CFG.WEEK_TZ, 'MM/dd/yyyy HH:mm:ss') + ' (NY)'],
    ['Último .xls', ''],
    ['', ''], ['Excepciones', exceptions.length ? '' : 'Ninguna'],
  ].concat(exceptions.map(e => ['', e]));
  sh.getRange(1, 1, out.length, 2).setNumberFormat('@').setValues(out);
  sh.getRange('B1').setFontWeight('bold')
    .setBackground(status === 'READY TO SEND' ? '#D9EAD3' : status === 'SIN OPERACIONES' ? '#EEEEEE' : '#F4CCCC');
  sh.autoResizeColumns(1, 2);
}

// ---------- Exportación .xls ----------
/** Menú: exporta la tab "Trades to Deliver" tal como está (incluye ediciones manuales). */
function exportXls() {
  const ui = SpreadsheetApp.getUi();
  const status = PropertiesService.getDocumentProperties().getProperty('status') || '';
  if (status === 'NOT READY TO SEND') {
    const ok = ui.alert('El reporte está NOT READY TO SEND',
      'Hay excepciones sin resolver (ver tab Validación). ¿Exportar igual con el prefijo NOT_READY_?',
      ui.ButtonSet.YES_NO);
    if (ok !== ui.Button.YES) return;
  }
  const file = exportXls_();
  if (!file) { ui.alert('No hay operaciones para exportar.'); return; }
  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:Arial;font-size:13px;line-height:1.7">' +
    '<b>' + file.getName() + '</b><br>Guardado en Trade Desk / Insigneo Trades File.<br>' +
    '<a href="https://drive.google.com/uc?export=download&id=' + file.getId() + '" target="_blank">Descargar .xls</a> · ' +
    '<a href="' + file.getUrl() + '" target="_blank">Ver en Drive</a></div>')
    .setWidth(420).setHeight(130);
  ui.showModalDialog(html, 'Archivo generado');
}

/** Genera el .xls desde la tab de salida y lo guarda en la carpeta de Drive. */
function exportXls_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(CFG.OUTPUT_TAB);
  const last = sh.getLastRow();
  if (last < 2) return null;
  const rng = sh.getRange(1, 1, last, 14);
  const vals = rng.getValues(), disp = rng.getDisplayValues(), bgs = rng.getBackgrounds(),
        weights = rng.getFontWeights(), fams = rng.getFontFamilies(), sizes = rng.getFontSizes();

  const rows = vals.map((row, r) => row.map((v, c) => {
    const numCol = r > 0 && (c === 2 || c === 3 || c === 13);
    return {
      v: numCol && typeof v === 'number' ? v : disp[r][c],
      fmt: numCol ? (c === 2 ? '0' : '0.000') : null,
      fill: bgs[r][c], bold: weights[r][c] === 'bold',
      font: fams[r][c], size: sizes[r][c], border: true, align: 'center',
    };
  }));
  const bytes = XlsWriter.build({ sheetName: CFG.OUTPUT_TAB, colWidths: CFG.COL_WIDTHS, rows });

  const status = PropertiesService.getDocumentProperties().getProperty('status') || '';
  const day = Utilities.formatDate(new Date(), CFG.WEEK_TZ, 'yyyy-MM-dd');
  const folder = DriveApp.getFolderById(CFG.EXPORT_FOLDER_ID);
  let name = (status === 'NOT READY TO SEND' ? 'NOT_READY_' : '') + CFG.FILE_PREFIX + day;
  if (folder.getFilesByName(name + '.xls').hasNext()) {   // no pisar versiones anteriores
    name += '_' + Utilities.formatDate(new Date(), CFG.WEEK_TZ, 'HHmmss');
  }
  const blob = Utilities.newBlob(XlsWriter.toSignedBytes(bytes), 'application/vnd.ms-excel', name + '.xls');
  const file = folder.createFile(blob);
  if (file.getSize() !== bytes.length) throw new Error('El archivo subido no coincide en tamaño: ' + name);

  const st = ss.getSheetByName(CFG.STATUS_TAB);
  if (st) st.getRange('B4').setFormula('=HYPERLINK("' + file.getUrl() + '";"' + file.getName() + '")');
  return file;
}

function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'updateAndExport')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('updateAndExport').timeBased().everyHours(1).create();
  SpreadsheetApp.getActiveSpreadsheet().toast('Actualización automática instalada (cada 1 h).');
}

// ---------- helpers ----------
function cols_(header, names) {
  const h = header.map(x => String(x).trim());
  const out = {};
  names.forEach(name => {
    const i = h.indexOf(name);
    if (i < 0) throw new Error('No encuentro la columna "' + name + '" en el Ledger');
    out[name] = i;
  });
  return out;
}

/** "Extra Fields" = JSON [{label, value, valueLabel}] -> por label (no por posición). */
function extraFields_(v) {
  const out = { ok: true, value: {}, label: {} };
  try {
    (JSON.parse(String(v || '[]')) || []).forEach(f => {
      out.value[f.label] = String(f.value == null ? '' : f.value).trim();
      out.label[f.label] = String(f.valueLabel == null ? '' : f.valueLabel).trim();
    });
  } catch (e) { out.ok = false; }
  return out;
}

/** Lunes–viernes (hora de Nueva York) de la semana de refDate, o de hoy. */
function weekOf_(refDate) {
  const today = refDate || new Date(Utilities.formatDate(new Date(), CFG.WEEK_TZ, 'yyyy/MM/dd'));
  const dow = today.getDay();
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (dow === 0 ? 6 : dow - 1));
  const friday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 4, 23, 59, 59);
  return { monday, friday };
}

function toDate_(v) {
  const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // MM/DD/YYYY
  return m ? new Date(+m[3], +m[1] - 1, +m[2]) : null;
}

function toNum_(v) {
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[$\s]/g, ''));
  const x = parseFloat(s.replace(/[()$,%\s-]/g, '')) || 0;
  return neg ? -x : x;
}

/** Número o null si la celda está vacía (vacío = desconocido, 0 = cero explícito). */
function optNum_(v) {
  return String(v == null ? '' : v).trim() === '' ? null : toNum_(v);
}

function round3_(x) { return Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 1000) / 1000; }

function fmt_(d) {
  return d ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'MM/dd/yyyy') : '';
}
