// Genera un .xls de prueba con XlsWriter.gs (sin APIs de Google).
// Uso: node test/xls_writer.test.js <salida.xls>
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'XlsWriter.gs'), 'utf8') + '\nthis.XlsWriter = XlsWriter;', ctx);

const HEADERS = ['B/S', 'Security', 'Amt (M)', 'Price', 'Type', 'Account', 'Settlement',
  'Trader', 'Sales', 'As of Date', 'As of time', 'Long Note 2', 'TC1 Code', 'TC1 Rate'];
const YELLOW_COLS = [1, 2, 3, 6, 7, 9, 10, 11, 13];
const data = [
  ['B', 'XS3410066198 Corp', 97, 97.41, 'A', 'LYNKDVPA', '12/09/2026', 'X-ETN', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0, 'trade'],
  ['B', 'XS3376343037 Corp', 52, 96.988, 'A', 'LYNKDVPA', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0, 'trade'],
  ['S', 'XS3410066198 Corp', 97, 97.897, 'A', 'TEST000011', '12/09/2026', 'X-ETN', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0.487, 'order'],
  ['S', 'XS3376343037 Corp', 26, 96.988, 'A', 'TEST000022', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'UNSOLICITED', 'F', 0, 'order'],
  ['S', 'XS3376343037 Corp', 26, '', 'A', 'Señal – ñ €', '12/09/2026', 'X-ETNIAS', 'Sales', '12/07/2026', '16:00:00', 'SOLICITED', 'F', 0, 'order'],
];
const isinFill = { 'XS3410066198 Corp': '#D9EAF7', 'XS3376343037 Corp': '#FCE5CD' };
const rows = [HEADERS.map((h, c) => ({ v: h, font: 'Aptos', size: 12, border: true, align: 'center',
  fill: YELLOW_COLS.includes(c) ? '#FFFF00' : null }))];
data.forEach((d, r) => rows.push(d.slice(0, 14).map((v, c) => ({
  v, border: true, align: 'center',
  fmt: c === 2 ? '0' : (c === 3 || c === 13) ? '0.000' : null,
  fill: c === 1 ? isinFill[d[1]] : (r === 4 && c === 3) ? '#F4CCCC' : d[14] === 'trade' ? '#EEEEEE' : null,
  bold: r === 4 && c === 3,
}))));
// Muchas filas extra para forzar varios sectores / CONTINUE de SST
for (let i = 0; i < 1500; i++) rows.push([{ v: 'row ' + i + ' ' + 'x'.repeat(i % 50) }, { v: i * 1.5, fmt: '0.000' }]);

const bytes = ctx.XlsWriter.build({
  sheetName: 'Trades to Deliver',
  colWidths: [4664, 5377, 5319, 5319, 4353, 7595, 5319, 10838, 4353, 5319, 3329, 4353, 3329, 7595],
  rows,
});
const signed = ctx.XlsWriter.toSignedBytes(bytes);
if (signed.some(b => b < -128 || b > 127)) throw new Error('signed bytes fuera de rango');
fs.writeFileSync(process.argv[2] || 'test.xls', Buffer.from(bytes));
console.log('ok', bytes.length, 'bytes');
