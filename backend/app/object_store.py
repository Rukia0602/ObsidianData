from dataclasses import dataclass
from functools import lru_cache
import time
from typing import Protocol
from urllib.parse import unquote, urlparse
import uuid

import httpx

from app.config import get_settings


@dataclass(frozen=True)
class BlobMetadata:
    url: str
    pathname: str
    size: int
    content_type: str
    etag: str | None


class ObjectStore(Protocol):
    def head(self, url: str, pathname: str) -> BlobMetadata: ...
    def download(self, url: str) -> bytes: ...
    def put(self, pathname: str, content: bytes, content_type: str) -> BlobMetadata: ...
    def delete(self, urls: list[str]) -> None: ...


class VercelBlobStore:
    api_url = "https://vercel.com/api/blob"
    api_version = "12"

    def __init__(self, token: str, timeout: float = 60.0) -> None:
        if not token:
            raise RuntimeError("BLOB_READ_WRITE_TOKEN is required")
        self._token = token
        self._timeout = timeout
        parts = token.split("_")
        if len(parts) < 5 or not parts[3]:
            raise RuntimeError("BLOB_READ_WRITE_TOKEN has an invalid format")
        self._store_id = parts[3]

    @property
    def _headers(self) -> dict[str, str]:
        return {
            "authorization": f"Bearer {self._token}",
            "x-api-version": self.api_version,
            "x-vercel-blob-store-id": self._store_id,
            "x-api-blob-request-id": f"{self._store_id}:{time.time_ns()}:{uuid.uuid4().hex}",
            "x-api-blob-request-attempt": "0",
        }

    @staticmethod
    def _validate_url(url: str) -> None:
        parsed = urlparse(url)
        if parsed.scheme != "https" or not parsed.hostname or not parsed.hostname.endswith(".blob.vercel-storage.com"):
            raise ValueError("URL does not point to a Vercel Blob store")

    @staticmethod
    def _validate_path(url: str, pathname: str) -> None:
        VercelBlobStore._validate_url(url)
        actual = unquote(urlparse(url).path.lstrip("/"))
        if actual != pathname:
            raise ValueError("Blob URL does not match the reserved pathname")

    def head(self, url: str, pathname: str) -> BlobMetadata:
        self._validate_path(url, pathname)
        response = httpx.get(
            self.api_url,
            params={"url": url},
            headers=self._headers,
            timeout=self._timeout,
        )
        response.raise_for_status()
        body = response.json()
        return BlobMetadata(
            url=body["url"],
            pathname=body["pathname"],
            size=int(body["size"]),
            content_type=body.get("contentType", "application/octet-stream").split(";")[0],
            etag=body.get("etag"),
        )

    def download(self, url: str) -> bytes:
        self._validate_url(url)
        response = httpx.get(url, headers=self._headers, timeout=self._timeout, follow_redirects=True)
        response.raise_for_status()
        return response.content

    def put(self, pathname: str, content: bytes, content_type: str) -> BlobMetadata:
        headers = {
            **self._headers,
            "x-content-type": content_type,
            "x-add-random-suffix": "0",
            "x-vercel-blob-access": "private",
        }
        response = httpx.put(
            f"{self.api_url}/",
            params={"pathname": pathname},
            headers=headers,
            content=content,
            timeout=self._timeout,
        )
        response.raise_for_status()
        body = response.json()
        return BlobMetadata(
            url=body["url"],
            pathname=body.get("pathname", pathname),
            size=len(content),
            content_type=body.get("contentType", content_type),
            etag=body.get("etag"),
        )

    def delete(self, urls: list[str]) -> None:
        if not urls:
            return
        response = httpx.post(
            f"{self.api_url}/delete",
            headers={**self._headers, "content-type": "application/json"},
            json={"urls": urls},
            timeout=self._timeout,
        )
        response.raise_for_status()


@lru_cache(maxsize=1)
def get_object_store() -> ObjectStore:
    return VercelBlobStore(get_settings().blob_token)
