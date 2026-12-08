"""Bot de Slack: responde preguntas sobre los Series Memorandum.

Uso en Slack:
  @SeriesMemoBot ¿Cuál es la fecha de vencimiento de LS194?
  @SeriesMemoBot Compara las comisiones de LS194 y LS195
  (en el mismo hilo) ¿Y el emisor?          -> sigue usando el mismo SM
  @SeriesMemoBot lista                        -> series disponibles
  @SeriesMemoBot actualizar                   -> re-sincroniza con Drive
"""
import logging
import re
import threading
from collections import defaultdict

import anthropic
from slack_bolt import App

from .catalog import Catalog
from .config import settings
from .qa import Conversation, SeriesMemoQA

log = logging.getLogger(__name__)

MENTION_RE = re.compile(r"<@[A-Z0-9]+>")

HELP = (
    "Pregúntame sobre cualquier Series Memorandum indicando la *serie* o el *ISIN*.\n"
    "• `¿Cuál es el vencimiento de LS194?`\n"
    "• `¿Qué comisiones tiene XS3565265546?`\n"
    "• `Compara el subyacente de LS194 y LS195`\n"
    "Después puedes seguir preguntando en el mismo hilo sin repetir la serie.\n"
    "Comandos: `lista` (series disponibles), `actualizar` (sincronizar con Drive)."
)


def build_app(catalog: Catalog, qa: SeriesMemoQA) -> App:
    app = App(token=settings.slack_bot_token)
    conversations: dict[tuple[str, str], Conversation] = {}
    locks: defaultdict[tuple[str, str], threading.Lock] = defaultdict(threading.Lock)

    def handle(text: str, channel: str, thread_ts: str, client) -> None:
        question = MENTION_RE.sub("", text or "").strip()
        lowered = question.lower()

        if lowered in {"", "ayuda", "help"}:
            client.chat_postMessage(channel=channel, thread_ts=thread_ts, text=HELP)
            return
        if lowered in {"lista", "series", "list"}:
            entries = catalog.all()
            lines = [f"• *{e.series or '—'}* {e.isin or ''} — <{e.web_link}|{e.name}>" for e in entries]
            body = "\n".join(lines) or "No hay Series Memorandum sincronizados todavía."
            client.chat_postMessage(
                channel=channel, thread_ts=thread_ts,
                text=f"*Series Memorandum disponibles ({len(entries)}):*\n{body}",
            )
            return
        if lowered in {"actualizar", "sync", "sincronizar"}:
            client.chat_postMessage(channel=channel, thread_ts=thread_ts, text="🔄 Sincronizando con Drive…")
            stats = catalog.sync(settings.drive_folder_id, settings.drive_recursive)
            client.chat_postMessage(channel=channel, thread_ts=thread_ts, text=f"✅ Listo: {stats}")
            return

        key = (channel, thread_ts)
        with locks[key]:
            docs = catalog.find_in_text(question)
            conv = conversations.get(key)

            if docs:
                if len(docs) > settings.max_docs_per_question:
                    client.chat_postMessage(
                        channel=channel, thread_ts=thread_ts,
                        text=f"Mencionas {len(docs)} series; el máximo por pregunta es "
                             f"{settings.max_docs_per_question}. Divide la consulta, por favor.",
                    )
                    return
                if not conv or {d.drive_id for d in docs} != conv.doc_ids():
                    conv = Conversation(docs=docs)
                    conversations[key] = conv
            elif not conv:
                client.chat_postMessage(
                    channel=channel, thread_ts=thread_ts,
                    text="No identifico la serie. Indica el código (p. ej. `LS194`) o el ISIN.\n\n" + HELP,
                )
                return

            names = ", ".join(d.series or d.name for d in conv.docs)
            placeholder = client.chat_postMessage(
                channel=channel, thread_ts=thread_ts, text=f"🔎 Leyendo el Series Memorandum de {names}…"
            )
            try:
                answer = qa.ask(conv, question)
                text = answer.text
                if answer.sources:
                    text += "\n\n*Fuentes:*\n" + "\n".join(answer.sources)
                text += "\n\n_Respuesta informativa basada en el SM; no constituye asesoramiento. Verifica en el documento oficial._"
            except anthropic.RateLimitError:
                text = "⚠️ Hay mucha demanda ahora mismo. Inténtalo de nuevo en un minuto."
            except anthropic.APIStatusError as e:
                log.exception("Error de la API de Claude")
                text = f"⚠️ Error al consultar Claude ({e.status_code}). Avisa al administrador del bot."
            except anthropic.APIConnectionError:
                log.exception("Error de conexión con Claude")
                text = "⚠️ No pude conectar con Claude. Inténtalo de nuevo."

            client.chat_update(channel=channel, ts=placeholder["ts"], text=text)

    @app.event("app_mention")
    def on_mention(event, client):
        handle(event.get("text", ""), event["channel"], event.get("thread_ts") or event["ts"], client)

    @app.event("message")
    def on_dm(event, client):
        # Solo mensajes directos al bot (los canales se atienden vía @mención).
        if event.get("channel_type") != "im" or event.get("bot_id") or event.get("subtype"):
            return
        handle(event.get("text", ""), event["channel"], event.get("thread_ts") or event["ts"], client)

    return app
