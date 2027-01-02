#pragma warning disable CS1591 // tests need no comments

using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using OpenFga.Sdk.Client;
using OpenFga.Sdk.Client.Model;
using Xunit;
using static Example.Fga;

namespace Example;

public class ExampleTest
{
    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    [Fact]
    public void MistakesDoNotCompile()
    {
        var source = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Mistakes.cs"));
        var references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
            .Split(Path.PathSeparator)
            .Select(path => MetadataReference.CreateFromFile(path));
        var errors = CSharpCompilation
            .Create("Mistakes", [CSharpSyntaxTree.ParseText(source, cancellationToken: Cancel)], references, new(OutputKind.DynamicallyLinkedLibrary))
            .GetDiagnostics(Cancel)
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .ToList();

        var expected = source.Split('\n')
            .Select((line, i) => (line, number: i + 1))
            .Where(l => l.line.Contains("// error: "))
            .Select(l => l.number);
        Assert.Equal(expected, errors.Select(e => e.Location.GetLineSpan().StartLinePosition.Line + 1).Distinct().Order());
    }

    [Fact]
    public void Parses()
    {
        Assert.Equal(new Document("a|b@c.d"), Document.Parse("document:a|b@c.d"));
        Assert.Equal(new Document("😀"), Document.Parse("document:😀"));
        string[] invalid =
        [
            "", "readme", "document:", "document:*", "folder:plans", "document:readme#viewer", "document:a:b",
            "document:a b", "document:a\n", "document:a\0b", "document:\ud800",
        ];
        Assert.All(invalid, value => Assert.Throws<FormatException>(() => Document.Parse(value)));
        Assert.Throws<ArgumentNullException>(() => new User(null!));
    }

    [Fact]
    public void Equality()
    {
        Assert.Equal(new Group("eng").Member, new Group("eng").Member);
        Assert.NotEqual(new Group("eng").Member, new Group("ops").Member);
        Assert.NotEqual<Subject>(new User("*"), new UserWildcard());
    }

    [Fact]
    public void NamesThatNeedCare()
    {
        var doc = new Names.Document("1");
        Assert.Equal("service-account:ci#string", new Names.ServiceAccount("ci").String.ToString());
        Assert.Equal("document:1#can-view.v2", doc.CanViewV2.ToString());
        Assert.Equal("can-view.v2", doc.CanViewV2.Relation);
        Assert.Equal("team", Names.ListTeam_MemberAdmin(new Names.User("anne")).Type);
        Assert.Equal("team_member", Names.ListTeamMember_Admin(new Names.User("anne")).Type);
        Assert.Equal("type", doc.Type.Tuple(new Names.Object("1")).Relation);
        Assert.Equal("id", doc.Id_.Relation);
        Assert.Equal("__private", doc.Private.Relation);
    }

    [Fact]
    public void ConditionContext()
    {
        Assert.Throws<ArgumentNullException>(() => new Document("1").Viewer.Tuple(new User("anne"), null!));
        Assert.Null(new Document("1").Viewer.Check(new User("anne")).Context);
        Assert.Equal("{}", Json(new NonExpired().ToContext()));
        Assert.Equal("""{"attrs":{},"tags":[]}""", Json(new NonExpired { Attrs = new Dictionary<string, long>(), Tags = [] }.ToContext()));
        Assert.Equal(
            """{"Duration":"600000000000ns","class":"a","context":"b","list_of":["1"],"map_of":{"n":"-2"},"with":"3"}""",
            Json(new Names.Context
            {
                Class = "a",
                Context_ = "b",
                Duration = TimeSpan.FromMinutes(10),
                ListOf = [1],
                MapOf = new Dictionary<string, long> { ["n"] = -2 },
                With = 3,
            }.ToContext()));

        static string Json(Dictionary<string, object> context) => JsonSerializer.Serialize(context);
    }

