import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

import pandas as pd

from app.config import (
    ALLOWED_EXTENSIONS,
    MAX_COMPARE_POINTS,
    MAX_UPLOAD_SIZE,
    SAMPLE_FILE,
    UPLOAD_EXPIRY_HOURS,
)
from app.errors import APIError
from app.models import Action, DashboardLayout, Dataset
from app.repositories import AppContext, OwnerDeleted
from app.services.ai_analyzer import analyze
from app.services.data_api import get_column_types, load_dataframe
from app.services.insights import calculate_insights
from app.utils.serializers import df_to_rows

CONTENT_TYPES = {
    ".csv": {"text/csv", "application/csv", "application/vnd.ms-excel", "application/octet-stream"},
    ".xlsx": {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"},
    ".xls": {"application/vnd.ms-excel", "application/octet-stream"},
}


def _require_active_owner(context: AppContext, owner_id: str) -> None:
    try:
        context.owners.require_active(owner_id)
    except OwnerDeleted as exc:
        raise APIError(403, "owner_deleted", "User account has been deleted") from exc


def require_dataset(context: AppContext, dataset_id: str, owner_id: str) -> Dataset:
    dataset = context.datasets.get(dataset_id, owner_id)
    if dataset is None:
        raise APIError(404, "dataset_not_found", "Dataset was not found")
    return dataset


def require_ready_dataset(context: AppContext, dataset_id: str, owner_id: str) -> Dataset:
    dataset = require_dataset(context, dataset_id, owner_id)
    if dataset.status != "ready" or not dataset.blob_url:
        raise APIError(409, "dataset_not_ready", "Dataset is not ready")
    return dataset


def _extension(file_name: str) -> str:
    if file_name != Path(file_name).name or "\\" in file_name:
        raise APIError(422, "invalid_file_name", "File name must not contain a path")
    extension = Path(file_name).suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise APIError(415, "unsupported_file_type", "Only CSV, XLSX, and XLS files are supported")
    return extension


def initialize_upload(
    context: AppContext,
    owner_id: str,
    file_name: str,
    file_size: int,
    content_type: str,
) -> Dataset:
    _require_active_owner(context, owner_id)
    extension = _extension(file_name)
    if file_size > MAX_UPLOAD_SIZE:
        raise APIError(413, "file_too_large", "File size must not exceed 10 MB")
    if content_type not in CONTENT_TYPES[extension]:
        raise APIError(415, "invalid_content_type", "Content type does not match the file extension")
    return context.datasets.create_upload(
        owner_id,
        file_name,
        extension,
        content_type,
        file_size,
    )


def _normalize_columns(df: pd.DataFrame) -> pd.DataFrame:
    columns = [str(column).strip() for column in df.columns]
    if any(not column for column in columns):
        raise ValueError("Dataset contains an empty column name")
    if len(set(columns)) != len(columns):
        raise ValueError("Dataset contains duplicate column names")
    df.columns = columns
    return df


@contextmanager
def materialized_dataframe(context: AppContext, dataset: Dataset) -> Iterator[pd.DataFrame]:
    if not dataset.blob_url:
        raise APIError(409, "dataset_not_ready", "Dataset has no stored object")
    try:
        content = context.objects.download(dataset.blob_url)
    except Exception as exc:
        raise APIError(502, "blob_download_failed", "Unable to download the dataset object") from exc
    if dataset.size_bytes is not None and len(content) != dataset.size_bytes:
        raise APIError(409, "blob_size_changed", "Stored object size no longer matches dataset metadata")
    path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=dataset.extension, dir=tempfile.gettempdir(), delete=False) as handle:
            path = handle.name
            handle.write(content)
        yield _normalize_columns(load_dataframe(path).copy(deep=True))
    finally:
        if path:
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass


