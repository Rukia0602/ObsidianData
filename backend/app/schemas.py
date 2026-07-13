from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class UploadInitRequest(BaseModel):
    file_name: str = Field(min_length=1, max_length=255)
    file_size: int = Field(gt=0)
    content_type: str = Field(min_length=1, max_length=128)


class FinalizeRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    pathname: str = Field(min_length=1, max_length=512)


class FilterRequest(BaseModel):
    filters: dict[str, dict[str, Any]] = Field(default_factory=dict)
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=100, ge=1, le=500)
    sort_col: str | None = None
    sort_dir: Literal["asc", "desc"] = "asc"


class ChartSeriesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["bar", "line", "area", "funnel", "radar", "pie", "scatter", "histogram", "heatmap", "boxplot"] = "bar"
    x_col: str = ""
    y_cols: list[str] = Field(default_factory=list, max_length=10)
    aggfunc: Literal["sum", "mean", "count", "min", "max"] = "sum"
    sort_by: Literal["none", "value_desc", "value_asc", "name_asc", "name_desc"] = "none"
    filters: dict[str, dict[str, Any]] = Field(default_factory=dict)


class PivotRequest(BaseModel):
    index: str = Field(min_length=1)
    columns: str = Field(min_length=1)
    values: str = Field(min_length=1)
    aggfunc: Literal["sum", "mean", "count", "min", "max"] = "sum"


class CalculateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    formula: str = Field(min_length=1, max_length=1000)


class StepUpdateRequest(BaseModel):
    completed: bool
    revision: int = Field(ge=1)


class LayoutRequest(BaseModel):
    schema_version: int = Field(ge=1)
    revision: int = Field(ge=0)
    charts: list[dict[str, Any]]


class CompareRequest(BaseModel):
    dataset_ids: list[str] = Field(min_length=2, max_length=6)
    category_col: str = Field(min_length=1)
    value_col: str = Field(min_length=1)
    aggregation: Literal["sum", "mean", "count", "min", "max"] = "sum"
