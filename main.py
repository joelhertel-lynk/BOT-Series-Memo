"""Punto de entrada: sincroniza Drive y arranca el bot de Slack (Socket Mode).

    python main.py            # sincroniza y arranca el bot
    python main.py --sync     # solo sincroniza Drive -> Files API y termina
    python main.py --fill-sheet [--force]   # extrae los datos de cada SM a la Google Sheet
"""
import logging
import sys
import threading
import time

import anthropic
from slack_bolt.adapter.socket_mode import SocketModeHandler

from bot.catalog import Catalog
from bot.config import settings
from bot.drive import DriveClient
from bot.qa import SeriesMemoQA
from bot.slack_app import build_app

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("main")


def periodic_sync(catalog: Catalog) -> None:
    while True:
        time.sleep(settings.sync_interval_minutes * 60)
        try:
            catalog.sync(settings.drive_folder_id, settings.drive_recursive)
        except Exception:
            log.exception("Fallo en la sincronización periódica")


def main() -> None:
    if not settings.drive_folder_id:
        sys.exit("Falta DRIVE_FOLDER_ID en el .env")

    client = anthropic.Anthropic()  # lee ANTHROPIC_API_KEY
    catalog = Catalog(settings.catalog_path, DriveClient(settings.google_credentials), client)
    catalog.sync(settings.drive_folder_id, settings.drive_recursive)

    if "--sync" in sys.argv:
        return
    if "--fill-sheet" in sys.argv:
        from bot.extract import SheetWriter, fill_sheet

        if not settings.output_sheet_id:
            sys.exit("Falta OUTPUT_SHEET_ID en el .env")
        writer = SheetWriter(settings.google_credentials, settings.output_sheet_id, settings.output_sheet_tab)
        fill_sheet(catalog, client, settings.claude_model, writer,
                   settings.extraction_cache_path, force="--force" in sys.argv)
        return

    threading.Thread(target=periodic_sync, args=(catalog,), daemon=True).start()
    app = build_app(catalog, SeriesMemoQA(client, settings.claude_model))
    log.info("Bot en marcha con %d Series Memorandum.", len(catalog.all()))
    SocketModeHandler(app, settings.slack_app_token).start()


if __name__ == "__main__":
    main()
