"""Add durable owner deletion tombstones."""

from alembic import op
import sqlalchemy as sa

revision = "20260713_0002"
down_revision = "20260713_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "owner_states",
        sa.Column("owner_id", sa.String(128), primary_key=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.execute(
        sa.text(
            """
            INSERT INTO owner_states (owner_id, deleted_at, created_at, updated_at)
            SELECT DISTINCT
                owner_id,
                CAST(NULL AS TIMESTAMP WITH TIME ZONE),
                CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP
            FROM datasets
            ON CONFLICT (owner_id) DO NOTHING
            """
        )
    )


def downgrade() -> None:
    op.drop_table("owner_states")
