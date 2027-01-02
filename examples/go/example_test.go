package example_test

import (
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openfga/go-sdk/client"
	"github.com/openfga/language/pkg/go/transformer"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/examples/go/fga"
	"github.com/ewanharris/openfga-typegen/examples/go/names"
)

func TestMistakesDoNotCompile(t *testing.T) {
	t.Parallel()

	src, err := os.ReadFile("testdata/mistakes/main.go")
	require.NoError(t, err)

	// -e lists every error, instead of the first ten.
	out, err := exec.Command("go", "build", "-gcflags=-e", "-o", os.DevNull, "./testdata/mistakes").CombinedOutput()
	require.Error(t, err)

	for i, line := range strings.Split(string(src), "\n") {
		assert.Equal(t, strings.Contains(line, "// error: "), strings.Contains(string(out), "main.go:"+strconv.Itoa(i+1)+":"),
			"line %d: %s\n%s", i+1, line, out)
	}
}

func TestParse(t *testing.T) {
	t.Parallel()

	doc, err := fga.ParseDocument("document:a|b@c.d")
	require.NoError(t, err)
	assert.Equal(t, fga.Document("a|b@c.d"), doc)

	for _, invalid := range []string{
		"", "readme", "document:", "document:*", "folder:plans", "document:readme#viewer", "document:a:b", "document:a b", "document:a\n",
		"document:a\x00b", "document:\xff",
	} {
		_, err := fga.ParseDocument(invalid)
		assert.Error(t, err, invalid)
	}
}

func TestNames(t *testing.T) {
	t.Parallel()

	account, doc := names.ServiceAccount("ci"), names.Document("1")
	assert.Equal(t, "service-account:ci#string", account.String_().String())
	assert.Equal(t, "document:1#can-view.v2", doc.CanViewV2().String())
	assert.Equal(t, "can-view.v2", doc.CanViewV2().Relation())
	assert.Equal(t, "team", names.ListTeam_MemberAdmin(names.User("anne")).Type)
	assert.Equal(t, "team_member", names.ListTeamMember_Admin(names.User("anne")).Type)
	assert.Equal(t, "type", doc.Type().Tuple(names.Subject_("1")).Relation)
}

func TestConditionContext(t *testing.T) {
	t.Parallel()

	var (
		tags  []string
		attrs map[string]int64
	)

	assert.Nil(t, fga.Document("1").Viewer().Check(fga.User("anne")).Context)
	assert.Empty(t, *fga.Document("1").Viewer().Check(fga.User("anne"), nil).Context)

	// Amsterdam was 19 minutes and 32 seconds ahead of UTC until 1937.
	at := time.Date(1930, 1, 1, 0, 19, 32, 0, time.FixedZone("AMT", 19*60+32))

	for want, condition := range map[string]fga.NonExpired{
		`{}`:                     {},
		`{"attrs":{},"tags":[]}`: {Tags: &tags, Attrs: &attrs},
		`{"current_time":"1930-01-01T00:19:00+00:19"}`: {CurrentTime: &at},
	} {
		got, err := json.Marshal(condition.Context())
		require.NoError(t, err)
		assert.JSONEq(t, want, string(got))
	}
}

// newClient makes a store with a model on the server at FGA_API_URL.
func newClient(t *testing.T, modelFile string) *client.OpenFgaClient {
	t.Helper()

	url := os.Getenv("FGA_API_URL")
	if url == "" {
		t.Skip("FGA_API_URL is not set")
	}

	c, err := client.NewSdkClient(&client.ClientConfiguration{ApiUrl: url})
	require.NoError(t, err)

	store, err := c.CreateStore(t.Context()).Body(client.ClientCreateStoreRequest{Name: "typegen"}).Execute()
	require.NoError(t, err)
	require.NoError(t, c.SetStoreId(store.Id))

	dsl, err := os.ReadFile(modelFile)
	require.NoError(t, err)

	modelJSON, err := transformer.TransformDSLToJSON(string(dsl))
	require.NoError(t, err)

	var model client.ClientWriteAuthorizationModelRequest
	require.NoError(t, json.Unmarshal([]byte(modelJSON), &model))

	_, err = c.WriteAuthorizationModel(t.Context()).Body(model).Execute()
	require.NoError(t, err)

	return c
}

func check(t *testing.T, c *client.OpenFgaClient, request client.ClientCheckRequest) bool {
	t.Helper()

	response, err := c.Check(t.Context()).Body(request).Execute()
	require.NoError(t, err)

	return response.GetAllowed()
}