    /// <summary>Makes a store with a model on the server at FGA_API_URL.</summary>
    private static async Task<OpenFgaClient> NewClient(string model)
    {
        var url = Environment.GetEnvironmentVariable("FGA_API_URL");
        Assert.SkipWhen(url is null, "FGA_API_URL is not set");

        using var setup = new OpenFgaClient(new ClientConfiguration { ApiUrl = url });
        var store = await setup.CreateStore(new ClientCreateStoreRequest { Name = "typegen" }, cancellationToken: Cancel);

        var client = new OpenFgaClient(new ClientConfiguration { ApiUrl = url, StoreId = store.Id });
        var json = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, model), Cancel);
        await client.WriteAuthorizationModel(
            JsonSerializer.Deserialize<ClientWriteAuthorizationModelRequest>(json)!, cancellationToken: Cancel);
        return client;
    }

    private static async Task<bool?> Allowed(OpenFgaClient client, ClientCheckRequest request) =>
        (await client.Check(request, cancellationToken: Cancel)).Allowed;

    [Fact]
    public async Task Server()
    {
        using var client = await NewClient("model.json");
        var (doc, eng, bob, anne) = (new Document("readme"), new Group("eng").Member, new User("bob"), new User("anne"));
        var now = DateTimeOffset.Now;
        var later = new NonExpired { ExpiresAt = now.AddHours(1) };

        await client.WriteTuples(
            [
                doc.Viewer.Tuple(eng),
                doc.Parent.Tuple(new Folder("plans")),
                doc.Viewer.Tuple(bob, later),
                doc.TempViewer.Tuple(bob, later),
                new Document("public").Viewer.Tuple(new UserWildcard()),
            ],
            cancellationToken: Cancel);

        Assert.True(await Allowed(client, doc.CanView.Check(eng)));
        Assert.False(await Allowed(client, doc.CanView.Check(anne)));
        Assert.True(await Allowed(client, new Document("public").CanView.Check(anne)));

        foreach (var (at, want) in new[] { (now, true), (now.AddHours(2), false) })
        {
            // Parameters can be in several values.
            var time = new NonExpired { CurrentTime = at, Tags = ["a"] };
            var attrs = new NonExpired { Attrs = new Dictionary<string, long> { ["n"] = 1 } };

            var check = doc.CanView.Check(bob, time, attrs);
            Assert.Equal(want, await Allowed(client, check));

            // Only allowed because of the contextual tuple.
            var contextual = new Document("draft").CanView.Check(bob, time, attrs);
            contextual.ContextualTuples = [new Document("draft").Viewer.Tuple(bob, later)];

            var batch = await client.BatchCheck(
                new ClientBatchCheckRequest([BatchCheckItem("view", check), BatchCheckItem("draft", contextual)]),
                cancellationToken: Cancel);
            Assert.Equal(["draft", "view"], batch.Result.Select(r => r.CorrelationId).Order());
            Assert.All(batch.Result, r => Assert.Equal(want, r.Allowed));

            var objects = await client.ListObjects(ListDocumentTempViewer(bob, time, attrs), cancellationToken: Cancel);
            Assert.Equal(want ? [doc.ToString()] : [], objects.Objects);
        }

        var list = await client.ListObjects(ListDocumentCanView(eng), cancellationToken: Cancel);
        Assert.Equal([doc.ToString()], list.Objects);

        await client.DeleteTuples([doc.Viewer.Delete(eng)], cancellationToken: Cancel);
        Assert.False(await Allowed(client, doc.CanView.Check(eng)));
    }

    /// <summary>The server rejects a parameter that isn't in the form of its type.</summary>
    [Fact]
    public async Task ServerConditionParameters()
    {
        using var client = await NewClient("names.json");
        var viewer = new Names.Document("1").Viewer;
        var minutes = TimeSpan.FromMinutes(90);
        const long big = (1L << 53) + 1; // rounded if it's sent as a JSON number

        var parameters = new Names.AllTypes
        {
            B = true,
            D = minutes,
            F = 0.75,
            I = big,
            Ip = "10.1.2.3",
            Ld = [minutes],
            Li = [big],
            M = new Dictionary<string, TimeSpan> { ["x"] = minutes },
            S = "s",
            T = DateTimeOffset.Now,
            U = ulong.MaxValue,
        };

        await client.WriteTuples([viewer.Tuple(new Names.UserWildcard(), parameters)], cancellationToken: Cancel);
        Assert.True(await Allowed(client, viewer.Check(new Names.User("anne"))));
    }

    [Fact]
    public async Task ServerInlineExpression()
    {
        using var client = await NewClient("names.json");
        var (user, anne) = (new Names.Document("1").ViewerUser, new Names.User("anne"));
        var expression = new Names.InlineExpression(
            "x > limit", new Dictionary<string, string> { ["x"] = "int", ["limit"] = "int" });

        await client.WriteTuples([user.Tuple(anne, expression)], cancellationToken: Cancel);

        foreach (var (x, want) in new[] { (4, false), (6, true) })
        {
            var check = user.Check(anne);
            check.Context = new { x, limit = 5 };
            Assert.Equal(want, await Allowed(client, check));
        }
    }
}