def _file_info(dataset: Dataset, df: pd.DataFrame | None = None) -> dict[str, Any]:
    payload = {
        "file_id": dataset.id,
        "dataset_id": dataset.id,
        "file_name": dataset.original_name,
        "row_count": dataset.row_count,
        "col_count": dataset.col_count,
        "file_size": dataset.size_bytes,
        "columns": dataset.columns or [],
        "column_types": dataset.column_types or {},
        "status": dataset.status,
    }
    if df is not None:
        payload["preview_rows"] = df_to_rows(df.head(11))
    return payload


def _validate_blob_metadata(dataset: Dataset, url: str, metadata: Any) -> None:
    if metadata.url != url or metadata.pathname != dataset.blob_pathname:
        raise APIError(422, "blob_metadata_mismatch", "Blob metadata does not match the finalized object")
    if metadata.size <= 0 or metadata.size > MAX_UPLOAD_SIZE:
        raise APIError(413, "file_too_large", "Blob must be non-empty and no larger than 10 MB")
    if dataset.size_bytes != metadata.size:
        raise APIError(422, "blob_size_mismatch", "Blob size does not match the declared upload size")
    if metadata.content_type not in CONTENT_TYPES[dataset.extension]:
        raise APIError(415, "invalid_content_type", "Blob content type does not match the file extension")


def finalize_upload(context: AppContext, owner_id: str, dataset_id: str, url: str, pathname: str) -> dict[str, Any]:
    _require_active_owner(context, owner_id)
    dataset = context.datasets.get_for_update(dataset_id, owner_id)
    if dataset is None:
        raise APIError(404, "dataset_not_found", "Dataset was not found")
    if dataset.status == "ready":
        if dataset.blob_url != url or dataset.blob_pathname != pathname:
            raise APIError(409, "dataset_already_finalized", "Dataset was finalized with another object")
        with materialized_dataframe(context, dataset) as df:
            return _file_info(dataset, df)
    if dataset.status != "uploading":
        raise APIError(409, "invalid_dataset_status", "Dataset is not awaiting upload finalization")
    if pathname != dataset.blob_pathname:
        raise APIError(422, "blob_path_mismatch", "Blob pathname does not match the reserved pathname")
    try:
        metadata = context.objects.head(url, pathname)
    except ValueError as exc:
        raise APIError(422, "blob_metadata_invalid", str(exc)) from exc
    except Exception as exc:
        raise APIError(502, "blob_metadata_failed", "Unable to read Blob metadata") from exc
    try:
        _validate_blob_metadata(dataset, url, metadata)
        dataset.blob_url = metadata.url
        dataset.blob_etag = metadata.etag
        dataset.size_bytes = metadata.size
        dataset.content_type = metadata.content_type
        with materialized_dataframe(context, dataset) as df:
            if df.empty:
                raise ValueError("The uploaded file contains no data")
            dataset.columns = [str(column).strip() for column in df.columns]
            dataset.column_types = get_column_types(df)
            dataset.row_count = int(len(df))
            dataset.col_count = int(len(df.columns))
            dataset.status = "ready"
            dataset.error = None
            return _file_info(dataset, df)
    except APIError:
        raise
    except Exception as exc:
        dataset.status = "failed"
        dataset.error = str(exc)
        dataset.blob_url = url
        context.session.commit()
        raise APIError(422, "dataset_parse_failed", f"Dataset parsing failed: {exc}") from exc


