from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Protocol

from fastapi import Depends
from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import get_session
from app.models import Action, AnalysisResult, DashboardLayout, Dataset, OwnerState, utcnow
from app.object_store import ObjectStore, get_object_store


class DatasetRepository(Protocol):
    def create_upload(self, owner_id: str, file_name: str, extension: str, content_type: str, size_bytes: int) -> Dataset: ...
    def get(self, dataset_id: str, owner_id: str) -> Dataset | None: ...
    def get_for_update(self, dataset_id: str, owner_id: str) -> Dataset | None: ...
    def list(self, owner_id: str) -> list[Dataset]: ...
    def list_owner(self, owner_id: str) -> list[Dataset]: ...
    def list_owner_for_update(self, owner_id: str) -> list[Dataset]: ...
    def list_stale_for_update(self, before: datetime) -> list[Dataset]: ...
    def delete(self, dataset: Dataset) -> None: ...


class OwnerRepository(Protocol):
    def require_active(self, owner_id: str) -> None: ...
    def mark_deleted(self, owner_id: str) -> None: ...


class ActionRepository(Protocol):
    def list(self, dataset_id: str, owner_id: str) -> list[Action]: ...
    def replace(self, dataset_id: str, owner_id: str, plans: list[dict[str, Any]]) -> list[Action]: ...
    def set_step(self, dataset_id: str, owner_id: str, action_id: str, step_index: int, completed: bool, revision: int) -> Action | None: ...


class AnalysisRepository(Protocol):
    def get(self, dataset_id: str, owner_id: str) -> AnalysisResult | None: ...
    def upsert(
        self,
        dataset_id: str,
        owner_id: str,
        analysis: dict[str, Any],
        insights: dict[str, Any],
    ) -> AnalysisResult: ...


class LayoutRepository(Protocol):
    def get(self, dataset_id: str, owner_id: str) -> DashboardLayout | None: ...
    def put(
        self,
        dataset_id: str,
        owner_id: str,
        layout: list[dict[str, Any]],
        schema_version: int,
        revision: int,
    ) -> DashboardLayout: ...


class OwnerDeleted(Exception):
    pass


class SQLAlchemyOwnerRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def _ensure(self, owner_id: str) -> None:
        values = {"owner_id": owner_id, "created_at": utcnow(), "updated_at": utcnow()}
        dialect = self.session.get_bind().dialect.name
        if dialect == "postgresql":
            statement = postgresql_insert(OwnerState).values(**values).on_conflict_do_nothing()
        elif dialect == "sqlite":
            statement = sqlite_insert(OwnerState).values(**values).on_conflict_do_nothing()
        else:
            raise RuntimeError(f"Unsupported database dialect: {dialect}")
        self.session.execute(statement)

    def _lock(self, owner_id: str) -> OwnerState:
        state = self.session.scalar(
            select(OwnerState).where(OwnerState.owner_id == owner_id).with_for_update()
        )
        if state is None:
            raise RuntimeError("Owner state was not created")
        return state

    def require_active(self, owner_id: str) -> None:
        self._ensure(owner_id)
        if self._lock(owner_id).deleted_at is not None:
            raise OwnerDeleted(owner_id)

    def mark_deleted(self, owner_id: str) -> None:
        self._ensure(owner_id)
        state = self._lock(owner_id)
        if state.deleted_at is None:
            state.deleted_at = utcnow()


class SQLAlchemyDatasetRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def create_upload(
        self,
        owner_id: str,
        file_name: str,
        extension: str,
        content_type: str,
        size_bytes: int,
    ) -> Dataset:
        dataset_id = str(uuid.uuid4())
        dataset = Dataset(
            id=dataset_id,
            owner_id=owner_id,
            original_name=file_name,
            extension=extension,
            content_type=content_type,
            size_bytes=size_bytes,
            blob_pathname=f"datasets/{owner_id}/{dataset_id}{extension}",
            status="uploading",
        )
        self.session.add(dataset)
        self.session.flush()
        return dataset

    def get(self, dataset_id: str, owner_id: str) -> Dataset | None:
        try:
            dataset_id = str(uuid.UUID(dataset_id))
        except ValueError:
            return None
        return self.session.scalar(
            select(Dataset).where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
        )

    def get_for_update(self, dataset_id: str, owner_id: str) -> Dataset | None:
        try:
            dataset_id = str(uuid.UUID(dataset_id))
        except ValueError:
            return None
        return self.session.scalar(
            select(Dataset)
            .where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
            .with_for_update()
        )

    def list(self, owner_id: str) -> list[Dataset]:
        return list(
            self.session.scalars(
                select(Dataset).where(Dataset.owner_id == owner_id).order_by(Dataset.created_at.desc())
            )
        )

    def list_owner(self, owner_id: str) -> list[Dataset]:
        return self.list(owner_id)

    def list_owner_for_update(self, owner_id: str) -> list[Dataset]:
        return list(
            self.session.scalars(
                select(Dataset)
                .where(Dataset.owner_id == owner_id)
                .order_by(Dataset.created_at.desc())
                .with_for_update()
            )
        )

    def list_stale_for_update(self, before: datetime) -> list[Dataset]:
        return list(
            self.session.scalars(
                select(Dataset)
                .where(
                    or_(
                        and_(
                            Dataset.status.in_(("uploading", "failed")),
                            Dataset.created_at < before,
                        ),
                        and_(Dataset.status == "deleting", Dataset.updated_at < before),
                    )
                )
                .with_for_update(skip_locked=True)
            )
        )

    def delete(self, dataset: Dataset) -> None:
        self.session.delete(dataset)


class SQLAlchemyAnalysisRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def get(self, dataset_id: str, owner_id: str) -> AnalysisResult | None:
        return self.session.scalar(
            select(AnalysisResult).where(
                AnalysisResult.dataset_id == dataset_id,
                AnalysisResult.owner_id == owner_id,
            )
        )

    def upsert(
        self,
        dataset_id: str,
        owner_id: str,
        analysis: dict[str, Any],
        insights: dict[str, Any],
    ) -> AnalysisResult:
        result = self.get(dataset_id, owner_id)
        if result is None:
            result = AnalysisResult(
                dataset_id=dataset_id,
                owner_id=owner_id,
                analysis=analysis,
                insights=insights,
            )
            self.session.add(result)
        else:
            result.analysis = analysis
            result.insights = insights
            result.updated_at = utcnow()
        self.session.flush()
        return result


class SQLAlchemyActionRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def list(self, dataset_id: str, owner_id: str) -> list[Action]:
        return list(
            self.session.scalars(
                select(Action)
                .where(Action.dataset_id == dataset_id, Action.owner_id == owner_id)
                .order_by(Action.sort_order)
            )
        )

    @staticmethod
    def _normalize_steps(steps: list[Any]) -> list[dict[str, Any]]:
        normalized = []
        for index, step in enumerate(steps):
            label = step.get("label", "") if isinstance(step, dict) else str(step)
            completed = bool(step.get("completed", False)) if isinstance(step, dict) else False
            step_id = step.get("id") if isinstance(step, dict) else None
            normalized.append({"id": step_id or f"step-{index + 1}", "label": label, "completed": completed})
        return normalized

    def replace(self, dataset_id: str, owner_id: str, plans: list[dict[str, Any]]) -> list[Action]:
        self.session.execute(
            delete(Action).where(Action.dataset_id == dataset_id, Action.owner_id == owner_id)
        )
        created = []
        for index, plan in enumerate(plans):
            deadline = plan.get("deadline")
            if isinstance(deadline, str):
                deadline = date.fromisoformat(deadline)
            action = Action(
                id=str(uuid.uuid4()),
                dataset_id=dataset_id,
                owner_id=owner_id,
                category=str(plan.get("category", "general")),
                title=str(plan.get("title", "")),
                description=str(plan.get("description", "")),
                assignee=str(plan.get("owner", plan.get("assignee", ""))),
                deadline=deadline,
                measurable_kpi=str(plan.get("measurable_kpi", "")),
                priority=str(plan.get("priority", "medium")),
                steps=self._normalize_steps(plan.get("steps", [])),
                progress=0,
                status="pending",
                sort_order=index,
                revision=1,
            )
            self.session.add(action)
            created.append(action)
        self.session.flush()
        return created

    def set_step(
        self,
        dataset_id: str,
        owner_id: str,
        action_id: str,
        step_index: int,
        completed: bool,
        revision: int,
    ) -> Action | None:
        try:
            action_id = str(uuid.UUID(action_id))
        except ValueError:
            return None
        action = self.session.scalar(
            select(Action).where(
                Action.id == action_id,
                Action.dataset_id == dataset_id,
                Action.owner_id == owner_id,
            )
        )
        if action is None:
            return None
        if action.revision != revision:
            raise RevisionConflict(action.revision)
        steps = [dict(step) for step in action.steps]
        if step_index < 0 or step_index >= len(steps):
            raise IndexError(step_index)
        steps[step_index]["completed"] = completed
        completed_count = sum(bool(step["completed"]) for step in steps)
        progress = round(completed_count / len(steps) * 100) if steps else 0
        status = "completed" if progress == 100 else "in_progress" if progress else "pending"
        result = self.session.execute(
            update(Action)
            .where(
                Action.id == action.id,
                Action.dataset_id == dataset_id,
                Action.owner_id == owner_id,
                Action.revision == revision,
            )
            .values(
                steps=steps,
                progress=progress,
                status=status,
                revision=revision + 1,
                updated_at=utcnow(),
            )
        )
        if result.rowcount != 1:
            current_revision = self.session.scalar(
                select(Action.revision).where(
                    Action.id == action.id,
                    Action.dataset_id == dataset_id,
                    Action.owner_id == owner_id,
                )
            )
            raise RevisionConflict(current_revision if current_revision is not None else revision)
        self.session.expire(action)
        return action


