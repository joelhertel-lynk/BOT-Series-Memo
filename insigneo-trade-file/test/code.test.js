// Test de punta a punta de Code.gs + XlsWriter.gs con mocks de Apps Script.
// Uso: TZ=America/New_York node test/code.test.js [carpeta_salida]
// Los datos son ficticios (cuentas TEST...), con la misma estructura del Ledger.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const OUT_DIR = process.argv[2] || '.';

// ---------- Ledger simulado ----------
const TRADES_H = ['Product ID', 'Trade ID', 'Series Name', 'Series Number', 'ISIN', 'Settl. ISIN', 'Order Date',
  'Trade Date', 'Settlement Date', 'Cash Funded ($)', 'Quantity of Notes', 'Price', 'Status', 'Trade Type',
  'Sub-Category', 'Cash Location', 'CSV', 'Instructed', 'Fees to Deduct ($)', 'Cash Reserve ($)', 'Net Wire ($)',
  'Custodian', 'Broker', 'Settl. Account', 'Market', 'Currency', 'Comments'];
const ORDERS_H = ['Product ID', 'Order ID', 'Trade ID', 'Series Name', 'Series Number', 'ISIN', 'Min. Subs Amount ($)',
  'Max Cash Amount ($)', 'Cash Funded ($)', 'Quantity of Notes', 'Price', 'Status', 'Channel', 'Instructed By',
  'Distribution Company', 'Financial Advisor', 'Sub-account', 'Markup Fee ($)', 'Placement Fee ($)',
  'Informational Fee (%)', 'Comments', 'Sync Status', 'Extra Fields'];

function trade(o) {
  const r = TRADES_H.map(() => '');
  const set = (k, v) => { r[TRADES_H.indexOf(k)] = v; };
  set('Trade ID', o.id); set('ISIN', o.isin); set('Trade Date', o.td); set('Settlement Date', o.sd);
  set('Quantity of Notes', o.qty); set('Price', o.price); set('Status', o.status || 'Settled');
  set('Trade Type', o.type || 'SELL'); set('Broker', o.broker || 'Insigneo');
  return r;
}
const xf = (acct, origin, service) => JSON.stringify([
  { label: 'Account Type', value: acct, valueLabel: acct === '1' ? 'Cash' : 'Margin' },
  { label: 'Order Origin', value: origin, valueLabel: origin },
  { label: 'Service Type', value: service, valueLabel: service === 'X-ETN' ? 'Brokerage' : 'Advisory' },
]);
function order(o) {
  const r = ORDERS_H.map(() => '');
  const set = (k, v) => { r[ORDERS_H.indexOf(k)] = v; };
  set('Order ID', o.id); set('Trade ID', o.trade); set('ISIN', o.isin); set('Quantity of Notes', o.qty);
  set('Status', o.status || 'Confirmed'); set('Sub-account', o.sub);
  set('Placement Fee ($)', o.fee === undefined ? 0 : o.fee);
  set('Informational Fee (%)', o.pct === undefined ? '' : o.pct);
  set('Extra Fields', o.extra);
  return r;
}

function scenario(name) {
  const T = [TRADES_H], O = [ORDERS_H];
  if (name === 'week1207') { // réplica de la semana del 12/07/2026 (archivo de Andrés del 12/08)
    T.push(trade({ id: 't1', isin: 'XS3410066198', td: '12/07/2026', sd: '12/09/2026', qty: 97000, price: 97.41 }));
    T.push(trade({ id: 'x1', isin: 'XS2564083413', td: '12/07/2026', sd: '12/09/2026', qty: -10000, price: 60.127, type: 'BUY', broker: 'AIVA' }));
    T.push(trade({ id: 'b1', isin: 'XS3410066198', td: '12/07/2026', sd: '12/07/2026', qty: 97000, price: 0, broker: 'BNYM LS159' }));
    T.push(trade({ id: 't2', isin: 'XS3376343037', td: '12/07/2026', sd: '12/09/2026', qty: 52000, price: 96.988 }));
    T.push(trade({ id: 'n1', isin: 'XS3410066198', td: '12/14/2026', sd: '12/16/2026', qty: 205000, price: 0, status: 'Pending' }));
    O.push(order({ id: 'o1', trade: 't1', isin: 'XS3410066198', qty: 97000, sub: 'TEST00001', extra: xf('1', 'Solicited', 'X-ETN') }));
    O.push(order({ id: 'o2', trade: 't2', isin: 'XS3376343037', qty: 26000, sub: 'TEST00002', extra: xf('1', 'Solicited', 'X-ETNIAS') }));
    O.push(order({ id: 'o3', trade: 't2', isin: 'XS3376343037', qty: 26000, sub: 'TEST00003', extra: xf('1', 'Solicited', 'X-ETNIAS') }));
    O.push(order({ id: 's1', trade: 'x1', isin: 'XS2564083413', qty: -10000, sub: 'TEST00009', status: 'Settled', extra: xf('1', 'Solicited', 'X-ETN') }));
    O.push(order({ id: 'o4', trade: 'n1', isin: 'XS3410066198', qty: 205000, sub: 'TEST00004', status: 'Pending', pct: 0.5, extra: xf('2', 'Solicited', 'X-ETN') }));
  }
  if (name === 'fees') { // comisiones % y $, redención y errores
    T.push(trade({ id: 't1', isin: 'XS3410066198', td: '12/14/2026', sd: '12/16/2026', qty: 205000, price: 97.41 }));
    T.push(trade({ id: 't2', isin: 'XS3410066198', td: '12/15/2026', sd: '12/17/2026', qty: -40000, price: 98.123, type: 'BUY' }));
    T.push(trade({ id: 't3', isin: 'XS3376343037', td: '12/16/2026', sd: '12/18/2026', qty: 30000, price: 96.5 }));
    O.push(order({ id: 'o1', trade: 't1', isin: 'XS3410066198', qty: 100000, sub: 'TEST00004', pct: '0.50%', extra: xf('2', 'Solicited', 'X-ETN') }));
    O.push(order({ id: 'o2', trade: 't1', isin: 'XS3410066198', qty: 105000, sub: 'TEST00005', fee: 20, extra: xf('1', 'Unsolicited', 'X-ETN') }));
    O.push(order({ id: 'o3', trade: 't2', isin: 'XS3410066198', qty: -40000, sub: 'TEST00006', extra: xf('1', 'Solicited', 'X-ETN') }));
    O.push(order({ id: 'o4', trade: 't3', isin: 'XS3376343037', qty: 20000, sub: 'TEST00007', fee: '', extra: xf('1', 'Solicited', 'X-ETNIAS') }));
    O.push(order({ id: 'o5', trade: 't3', isin: 'XS3376343037', qty: 10000, sub: 'TEST00008', status: 'Pending', extra: xf('1', 'Solicited', 'X-ETNIAS') }));
  }
  return { T, O };
}

