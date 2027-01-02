# fga-typegen for C#

[`fga-typegen`](README.md) generates C# types from an OpenFGA authorization model. Use them to build requests for the
[OpenFGA .NET SDK](https://github.com/openfga/dotnet-sdk):

```csharp
var doc = new Document("readme");

await client.WriteTuples([
    doc.Parent.Tuple(new Folder("plans")),
    doc.Viewer.Tuple(new Group("eng").Member),
]);

await client.Check(doc.CanView.Check(new User("anne")));

doc.Viewer.Tuple(new Folder("plans")); // doesn't compile, because folders can't be viewers
```

## Setup

You need .NET 8 or later, and version 0.9.0 or later of `OpenFga.Sdk`. `fga-typegen` itself needs Go 1.25 or later:

```sh
dotnet add package OpenFga.Sdk
go run github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest --lang csharp --package MyApp -o Fga.cs model.fga
```

`--package` is the namespace. All types are in one static class with the name of the file. Commit the generated file. To
check in CI that it matches the model, run the same command with `--check`.

Here is a complete program for the [example model](../../examples/model.fga):

```csharp
using OpenFga.Sdk.Client;
using static MyApp.Fga;

using var client = new OpenFgaClient(new ClientConfiguration
{
    ApiUrl = "http://localhost:8080",
    StoreId = "01ARZ3NDEKTSV4RRFFQ69G5FAV", // your store
});

var doc = new Document("readme");
await client.WriteTuples([doc.Viewer.Tuple(new User("anne"))]);

var response = await client.Check(doc.CanView.Check(new User("anne")));
Console.WriteLine(response.Allowed);
```

## Requests

For a type `document` with a relation `viewer`:

| Code | Result |
| --- | --- |
| `new Document("readme").Viewer.Check(user)` | `ClientCheckRequest` |
| `new Document("readme").Viewer.Tuple(user)` | `ClientTupleKey`, for writes and contextual tuples |
| `new Document("readme").Viewer.Delete(user)` | `ClientTupleKeyWithoutCondition` |
| `Fga.ListDocumentViewer(user)` | `ClientListObjectsRequest` |
| `Fga.BatchCheckItem("1", check)` | `ClientBatchCheckItem`, from a check and an ID of your choice |
| `new Document("readme").Viewer.Relation` | `"viewer"` |
| `Document.Parse("document:readme")` | `new Document("readme")` |

A computed relation has no `Tuple` or `Delete`. A user is an object such as `new User("anne")`, everyone with a relation
such as `new Group("eng").Member`, or a wildcard such as `new UserWildcard()`.

If the model has `define viewer: [user with non_expired]`, the tuple needs the condition:

```csharp
doc.Viewer.Tuple(new User("bob"), new NonExpired { ExpiresAt = DateTimeOffset.UtcNow.AddDays(1) });

doc.Viewer.Check(new User("bob"), new NonExpired { CurrentTime = DateTimeOffset.UtcNow });
```

C# also accepts a `DateTime` here, and takes it as local time unless its `Kind` is `Utc`.

If a check depends on several conditions, pass the parameters of each. OpenFGA has one value per name for a whole check,
so if two conditions share a parameter name, the last one counts. `ListDocumentViewer` takes parameters too.

There are no types for list users, list relations and read. Use `ToString()` and `Relation` instead of plain strings, so
that a renamed relation still doesn't compile:

```csharp
new ClientListRelationsRequest
{
    User = new User("anne").ToString(),
    Object = doc.ToString(),
    Relations = [doc.Viewer.Relation, doc.Owner.Relation],
};
```

## IDs from outside your code

`new User(id)` doesn't check the ID. `"*"` would mean every user, and an ID with `#` can mean everyone with a relation.
If an ID comes from outside your code, use `User.Parse("user:" + id)`, which throws a `FormatException` for these and
other characters that OpenFGA doesn't allow, such as spaces. It doesn't check the length.

## Names

`can_view` becomes `CanView`. Some names need more care:

- If a type has both `can_view` and `can-view`, `fga-typegen` stops and names both, because they become the same.
- `team#member_admin` and `team_member#admin` both become `TeamMemberAdmin`. In a model that has both, the names are
  `ListTeam_MemberAdmin` and `ListTeamMember_Admin`.
- A name that the generated code needs for itself gets an underscore, such as `Id_`. So does a relation or parameter with
  the name of its type or condition.
