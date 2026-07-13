import base64
import datetime
from io import BytesIO
import json

from fastapi.testclient import TestClient
from openpyxl import Workbook
import pytest
from svix.webhooks import Webhook

from app.repositories import SQLAlchemyAnalysisRepository


def test_health_is_public(client: TestClient):
    assert client.get("/api/health").json() == {"success": True, "status": "ok"}
    missing = client.get("/api/does-not-exist")
    assert missing.status_code == 404
    assert missing.json()["success"] is False


def test_authentication_and_upload_validation(client: TestClient, auth_headers: dict[str, str]):
    unauthorized = client.get("/api/datasets")
    assert unauthorized.status_code == 401
    assert unauthorized.json()["code"] == "authentication_required"
    invalid = client.get("/api/datasets", headers={"Authorization": "Bearer invalid"})
    assert invalid.status_code == 401
    assert invalid.json()["code"] == "invalid_token"

    too_large = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "large.csv", "file_size": 10 * 1024 * 1024 + 1, "content_type": "text/csv"},
    )
    assert too_large.status_code == 413
    assert too_large.json()["code"] == "file_too_large"


def test_finalize_and_user_isolation(client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str]):
    detail = client.get(f"/api/datasets/{uploaded_dataset}", headers=auth_headers)
    assert detail.status_code == 200
    assert detail.json()["file_info"]["column_types"]["value"] == "numeric"

    hidden = client.get(
        f"/api/datasets/{uploaded_dataset}",
        headers={"Authorization": "Bearer user-b"},
    )
    assert hidden.status_code == 404
    assert hidden.json()["code"] == "dataset_not_found"

    malformed = client.get("/api/datasets/not-a-uuid", headers=auth_headers)
    assert malformed.status_code == 404


def test_blob_metadata_mismatch_is_explicit(client: TestClient, store, auth_headers: dict[str, str]):
    content = b"a,b\n1,2\n"
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "data.csv", "file_size": len(content) + 1, "content_type": "text/csv"},
    ).json()
    url = store.seed(upload["pathname"], content, "text/csv")
    response = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": url, "pathname": upload["pathname"]},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "blob_size_mismatch"


def test_missing_blob_is_an_upstream_error(client: TestClient, auth_headers: dict[str, str]):
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "data.csv", "file_size": 8, "content_type": "text/csv"},
    ).json()
    response = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": "https://fake.blob.local/missing", "pathname": upload["pathname"]},
    )
    assert response.status_code == 502
    assert response.json()["code"] == "blob_metadata_failed"


def test_invalid_blob_reference_is_a_client_error(
    client: TestClient, store, auth_headers: dict[str, str], monkeypatch
):
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "data.csv", "file_size": 8, "content_type": "text/csv"},
    ).json()

    def reject_reference(_url: str, _pathname: str):
        raise ValueError("URL does not point to a Vercel Blob store")

    monkeypatch.setattr(store, "head", reject_reference)
    response = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": "https://example.test/data.csv", "pathname": upload["pathname"]},
    )

    assert response.status_code == 422
    assert response.json()["code"] == "blob_metadata_invalid"


def test_parse_failure_is_persisted(client: TestClient, store, auth_headers: dict[str, str]):
    content = b"not-an-excel-workbook"
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={
            "file_name": "broken.xlsx",
            "file_size": len(content),
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
    ).json()
    url = store.seed(upload["pathname"], content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    response = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": url, "pathname": upload["pathname"]},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "dataset_parse_failed"
    detail = client.get(f"/api/datasets/{upload['dataset_id']}", headers=auth_headers).json()
    assert detail["file_info"]["status"] == "failed"


def test_data_transform_endpoints(client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str]):
    raw = client.get(f"/api/datasets/{uploaded_dataset}/data", headers=auth_headers).json()
    assert raw["row_count"] == 3

    filtered = client.post(
        f"/api/datasets/{uploaded_dataset}/filter",
        headers=auth_headers,
        json={"filters": {"category": {"type": "category", "values": ["A"]}}},
    ).json()
    assert filtered["row_count"] == 2

    chart = client.post(
        f"/api/datasets/{uploaded_dataset}/chart-series",
        headers=auth_headers,
        json={"type": "bar", "x_col": "category", "y_cols": ["value"], "aggfunc": "sum"},
    ).json()
    assert chart["series"]["series"][0]["data"] == [15.0, 20.0]

    calculated = client.post(
        f"/api/datasets/{uploaded_dataset}/calculate",
        headers=auth_headers,
        json={"name": "total", "formula": "value * units"},
    ).json()
    assert calculated["data"][0]["total"] == 10


