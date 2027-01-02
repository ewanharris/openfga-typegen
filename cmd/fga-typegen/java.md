# fga-typegen for Java

[`fga-typegen`](README.md) generates Java types from an OpenFGA authorization model. Use them to build requests for the
[OpenFGA Java SDK](https://github.com/openfga/java-sdk):

```java
var doc = new Document("readme");

client.writeTuples(List.of(
        doc.parent().tuple(new Folder("plans")),
        doc.viewer().tuple(new Group("eng").member()))).get();

client.check(doc.canView().check(new User("anne"))).get();

doc.viewer().tuple(new Folder("plans")); // doesn't compile, because folders can't be viewers
```

## Setup

You need Java 17 or later, and version 0.8.0 or later of `dev.openfga:openfga-sdk`. `fga-typegen` itself needs Go 1.25
or later:

```sh
go run github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest --lang java --package com.example.app \
  -o src/main/java/com/example/app/Fga.java model.fga
```

All types are in one class with the name of the file. Commit the generated file. To check in CI that it matches the
model, run the same command with `--check`.

Here is a complete program for the [example model](../../examples/model.fga):

```java
package com.example.app;

import com.example.app.Fga.Document;
import com.example.app.Fga.User;
import dev.openfga.sdk.api.client.OpenFgaClient;
import dev.openfga.sdk.api.configuration.ClientConfiguration;
import java.util.List;

public class Main {
    public static void main(String[] args) throws Exception {
        var client = new OpenFgaClient(new ClientConfiguration()
                .apiUrl("http://localhost:8080")
                .storeId("01ARZ3NDEKTSV4RRFFQ69G5FAV")); // your store

        var doc = new Document("readme");
        client.writeTuples(List.of(doc.viewer().tuple(new User("anne")))).get();

        var response = client.check(doc.canView().check(new User("anne"))).get();
        System.out.println(response.getAllowed());
    }
}
```

## Requests

For a type `document` with a relation `viewer`:

| Code | Result |
| --- | --- |
| `new Document("readme").viewer().check(user)` | `ClientCheckRequest` |
| `new Document("readme").viewer().tuple(user)` | `ClientTupleKey`, for writes and contextual tuples |
| `new Document("readme").viewer().delete(user)` | `ClientTupleKeyWithoutCondition` |
| `Fga.listDocumentViewer(user)` | `ClientListObjectsRequest` |
| `Fga.batchCheckItem("1", check)` | `ClientBatchCheckItem`, from a check and an ID of your choice |
| `new Document("readme").viewer().relation()` | `"viewer"` |
| `Document.parse("document:readme")` | `new Document("readme")` |

A computed relation has no `tuple` or `delete`. A user is an object such as `new User("anne")`, everyone with a relation
such as `new Group("eng").member()`, or a wildcard such as `new UserWildcard()`.

If the model has `define viewer: [user with non_expired]`, the tuple needs the condition:

```java
var tomorrow = Instant.now().plus(Duration.ofDays(1));

doc.viewer().tuple(new User("bob"), new NonExpired().expiresAt(tomorrow));

doc.viewer().check(new User("bob"), new NonExpired().currentTime(Instant.now()));
```

`expiresAt` and the other methods return a copy, so use what they return. If a check depends on several conditions, pass
the parameters of each. OpenFGA has one value per name for a whole check, so if two conditions share a parameter name,
the last one counts. `listDocumentViewer` takes parameters too.

There are no types for list users, list relations and read. Use `toString()` and `relation()` instead of plain strings,
so that a renamed relation still doesn't compile:

```java
new ClientListRelationsRequest()
        .user(new User("anne").toString())
        ._object(doc.toString())
        .relations(List.of(doc.viewer().relation(), doc.owner().relation()));
```

## IDs from outside your code

`new User(id)` doesn't check the ID. `"*"` would mean every user, and an ID with `#` can mean everyone with a relation.
If an ID comes from outside your code, use `User.parse("user:" + id)`, which throws an `IllegalArgumentException` for
these and other characters that OpenFGA doesn't allow, such as spaces. It doesn't check the length.

## Names and numbers

`can_view` becomes `canView`. Some names need more care:

- If a type has both `can_view` and `can-view`, `fga-typegen` stops and names both, because they become the same.
- `team#member_admin` and `team_member#admin` both become `TeamMemberAdmin`. In a model that has both, the names are
  `listTeam_MemberAdmin` and `listTeamMember_Admin`.
- A keyword, or a name that the generated code needs for itself, gets an underscore, such as `class_()` and `id_()`.

A `uint` parameter is a `long`, so it can't be larger than `Long.MAX_VALUE`.
