import httpx

from app.object_store import VercelBlobStore


TOKEN = "_".join(("vercel", "blob", "rw", "store123", "secret"))


def response(method: str, url: str, body: dict | None = None) -> httpx.Response:
    request = httpx.Request(method, url)
    return httpx.Response(200, json=body, request=request) if body is not None else httpx.Response(200, request=request)


def test_vercel_blob_head_uses_metadata_api(monkeypatch):
    captured = {}

    def fake_get(url, **kwargs):
        captured.update({"url": url, **kwargs})
        return response("GET", url, {
            "url": "https://store.private.blob.vercel-storage.com/datasets/user/file.csv",
            "pathname": "datasets/user/file.csv",
            "size": 12,
            "contentType": "text/csv",
            "etag": "etag-1",
        })

    monkeypatch.setattr(httpx, "get", fake_get)
    store = VercelBlobStore(TOKEN)
    metadata = store.head(
        "https://store.private.blob.vercel-storage.com/datasets/user/file.csv",
        "datasets/user/file.csv",
    )
    assert captured["url"] == "https://vercel.com/api/blob"
    assert captured["params"]["url"] == metadata.url
    assert captured["headers"]["x-api-version"] == "12"
    assert captured["headers"]["x-vercel-blob-store-id"] == "store123"
    assert metadata.size == 12


def test_vercel_blob_put_and_delete_send_private_api_contract(monkeypatch):
    calls = []

    def fake_put(url, **kwargs):
        calls.append(("put", url, kwargs))
        return response("PUT", url, {
            "url": "https://store.private.blob.vercel-storage.com/datasets/user/file.csv",
            "pathname": "datasets/user/file.csv",
            "contentType": "text/csv",
            "etag": "etag-1",
        })

    def fake_post(url, **kwargs):
        calls.append(("post", url, kwargs))
        return response("POST", url)

    monkeypatch.setattr(httpx, "put", fake_put)
    monkeypatch.setattr(httpx, "post", fake_post)
    store = VercelBlobStore(TOKEN)
    metadata = store.put("datasets/user/file.csv", b"a,b\n1,2\n", "text/csv")
    store.delete([metadata.url])
    assert calls[0][2]["headers"]["x-vercel-blob-access"] == "private"
    assert calls[0][2]["headers"]["x-add-random-suffix"] == "0"
    assert calls[0][1] == "https://vercel.com/api/blob/"
    assert calls[0][2]["params"] == {"pathname": "datasets/user/file.csv"}
    assert calls[1][1].endswith("/delete")
    assert calls[1][2]["json"] == {"urls": [metadata.url]}
