from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Query, Request
from svix.webhooks import Webhook

from app.auth import CurrentUser
from app.config import get_settings
from app.errors import APIError
from app.repositories import AppContext, RevisionConflict, get_context
from app.schemas import (
    CalculateRequest, ChartSeriesRequest, CompareRequest, FilterRequest,
    FinalizeRequest, LayoutRequest, PivotRequest, StepUpdateRequest, UploadInitRequest,
)
from app.services.data_queries import (
    calculate_dataset_column, dataset_chart_series, dataset_filter_metadata,
    filtered_dataset_data, pivot_dataset_data, raw_dataset_data,
)
from app.services.datasets import (
    action_payload, cleanup_stale_uploads, clone_sample, compare_datasets, dataset_detail,
    dataset_summary, delete_dataset, delete_owner_data, finalize_upload,
    initialize_upload, layout_payload, process_dataset, require_dataset,
)

router = APIRouter(prefix="/api")
Context = Annotated[AppContext, Depends(get_context)]


@router.get("/health")
def health() -> dict[str, Any]:
    return {"success": True, "status": "ok"}


@router.post("/datasets/uploads", status_code=201)
def create_upload(body: UploadInitRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    dataset = initialize_upload(context, user_id, body.file_name, body.file_size, body.content_type)
    return {"success": True, "dataset_id": dataset.id, "pathname": dataset.blob_pathname}


@router.post("/datasets/sample", status_code=201)
def sample(user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **clone_sample(context, user_id)}


@router.post("/datasets/compare")
def compare(body: CompareRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    result = compare_datasets(
        context,
        user_id,
        body.dataset_ids,
        body.category_col,
        body.value_col,
        body.aggregation,
    )
    return {"success": True, **result}


@router.get("/datasets")
def list_datasets(user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, "datasets": [dataset_summary(item) for item in context.datasets.list(user_id)]}


@router.post("/datasets/{dataset_id}/finalize")
def finalize(dataset_id: str, body: FinalizeRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **finalize_upload(context, user_id, dataset_id, body.url, body.pathname)}


@router.post("/datasets/{dataset_id}/process")
def process(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **process_dataset(context, user_id, dataset_id)}


@router.get("/datasets/{dataset_id}")
def get_dataset(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **dataset_detail(context, user_id, dataset_id)}


@router.delete("/datasets/{dataset_id}")
def remove_dataset(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    delete_dataset(context, require_dataset(context, dataset_id, user_id))
    return {"success": True}


@router.get("/datasets/{dataset_id}/data")
def raw_data(
    dataset_id: str, user_id: CurrentUser, context: Context,
    offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500),
    sort_col: str | None = None, sort_dir: str = Query("asc", pattern="^(asc|desc)$"),
) -> dict[str, Any]:
    result = raw_dataset_data(
        context,
        user_id,
        dataset_id,
        offset=offset,
        limit=limit,
        sort_col=sort_col,
        sort_dir=sort_dir,
    )
    return {"success": True, **result}


@router.get("/datasets/{dataset_id}/filter-meta")
def filter_meta(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **dataset_filter_metadata(context, user_id, dataset_id)}


@router.post("/datasets/{dataset_id}/filter")
def filtered_data(dataset_id: str, body: FilterRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **filtered_dataset_data(context, user_id, dataset_id, body.model_dump())}


@router.post("/datasets/{dataset_id}/chart-series")
def chart_series(dataset_id: str, body: ChartSeriesRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **dataset_chart_series(context, user_id, dataset_id, body.model_dump())}


@router.post("/datasets/{dataset_id}/pivot")
def pivot(dataset_id: str, body: PivotRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **pivot_dataset_data(context, user_id, dataset_id, body.model_dump())}


@router.post("/datasets/{dataset_id}/calculate")
def calculate(dataset_id: str, body: CalculateRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    return {"success": True, **calculate_dataset_column(context, user_id, dataset_id, body.model_dump())}


@router.get("/datasets/{dataset_id}/actions")
def list_actions(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    require_dataset(context, dataset_id, user_id)
    return {"success": True, "actions": [action_payload(item) for item in context.actions.list(dataset_id, user_id)]}


@router.patch("/datasets/{dataset_id}/actions/{action_id}/steps/{step_index}")
def update_step(
    dataset_id: str, action_id: str, step_index: int, body: StepUpdateRequest,
    user_id: CurrentUser, context: Context,
) -> dict[str, Any]:
    require_dataset(context, dataset_id, user_id)
    try:
        action = context.actions.set_step(dataset_id, user_id, action_id, step_index, body.completed, body.revision)
    except RevisionConflict as exc:
        raise APIError(409, "revision_conflict", str(exc)) from exc
    except IndexError as exc:
        raise APIError(422, "step_not_found", "Action step index is out of range") from exc
    if action is None:
        raise APIError(404, "action_not_found", "Action was not found")
    return {"success": True, "action": action_payload(action)}


@router.get("/datasets/{dataset_id}/layout")
def get_layout(dataset_id: str, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    require_dataset(context, dataset_id, user_id)
    layout = context.layouts.get(dataset_id, user_id)
    default = {"schema_version": 1, "revision": 0, "charts": []}
    return {"success": True, "layout": layout_payload(layout) or default}


@router.put("/datasets/{dataset_id}/layout")
def put_layout(dataset_id: str, body: LayoutRequest, user_id: CurrentUser, context: Context) -> dict[str, Any]:
    require_dataset(context, dataset_id, user_id)
    try:
        layout = context.layouts.put(dataset_id, user_id, body.charts, body.schema_version, body.revision)
    except RevisionConflict as exc:
        raise APIError(409, "revision_conflict", str(exc)) from exc
    return {"success": True, "layout": layout_payload(layout)}


@router.get("/internal/cleanup-uploads")
def cleanup_uploads(context: Context, authorization: Annotated[str | None, Header()] = None) -> dict[str, Any]:
    expected = get_settings().cron_secret
    if not expected or authorization != f"Bearer {expected}":
        raise APIError(401, "invalid_cron_secret", "Cron authorization is invalid")
    return {"success": True, "deleted": cleanup_stale_uploads(context)}


@router.post("/webhooks/clerk")
async def clerk_webhook(request: Request, context: Context) -> dict[str, Any]:
    secret = get_settings().clerk_webhook_secret
    if not secret:
        raise APIError(503, "webhook_not_configured", "Clerk webhook secret is not configured")
    try:
        event = Webhook(secret).verify(await request.body(), dict(request.headers))
    except Exception as exc:
        raise APIError(400, "invalid_webhook_signature", "Clerk webhook signature is invalid") from exc
    if event.get("type") != "user.deleted":
        return {"success": True, "ignored": True}
    owner_id = event.get("data", {}).get("id")
    if not isinstance(owner_id, str) or not owner_id:
        raise APIError(422, "invalid_webhook_payload", "Deleted user ID is missing")
    return {"success": True, "deleted": delete_owner_data(context, owner_id)}
