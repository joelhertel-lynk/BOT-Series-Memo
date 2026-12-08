# SeriesMemoBot

Bot de Slack que responde preguntas sobre los **Series Memorandum (SM)** de las series ETN, leyendo los PDFs de la carpeta **"TSs"** de Google Drive. Las respuestas salen solo del documento e incluyen **citas con número de página** y enlace al PDF.

```
@SeriesMemoBot ¿Cuál es la fecha de vencimiento de LS194?
@SeriesMemoBot ¿Qué comisiones tiene XS3565265546?
@SeriesMemoBot Compara el subyacente de LS194 y LS195
   └─ (en el hilo) ¿Y quién es el agente de cálculo?
@SeriesMemoBot lista         → series disponibles
@SeriesMemoBot actualizar    → re-sincroniza con Drive
```

También responde por mensaje directo.

## Cómo funciona

1. **Sincronización** (al arrancar y cada `SYNC_INTERVAL_MINUTES`): lista los PDFs de la carpeta de Drive, sube cada uno **una vez** a la Files API de Anthropic y guarda el `file_id` en `data/catalog.json`. Si un PDF cambia, se vuelve a subir.
2. **Identificación de la serie**: se detecta el código (`LS194`, `LF056`, `S1006`…) o el ISIN en la pregunta, a partir del nombre del archivo (`LS194 XS3565265546 SM.pdf`).
3. **Respuesta**: Claude lee el PDF completo (texto, tablas e imágenes), con citas activadas. El PDF queda en **caché**, así que las preguntas siguientes en el mismo hilo son más rápidas y baratas.

```
bot/
  config.py     variables de entorno
  drive.py      lectura de la carpeta de Drive (solo lectura)
  catalog.py    sincronización Drive → Files API + búsqueda por serie/ISIN
  qa.py         llamada a Claude (citas, caché, prompt del sistema)
  slack_app.py  eventos de Slack (menciones y DMs, hilos)
main.py         punto de entrada
```

## Puesta en marcha

### 1. Claude API
Crea una API key en <https://platform.claude.com> (cuenta de la organización) → `ANTHROPIC_API_KEY`.

### 2. Google Drive (cuenta de servicio)
1. En Google Cloud: crea un proyecto → habilita **Google Drive API** → crea una **cuenta de servicio** → descarga su clave JSON como `service-account.json`.
2. En Drive, **comparte la carpeta "TSs" con el email de la cuenta de servicio** (permiso *Lector*).
3. `DRIVE_FOLDER_ID` ya viene con el ID de "TSs" en `.env.example`.

> Si la política de Google Workspace no permite claves de cuenta de servicio, pedid a IT que la cree o que habilite *domain-wide delegation*.

### 3. Slack
1. <https://api.slack.com/apps> → *Create New App* → *From a manifest* → pega `slack-manifest.yml`.
2. *Install to Workspace* → copia el **Bot Token** (`xoxb-…`) → `SLACK_BOT_TOKEN`.
3. *Basic Information → App-Level Tokens* → genera uno con scope `connections:write` (`xapp-…`) → `SLACK_APP_TOKEN`.
4. Invita al bot a los canales: `/invite @SeriesMemoBot`.

Socket Mode: **no hace falta URL pública** ni abrir puertos.

### 4. Ejecutar

```bash
cp .env.example .env        # y rellena los valores
pip install -r requirements.txt
python main.py --sync       # primera sincronización (sube los PDFs)
python main.py              # arranca el bot
```

Con Docker (recomendado en servidor; `data/` como volumen para no re-subir los PDFs):

```bash
docker build -t seriesmemobot .
docker run -d --env-file .env -v $PWD/data:/app/data \
  -v $PWD/service-account.json:/app/service-account.json:ro seriesmemobot
```

Cualquier VM o servicio con proceso siempre encendido sirve (Cloud Run con *min instances = 1*, ECS, una VM pequeña…).

## Costes orientativos

Modelo por defecto: `claude-opus-5-5` ($4 / M tokens de entrada, $20 / M de salida). Un SM de ~100 páginas son del orden de 150–250 K tokens:
- 1.ª pregunta sobre un SM: ~$0,6–1,2 (incluye escribir la caché).
- Preguntas siguientes en el mismo hilo (en < 5 min): mucho más baratas (lectura desde caché).

Para abaratar se puede cambiar `CLAUDE_MODEL=claude-sonnet-5-5` en el `.env` (menor coste, algo menos de precisión). El consumo de cada llamada queda en el log (`Uso: input=… cache_read=…`).

## Seguridad y alcance

- Acceso a Drive **solo lectura** y limitado a la carpeta compartida.
- Los PDFs se suben a la Files API de Anthropic de la organización; se borran de allí si se eliminan de Drive.
- Las respuestas son informativas y no constituyen asesoramiento legal ni financiero; el bot remite siempre al SM oficial.
- Uso interno: no conectar a canales con clientes externos.
