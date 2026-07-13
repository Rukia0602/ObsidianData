from typing import Any

from app.errors import APIError
from app.repositories import AppContext
from app.services.data_api import (
    MAX_TRANSFORM_ROWS,
    _df_to_json,
    add_calculated_column,
    build_chart_series,
    filter_data,
    get_column_types,
    get_filter_meta,
    pivot_data,
    prepare_table_data,
)
from app.services.datasets import materialized_dataframe, require_ready_dataset


def raw_dataset_data(
    context: AppContext,
    owner_id: str,
    dataset_id: str,
    *,
    offset: int,
    limit: int,
    sort_col: str | None,
    sort_dir: str,
) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        page, meta = prepare_table_data(df, offset, limit, sort_col, sort_dir)
        return {
            "columns": [str(column) for column in df.columns],
            "column_types": get_column_types(df),
            **meta,
            "data": _df_to_json(page),
        }


def dataset_filter_metadata(context: AppContext, owner_id: str, dataset_id: str) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        return {"column_types": get_column_types(df), "filter_meta": get_filter_meta(df)}


def filtered_dataset_data(
    context: AppContext,
    owner_id: str,
    dataset_id: str,
    options: dict[str, Any],
) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        filters = options["filters"]
        _validate_filter_columns(filters, df.columns)
        filtered = filter_data(df, filters)
        page, meta = prepare_table_data(
            filtered,
            options["offset"],
            options["limit"],
            options.get("sort_col"),
            options["sort_dir"],
        )
        return {**meta, "data": _df_to_json(page)}


def dataset_chart_series(
    context: AppContext,
    owner_id: str,
    dataset_id: str,
    options: dict[str, Any],
) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        filters = options["filters"]
        _validate_filter_columns(filters, df.columns)
        filtered = filter_data(df, filters)
        chart_options = {key: value for key, value in options.items() if key != "filters"}
        series = build_chart_series(filtered, chart_options)
        if not series.get("ready"):
            reason = series.get("reason", "Unable to build chart series")
            raise APIError(422, "chart_configuration_invalid", reason)
        return {"series": series, "filtered_row_count": int(len(filtered))}


def pivot_dataset_data(
    context: AppContext,
    owner_id: str,
    dataset_id: str,
    options: dict[str, Any],
) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        try:
            result = pivot_data(df, options)
        except (KeyError, ValueError) as exc:
            raise APIError(422, "pivot_invalid", str(exc)) from exc
        return _transform_payload(result)


def calculate_dataset_column(
    context: AppContext,
    owner_id: str,
    dataset_id: str,
    options: dict[str, Any],
) -> dict[str, Any]:
    dataset = require_ready_dataset(context, dataset_id, owner_id)
    with materialized_dataframe(context, dataset) as df:
        try:
            result = add_calculated_column(df, options)
        except (KeyError, ValueError) as exc:
            raise APIError(422, "calculation_invalid", str(exc)) from exc
        return {**_transform_payload(result), "column_types": get_column_types(result)}


def _validate_filter_columns(filters: dict[str, Any], columns: Any) -> None:
    unknown = set(filters) - set(columns)
    if unknown:
        names = ", ".join(sorted(unknown))
        raise APIError(422, "filter_column_missing", f"Unknown filter columns: {names}")


def _transform_payload(dataframe: Any) -> dict[str, Any]:
    total = len(dataframe)
    return {
        "columns": [str(column) for column in dataframe.columns],
        "row_count": total,
        "truncated": total > MAX_TRANSFORM_ROWS,
        "data": _df_to_json(dataframe.iloc[:MAX_TRANSFORM_ROWS]),
    }