def test_process_is_idempotent_and_step_revision_is_explicit(
    client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str]
):
    first = client.post(f"/api/datasets/{uploaded_dataset}/process", headers=auth_headers)
    assert first.status_code == 200
    first_actions = first.json()["actions"]
    assert first_actions
    action = first_actions[0]
    updated = client.patch(
        f"/api/datasets/{uploaded_dataset}/actions/{action['id']}/steps/0",
        headers=auth_headers,
        json={"completed": True, "revision": action["revision"]},
    )
    assert updated.status_code == 200
    updated_action = updated.json()["action"]

    second = client.post(f"/api/datasets/{uploaded_dataset}/process", headers=auth_headers)
    assert second.status_code == 200
    second_action = second.json()["actions"][0]
    assert second_action["id"] == updated_action["id"]
    assert second_action["revision"] == updated_action["revision"]
    assert second_action["steps"] == updated_action["steps"]

    conflict = client.patch(
        f"/api/datasets/{uploaded_dataset}/actions/{action['id']}/steps/0",
        headers=auth_headers,
        json={"completed": False, "revision": action["revision"]},
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "revision_conflict"


def test_process_rolls_back_actions_when_analysis_persistence_fails(
    client: TestClient,
    uploaded_dataset: str,
    auth_headers: dict[str, str],
    monkeypatch,
):
    def fail_upsert(*_args, **_kwargs):
        raise RuntimeError("analysis persistence failed")

    monkeypatch.setattr(SQLAlchemyAnalysisRepository, "upsert", fail_upsert)
    with pytest.raises(RuntimeError, match="analysis persistence failed"):
        client.post(f"/api/datasets/{uploaded_dataset}/process", headers=auth_headers)

    actions = client.get(
        f"/api/datasets/{uploaded_dataset}/actions",
        headers=auth_headers,
    ).json()["actions"]
    assert actions == []


def test_dataset_reads_rematerialize_from_object_store(
    client: TestClient,
    store,
    uploaded_dataset: str,
    auth_headers: dict[str, str],
    monkeypatch,
):
    original_download = store.download
    downloads: list[str] = []

    def tracked_download(url: str) -> bytes:
        downloads.append(url)
        return original_download(url)

    monkeypatch.setattr(store, "download", tracked_download)
    first = client.get(f"/api/datasets/{uploaded_dataset}/data", headers=auth_headers)
    second = client.get(f"/api/datasets/{uploaded_dataset}/data", headers=auth_headers)

    assert first.status_code == second.status_code == 200
    assert len(downloads) == 2


def test_layout_revision(client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str]):
    created = client.put(
        f"/api/datasets/{uploaded_dataset}/layout",
        headers=auth_headers,
        json={"schema_version": 1, "revision": 0, "charts": [{"id": "chart-1"}]},
    )
    assert created.json()["layout"]["revision"] == 1
    conflict = client.put(
        f"/api/datasets/{uploaded_dataset}/layout",
        headers=auth_headers,
        json={"schema_version": 1, "revision": 0, "charts": []},
    )
    assert conflict.status_code == 409


