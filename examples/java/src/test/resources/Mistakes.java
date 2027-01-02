import example.fga.Fga;
import example.fga.Fga.*;
import java.util.Map;

/** Doesn't compile. Every line marked "error" has to be reported. */
class Mistakes {
    static void mistakes(Document doc, User bob) {
        doc.viewr(); // error: no such relation
        doc.canView().tuple(bob); // error: computed, so it can't be written
        doc.canView().delete(bob); // error: the same for deletes
        doc.viewer().tuple(new Folder("plans")); // error: folders can't be viewers
        doc.viewer().tuple(new Group("eng")); // error: needs member()
        doc.viewer().tuple("user:bob"); // error: plain string
        doc.editor().tuple(new UserWildcard()); // error: editors can't be everyone
        doc.tempViewer().tuple(bob); // error: needs a condition
        doc.viewer().tuple(new UserWildcard(), new NonExpired()); // error: no wildcard with this condition
        new NonExpired().until(1); // error: no such parameter
        new NonExpired().expiresAt("2030-01-01"); // error: not an Instant
        new NonExpired().attrs(Map.of("n", "1")); // error: not a number
        doc.canView().check(bob, bob); // error: not a condition
        doc.canView().check("user:bob"); // error: plain string
        new DocumentViewer(bob); // error: only from a document
        Fga.listDocumentCanView("user:bob"); // error: plain string
    }
}
