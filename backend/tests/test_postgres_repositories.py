import os
from collections.abc import Generator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Event, Thread
import uuid

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import Session

from app.config import sqlalchemy_database_url
from app.repositories import (
    AppContext,
    OwnerDeleted,
    RevisionConflict,
    SQLAlchemyActionRepository,
    SQLAlchemyAnalysisRepository,
    SQLAlchemyDatasetRepository,
    SQLAlchemyLayoutRepository,
    SQLAlchemyOwnerRepository,
)
from app.services.datasets import delete_dataset


TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
BACKEND_ROOT = Path(__file__).resolve().parents[1]
REQUIRED_TABLES = {
    "actions",
    "alembic_version",
    "analysis_results",
    "dashboard_layouts",
    "datasets",
    "owner_states",
}

pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL,
    reason="TEST_DATABASE_URL is not set; PostgreSQL integration tests require a migrated test database",
)


@pytest.fixture
def postgres_session() -> Generator[Session, None, None]:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    assert engine.dialect.name == "postgresql"

    with engine.connect() as connection:
        transaction = connection.begin()
        session = Session(bind=connection, expire_on_commit=False)
        try:
            yield session
        finally:
            session.close()
            transaction.rollback()
    engine.dispose()


def test_alembic_head_created_postgres_schema() -> None:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    alembic_config = Config(str(BACKEND_ROOT / "alembic.ini"))
    expected_heads = set(ScriptDirectory.from_config(alembic_config).get_heads())

    try:
        assert engine.dialect.name == "postgresql"
        assert REQUIRED_TABLES <= set(inspect(engine).get_table_names())
        with engine.connect() as connection:
            applied_heads = set(connection.scalars(text("SELECT version_num FROM alembic_version")))
        assert applied_heads == expected_heads
    finally:
        engine.dispose()


def test_repositories_enforce_owner_isolation_and_action_revision(
    postgres_session: Session,
) -> None:
    datasets = SQLAlchemyDatasetRepository(postgres_session)
    actions = SQLAlchemyActionRepository(postgres_session)
    dataset = datasets.create_upload("owner-a", "private.csv", ".csv", "text/csv", 12)
    action = actions.replace(
        dataset.id,
        "owner-a",
        [{"title": "Review data", "steps": [{"id": "review", "label": "Review"}]}],
    )[0]

    assert datasets.get(dataset.id, "owner-b") is None
    assert datasets.get_for_update(dataset.id, "owner-b") is None
    assert datasets.list("owner-b") == []
    assert actions.list(dataset.id, "owner-b") == []
    assert actions.set_step(dataset.id, "owner-b", action.id, 0, True, action.revision) is None

    updated = actions.set_step(dataset.id, "owner-a", action.id, 0, True, action.revision)
    assert updated is not None
    assert updated.revision == 2
    assert updated.steps == [{"id": "review", "label": "Review", "completed": True}]

    with pytest.raises(RevisionConflict) as captured:
        actions.set_step(dataset.id, "owner-a", action.id, 0, False, 1)
    assert captured.value.current_revision == 2


def test_owner_tombstone_serializes_concurrent_dataset_creation() -> None:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    owner_id = f"concurrent-owner-{uuid.uuid4()}"
    deletion_started = Event()
    deletion_acquired = Event()
    observed_dataset_counts: list[int] = []
    thread_errors: list[BaseException] = []

    def delete_owner() -> None:
        try:
            with Session(engine, expire_on_commit=False) as session:
                deletion_started.set()
                SQLAlchemyOwnerRepository(session).mark_deleted(owner_id)
                deletion_acquired.set()
                observed_dataset_counts.append(
                    len(SQLAlchemyDatasetRepository(session).list_owner_for_update(owner_id))
                )
                session.commit()
        except BaseException as exc:  # pragma: no cover - asserted in the parent thread
            thread_errors.append(exc)

    try:
        with Session(engine, expire_on_commit=False) as creator:
            SQLAlchemyOwnerRepository(creator).require_active(owner_id)
            SQLAlchemyDatasetRepository(creator).create_upload(
                owner_id, "race.csv", ".csv", "text/csv", 8
            )
            worker = Thread(target=delete_owner, daemon=True)
            worker.start()
            assert deletion_started.wait(2)
            assert not deletion_acquired.wait(0.2)
            creator.commit()

        worker.join(5)
        assert not worker.is_alive()
        assert thread_errors == []
        assert observed_dataset_counts == [1]
        with Session(engine) as verification:
            with pytest.raises(OwnerDeleted):
                SQLAlchemyOwnerRepository(verification).require_active(owner_id)
    finally:
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM datasets WHERE owner_id = :owner_id"), {"owner_id": owner_id})
            connection.execute(text("DELETE FROM owner_states WHERE owner_id = :owner_id"), {"owner_id": owner_id})
        engine.dispose()


