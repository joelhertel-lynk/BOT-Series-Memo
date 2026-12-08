"""Configuración leída de variables de entorno (.env)."""
import os
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()


def _bool(value: str | None, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "si", "sí"}


@dataclass(frozen=True)
class Settings:
    claude_model: str = os.getenv("CLAUDE_MODEL", "claude-opus-5-5")
    slack_bot_token: str = os.getenv("SLACK_BOT_TOKEN", "")
    slack_app_token: str = os.getenv("SLACK_APP_TOKEN", "")
    google_credentials: str = os.getenv("GOOGLE_APPLICATION_CREDENTIALS", "./service-account.json")
    drive_folder_id: str = os.getenv("DRIVE_FOLDER_ID", "")
    drive_recursive: bool = _bool(os.getenv("DRIVE_RECURSIVE"), True)
    sync_interval_minutes: int = int(os.getenv("SYNC_INTERVAL_MINUTES", "60"))
    max_docs_per_question: int = int(os.getenv("MAX_DOCS_PER_QUESTION", "3"))
    catalog_path: str = os.getenv("CATALOG_PATH", "./data/catalog.json")
    # Extracción a Google Sheets (python main.py --fill-sheet)
    output_sheet_id: str = os.getenv("OUTPUT_SHEET_ID", "")
    output_sheet_tab: str = os.getenv("OUTPUT_SHEET_TAB", "Series (SM)")
    extraction_cache_path: str = os.getenv("EXTRACTION_CACHE_PATH", "./data/extraction.json")


settings = Settings()
