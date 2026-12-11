# Insigneo – Trades to Deliver (Google Sheets)

Genera el reporte semanal **Trades to Deliver** de Insigneo y el **.xls (Excel 97-2003)**
directamente desde Google Sheets. Reemplaza al *Insigneo Portable Converter*
(Excel + PowerShell en Windows + Drive Desktop).

Sheet: [Insigneo Trade File](https://docs.google.com/spreadsheets/d/1KNxAtyeJ8LcbMfgHTYNP6_j9vjxco_KVR9pv7vBdGJw/edit)

| Archivo | Qué hace |
|---|---|
| `Code.gs` | Lee el Ledger (Trades/Orders), aplica el rulebook, escribe las tabs *Trades to Deliver* y *Validación*, exporta el .xls |
| `XlsWriter.gs` | Generador de .xls BIFF8 en JavaScript puro (sin Excel) |
| `test/` | Tests en Node con mocks de Apps Script (datos ficticios) |

## Instalación

1. En el Sheet: **Extensiones → Apps Script**.
2. Reemplazá el contenido de `Code.gs` por el de este repo.
3. Creá un archivo nuevo **`XlsWriter`** (+ → Secuencia de comandos) y pegá `XlsWriter.gs`.
4. Guardá, recargá el Sheet y autorizá el script la primera vez.

## Uso (menú **Insigneo**)

| Opción | Resultado |
|---|---|
| Actualizar semana actual | Arma el reporte lun–vie (NY) por Trade Date |
| Actualizar otra semana… | Igual, para la semana de una fecha dada |
| Exportar .xls (Excel 97-2003) a Drive | Guarda `Insigneo_Trades_to_Deliver_YYYY-MM-DD.xls` en *Trade Desk / Insigneo Trades File* y muestra el link de descarga |
| Actualizar y exportar .xls (si está READY) | Lo que corre el trigger automático |
| Instalar actualización automática | Trigger cada 1 h |

- El .xls sale de la tab tal como está: si corregís una celda a mano, se exporta corregida.
- Si el estado es `NOT READY TO SEND`, pide confirmación y el archivo lleva el prefijo `NOT_READY_`.
- Si ya existe un archivo con el mismo nombre, se agrega la hora (`_HHmmss`); nunca se pisa.

## Reglas (resumen)

Basadas en el rulebook de Capital Markets (skill `insigneo-trades-output`).

- **Trades**: Broker = Insigneo, TD en la semana, no Cancelled.
- **Orders**: solo **Confirmed**, join exacto por Trade ID.
- **Comisión de la orden**: `Informational Fee (%)` → `Price = ROUND(limpio × (1 + p/100), 3)`;
  `Placement Fee ($)` → `Price = ROUND(limpio + C / N × 100, 3)`; `TC1 Rate = Price − limpio`.
  Ambas > 0, o ambas vacías → bloquea.
- **Bloqueos** (celda roja con nota + detalle en *Validación*): suma de órdenes ≠ trade, signo vs Trade Type,
  cuenta/Account Type, Service Type, Order Origin, Trader o Long Note mixtos, trade sin precio, etc.

## Tests

```bash
cd insigneo-trade-file
TZ=America/New_York node test/code.test.js /tmp
node test/xls_writer.test.js /tmp/test.xls
```

`code.test.js` reproduce la semana del 12/07/2026 (con órdenes Confirmed) y verifica que el resultado coincide
con el archivo enviado a Insigneo el 12/08; además prueba comisiones %, $ fijo, redenciones y bloqueos.
