# fga-typegen

Generate Go types from an [OpenFGA](https://openfga.dev) authorization model, and use them to build requests for the
[OpenFGA Go SDK](https://github.com/openfga/go-sdk):

```go
doc := fga.Document("readme")

client.WriteTuples(ctx).Body(ClientWriteTuplesBody{
	doc.Parent().Tuple(fga.Folder("plans")),
	doc.Viewer().Tuple(fga.Group("eng").Member()),
}).Execute()

client.Check(ctx).Body(doc.CanView().Check(fga.User("anne"))).Execute()

doc.Viewer().Tuple(fga.Folder("plans")) // doesn't compile, because folders can't be viewers
```

## Setup

You need Go 1.25 or later, and version 0.6.0 or later of the SDK. Add this to a Go file next to your model, then run
`go generate ./...`:

```go
//go:generate go run github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest --lang go -o fga/fga.go model.fga
```

Commit the generated file. To check in CI that it matches the model, run the same command with `--check`.

| Flag | Default | |
| --- | --- | --- |
| `--lang` | | Language to generate. Only `go` is supported |
| `-o`, `--output` | Standard output | File to write |
| `--package` | `fga` | Name of the generated package |
| `--check` | | Write nothing, and fail if the file given with `-o` is not up to date |

## Requests

For a type `document` with a relation `viewer`:

| Code | Result |
| --- | --- |
| `fga.Document("readme").Viewer().Check(user)` | `ClientCheckRequest` |
| `fga.Document("readme").Viewer().Tuple(user)` | `ClientTupleKey`, for writes and contextual tuples |
| `fga.Document("readme").Viewer().Delete(user)` | `ClientTupleKeyWithoutCondition` |
| `fga.ListDocumentViewer(user)` | `ClientListObjectsRequest` |
| `fga.ParseDocument("document:readme")` | `fga.Document("readme")` |

A computed relation has no `Tuple` or `Delete`. A user is an object such as `fga.User("anne")`, everyone with a relation
such as `fga.Group("eng").Member()`, or a wildcard such as `fga.UserWildcard{}`.

If the model has `define viewer: [user with non_expired]`, the tuple needs the condition:

```go
doc.Viewer().TupleWithNonExpired(fga.User("bob"), fga.NonExpired{ExpiresAt: &tomorrow})

request := doc.Viewer().Check(fga.User("bob"))
request.Context = fga.NonExpired{CurrentTime: &now}.Context()
```

## Names

`can_view` becomes `CanView`. Some names need more care:

- If a type has both `can_view` and `can-view`, `fga-typegen` stops and names both, because they become the same.
- `team#member_admin` and `team_member#admin` both become `TeamMemberAdmin`. In a model that has both, the names are
  `ListTeam_MemberAdmin` and `ListTeamMember_Admin`.
- A name that the generated code needs for itself gets an underscore, such as `String_()` for a relation called `string`.

## Limits

- Models have to be in a single `.fga` file. Modular models (`fga.mod`) and JSON models aren't supported.
- The SDK still accepts requests that you write by hand with plain strings, and doesn't check them.
- `fga.User(id)` doesn't check the ID. `"*"` would mean every user, and an ID with `#` can mean everyone with a relation.
  If an ID comes from outside your code, use `fga.ParseUser("user:" + id)`, which rejects these and other characters that
  OpenFGA doesn't allow, such as spaces. It doesn't check the length.
- The expressions of conditions aren't checked. OpenFGA does this when you write the model.