def test_exact_compare_and_delete(client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str]):
    sample = client.post("/api/datasets/sample", headers=auth_headers)
    assert sample.status_code == 201
    sample_id = sample.json()["dataset_id"]
    comparison = client.post(
        "/api/datasets/compare",
        headers=auth_headers,
        json={
            "dataset_ids": [uploaded_dataset, sample_id],
            "category_col": "category",
            "value_col": "value",
            "aggregation": "sum",
        },
    )
    assert comparison.status_code == 422
    assert comparison.json()["code"] == "comparison_column_missing"

    deleted = client.delete(f"/api/datasets/{uploaded_dataset}", headers=auth_headers)
    assert deleted.status_code == 200
    assert client.get(f"/api/datasets/{uploaded_dataset}", headers=auth_headers).status_code == 404


def test_compare_returns_exact_aggregates(client: TestClient, store, uploaded_dataset: str, auth_headers: dict[str, str]):
    content = b"category,value\nA,2\nB,3\nA,4\n"
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "other.csv", "file_size": len(content), "content_type": "text/csv"},
    ).json()
    url = store.seed(upload["pathname"], content, "text/csv")
    finalized = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": url, "pathname": upload["pathname"]},
    )
    assert finalized.status_code == 200
    response = client.post(
        "/api/datasets/compare",
        headers=auth_headers,
        json={
            "dataset_ids": [uploaded_dataset, upload["dataset_id"]],
            "category_col": "category",
            "value_col": "value",
            "aggregation": "sum",
        },
    )
    assert response.status_code == 200
    assert response.json()["categories"] == ["A", "B"]
    assert response.json()["series"][0]["data"] == [15.0, 20.0]
    assert response.json()["series"][1]["data"] == [6.0, 3.0]


def test_compare_handles_mixed_excel_categories_without_rounding(
    client: TestClient, store, uploaded_dataset: str, auth_headers: dict[str, str]
):
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["category", "value"])
    sheet.append([1, 0.00006])
    sheet.append(["1", 0.00006])
    buffer = BytesIO()
    workbook.save(buffer)
    content = buffer.getvalue()
    content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "mixed.xlsx", "file_size": len(content), "content_type": content_type},
    ).json()
    url = store.seed(upload["pathname"], content, content_type)
    finalized = client.post(
        f"/api/datasets/{upload['dataset_id']}/finalize",
        headers=auth_headers,
        json={"url": url, "pathname": upload["pathname"]},
    )
    assert finalized.status_code == 200

    response = client.post(
        "/api/datasets/compare",
        headers=auth_headers,
        json={
            "dataset_ids": [uploaded_dataset, upload["dataset_id"]],
            "category_col": "category",
            "value_col": "value",
            "aggregation": "sum",
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    category_index = body["categories"].index("1")
    assert body["series"][1]["data"][category_index] == 0.00012


def test_clerk_user_deleted_webhook_removes_data(
    client: TestClient, uploaded_dataset: str, auth_headers: dict[str, str], monkeypatch
):
    secret = "whsec_" + base64.b64encode(b"test-secret-key-32-bytes-long!!").decode()
    monkeypatch.setenv("CLERK_WEBHOOK_SIGNING_SECRET", secret)
    payload = json.dumps({"type": "user.deleted", "data": {"id": "user-a"}}, separators=(",", ":"))
    timestamp = datetime.datetime.now(datetime.timezone.utc)
    message_id = "msg_test"
    signature = Webhook(secret).sign(message_id, timestamp, payload)
    response = client.post(
        "/api/webhooks/clerk",
        content=payload,
        headers={
            "content-type": "application/json",
            "svix-id": message_id,
            "svix-timestamp": str(int(timestamp.timestamp())),
            "svix-signature": signature,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["deleted"] == 1
    assert client.get(f"/api/datasets/{uploaded_dataset}", headers=auth_headers).status_code == 404

    stale_token_upload = client.post(
        "/api/datasets/uploads",
        headers=auth_headers,
        json={"file_name": "late.csv", "file_size": 8, "content_type": "text/csv"},
    )
    assert stale_token_upload.status_code == 403
    assert stale_token_upload.json()["code"] == "owner_deleted"

    stale_token_sample = client.post("/api/datasets/sample", headers=auth_headers)
    assert stale_token_sample.status_code == 403
    assert stale_token_sample.json()["code"] == "owner_deleted"
