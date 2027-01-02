package example;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import tools.jackson.databind.ObjectMapper;
import dev.openfga.sdk.api.client.OpenFgaClient;
import dev.openfga.sdk.api.client.model.ClientBatchCheckRequest;
import dev.openfga.sdk.api.client.model.ClientCheckRequest;
import dev.openfga.sdk.api.configuration.ClientConfiguration;
import dev.openfga.sdk.api.model.CreateStoreRequest;
import dev.openfga.sdk.api.model.WriteAuthorizationModelRequest;
import example.fga.Fga;
import example.fga.Fga.Document;
import example.fga.Fga.Folder;
import example.fga.Fga.Group;
import example.fga.Fga.NonExpired;
import example.fga.Fga.User;
import example.fga.Fga.UserWildcard;
import example.names.Names;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import org.junit.jupiter.api.Test;

class ExampleTest {
    @Test
    void mistakesDoNotCompile() throws Exception {
        var file = Path.of("src/test/resources/Mistakes.java");
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var files = compiler.getStandardFileManager(null, null, null)) {
            var options = List.of("-proc:none", "-cp", System.getProperty("java.class.path"));
            assertFalse(compiler.getTask(null, files, diagnostics, options, null, files.getJavaFileObjects(file)).call());
        }

        var reported = new TreeSet<Long>();
        for (var diagnostic : diagnostics.getDiagnostics()) {
            if (diagnostic.getKind() == Diagnostic.Kind.ERROR) {
                reported.add(diagnostic.getLineNumber());
            }
        }
        var expected = new TreeSet<Long>();
        var lines = Files.readAllLines(file);
        for (int i = 0; i < lines.size(); i++) {
            if (lines.get(i).contains("// error: ")) {
                expected.add(i + 1L);
            }
        }
        assertEquals(expected, reported, diagnostics.getDiagnostics().toString());
    }

    @Test
    void parse() {
        assertEquals(new Document("a|b@c.d"), Document.parse("document:a|b@c.d"));
        for (var invalid : List.of(
                "", "readme", "document:", "document:*", "folder:plans", "document:readme#viewer", "document:a:b",
                "document:a b", "document:a\n", "document:a\0b", "document:\ud800")) {
            assertThrows(IllegalArgumentException.class, () -> Document.parse(invalid), invalid);
        }
        assertThrows(NullPointerException.class, () -> new User(null));
    }

    @Test
    void equality() {
        assertEquals(new Group("eng").member(), new Group("eng").member());
        assertNotEquals(new Group("eng").member(), new Group("ops").member());
        assertNotEquals(new Document("1").viewer(), new Document("1").editor());
    }

    @Test
    void names() {
        var doc = new Names.Document("1");
        assertEquals("service-account:ci#string", new Names.ServiceAccount("ci").string().toString());
        assertEquals("document:1#can-view.v2", doc.canViewV2().toString());
        assertEquals("can-view.v2", doc.canViewV2().relation());
        assertEquals("team", Names.listTeam_MemberAdmin(new Names.User("anne")).getType());
        assertEquals("team_member", Names.listTeamMember_Admin(new Names.User("anne")).getType());
        assertEquals("type", doc.type().tuple(new Names.Object_("1")).getRelation());
        assertEquals("class", doc.class_().relation());
        assertEquals("id", doc.id_().relation());
        assertEquals("__private", doc.private_().relation());
    }

    @Test
    void conditionContext() {
        var check = new Document("1").viewer().check(new User("anne"));
        assertNull(check.getContext());
        assertEquals(Map.of(), new NonExpired().context());
        assertEquals(
                Map.of("tags", List.of(), "attrs", Map.of()),
                new NonExpired().tags(List.of()).attrs(Map.of()).context());

        var expired = new NonExpired();
        expired.expiresAt(Instant.EPOCH);
        assertEquals(Map.of(), expired.context());
        assertEquals(
                Map.of("Duration", "60000000000ns", "list_of", List.of("1"), "map_of", Map.of("n", "2"), "with", "3"),
                new Names.Context()
                        .duration(Duration.ofMinutes(1))
                        .listOf(List.of(1L))
                        .mapOf(Map.of("n", 2L))
                        .with(3)
                        .context());
        assertThrows(NullPointerException.class, () -> expired.expiresAt(null));
    }

    /** Makes a store with a model on the server at FGA_API_URL. */
    private static OpenFgaClient newClient(String model) throws Exception {
        var url = System.getenv("FGA_API_URL");
        assumeTrue(url != null, "FGA_API_URL is not set");

        var client = new OpenFgaClient(new ClientConfiguration().apiUrl(url));
        client.setStoreId(client.createStore(new CreateStoreRequest().name("typegen")).get().getId());
        client.writeAuthorizationModel(new ObjectMapper()
                        .readValue(Path.of("..", model).toFile(), WriteAuthorizationModelRequest.class))
                .get();
        return client;
    }

    private static boolean check(OpenFgaClient client, ClientCheckRequest request) throws Exception {
        return client.check(request).get().getAllowed();
    }

    @Test
    void server() throws Exception {
        var client = newClient("model.json");
        var doc = new Document("readme");
        var eng = new Group("eng").member();
        var bob = new User("bob");
        var anne = new User("anne");
        var now = Instant.now();
        var later = new NonExpired().expiresAt(now.plus(Duration.ofHours(1)));

        client.writeTuples(List.of(
                        doc.viewer().tuple(eng),
                        doc.parent().tuple(new Folder("plans")),
                        doc.viewer().tuple(bob, later),
                        doc.tempViewer().tuple(bob, later),
                        new Document("public").viewer().tuple(new UserWildcard())))
                .get();

        assertTrue(check(client, doc.canView().check(eng)));
        assertFalse(check(client, doc.canView().check(anne)));
        assertTrue(check(client, new Document("public").canView().check(anne)));

        for (boolean want : List.of(true, false)) {
            // Parameters can be in several values.
            var time = new NonExpired().currentTime(want ? now : now.plus(Duration.ofHours(2))).tags(List.of("a"));
            var attrs = new NonExpired().attrs(Map.of("n", 1L));

            var request = doc.canView().check(bob, time, attrs);
            assertEquals(want, check(client, request));

            var batch = client.batchCheck(ClientBatchCheckRequest.ofChecks(List.of(Fga.batchCheckItem("view", request))))
                    .get();
            assertEquals(1, batch.getResult().size());
            assertEquals("view", batch.getResult().get(0).getCorrelationId());
            assertEquals(want, batch.getResult().get(0).isAllowed());

            var objects = client.listObjects(Fga.listDocumentTempViewer(bob, time, attrs)).get().getObjects();
            assertEquals(want ? List.of(doc.toString()) : List.of(), objects);
        }

        assertEquals(List.of(doc.toString()), client.listObjects(Fga.listDocumentCanView(eng)).get().getObjects());

        client.deleteTuples(List.of(doc.viewer().delete(eng))).get();
        assertFalse(check(client, doc.canView().check(eng)));
    }

    /** The server rejects a parameter that isn't in the form of its type. */
    @Test
    void serverConditionParameters() throws Exception {
        var client = newClient("names.json");
        var viewer = new Names.Document("1").viewer();
        var minutes = Duration.ofMinutes(90);
        long big = (1L << 53) + 1; // rounded if it's sent as a JSON number

        var parameters = new Names.AllTypes()
                .b(true)
                .d(minutes)
                .f(0.75)
                .i(big)
                .ip("10.1.2.3")
                .ld(List.of(minutes))
                .li(List.of(big))
                .m(Map.of("x", minutes))
                .s("s")
                .t(Instant.now())
                .u(big);

        client.writeTuples(List.of(viewer.tuple(new Names.UserWildcard(), parameters))).get();
        assertTrue(check(client, viewer.check(new Names.User("anne"))));
    }

    @Test
    void serverInlineExpression() throws Exception {
        var client = newClient("names.json");
        var user = new Names.Document("1").viewerUser();
        var anne = new Names.User("anne");
        var expression = new Names.InlineExpression("x > limit", Map.of("x", "int", "limit", "int"));

        client.writeTuples(List.of(user.tuple(anne, expression))).get();
        assertFalse(check(client, user.check(anne).context(Map.of("x", 4, "limit", 5))));
        assertTrue(check(client, user.check(anne).context(Map.of("x", 6, "limit", 5))));
    }
}