def clone_sample(context: AppContext, owner_id: str) -> dict[str, Any]:
    _require_active_owner(context, owner_id)
    content = SAMPLE_FILE.read_bytes()
    dataset = context.datasets.create_upload(
        owner_id,
        "data.csv",
        ".csv",
        "text/csv",
        len(content),
    )
    metadata = None
    committing = False
    try:
        metadata = context.objects.put(dataset.blob_pathname, content, dataset.content_type)
        dataset.blob_url = metadata.url
        dataset.blob_etag = metadata.etag
        with tempfile.NamedTemporaryFile(suffix=".csv", dir=tempfile.gettempdir(), delete=False) as handle:
            temp_path = handle.name
            handle.write(content)
        try:
            df = _normalize_columns(load_dataframe(temp_path).copy(deep=True))
        finally:
            os.unlink(temp_path)
        dataset.columns = [str(column) for column in df.columns]
        dataset.column_types = get_column_types(df)
        dataset.row_count = int(len(df))
        dataset.col_count = int(len(df.columns))
        dataset.status = "ready"
        result = _file_info(dataset, df)
        committing = True
        context.session.commit()
        return result
    except Exception as exc:
        context.session.rollback()
        if metadata is not None:
            try:
                context.objects.delete([metadata.url])
            except Exception as cleanup_exc:
                raise APIError(502, "sample_cleanup_failed", "Unable to remove the failed sample Blob") from cleanup_exc
        code = "sample_commit_failed" if committing else "sample_clone_failed"
        raise APIError(502, code, "Unable to create the sample dataset") from exc


def action_payload(action: Action) -> dict[str, Any]:
    return {
        "id": action.id,
        "category": action.category,
        "title": action.title,
        "description": action.description,
        "owner": action.assignee,
        "deadline": action.deadline.isoformat() if action.deadline else None,
        "measurable_kpi": action.measurable_kpi,
        "priority": action.priority,
        "steps": action.steps,
        "progress": action.progress,
        "status": action.status,
        "revision": action.revision,
        "created_at": action.created_at.isoformat(),
        "updated_at": action.updated_at.isoformat(),
    }


def layout_payload(layout: DashboardLayout | None) -> dict[str, Any] | None:
    if layout is None:
        return None
    return {
        "schema_version": layout.schema_version,
        "revision": layout.revision,
        "charts": layout.layout,
    }


def process_dataset(context: AppContext, owner_id: str, dataset_id: str) -> dict[str, Any]:
    dataset = context.datasets.get_for_update(dataset_id, owner_id)
    if dataset is None:
        raise APIError(404, "dataset_not_found", "Dataset was not found")
    if dataset.status != "ready" or not dataset.blob_url:
        raise APIError(409, "dataset_not_ready", "Dataset is not ready")

    existing = context.analyses.get(dataset.id, owner_id)
    if existing is not None:
        actions = [action_payload(action) for action in context.actions.list(dataset.id, owner_id)]
        analysis = dict(existing.analysis)
        analysis["action_plans"] = actions
        return {"insights": existing.insights, "analysis": analysis, "actions": actions}

    with materialized_dataframe(context, dataset) as df:
        insights = calculate_insights(df)
        analysis = analyze(df)
    plans = analysis.get("action_plans", [])
    actions = context.actions.replace(dataset.id, owner_id, plans)
    serialized_actions = [action_payload(action) for action in actions]
    persisted_analysis = dict(analysis)
    persisted_analysis["action_plans"] = serialized_actions
    context.analyses.upsert(dataset.id, owner_id, persisted_analysis, insights)
    return {"insights": insights, "analysis": persisted_analysis, "actions": serialized_actions}


def dataset_detail(context: AppContext, owner_id: str, dataset_id: str) -> dict[str, Any]:
    dataset = require_dataset(context, dataset_id, owner_id)
    analysis = context.analyses.get(dataset.id, owner_id)
    return {
        "file_info": _file_info(dataset),
        "insights": analysis.insights if analysis else None,
        "analysis": analysis.analysis if analysis else None,
        "actions": [action_payload(action) for action in context.actions.list(dataset.id, owner_id)],
        "layout": layout_payload(context.layouts.get(dataset.id, owner_id)),
    }


def dataset_summary(dataset: Dataset) -> dict[str, Any]:
    return {
        **_file_info(dataset),
        "created_at": dataset.created_at.isoformat(),
        "updated_at": dataset.updated_at.isoformat(),
        "error": dataset.error,
    }