func TestServer(t *testing.T) {
	t.Parallel()

	c := newClient(t, "model.fga")
	doc, eng, bob := fga.Document("readme"), fga.Group("eng").Member(), fga.User("bob")
	now := time.Now()

	_, err := c.WriteTuples(t.Context()).Body(client.ClientWriteTuplesBody{
		doc.Viewer().Tuple(eng),
		doc.Parent().Tuple(fga.Folder("plans")),
		doc.Viewer().TupleWithNonExpired(bob, fga.NonExpired{ExpiresAt: new(now.Add(time.Hour))}),
		doc.TempViewer().TupleWithNonExpired(bob, fga.NonExpired{ExpiresAt: new(now.Add(time.Hour))}),
		fga.Document("public").Viewer().Tuple(fga.UserWildcard{}),
	}).Execute()
	require.NoError(t, err)

	assert.True(t, check(t, c, doc.CanView().Check(eng)))
	assert.False(t, check(t, c, doc.CanView().Check(fga.User("anne"))))
	assert.True(t, check(t, c, fga.Document("public").CanView().Check(fga.User("anne"))))

	for at, want := range map[time.Time]bool{now: true, now.Add(2 * time.Hour): false} {
		// Parameters can be in several values.
		context := fga.NonExpired{CurrentTime: &at, Tags: &[]string{"a"}}
		attrs := fga.NonExpired{Attrs: &map[string]int64{"n": 1}}

		request := doc.CanView().Check(bob, context, attrs)
		assert.Equal(t, want, check(t, c, request))

		batch, err := c.BatchCheck(t.Context()).Body(client.ClientBatchCheckRequest{
			Checks: []client.ClientBatchCheckItem{fga.BatchCheckItem("view", request)},
		}).Execute()
		require.NoError(t, err)

		result := batch.GetResult()["view"]
		assert.Equal(t, want, result.GetAllowed())

		objects, err := c.ListObjects(t.Context()).Body(fga.ListDocumentTempViewer(bob, context, attrs)).Execute()
		require.NoError(t, err)
		assert.Equal(t, want, len(objects.GetObjects()) == 1)
	}

	list, err := c.ListObjects(t.Context()).Body(fga.ListDocumentCanView(eng)).Execute()
	require.NoError(t, err)
	assert.Equal(t, []string{doc.String()}, list.GetObjects())

	_, err = c.DeleteTuples(t.Context()).Body(client.ClientDeleteTuplesBody{doc.Viewer().Delete(eng)}).Execute()
	require.NoError(t, err)
	assert.False(t, check(t, c, doc.CanView().Check(eng)))
}

// The server rejects a parameter that isn't in the form of its type.
func TestServerConditionParameters(t *testing.T) {
	t.Parallel()

	c := newClient(t, "names/model.fga")
	viewer := names.Document("1").Viewer()
	params := names.AllTypes{
		B:  new(true),
		D:  new(90 * time.Minute),
		F:  new(0.75),
		I:  new(int64(1<<53 + 1)), // rounded if it's sent as a JSON number
		Ip: new("10.1.2.3"),
		Ld: &[]time.Duration{90 * time.Minute},
		Li: &[]int64{1<<53 + 1},
		M:  &map[string]time.Duration{"x": 90 * time.Minute},
		S:  new("s"),
		T:  new(time.Now()),
		U:  new(uint64(math.MaxUint64)),
	}

	_, err := c.WriteTuples(t.Context()).Body(client.ClientWriteTuplesBody{
		viewer.TupleWithAllTypes(names.UserWildcard{}, params),
	}).Execute()
	require.NoError(t, err)
	assert.True(t, check(t, c, viewer.Check(names.User("anne"))))
}

func TestServerInlineExpression(t *testing.T) {
	t.Parallel()

	c := newClient(t, "names/model.fga")
	user := names.Document("1").ViewerUser()

	_, err := c.WriteTuples(t.Context()).Body(client.ClientWriteTuplesBody{
		user.TupleWithInlineExpression(names.User("anne"), names.InlineExpression{
			Expression: "x > limit",
			Parameters: map[string]string{"x": "int", "limit": "int"},
		}),
	}).Execute()
	require.NoError(t, err)

	for x, want := range map[int]bool{4: false, 6: true} {
		request := user.Check(names.User("anne"))
		request.Context = &map[string]any{"x": x, "limit": 5}
		assert.Equal(t, want, check(t, c, request))
	}
}
