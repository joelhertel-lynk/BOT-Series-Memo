"""Catálogo: sincroniza los PDFs de Drive con la Files API de Anthropic.

Cada Series Memorandum se sube UNA vez a la Files API y se reutiliza su file_id
en todas las preguntas. Si el PDF cambia en Drive (modifiedTime), se vuelve a
subir y se borra la versión anterior.
"""
import json
import logging
import re
import threading
from dataclasses import asdict, dataclass
from pathlib import Path

import anthropic

from .drive import DriveClient

log = logging.getLogger(__name__)

# Códigos de serie tipo LS194, LF056, S1006 (letras + 3-4 dígitos).
SERIES_RE = re.compile(r"\b([A-Z]{1,3})[\s\-]?(\d{3,4})\b")
# ISIN: 2 letras + 9 alfanuméricos + 1 dígito de control.
ISIN_RE = re.compile(r"\b([A-Z]{2}[A-Z0-9]{9}\d)\b")


@dataclass
class Entry:
    drive_id: str
    name: str
    modified_time: str
    web_link: str
    file_id: str
    series: str | None
    isin: str | None


def parse_name(name: str) -> tuple[str | None, str | None]:
    upper = name.upper()
    isin_m = ISIN_RE.search(upper)
    series_m = SERIES_RE.search(upper)
    series = f"{series_m.group(1)}{series_m.group(2)}" if series_m else None
    return series, (isin_m.group(1) if isin_m else None)


class Catalog:
    def __init__(self, path: str, drive: DriveClient, client: anthropic.Anthropic):
        self._path = Path(path)
        self._drive = drive
        self._client = client
        self._lock = threading.Lock()
        self._entries: dict[str, Entry] = {}
        if self._path.exists():
            raw = json.loads(self._path.read_text())
            self._entries = {k: Entry(**v) for k, v in raw.items()}

    # ---------- persistencia ----------
    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps({k: asdict(v) for k, v in self._entries.items()}, indent=2))
        tmp.replace(self._path)

    # ---------- sincronización ----------
    def sync(self, folder_id: str, recursive: bool = True) -> dict[str, int]:
        stats = {"nuevos": 0, "actualizados": 0, "eliminados": 0, "sin_cambios": 0}
        drive_files = {f.id: f for f in self._drive.list_pdfs(folder_id, recursive)}

        with self._lock:
            for drive_id in list(self._entries):
                if drive_id not in drive_files:
                    self._delete_remote(self._entries.pop(drive_id).file_id)
                    stats["eliminados"] += 1

            for f in drive_files.values():
                current = self._entries.get(f.id)
                if current and current.modified_time == f.modified_time:
                    stats["sin_cambios"] += 1
                    continue
                log.info("Subiendo %s a la Files API...", f.name)
                pdf = self._drive.download(f.id)
                filename = f.name if f.name.lower().endswith(".pdf") else f"{f.name}.pdf"
                uploaded = self._client.files.upload(file=(filename, pdf, "application/pdf"))
                series, isin = parse_name(f.name)
                if current:
                    self._delete_remote(current.file_id)
                    stats["actualizados"] += 1
                else:
                    stats["nuevos"] += 1
                self._entries[f.id] = Entry(
                    drive_id=f.id,
                    name=f.name,
                    modified_time=f.modified_time,
                    web_link=f.web_link,
                    file_id=uploaded.id,
                    series=series,
                    isin=isin,
                )
                self._save()
            self._save()
        log.info("Sincronización completada: %s", stats)
        return stats

    def _delete_remote(self, file_id: str) -> None:
        try:
            self._client.files.delete(file_id)
        except anthropic.NotFoundError:
            pass
        except anthropic.APIError as e:
            log.warning("No se pudo borrar %s de la Files API: %s", file_id, e)

    # ---------- búsqueda ----------
    def all(self) -> list[Entry]:
        with self._lock:
            return sorted(self._entries.values(), key=lambda e: (e.series or e.name))

    def unique_by_series(self) -> list[Entry]:
        """Un SM por serie/ISIN (si hay duplicados en subcarpetas, el más reciente)."""
        best: dict[str, Entry] = {}
        for e in self.all():
            key = f"{e.series}|{e.isin}" if (e.series or e.isin) else e.drive_id
            if key not in best or e.modified_time > best[key].modified_time:
                best[key] = e
        return sorted(best.values(), key=lambda e: (e.series or e.name))

    def find_in_text(self, text: str) -> list[Entry]:
        """Devuelve los SM mencionados en el texto (por código de serie o ISIN)."""
        upper = text.upper()
        wanted_series = {f"{a}{b}" for a, b in SERIES_RE.findall(upper)}
        wanted_isins = set(ISIN_RE.findall(upper))
        found: dict[str, Entry] = {}
        for e in self.all():
            if (e.series and e.series in wanted_series) or (e.isin and e.isin in wanted_isins):
                key = e.series or e.isin or e.drive_id
                # Si hay varios PDFs de la misma serie, nos quedamos con el más reciente.
                if key not in found or e.modified_time > found[key].modified_time:
                    found[key] = e
        return list(found.values())
