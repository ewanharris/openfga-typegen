import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import fga
import names
import pytest
from openfga_sdk import CreateStoreRequest, WriteAuthorizationModelRequest
from openfga_sdk.client import ClientConfiguration
from openfga_sdk.client.models import ClientBatchCheckRequest
from openfga_sdk.sync import OpenFgaClient

HERE = Path(__file__).parent


@pytest.mark.parametrize("command", [["mypy", "--strict"], ["pyright", "--pythonpath", sys.executable]])
def test_type_checkers(command: list[str]) -> None:
    result = subprocess.run(
        [sys.executable, "-m", *command, "fga.py", "names.py", "mistakes.py"], cwd=HERE, capture_output=True, text=True
    )
    reported = set(re.findall(r"(\w+\.py):(\d+)(?::\d+)?(?: -|:) error", result.stdout))
    lines = (HERE / "mistakes.py").read_text().splitlines()
    assert reported == {("mistakes.py", str(i)) for i, line in enumerate(lines, 1) if "# error: " in line}, result.stdout


def test_parse() -> None:
    assert fga.Document.parse("document:a|b@c.d") == fga.Document("a|b@c.d")
    for invalid in [
        "", "readme", "document:", "document:*", "folder:plans", "document:readme#viewer", "document:a:b",
        "document:a b", "document:a\n", "document:a\x00b", "document:\ud800",
    ]:  # fmt: skip
        with pytest.raises(ValueError):
            fga.Document.parse(invalid)


def test_ids_are_strings() -> None:
    with pytest.raises(TypeError):
        fga.User(None)  # type: ignore[arg-type]


def test_missing_condition() -> None:
    """Without its condition, the tuple would give access for good."""
    with pytest.raises(AttributeError):
        fga.Document("1").viewer.tuple(fga.User("bob"), None)  # type: ignore[call-overload]


def test_names() -> None:
    account, doc = names.ServiceAccount("ci"), names.Document("1")
    assert str(account.string) == "service-account:ci#string"
    assert str(doc.can_view_v2) == "document:1#can-view.v2"
    assert doc.can_view_v2.relation == "can-view.v2"
    assert names.list_team__member_admin(names.User("anne")).type == "team"
    assert names.list_team_member__admin(names.User("anne")).type == "team_member"
    assert doc.type.tuple(names.Object_("1")).relation == "type"
    assert doc.class_.relation == "class"
    assert (doc.id, doc.id_.relation) == ("1", "id")
    assert doc.x__private.relation == "__private"


def test_condition_context() -> None:
    doc, anne = fga.Document("1"), fga.User("anne")
    assert doc.viewer.check(anne).context is None
    assert fga.NonExpired().context() == {}
    assert fga.NonExpired(tags=[], attrs={}).context() == {"tags": [], "attrs": {}}

    assert fga.NonExpired(attrs={"n": True}).context() == {"attrs": {"n": "1"}}

    # Amsterdam was 19 minutes and 32 seconds ahead of UTC until 1937.
    amsterdam = timezone(timedelta(minutes=19, seconds=32))
    at = datetime(1930, 1, 1, 0, 19, 32, tzinfo=amsterdam)
    assert fga.NonExpired(current_time=at).context() == {"current_time": "1930-01-01T00:00:00+00:00"}

    with pytest.raises(ValueError, match="needs a time zone"):
        doc.viewer.check(anne, fga.NonExpired(current_time=datetime(2030, 1, 1)))


def new_client(model: str) -> OpenFgaClient:
    """Make a store with a model on the server at FGA_API_URL."""
    url = os.environ.get("FGA_API_URL")
    if not url:
        pytest.skip("FGA_API_URL is not set")
    client = OpenFgaClient(ClientConfiguration(api_url=url))
    client.set_store_id(client.create_store(CreateStoreRequest(name="typegen")).id)
    client.write_authorization_model(
        WriteAuthorizationModelRequest(**json.loads((HERE.parent / model).read_text()))
    )
    return client


def test_server() -> None:
    client = new_client("model.json")
    doc, eng, bob, anne = fga.Document("readme"), fga.Group("eng").member, fga.User("bob"), fga.User("anne")
    now = datetime.now(timezone.utc)
    later = fga.NonExpired(expires_at=now + timedelta(hours=1))

    client.write_tuples([
        doc.viewer.tuple(eng),
        doc.parent.tuple(fga.Folder("plans")),
        doc.viewer.tuple(bob, later),
        doc.temp_viewer.tuple(bob, later),
        fga.Document("public").viewer.tuple(fga.UserWildcard()),
    ])

    assert client.check(doc.can_view.check(eng)).allowed
    assert not client.check(doc.can_view.check(anne)).allowed
    assert client.check(fga.Document("public").can_view.check(anne)).allowed

    for at, want in [(now, True), (now + timedelta(hours=2), False)]:
        # Parameters can be in several values.
        context = fga.NonExpired(current_time=at, tags=["a"]), fga.NonExpired(attrs={"n": 1})
        check = doc.can_view.check(bob, *context)
        assert client.check(check).allowed is want

        batch = client.batch_check(ClientBatchCheckRequest(checks=[fga.batch_check_item("view", check)]))
        assert [(r.correlation_id, r.allowed) for r in batch.result] == [("view", want)]

        objects = client.list_objects(fga.list_document_temp_viewer(bob, *context)).objects
        assert objects == ([str(doc)] if want else [])

    assert client.list_objects(fga.list_document_can_view(eng)).objects == [str(doc)]

    client.delete_tuples([doc.viewer.delete(eng)])
    assert not client.check(doc.can_view.check(eng)).allowed


def test_server_condition_parameters() -> None:
    """The server rejects a parameter that isn't in the form of its type."""
    client = new_client("names.json")
    viewer = names.Document("1").viewer
    minutes = timedelta(minutes=90)
    big = 2**53 + 1  # rounded if it's sent as a JSON number
    parameters = names.AllTypes(
        b=True,
        d=minutes,
        f=0.75,
        i=big,
        ip="10.1.2.3",
        ld=[minutes],
        li=[big],
        m={"x": minutes},
        s="s",
        t=datetime.now(timezone.utc),
        u=2**64 - 1,
    )
    client.write_tuples([viewer.tuple(names.UserWildcard(), parameters)])
    assert client.check(viewer.check(names.User("anne"))).allowed


def test_server_inline_expression() -> None:
    client = new_client("names.json")
    user, anne = names.Document("1").viewer_user, names.User("anne")
    expression = names.InlineExpression("x > limit", {"x": "int", "limit": "int"})
    client.write_tuples([user.tuple(anne, expression)])

    for x, want in [(4, False), (6, True)]:
        check = user.check(anne)
        check.context = {"x": x, "limit": 5}
        assert client.check(check).allowed is want