def compare_datasets(
    context: AppContext,
    owner_id: str,
    dataset_ids: list[str],
    category_col: str,
    value_col: str,
    aggregation: str,
) -> dict[str, Any]:
    if len(set(dataset_ids)) != len(dataset_ids):
        raise APIError(422, "duplicate_dataset", "Comparison dataset IDs must be unique")

    grouped_datasets: list[tuple[str, str, pd.Series]] = []
    category_order: list[str] = []
    seen_categories: set[str] = set()
    for dataset_id in dataset_ids:
        dataset = require_ready_dataset(context, dataset_id, owner_id)
        with materialized_dataframe(context, dataset) as df:
            if category_col not in df.columns or value_col not in df.columns:
                raise APIError(422, "comparison_column_missing", "A comparison column is missing from a dataset")
            categories = df[category_col].map(lambda value: "(empty)" if pd.isna(value) else str(value))
            values = df[value_col]
            if aggregation != "count":
                values = pd.to_numeric(values, errors="coerce")
            work = pd.DataFrame({"category": categories, "value": values})
            grouped = work.groupby("category", dropna=False, sort=False)["value"].agg(aggregation)
            for label in grouped.index:
                if label not in seen_categories:
                    seen_categories.add(label)
                    category_order.append(label)
            grouped_datasets.append((dataset.id, dataset.original_name, grouped))

    if len(category_order) * len(grouped_datasets) > MAX_COMPARE_POINTS:
        raise APIError(422, "comparison_too_large", f"Comparison exceeds {MAX_COMPARE_POINTS} points")

    series = []
    for dataset_id, name, grouped in grouped_datasets:
        values = [grouped.get(category, 0) for category in category_order]
        series.append({
            "dataset_id": dataset_id,
            "name": name,
            "data": [float(value) if pd.notna(value) else 0 for value in values],
        })
    return {"categories": category_order, "series": series}


def _persist_deleting_state(context: AppContext, datasets: list[Dataset]) -> None:
    changed = False
    marked_at = datetime.now(timezone.utc)
    for dataset in datasets:
        if dataset.status == "deleting":
            continue
        dataset.status = "deleting"
        dataset.updated_at = marked_at
        changed = True
    if changed:
        context.session.commit()


def delete_dataset(context: AppContext, dataset: Dataset) -> None:
    locked = context.datasets.get_for_update(dataset.id, dataset.owner_id)
    if locked is None:
        return
    _persist_deleting_state(context, [locked])
    locked = context.datasets.get_for_update(dataset.id, dataset.owner_id)
    if locked is None:
        return
    try:
        context.objects.delete([locked.blob_url or locked.blob_pathname])
    except Exception as exc:
        raise APIError(502, "blob_delete_failed", "Unable to delete the dataset object") from exc
    context.datasets.delete(locked)


def cleanup_stale_uploads(context: AppContext) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=UPLOAD_EXPIRY_HOURS)
    candidates = context.datasets.list_stale_for_update(cutoff)
    _persist_deleting_state(context, candidates)
    stale = []
    for candidate in candidates:
        locked = context.datasets.get_for_update(candidate.id, candidate.owner_id)
        if locked is not None and locked.status == "deleting":
            stale.append(locked)
    if not stale:
        return 0
    urls = [dataset.blob_url or dataset.blob_pathname for dataset in stale]
    try:
        context.objects.delete(urls)
    except Exception as exc:
        raise APIError(502, "blob_cleanup_failed", "Unable to clean stale Blob objects") from exc
    for dataset in stale:
        context.datasets.delete(dataset)
    return len(stale)


def delete_owner_data(context: AppContext, owner_id: str) -> int:
    context.owners.mark_deleted(owner_id)
    context.session.commit()
    datasets = context.datasets.list_owner_for_update(owner_id)
    urls = [dataset.blob_url or dataset.blob_pathname for dataset in datasets]
    try:
        context.objects.delete(urls)
    except Exception as exc:
        raise APIError(502, "blob_delete_failed", "Unable to delete user Blob objects") from exc
    for dataset in datasets:
        context.datasets.delete(dataset)
    return len(datasets)
