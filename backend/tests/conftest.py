from collections.abc import Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_token_verifier
from app.db import Base, get_session
from app.main import app
from app.object_store import BlobMetadata, get_object_store


class FakeVerifier:
    def verify(self, token: str) -> str:
        if token == "invalid":
            from app.errors import APIError
            raise APIError(401, "invalid_token", "Authentication token is invalid")
        return token


class FakeObjectStore:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[str, bytes, str]] = {}

    def seed(self, pathname: str, content: bytes, content_type: str) -> str:
        url = f"https://fake.blob.local/{pathname}"
        self.objects[url] = (pathname, content, content_type)
        return url

    def head(self, url: str, pathname: str) -> BlobMetadata:
        actual_path, content, content_type = self.objects[url]
        if actual_path != pathname:
            raise ValueError("pathname mismatch")
        return BlobMetadata(url, actual_path, len(content), content_type, f"etag-{len(content)}")

    def download(self, url: str) -> bytes:
        return self.objects[url][1]

    def put(self, pathname: str, content: bytes, content_type: str) -> BlobMetadata:
        url = self.seed(pathname, content, content_type)
        return self.head(url, pathname)

    def delete(self, urls: list[str]) -> None:
        for url_or_pathname in urls:
            self.objects.pop(url_or_pathname, None)
            matches = [url for url, item in self.objects.items() if item[0] == url_or_pathname]
            for url in matches:
                self.objects.pop(url, None)


@pytest.fixture
def store() -> FakeObjectStore:
    return FakeObjectStore()


@pytest.fixture
def session_factory():
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    yield factory
    Base.metadata.drop_all(engine)
    engine.dispose()


@pytest.fixture
def client(session_factory, store: FakeObjectStore) -> Generator[TestClient, None, None]:
    def session_override() -> Generator[Session, None, None]:
        with session_factory() as session:
            try:
                yield session
                session.commit()
            except Exception:
                session.rollback()
                raise

    app.dependency_overrides[get_session] = session_override
    app.dependency_overrides[get_token_verifier] = lambda: FakeVerifier()
    app.dependency_overrides[get_object_store] = lambda: store
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def auth_headers():
    return {"Authorization": "Bearer user-a"}


@pytest.fixture
def uploaded_dataset(client: TestClient, store: FakeObjectStore, auth_headers: dict[str, str]):
    content = b"category,value,units\nA,10,1\nB,20,2\nA,5,3\n"
    response = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "sales.csv", "file_size": len(content), "content_type": "text/csv"},
    )
    assert response.status_code == 201
    upload = response.json()
    url = store.seed(upload["pathname"], content, "text/csv")
    response = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": url, "pathname": upload["pathname"]},
    )
    assert response.status_code == 200, response.text
    return upload["dataset_id"]
