using System;
using System.Collections.Generic;
using static Example.Fga;

/// <summary>Doesn't compile. Every line marked "error" has to be reported.</summary>
static class Mistakes
{
    static void All(Document doc, User bob)
    {
        _ = doc.Viewr; // error: no such relation
        doc.CanView.Tuple(bob); // error: computed, so it can't be written
        doc.CanView.Delete(bob); // error: the same for deletes
        doc.Viewer.Tuple(new Folder("plans")); // error: folders can't be viewers
        doc.Viewer.Tuple(new Group("eng")); // error: needs Member
        doc.Viewer.Tuple("user:bob"); // error: plain string
        doc.Editor.Tuple(new UserWildcard()); // error: editors can't be everyone
        doc.TempViewer.Tuple(bob); // error: needs a condition
        doc.Viewer.Tuple(new UserWildcard(), new NonExpired()); // error: no wildcard with this condition
        _ = new NonExpired { Until = 1 }; // error: no such parameter
        _ = new NonExpired { ExpiresAt = "2030-01-01" }; // error: not a DateTimeOffset
        _ = new NonExpired { Attrs = new Dictionary<string, string>() }; // error: not numbers
        doc.CanView.Check(bob, bob); // error: not a condition
        doc.CanView.Check("user:bob"); // error: plain string
        _ = new DocumentViewer(new Folder("plans")); // error: only from a document
        ListDocumentCanView("user:bob"); // error: plain string
    }
}