class RevisionConflict(Exception):
    def __init__(self, current_revision: int) -> None:
        self.current_revision = current_revision
        super().__init__(f"Revision conflict; current revision is {current_revision}")


class SQLAlchemyLayoutRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def get(self, dataset_id: str, owner_id: str) -> DashboardLayout | None:
        return self.session.scalar(
            select(DashboardLayout).where(
                DashboardLayout.dataset_id == dataset_id,
                DashboardLayout.owner_id == owner_id,
            )
        )

    def put(
        self,
        dataset_id: str,
        owner_id: str,
        layout: list[dict[str, Any]],
        schema_version: int,
        revision: int,
    ) -> DashboardLayout:
        current = self.get(dataset_id, owner_id)
        if current is None:
            if revision != 0:
                raise RevisionConflict(0)
            try:
                with self.session.begin_nested():
                    current = DashboardLayout(
                        dataset_id=dataset_id,
                        owner_id=owner_id,
                        layout=layout,
                        schema_version=schema_version,
                        revision=1,
                    )
                    self.session.add(current)
                    self.session.flush()
                return current
            except IntegrityError as exc:
                concurrent = self.get(dataset_id, owner_id)
                raise RevisionConflict(concurrent.revision if concurrent else 0) from exc
        if current.revision != revision:
            raise RevisionConflict(current.revision)
        result = self.session.execute(
            update(DashboardLayout)
            .where(
                DashboardLayout.dataset_id == dataset_id,
                DashboardLayout.owner_id == owner_id,
                DashboardLayout.revision == revision,
            )
            .values(
                layout=layout,
                schema_version=schema_version,
                revision=revision + 1,
                updated_at=utcnow(),
            )
        )
        if result.rowcount != 1:
            current_revision = self.session.scalar(
                select(DashboardLayout.revision).where(
                    DashboardLayout.dataset_id == dataset_id,
                    DashboardLayout.owner_id == owner_id,
                )
            )
            raise RevisionConflict(current_revision if current_revision is not None else revision)
        self.session.expire(current)
        return current


@dataclass
class AppContext:
    session: Session
    owners: OwnerRepository
    datasets: DatasetRepository
    analyses: AnalysisRepository
    actions: ActionRepository
    layouts: LayoutRepository
    objects: ObjectStore


def get_context(
    session: Session = Depends(get_session),
    objects: ObjectStore = Depends(get_object_store),
) -> AppContext:
    return AppContext(
        session=session,
        owners=SQLAlchemyOwnerRepository(session),
        datasets=SQLAlchemyDatasetRepository(session),
        analyses=SQLAlchemyAnalysisRepository(session),
        actions=SQLAlchemyActionRepository(session),
        layouts=SQLAlchemyLayoutRepository(session),
        objects=objects,
    )
