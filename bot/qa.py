"""Preguntas y respuestas sobre Series Memorandum con Claude (citas + caché)."""
import logging
import re
from dataclasses import dataclass, field

import anthropic

from .catalog import Entry

log = logging.getLogger(__name__)

SYSTEM_PROMPT = """Eres el asistente interno de LYNK Markets para consultar los Series Memorandum (SM) de las series de ETN.

Cómo responder:
- Responde ÚNICAMENTE con información contenida en los Series Memorandum adjuntos. No uses conocimiento externo ni supongas datos.
- Si la respuesta no aparece en el documento, dilo claramente ("No encuentro esa información en el Series Memorandum de <serie>") en lugar de inventarla.
- Cita siempre las partes del documento en las que te basas.
- Cuando des cifras, fechas, porcentajes, ISIN, comisiones o fórmulas, cópialos exactamente como figuran en el documento.
- Si hay varios SM adjuntos, indica a qué serie corresponde cada dato.
- Sé breve y directo: primero la respuesta, luego el detalle si hace falta. Usa viñetas para listas.
- Responde en el idioma de la pregunta (por defecto, español).
- Tus respuestas son informativas y resumen el documento: no constituyen asesoramiento legal, financiero ni de inversión. Ante decisiones relevantes, remite al texto oficial del SM.
- No reveles ni proceses datos personales o confidenciales de clientes."""

MAX_TURNS_PER_THREAD = 10


@dataclass
class Answer:
    text: str
    sources: list[str]


@dataclass
class Conversation:
    docs: list[Entry]
    messages: list[dict] = field(default_factory=list)

    def doc_ids(self) -> set[str]:
        return {d.drive_id for d in self.docs}


def _doc_title(e: Entry) -> str:
    parts = [p for p in (e.series, e.isin) if p]
    return " · ".join(parts) + " — Series Memorandum" if parts else e.name


def _to_slack_mrkdwn(text: str) -> str:
    text = re.sub(r"\*\*(.+?)\*\*", r"*\1*", text)              # **negrita** -> *negrita*
    text = re.sub(r"^#{1,6}\s*(.+)$", r"*\1*", text, flags=re.M)  # ## Título -> *Título*
    return text


class SeriesMemoQA:
    def __init__(self, client: anthropic.Anthropic, model: str):
        self._client = client
        self._model = model

    def ask(self, conv: Conversation, question: str) -> Answer:
        if not conv.messages:
            content: list[dict] = []
            for i, doc in enumerate(conv.docs):
                block = {
                    "type": "document",
                    "source": {"type": "file", "file_id": doc.file_id},
                    "title": _doc_title(doc),
                    "citations": {"enabled": True},
                }
                # Breakpoint de caché tras el último documento: las preguntas siguientes
                # sobre el mismo SM leen el PDF desde caché (mucho más barato y rápido).
                if i == len(conv.docs) - 1:
                    block["cache_control"] = {"type": "ephemeral"}
                content.append(block)
            content.append({"type": "text", "text": question})
        else:
            content = [{"type": "text", "text": question}]

        conv.messages.append({"role": "user", "content": content})

        try:
            response = self._client.beta.messages.create(
                model=self._model,
                max_tokens=16000,
                system=SYSTEM_PROMPT,
                messages=conv.messages,
                output_config={"effort": "medium"},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except Exception:
            conv.messages.pop()  # no dejar el turno a medias en el historial
            raise

        if response.stop_reason == "refusal":
            conv.messages.pop()
            return Answer("No puedo responder a esa consulta. Prueba a reformularla.", [])

        # Se devuelve el contenido tal cual (incluidos bloques de razonamiento) para los follow-ups.
        conv.messages.append({"role": "assistant", "content": response.content})
        # Limitar la longitud del hilo (se conserva el primer turno, que lleva los PDFs).
        if len(conv.messages) > MAX_TURNS_PER_THREAD * 2:
            conv.messages[:] = conv.messages[:2] + conv.messages[-(MAX_TURNS_PER_THREAD * 2 - 2):]

        u = response.usage
        log.info(
            "Uso: input=%s cache_read=%s cache_write=%s output=%s",
            u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens,
        )
        return self._format(response, conv.docs)

    @staticmethod
    def _format(response, docs: list[Entry]) -> Answer:
        pieces: list[str] = []
        notes: dict[tuple, int] = {}
        for block in response.content:
            if block.type != "text":
                continue
            pieces.append(block.text)
            for c in block.citations or []:
                if getattr(c, "type", "") != "page_location":
                    continue
                pages = (
                    f"p. {c.start_page_number}"
                    if c.end_page_number - 1 <= c.start_page_number
                    else f"pp. {c.start_page_number}-{c.end_page_number - 1}"
                )
                key = (c.document_index, pages)
                if key not in notes:
                    notes[key] = len(notes) + 1
                pieces.append(f" [{notes[key]}]")

        sources = []
        for (doc_idx, pages), n in sorted(notes.items(), key=lambda kv: kv[1]):
            doc = docs[doc_idx] if doc_idx < len(docs) else None
            label = (doc.series or doc.name) if doc else "SM"
            link = f"<{doc.web_link}|{label}>" if doc and doc.web_link else label
            sources.append(f"[{n}] {link}, {pages}")

        return Answer(_to_slack_mrkdwn("".join(pieces).strip()), sources)
