from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.exc import IntegrityError

from app.errors import APIError
from app.repositories import AppContext, SQLAlchemyActionRepository, SQLAlchemyAnalysisRepository
from app.repositories import SQLAlchemyDatasetRepository, SQLAlchemyLayoutRepository, SQLAlchemyOwnerRepository
from app.services.datasets import cleanup_stale_uploads, clone_sample, delete_dataset, finalize_upload


def test_stale_upload_cleanup(session_factory, store, monkeypatch):
    with session_factory() as session:
        datasets = SQLAlchemyDatasetRepository(session)
        item = datasets.create_upload("user-a", "old.csv", ".csv", "text/csv", 4)
        item.created_at = datetime.now(timezone.utc) - timedelta(hours=25)
        item.blob_url = store.seed(item.blob_pathname, b"a\n1\n", "text/csv")
        context = AppContext(
            session, SQLAlchemyOwnerRepository(session), datasets, SQLAlchemyAnalysisRepository(session),
            SQLAlchemyActionRepository(session), SQLAlchemyLayoutRepository(session), store,
        )
        events = []
        commit = session.commit
        delete = store.delete

        def tracked_commit():
            events.append(("commit", item.status))
            commit()

        def tracked_delete(urls):
            events.append(("delete", item.status))
            delete(urls)

        monkeypatch.setattr(session, "commit", tracked_commit)
        monkeypatch.setattr(store, "delete", tracked_delete)

        assert cleanup_stale_uploads(context) == 1
        assert events[:2] == [("commit", "deleting"), ("delete", "deleting")]
        session.commit()
        assert datasets.get(item.id, "user-a") is None
        assert store.objects == {}


def test_dataset_delete_failure_keeps_persisted_deleting_marker(session_factory, store, monkeypatch):
    with session_factory() as session:
        datasets = SQLAlchemyDatasetRepository(session)
        item = datasets.create_upload("user-a", "data.csv", ".csv", "text/csv", 4)
        dataset_id = item.id
        item.blob_url = store.seed(item.blob_pathname, b"a\n1\n", "text/csv")
        context = AppContext(
            session, SQLAlchemyOwnerRepository(session), datasets, SQLAlchemyAnalysisRepository(session),
            SQLAlchemyActionRepository(session), SQLAlchemyLayoutRepository(session), store,
        )
        monkeypatch.setattr(store, "delete", lambda _urls: (_ for _ in ()).throw(RuntimeError("offline")))

        with pytest.raises(APIError) as captured:
            delete_dataset(context, item)
        assert captured.value.code == "blob_delete_failed"
        session.rollback()

    with session_factory() as verification:
        persisted = SQLAlchemyDatasetRepository(verification).get(dataset_id, "user-a")
        assert persisted is not None
        assert persisted.status == "deleting"


def test_stale_cleanup_uses_locked_repository_selection(session_factory, store):
    class LockingDatasetRepository:
        def list_stale_for_update(self, _before):
            return []

    with session_factory() as session:
        context = AppContext(
            session, SQLAlchemyOwnerRepository(session), LockingDatasetRepository(), SQLAlchemyAnalysisRepository(session),
            SQLAlchemyActionRepository(session), SQLAlchemyLayoutRepository(session), store,
        )

        assert cleanup_stale_uploads(context) == 0


def test_finalize_uses_dataset_row_lock(session_factory, store, monkeypatch):
    content = b"category,value\nA,1\n"
    with session_factory() as session:
        datasets = SQLAlchemyDatasetRepository(session)
        item = datasets.create_upload("user-a", "data.csv", ".csv", "text/csv", len(content))
        url = store.seed(item.blob_pathname, content, "text/csv")
        context = AppContext(
            session, SQLAlchemyOwnerRepository(session), datasets, SQLAlchemyAnalysisRepository(session),
            SQLAlchemyActionRepository(session), SQLAlchemyLayoutRepository(session), store,
        )
        monkeypatch.setattr(datasets, "get", lambda *_args: (_ for _ in ()).throw(AssertionError("unlocked read")))

        result = finalize_upload(context, "user-a", item.id, url, item.blob_pathname)

        assert result["status"] == "ready"


def test_sample_blob_is_compensated_when_database_commit_fails(session_factory, store, monkeypatch):
    with session_factory() as session:
        context = AppContext(
            session, SQLAlchemyOwnerRepository(session), SQLAlchemyDatasetRepository(session), SQLAlchemyAnalysisRepository(session),
            SQLAlchemyActionRepository(session), SQLAlchemyLayoutRepository(session), store,
        )
        monkeypatch.setattr(session, "commit", lambda: (_ for _ in ()).throw(RuntimeError("commit failed")))

        with pytest.raises(APIError) as captured:
            clone_sample(context, "user-a")

        assert captured.value.code == "sample_commit_failed"
        assert store.objects == {}


def test_layout_insert_conflict_maps_to_revision_conflict(session_factory, monkeypatch):
    from app.repositories import RevisionConflict

    with session_factory() as session:
        datasets = SQLAlchemyDatasetRepository(session)
        dataset = datasets.create_upload("user-a", "data.csv", ".csv", "text/csv", 8)
        layouts = SQLAlchemyLayoutRepository(session)
        monkeypatch.setattr(layouts, "get", lambda *_args: None)
        monkeypatch.setattr(
            session,
            "flush",
            lambda *_args, **_kwargs: (_ for _ in ()).throw(
                IntegrityError("INSERT dashboard_layouts", {}, RuntimeError("duplicate"))
            ),
        )

        with pytest.raises(RevisionConflict) as captured:
            layouts.put(dataset.id, "user-a", [], 1, 0)

        assert captured.value.current_revision == 0