// ---------- Mocks de Apps Script ----------
function ledgerSheet(data) {
  const disp = data.map(r => r.map(v => (typeof v === 'number' ? String(v) : String(v))));
  return {
    getDataRange: () => ({ getValues: () => data }),
    getRange: (r, c, n, w) => ({ getDisplayValues: () => disp.slice(r - 1, r - 1 + n).map(x => x.slice(c - 1, c - 1 + w)) }),
  };
}

function outSheet() {
  const s = { cells: {}, props: {} };
  const key = (r, c) => r + ',' + c;
  const grid = (r0, c0, n, w, prop, m) => {
    for (let i = 0; i < n; i++) for (let j = 0; j < w; j++) {
      const k = key(r0 + i, c0 + j);
      s.cells[k] = s.cells[k] || {};
      s.cells[k][prop] = Array.isArray(m) ? m[i][j] : m;
    }
  };
  const get = (r0, c0, n, w, prop, def) => Array.from({ length: n }, (_, i) => Array.from({ length: w }, (_, j) => {
    const c = s.cells[key(r0 + i, c0 + j)] || {};
    return c[prop] === undefined || c[prop] === null ? def : c[prop];
  }));
  s.getRange = (a, b, n, w) => {
    if (typeof a === 'string') { const m = a.match(/([A-Z])(\d+)/); b = m[1].charCodeAt(0) - 64; a = +m[2]; n = 1; w = 1; }
    n = n || 1; w = w || 1;
    const R = {};
    const chain = (prop) => (m) => { grid(a, b, n, w, prop, m); return R; };
    Object.assign(R, {
      setValues: chain('v'), setValue: chain('v'), setFormula: chain('v'), setNumberFormats: chain('fmt'), setNumberFormat: chain('fmt'),
      setBackgrounds: chain('bg'), setBackground: chain('bg'), setFontWeights: chain('fw'), setFontWeight: chain('fw'),
      setNotes: chain('note'), setFontFamily: chain('ff'), setFontSize: chain('fs'),
      setHorizontalAlignment: () => R, setBorder: () => R,
      getValues: () => get(a, b, n, w, 'v', ''),
      getDisplayValues: () => get(a, b, n, w, 'v', '').map((row, i) => row.map((v, j) => {
        const f = get(a, b, n, w, 'fmt', '')[i][j];
        return typeof v === 'number' ? (f === '0.000' ? v.toFixed(3) : f === '0' ? v.toFixed(0) : String(v)) : String(v);
      })),
      getBackgrounds: () => get(a, b, n, w, 'bg', '#ffffff'),
      getFontWeights: () => get(a, b, n, w, 'fw', 'normal'),
      getFontFamilies: () => get(a, b, n, w, 'ff', 'Arial'),
      getFontSizes: () => get(a, b, n, w, 'fs', 10),
    });
    return R;
  };
  s.clear = () => { s.cells = {}; };
  s.clearNotes = () => {};
  s.setColumnWidth = () => {};
  s.autoResizeColumns = () => {};
  s.getLastRow = () => Math.max(0, ...Object.keys(s.cells).filter(k => s.cells[k].v !== undefined && s.cells[k].v !== '').map(k => +k.split(',')[0]));
  return s;
}

