package ir_test

import (
	"testing"

	openfgav1 "github.com/openfga/api/proto/openfga/v1"
	language "github.com/openfga/language/pkg/go/transformer"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/ir"
)

const testModel = `model
  schema 1.1

type user

type group
  relations
    define member: [user, group#member]

type document
  relations
    define viewer: [user, user:*, group#member, user with non_expired]
    define editor: [user]
    define can_view: viewer or editor

condition non_expired(current_time: timestamp, expires_at: timestamp, tags: list<string>, attrs: map<int>) {
  current_time < expires_at
}
`

func TestFrom(t *testing.T) {
	t.Parallel()

	got, err := ir.From(language.MustTransformDSLToProto(testModel))
	require.NoError(t, err)

	expected := &ir.Model{
		Types: []ir.Type{
			{
				Name: "document",
				Relations: []ir.Relation{
					{Name: "can_view"},
					{Name: "editor", AllowedUsers: []ir.UserTypeRef{{Type: "user"}}},
					{Name: "viewer", AllowedUsers: []ir.UserTypeRef{
						{Type: "user"},
						{Type: "user", Wildcard: true},
						{Type: "group", Relation: "member"},
						{Type: "user", Condition: "non_expired"},
					}},
				},
			},
			{
				Name: "group",
				Relations: []ir.Relation{
					{Name: "member", AllowedUsers: []ir.UserTypeRef{
						{Type: "user"},
						{Type: "group", Relation: "member"},
					}},
				},
			},
			{Name: "user"},
		},
		Conditions: []ir.Condition{
			{
				Name: "non_expired",
				Parameters: []ir.ConditionParam{
					{Name: "attrs", Type: "map<string,int>"},
					{Name: "current_time", Type: "timestamp"},
					{Name: "expires_at", Type: "timestamp"},
					{Name: "tags", Type: "list<string>"},
				},
			},
		},
	}

	assert.Equal(t, expected, got)
}

func TestFromNilModel(t *testing.T) {
	t.Parallel()

	_, err := ir.From(nil)
	require.Error(t, err)
}

func TestFromRelationWithoutMetadata(t *testing.T) {
	t.Parallel()

	model := &openfgav1.AuthorizationModel{
		SchemaVersion: "1.0",
		TypeDefinitions: []*openfgav1.TypeDefinition{{
			Type: "document",
			Relations: map[string]*openfgav1.Userset{
				"viewer": {Userset: &openfgav1.Userset_This{}},
			},
		}},
	}

	_, err := ir.From(model)
	require.ErrorContains(t, err, "schema 1.0")
}

func TestFromInvalidListGenerics(t *testing.T) {
	t.Parallel()

	model := &openfgav1.AuthorizationModel{
		Conditions: map[string]*openfgav1.Condition{
			"c": {
				Name: "c",
				Parameters: map[string]*openfgav1.ConditionParamTypeRef{
					"xs": {TypeName: openfgav1.ConditionParamTypeRef_TYPE_NAME_LIST},
				},
			},
		},
	}

	_, err := ir.From(model)
	require.ErrorContains(t, err, "list expects 1 generic type")
}
