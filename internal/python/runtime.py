from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, ClassVar, Generic, TypeVar, overload

from openfga_sdk.client.models import (
    ClientBatchCheckItem,
    ClientCheckRequest,
    ClientListObjectsRequest,
    ClientTuple,
)
from openfga_sdk.models.relationship_condition import RelationshipCondition

_T = TypeVar("_T", bound="Object")


class Subject:
    """Anything that can be the user of a check."""


class Condition:
    _name: ClassVar[str]

    def context(self) -> dict[str, Any]:
        """The parameters that are set, for the context of a request."""
        raise NotImplementedError


# Not None, so that passing None by mistake fails. It would give access for good.
_UNCONDITIONAL = Condition()


@dataclass(frozen=True)
class Object(Subject):
    _type: ClassVar[str]

    id: str

    def __post_init__(self) -> None:
        if not isinstance(self.id, str):
            raise TypeError(f"the ID of a {self._type} must be a str, not {self.id!r}")

    def __str__(self) -> str:
        return f"{self._type}:{self.id}"

    @classmethod
    def parse(cls: type[_T], object: str) -> _T:
        """Read an object with its type, such as "document:readme"."""
        prefix, _, id = object.partition(":")
        if prefix != cls._type or id == "*" or not re.fullmatch(r"[^:# \x00-\x1f\x7f-\x9f\ud800-\udfff]+", id):
            raise ValueError(f"{object!r} is not a valid object of type {cls._type}")
        return cls(id)


@dataclass(frozen=True)
class Wildcard(Subject):
    _type: ClassVar[str]

    def __str__(self) -> str:
        return f"{self._type}:*"


@dataclass(frozen=True)
class Relation(Subject, Generic[_T]):
    _relation: ClassVar[str]

    object: _T

    @property
    def relation(self) -> str:
        """The name of the relation, for requests that you write yourself."""
        return self._relation

    def __str__(self) -> str:
        return f"{self.object}#{self._relation}"

    def check(self, user: Subject, *context: Parameters) -> ClientCheckRequest:
        """Ask whether a user has this relation.

        Conditions that it depends on can need parameters.
        """
        return ClientCheckRequest(
            user=str(user), relation=self._relation, object=str(self.object), context=_merge(context)
        )

    def _tuple(self, user: Subject, condition: Condition = _UNCONDITIONAL) -> ClientTuple:
        return ClientTuple(
            user=str(user),
            relation=self._relation,
            object=str(self.object),
            condition=None
            if condition is _UNCONDITIONAL
            else RelationshipCondition(name=condition._name, context=condition.context()),  # type: ignore[no-untyped-call, unused-ignore]
        )


class Parameters(Condition):
    """Parameters of a condition in the model."""


def batch_check_item(correlation_id: str, check: ClientCheckRequest) -> ClientBatchCheckItem:
    """Turn a check into an item for batch_check. Each item needs its own ID."""
    return ClientBatchCheckItem(
        user=check.user,
        relation=check.relation,
        object=check.object,
        correlation_id=correlation_id,
        contextual_tuples=check.contextual_tuples,
        context=check.context,
    )


def _list(type: str, relation: str, user: Subject, context: tuple[Parameters, ...]) -> ClientListObjectsRequest:
    return ClientListObjectsRequest(user=str(user), relation=relation, type=type, context=_merge(context))


def _merge(conditions: tuple[Parameters, ...]) -> dict[str, Any] | None:
    if not conditions:
        return None
    context: dict[str, Any] = {}
    for condition in conditions:
        context.update(condition.context())
    return context


def _timestamp(value: datetime) -> str:
    offset = value.utcoffset()
    if offset is None:
        raise ValueError(f"{value!r} needs a time zone, such as datetime.now(timezone.utc)")
    if offset % timedelta(minutes=1):
        value = value.astimezone(timezone.utc)  # RFC 3339 has no seconds in an offset
    return value.isoformat()


def _duration(value: timedelta) -> str:
    return f"{value // timedelta(microseconds=1)}us"
