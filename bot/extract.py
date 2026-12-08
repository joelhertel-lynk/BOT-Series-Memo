"""Extracción estructurada de datos de cada Series Memorandum hacia una Google Sheet.

    python main.py --fill-sheet            # extrae solo los SM pendientes o modificados
    python main.py --fill-sheet --force    # vuelve a extraer todos

Escribe en la pestaña SHEET_TAB de OUTPUT_SHEET_ID. La cuenta de servicio necesita
permiso de *Editor* en esa hoja. Nunca toca la hoja WP original.
"""
import json
import logging
from pathlib import Path

import anthropic
from google.oauth2 import service_account
from googleapiclient.discovery import build
from pydantic import BaseModel, Field

from .catalog import Catalog, Entry

log = logging.getLogger(__name__)

SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]

PROMPT = """Extract the following fields from the attached Series Memorandum, using ONLY its text.
Rules:
- After each value add the page reference(s) as "[p. N]" (page numbers printed in the document).
- If a field is not in the document, write exactly "Not in SM".
- Copy figures, percentages, dates, times and ISINs exactly as written.
- Be concise (max ~60 words per field) but complete enough for an operations team to act on.
- isin_in_document and series_code_in_document must come from the document text itself (not the file name)."""


class SMFields(BaseModel):
    isin_in_document: str = Field(description="ISIN as printed in the document")
    series_code_in_document: str = Field(description="Series number as printed, e.g. LS081, LF012, 012")
    series_name: str
    issuer: str
    currency: str
    issue_date: str
    maturity_date: str
    underlying: str = Field(description="Underlying fund / reference asset / strategy")
    calculation: str = Field(description="Valuation / NAV frequency")
    nav: str = Field(description="How the NAV / note value is determined")
    trading: str = Field(description="Dealing, subscription and redemption days or windows")
    subscription_process: str
    redemption_process: str = Field(description="Notice periods, settlement T+X, gates, penalties")
    fees: str = Field(description="All fees with rates")
    cut_off: str
    minimum_investment: str
    calculation_agent: str
    custodian: str
    other_parties: str
    early_redemption: str


# Columnas de la hoja: las de WP (Calculation..Cut-off) van juntas para copiar y pegar.
HEADERS = [
    "Series N°", "ISIN (SM file)", "ISIN (in document)", "File check", "SM file", "Status",
    "Calculation", "NAV", "Trading", "Subscription Process", "Redemption Process", "Fees", "Cut-off",
    "Issuer (SM)", "Series name (SM)", "Currency", "Issue date", "Maturity date", "Underlying",
    "Minimum investment", "Calculation agent", "Custodian", "Other parties", "Early redemption",
    "Drive modified",
]
FIELD_ORDER = [
    "calculation", "nav", "trading", "subscription_process", "redemption_process", "fees", "cut_off",
    "issuer", "series_name", "currency", "issue_date", "maturity_date", "underlying",
    "minimum_investment", "calculation_agent", "custodian", "other_parties", "early_redemption",
]


def extract(client: anthropic.Anthropic, model: str, entry: Entry) -> SMFields | None:
    response = client.beta.messages.parse(
        model=model,
        max_tokens=16000,
        output_config={"effort": "medium"},
        output_format=SMFields,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        messages=[{
            "role": "user",
            "content": [
                {"type": "document", "source": {"type": "file", "file_id": entry.file_id}},
                {"type": "text", "text": PROMPT},
            ],
        }],
    )
    if response.stop_reason == "refusal" or response.parsed_output is None:
        log.warning("Sin resultado para %s (stop_reason=%s)", entry.name, response.stop_reason)
        return None
    return response.parsed_output


def _file_check(entry: Entry, data: SMFields) -> str:
    doc_isin = data.isin_in_document.upper()
    if entry.isin and entry.isin not in doc_isin:
        return f"MISMATCH: file name says {entry.isin}, document says {data.isin_in_document}"
    return "OK"


def _row(entry: Entry, data: SMFields) -> list[str]:
    check = _file_check(entry, data)
    status = "Pending review" if check == "OK" else "Check file: content does not match name"
    link = f'=HYPERLINK("{entry.web_link}","{entry.name}")' if entry.web_link else entry.name
    values = [getattr(data, f) for f in FIELD_ORDER]
    return [entry.series or "", entry.isin or "", data.isin_in_document, check, link, status,
            *values, entry.modified_time]


class SheetWriter:
    def __init__(self, credentials_path: str, spreadsheet_id: str, tab: str):
        creds = service_account.Credentials.from_service_account_file(credentials_path, scopes=SCOPES)
        self._values = build("sheets", "v4", credentials=creds, cache_discovery=False).spreadsheets().values()
        self._id, self._tab = spreadsheet_id, tab

    def write(self, rows: list[list[str]]) -> None:
        rng = f"'{self._tab}'!A1"
        self._values.clear(spreadsheetId=self._id, range=f"'{self._tab}'!A:Z").execute()
        self._values.update(
            spreadsheetId=self._id, range=rng, valueInputOption="USER_ENTERED",
            body={"values": [HEADERS] + rows},
        ).execute()


def fill_sheet(catalog: Catalog, client: anthropic.Anthropic, model: str, writer: SheetWriter,
               cache_path: str, force: bool = False) -> None:
    """Extrae cada SM (reutilizando resultados previos si el PDF no cambió) y reescribe la pestaña."""
    cache_file = Path(cache_path)
    cache = json.loads(cache_file.read_text()) if cache_file.exists() else {}

    rows = []
    for entry in catalog.unique_by_series():
        cached = cache.get(entry.drive_id)
        if cached and cached["modified_time"] == entry.modified_time and not force:
            data = SMFields(**cached["fields"])
        else:
            log.info("Extrayendo %s…", entry.name)
            try:
                data = extract(client, model, entry)
            except anthropic.APIError as e:
                log.error("Error extrayendo %s: %s", entry.name, e)
                continue
            if data is None:
                continue
            cache[entry.drive_id] = {"modified_time": entry.modified_time, "fields": data.model_dump()}
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(cache, indent=2))
        rows.append(_row(entry, data))

    writer.write(rows)
    log.info("Hoja actualizada con %d series.", len(rows))
