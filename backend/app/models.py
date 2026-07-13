from datetime import date, datetime, timezone
from typing import Any

from sqlalchemy import Date, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy import JSON
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class OwnerState(Base):
    __tablename__ = "owner_states"

    owner_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class Dataset(Base):
    __tablename__ = "datasets"
    __table_args__ = (
        Index("ix_datasets_owner_created", "owner_id", "created_at"),
        Index("ix_datasets_status_created", "status", "created_at"),
    )

    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    extension: Mapped[str] = mapped_column(String(8), nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False)
    size_bytes: Mapped[int | None] = mapped_column(Integer)
    blob_pathname: Mapped[str] = mapped_column(String(512), nullable=False, unique=True)
    blob_url: Mapped[str | None] = mapped_column(Text)
    blob_etag: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="uploading")
    columns: Mapped[list[str] | None] = mapped_column(JSON)
    column_types: Mapped[dict[str, str] | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"))
    row_count: Mapped[int | None] = mapped_column(Integer)
    col_count: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    analysis: Mapped["AnalysisResult | None"] = relationship(cascade="all, delete-orphan")
    actions: Mapped[list["Action"]] = relationship(cascade="all, delete-orphan")
    layout: Mapped["DashboardLayout | None"] = relationship(cascade="all, delete-orphan")


class AnalysisResult(Base):
    __tablename__ = "analysis_results"

    dataset_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), ForeignKey("datasets.id", ondelete="CASCADE"), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    analysis: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    insights: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class Action(Base):
    __tablename__ = "actions"
    __table_args__ = (Index("ix_actions_dataset_owner_order", "dataset_id", "owner_id", "sort_order"),)

    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    dataset_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False)
    owner_id: Mapped[str] = mapped_column(String(128), nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False, default="general")
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    assignee: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    deadline: Mapped[date | None] = mapped_column(Date)
    measurable_kpi: Mapped[str] = mapped_column(Text, nullable=False, default="")
    priority: Mapped[str] = mapped_column(String(24), nullable=False, default="medium")
    steps: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class DashboardLayout(Base):
    __tablename__ = "dashboard_layouts"
    __table_args__ = (UniqueConstraint("dataset_id", "owner_id"),)

    dataset_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), ForeignKey("datasets.id", ondelete="CASCADE"), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    layout: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
