"""Create persistent dataset schema."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "20260713_0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "datasets",
        sa.Column("id", postgresql.UUID(as_uuid=False), primary_key=True),
        sa.Column("owner_id", sa.String(128), nullable=False),
        sa.Column("original_name", sa.String(255), nullable=False),
        sa.Column("extension", sa.String(8), nullable=False),
        sa.Column("content_type", sa.String(128), nullable=False),
        sa.Column("size_bytes", sa.Integer()),
        sa.Column("blob_pathname", sa.String(512), nullable=False, unique=True),
        sa.Column("blob_url", sa.Text()),
        sa.Column("blob_etag", sa.String(255)),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("columns", sa.JSON()),
        sa.Column("column_types", postgresql.JSONB(astext_type=sa.Text())),
        sa.Column("row_count", sa.Integer()),
        sa.Column("col_count", sa.Integer()),
        sa.Column("error", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_datasets_owner_id", "datasets", ["owner_id"])
    op.create_index("ix_datasets_owner_created", "datasets", ["owner_id", "created_at"])
    op.create_index("ix_datasets_status_created", "datasets", ["status", "created_at"])
    op.create_table(
        "analysis_results",
        sa.Column("dataset_id", postgresql.UUID(as_uuid=False), sa.ForeignKey("datasets.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner_id", sa.String(128), nullable=False),
        sa.Column("analysis", sa.JSON(), nullable=False),
        sa.Column("insights", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_analysis_results_owner_id", "analysis_results", ["owner_id"])
    op.create_table(
        "actions",
        sa.Column("id", postgresql.UUID(as_uuid=False), primary_key=True),
        sa.Column("dataset_id", postgresql.UUID(as_uuid=False), sa.ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("owner_id", sa.String(128), nullable=False),
        sa.Column("category", sa.String(64), nullable=False),
        sa.Column("title", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("assignee", sa.String(128), nullable=False),
        sa.Column("deadline", sa.Date()),
        sa.Column("measurable_kpi", sa.Text(), nullable=False),
        sa.Column("priority", sa.String(24), nullable=False),
        sa.Column("steps", sa.JSON(), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_actions_dataset_owner_order", "actions", ["dataset_id", "owner_id", "sort_order"])
    op.create_table(
        "dashboard_layouts",
        sa.Column("dataset_id", postgresql.UUID(as_uuid=False), sa.ForeignKey("datasets.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner_id", sa.String(128), nullable=False),
        sa.Column("layout", sa.JSON(), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("dataset_id", "owner_id"),
    )
    op.create_index("ix_dashboard_layouts_owner_id", "dashboard_layouts", ["owner_id"])


def downgrade() -> None:
    op.drop_table("dashboard_layouts")
    op.drop_table("actions")
    op.drop_table("analysis_results")
    op.drop_table("datasets")