def test_dataset_deletion_marker_is_visible_before_blob_delete() -> None:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    owner_id = f"delete-owner-{uuid.uuid4()}"
    blob_delete_started = Event()
    allow_blob_delete = Event()
    thread_errors: list[BaseException] = []
    worker: Thread | None = None

    class BlockingObjectStore:
        def delete(self, _urls: list[str]) -> None:
            blob_delete_started.set()
            if not allow_blob_delete.wait(5):
                raise TimeoutError("Blob delete was not released")

    try:
        with Session(engine, expire_on_commit=False) as setup:
            SQLAlchemyOwnerRepository(setup).require_active(owner_id)
            dataset = SQLAlchemyDatasetRepository(setup).create_upload(
                owner_id, "delete.csv", ".csv", "text/csv", 8
            )
            setup.commit()
            dataset_id = dataset.id

        def delete_in_worker() -> None:
            try:
                with Session(engine, expire_on_commit=False) as session:
                    datasets = SQLAlchemyDatasetRepository(session)
                    dataset = datasets.get(dataset_id, owner_id)
                    assert dataset is not None
                    context = AppContext(
                        session,
                        SQLAlchemyOwnerRepository(session),
                        datasets,
                        SQLAlchemyAnalysisRepository(session),
                        SQLAlchemyActionRepository(session),
                        SQLAlchemyLayoutRepository(session),
                        BlockingObjectStore(),
                    )
                    delete_dataset(context, dataset)
                    session.commit()
            except BaseException as exc:  # pragma: no cover - asserted in the parent thread
                thread_errors.append(exc)

        worker = Thread(target=delete_in_worker, daemon=True)
        worker.start()
        assert blob_delete_started.wait(5)

        with Session(engine) as observer:
            persisted = SQLAlchemyDatasetRepository(observer).get(dataset_id, owner_id)
            assert persisted is not None
            assert persisted.status == "deleting"

        allow_blob_delete.set()
        worker.join(5)
        assert not worker.is_alive()
        assert thread_errors == []
        with Session(engine) as verification:
            assert SQLAlchemyDatasetRepository(verification).get(dataset_id, owner_id) is None
    finally:
        allow_blob_delete.set()
        if worker is not None:
            worker.join(5)
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM datasets WHERE owner_id = :owner_id"), {"owner_id": owner_id})
            connection.execute(text("DELETE FROM owner_states WHERE owner_id = :owner_id"), {"owner_id": owner_id})
        engine.dispose()


def test_stale_selection_skips_dataset_being_finalized() -> None:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    owner_id = f"finalize-owner-{uuid.uuid4()}"
    cutoff = datetime.now(timezone.utc) - timedelta(hours=24)

    try:
        with Session(engine, expire_on_commit=False) as setup:
            SQLAlchemyOwnerRepository(setup).require_active(owner_id)
            dataset = SQLAlchemyDatasetRepository(setup).create_upload(
                owner_id, "old.csv", ".csv", "text/csv", 8
            )
            dataset.created_at = cutoff - timedelta(minutes=1)
            setup.commit()
            dataset_id = dataset.id

        with Session(engine, expire_on_commit=False) as finalizer:
            locked = SQLAlchemyDatasetRepository(finalizer).get_for_update(dataset_id, owner_id)
            assert locked is not None
            locked.status = "ready"

            with Session(engine) as cleanup:
                assert SQLAlchemyDatasetRepository(cleanup).list_stale_for_update(cutoff) == []
                cleanup.rollback()
            finalizer.commit()

        with Session(engine) as verification:
            assert SQLAlchemyDatasetRepository(verification).list_stale_for_update(cutoff) == []
    finally:
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM datasets WHERE owner_id = :owner_id"), {"owner_id": owner_id})
            connection.execute(text("DELETE FROM owner_states WHERE owner_id = :owner_id"), {"owner_id": owner_id})
        engine.dispose()


def test_concurrent_initial_layout_maps_to_revision_conflict() -> None:
    assert TEST_DATABASE_URL is not None
    engine = create_engine(sqlalchemy_database_url(TEST_DATABASE_URL), pool_pre_ping=True)
    owner_id = f"layout-owner-{uuid.uuid4()}"
    writer_started = Event()
    conflicts: list[int] = []
    thread_errors: list[BaseException] = []

    try:
        with Session(engine, expire_on_commit=False) as setup:
            SQLAlchemyOwnerRepository(setup).require_active(owner_id)
            dataset = SQLAlchemyDatasetRepository(setup).create_upload(
                owner_id, "layout.csv", ".csv", "text/csv", 8
            )
            setup.commit()
            dataset_id = dataset.id

        def concurrent_writer() -> None:
            try:
                with Session(engine) as session:
                    writer_started.set()
                    try:
                        SQLAlchemyLayoutRepository(session).put(dataset_id, owner_id, [], 1, 0)
                    except RevisionConflict as exc:
                        conflicts.append(exc.current_revision)
                    session.rollback()
            except BaseException as exc:  # pragma: no cover - asserted in the parent thread
                thread_errors.append(exc)

        with Session(engine, expire_on_commit=False) as first_writer:
            first = SQLAlchemyLayoutRepository(first_writer).put(dataset_id, owner_id, [], 1, 0)
            assert first.revision == 1
            worker = Thread(target=concurrent_writer, daemon=True)
            worker.start()
            assert writer_started.wait(2)
            first_writer.commit()

        worker.join(5)
        assert not worker.is_alive()
        assert thread_errors == []
        assert conflicts == [1]
    finally:
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM datasets WHERE owner_id = :owner_id"), {"owner_id": owner_id})
            connection.execute(text("DELETE FROM owner_states WHERE owner_id = :owner_id"), {"owner_id": owner_id})
        engine.dispose()