function run(name) {
  const { T, O } = scenario(name);
  const sheets = { 'Trades to Deliver': outSheet(), 'Validación': outSheet() };
  const files = [];
  const store = {};
  const fmtDate = (d, tz, pat) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
    return pat.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day)
      .replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
  };
  const ctx = {
    console,
    SpreadsheetApp: {
      openById: () => ({ getSheetByName: n => ledgerSheet(n === 'Trades' ? T : O) }),
      getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n], insertSheet: n => (sheets[n] = outSheet()) }),
    },
    Utilities: {
      formatDate: fmtDate,
      newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
    },
    Session: { getScriptTimeZone: () => 'America/New_York' },
    PropertiesService: { getDocumentProperties: () => ({ setProperties: o => Object.assign(store, o), getProperty: k => store[k] }) },
    DriveApp: {
      getFolderById: () => ({
        getFilesByName: n => ({ hasNext: () => files.some(f => f.name === n) }),
        createFile: blob => {
          const buf = Buffer.from(blob.bytes.map(b => (b < 0 ? b + 256 : b)));
          fs.writeFileSync(path.join(OUT_DIR, name + '_' + blob.name), buf);
          const f = { name: blob.name, getSize: () => buf.length, getUrl: () => 'https://drive/x', getName: () => blob.name, getId: () => 'id' };
          files.push(f);
          return f;
        },
      }),
    },
  };
  vm.createContext(ctx);
  const src = ['XlsWriter.gs', 'Code.gs'].map(f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  vm.runInContext(src + '\nthis.updateWeek = updateWeek; this.exportXls_ = exportXls_;', ctx);
  const ref = vm.runInContext({ week1207: 'new Date(2026, 11, 9)', fees: 'new Date(2026, 11, 16)' }[name], ctx);
  const res = ctx.updateWeek(ref);
  const file = ctx.exportXls_();
  return { res, file, out: sheets['Trades to Deliver'], status: sheets['Validación'] };
}

const plain = x => JSON.parse(JSON.stringify(x));

// ---------- Escenario 1: semana del 12/07 (debe igualar al archivo de Andrés) ----------
let { res, file } = run('week1207');
assert.strictEqual(res.status, 'READY TO SEND', JSON.stringify(res.exceptions));
assert.deepStrictEqual(plain(res.rows.map(r => r.values)), [
  ['B', 'XS3410066198 Corp', 97, 97.41, 'A', 'LYNKDVPA', '12/09/2026', 'X-ETN', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0],
  ['B', 'XS3376343037 Corp', 52, 96.988, 'A', 'LYNKDVPA', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0],
  ['S', 'XS3410066198 Corp', 97, 97.41, 'A', 'TEST000011', '12/09/2026', 'X-ETN', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0],
  ['S', 'XS3376343037 Corp', 26, 96.988, 'A', 'TEST000021', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0],
  ['S', 'XS3376343037 Corp', 26, 96.988, 'A', 'TEST000031', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0],
]);
assert.ok(/^Insigneo_Trades_to_Deliver_\d{4}-\d{2}-\d{2}\.xls$/.test(file.name), file.name);
console.log('week1207 OK ->', file.name);

// ---------- Escenario 2: comisiones %, $ fijo, redención y bloqueos ----------
({ res, file } = run('fees'));
assert.strictEqual(res.status, 'NOT READY TO SEND');
const v = plain(res.rows.map(r => r.values));
// trades: t1 suscripción B, t2 redención S, t3 suscripción B
assert.deepStrictEqual(v.slice(0, 3).map(r => [r[0], r[2], r[3], r[13]]), [['B', 205, 97.41, 0], ['S', 40, 98.123, 0], ['B', 30, 96.5, 0]]);
// o1: 0.50% -> 97.41 * 1.005 = 97.897 ; TC1 0.487 ; cuenta Margin=2
assert.deepStrictEqual([v[3][0], v[3][2], v[3][3], v[3][5], v[3][13]], ['S', 100, 97.897, 'TEST000042', 0.487]);
// o2: $20 fijo sobre 105,000 -> 20/105000*100 = 0.019 -> 97.429 ; UNSOLICITED
assert.deepStrictEqual([v[4][3], v[4][11], v[4][13]], [97.429, 'UNSOLICITED', 0.019]);
// trade t1 con Long Note mixto -> bloqueo en col 12
assert.ok(res.rows[0].block[12]);
// o3 redención: Order B, Amt positivo
assert.deepStrictEqual([v[5][0], v[5][2]], ['B', 40]);
// o4 sin Placement Fee -> bloqueo de precio ; t3 no suma (orden Pending excluida)
assert.ok(res.rows[6].block[4] && res.rows[2].block[3]);
assert.ok(res.exceptions.some(e => /no incluidas: o5 \(Pending\)/.test(e)), res.exceptions.join('\n'));
assert.ok(/^NOT_READY_Insigneo_Trades_to_Deliver_/.test(file.name), file.name);
console.log('fees OK ->', file.name);
console.log(res.exceptions.map(e => '  · ' + e).join('\n'));
