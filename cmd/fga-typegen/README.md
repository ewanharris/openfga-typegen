# fga-typegen

Generate Go types from an [OpenFGA](https://openfga.dev) authorization model, and use them to build requests for the
[OpenFGA Go SDK](https://github.com/openfga/go-sdk):

```go
doc := fga.Document("readme")

c.WriteTuples(ctx).Body(client.ClientWriteTuplesBody{
	doc.Parent().Tuple(fga.Folder("plans")),
	doc.Viewer().Tuple(fga.Group("eng").Member()),
}).Execute()

c.Check(ctx).Body(doc.CanView().Check(fga.User("anne"))).Execute()

doc.Viewer().Tuple(fga.Folder("plans")) // doesn't compile, because folders can't be viewers
```

## Setup

You need Go 1.25 or later, and version 0.6.6 or later of the SDK. Add both to your module. The latest SDK needs Go 1.26,
so with Go 1.25, use `go-sdk@v0.8.3`:

```sh
go get -tool github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest
go get github.com/openfga/go-sdk@latest
```

Add this to a Go file next to your model:

```go
//go:generate go tool fga-typegen --lang go -o fga/fga.go model.fga
```

Then run `go generate ./...`, followed by `go mod tidy`. Commit the generated file. To check in CI that it matches the
model, run the same command with `--check`.

Here is a complete program for the [example model](../../examples/go/model.fga), in a module called `example.com/app`:

```go
package main

import (
	"context"
	"fmt"
	"log"

	"github.com/openfga/go-sdk/client"

	"example.com/app/fga"
)

func main() {
	ctx := context.Background()

	c, err := client.NewSdkClient(&client.ClientConfiguration{
		ApiUrl:  "http://localhost:8080",
		StoreId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", // your store
	})
	if err != nil {
		log.Fatal(err)
	}

	doc := fga.Document("readme")

	_, err = c.WriteTuples(ctx).Body(client.ClientWriteTuplesBody{
		doc.Viewer().Tuple(fga.User("anne")),
	}).Execute()
	if err != nil {
		log.Fatal(err)
	}

	response, err := c.Check(ctx).Body(doc.CanView().Check(fga.User("anne"))).Execute()
	if err != nil {
		log.Fatal(err)
	}

	fmt.Println(response.GetAllowed())
}
```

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
| `fga.BatchCheckItem("1", check)` | `ClientBatchCheckItem`, from a check and an ID of your choice |
| `fga.Document("readme").Viewer().Relation()` | `"viewer"` |
| `fga.ParseDocument("document:readme")` | `fga.Document("readme")` |

A computed relation has no `Tuple` or `Delete`. A user is an object such as `fga.User("anne")`, everyone with a relation
such as `fga.Group("eng").Member()`, or a wildcard such as `fga.UserWildcard{}`.

If the model has `define viewer: [user with non_expired]`, the tuple needs the condition:

```go
now := time.Now()
tomorrow := now.Add(24 * time.Hour)

doc.Viewer().TupleWithNonExpired(fga.User("bob"), fga.NonExpired{ExpiresAt: &tomorrow})

doc.Viewer().Check(fga.User("bob"), fga.NonExpired{CurrentTime: &now})
```

If a check depends on several conditions, pass the parameters of each. OpenFGA has one value per name for a whole check,
so if two conditions share a parameter name, the last one counts. `ListDocumentViewer` takes parameters too.

There are no types for list users, list relations and read. Use `String()` and `Relation()` instead of plain strings, so
that a renamed relation still doesn't compile:

```go
client.ClientListRelationsRequest{
	User:      fga.User("anne").String(),
	Object:    doc.String(),
	Relations: []string{doc.Viewer().Relation(), doc.Owner().Relation()},
}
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
