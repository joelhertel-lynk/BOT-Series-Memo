"""Acceso de solo lectura a la carpeta de Series Memorandum en Google Drive."""
import io
from dataclasses import dataclass

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload

SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
FOLDER_MIME = "application/vnd.google-apps.folder"
PDF_MIME = "application/pdf"


@dataclass
class DriveFile:
    id: str
    name: str
    modified_time: str
    web_link: str


class DriveClient:
    def __init__(self, credentials_path: str):
        creds = service_account.Credentials.from_service_account_file(credentials_path, scopes=SCOPES)
        self._svc = build("drive", "v3", credentials=creds, cache_discovery=False)

    def _list_children(self, folder_id: str) -> list[dict]:
        items, page_token = [], None
        while True:
            resp = (
                self._svc.files()
                .list(
                    q=f"'{folder_id}' in parents and trashed = false",
                    fields="nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink)",
                    pageSize=1000,
                    pageToken=page_token,
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                )
                .execute()
            )
            items.extend(resp.get("files", []))
            page_token = resp.get("nextPageToken")
            if not page_token:
                return items

    def list_pdfs(self, folder_id: str, recursive: bool = True) -> list[DriveFile]:
        pdfs: list[DriveFile] = []
        pending = [folder_id]
        while pending:
            for item in self._list_children(pending.pop()):
                if item["mimeType"] == FOLDER_MIME and recursive:
                    pending.append(item["id"])
                elif item["mimeType"] == PDF_MIME:
                    pdfs.append(
                        DriveFile(
                            id=item["id"],
                            name=item["name"],
                            modified_time=item["modifiedTime"],
                            web_link=item.get("webViewLink", ""),
                        )
                    )
        return pdfs

    def download(self, file_id: str) -> bytes:
        request = self._svc.files().get_media(fileId=file_id, supportsAllDrives=True)
        buf = io.BytesIO()
        downloader = MediaIoBaseDownload(buf, request, chunksize=10 * 1024 * 1024)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        return buf.getvalue()
