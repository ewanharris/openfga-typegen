# fga-typegen for Python

[`fga-typegen`](README.md) generates Python types from an OpenFGA authorization model. Use them to build requests for
the [OpenFGA Python SDK](https://github.com/openfga/python-sdk):

```python
doc = fga.Document("readme")

await client.write_tuples([
    doc.parent.tuple(fga.Folder("plans")),
    doc.viewer.tuple(fga.Group("eng").member),
])

await client.check(doc.can_view.check(fga.User("anne")))

doc.viewer.tuple(fga.Folder("plans"))  # mypy and pyright report this, because folders can't be viewers
```

## Setup

You need Python 3.10 or later, version 0.9.0 or later of `openfga-sdk`, and a type checker such as mypy or pyright.
`fga-typegen` itself needs Go 1.25 or later:

```sh
pip install openfga-sdk
go run github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest --lang python -o fga.py model.fga
```

Commit the generated file. To check in CI that it matches the model, run the same command with `--check`.

Here is a complete program for the [example model](../../examples/model.fga):

```python
import asyncio

from openfga_sdk import ClientConfiguration, OpenFgaClient

import fga


async def main() -> None:
    configuration = ClientConfiguration(
        api_url="http://localhost:8080",
        store_id="01ARZ3NDEKTSV4RRFFQ69G5FAV",  # your store
    )
    async with OpenFgaClient(configuration) as client:
        doc = fga.Document("readme")
        await client.write_tuples([doc.viewer.tuple(fga.User("anne"))])

        response = await client.check(doc.can_view.check(fga.User("anne")))
        print(response.allowed)


asyncio.run(main())
```

The client in `openfga_sdk.sync` takes the same requests.

## Requests

For a type `document` with a relation `viewer`:

| Code | Result |
| --- | --- |
| `fga.Document("readme").viewer.check(user)` | `ClientCheckRequest` |
| `fga.Document("readme").viewer.tuple(user)` | `ClientTuple`, for writes and contextual tuples |
| `fga.Document("readme").viewer.delete(user)` | `ClientTuple`, for deletes |
| `fga.list_document_viewer(user)` | `ClientListObjectsRequest` |
| `fga.batch_check_item("1", check)` | `ClientBatchCheckItem`, from a check and an ID of your choice |
| `fga.Document("readme").viewer.relation` | `"viewer"` |
| `fga.Document.parse("document:readme")` | `fga.Document("readme")` |

A computed relation has no `tuple` or `delete`. A user is an object such as `fga.User("anne")`, everyone with a relation
such as `fga.Group("eng").member`, or a wildcard such as `fga.UserWildcard()`.

If the model has `define viewer: [user with non_expired]`, the tuple needs the condition:

```python
now = datetime.now(timezone.utc)

doc.viewer.tuple(fga.User("bob"), fga.NonExpired(expires_at=now + timedelta(days=1)))

doc.viewer.check(fga.User("bob"), fga.NonExpired(current_time=now))
```

A `datetime` needs a time zone. If a check depends on several conditions, pass the parameters of each. OpenFGA has one
value per name for a whole check, so if two conditions share a parameter name, the last one counts.
`list_document_viewer` takes parameters too.

There are no types for list users, list relations and read. Use `str()` and `.relation` instead of plain strings, so that
the type checker still finds a renamed relation:

```python
ClientListRelationsRequest(
    user=str(fga.User("anne")),
    object=str(doc),
    relations=[doc.viewer.relation, doc.owner.relation],
)
```

## IDs from outside your code

`fga.User(id)` doesn't check what is in the ID. `"*"` would mean every user, and an ID with `#` can mean everyone with a
relation. If an ID comes from outside your code, use `fga.User.parse("user:" + id)`, which raises a `ValueError` for these
and other characters that OpenFGA doesn't allow, such as spaces. It doesn't check the length.

## Names

A type `service-account` becomes `ServiceAccount`, and a relation `can-view` becomes `can_view`. Some names need more
care:

- If a type has both `can_view` and `can-view`, `fga-typegen` stops and names both, because they become the same.
- `team#member_admin` and `team_member#admin` both become `team_member_admin`. In a model that has both, the names are
  `list_team__member_admin` and `list_team_member__admin`.
- A keyword, or a name that the generated code needs for itself, gets an underscore, such as `class_` and `id_`.
