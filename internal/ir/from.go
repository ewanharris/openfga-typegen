// Package ir converts an openfgav1.AuthorizationModel into the IR
// consumed by per-language code generators.
package ir

import (
	"fmt"
	"sort"

	openfgav1 "github.com/openfga/api/proto/openfga/v1"
)

// From converts an AuthorizationModel into the generator IR.
//
// The input is assumed to have already passed through `openfga/language`'s
// validation. From does not re-validate; it assumes well-formed input and
// returns a deterministic, sorted IR suitable for golden-file testing.
func From(m *openfgav1.AuthorizationModel) (*Model, error) {
	if m == nil {
		return nil, fmt.Errorf("generate: nil authorization model")
	}

	out := &Model{
		Types:      make([]Type, 0, len(m.GetTypeDefinitions())),
		Conditions: make([]Condition, 0, len(m.GetConditions())),
	}

	for _, td := range m.GetTypeDefinitions() {
		t, err := lowerType(td)
		if err != nil {
			return nil, fmt.Errorf("lowering type %q: %w", td.GetType(), err)
		}
		out.Types = append(out.Types, t)
	}

	// Sort types by name for deterministic output. The proto doesn't
	// guarantee ordering across reads.
	sort.Slice(out.Types, func(i, j int) bool {
		return out.Types[i].Name < out.Types[j].Name
	})

	// Conditions are stored as a map in proto; flatten and sort for
	// deterministic output.
	names := make([]string, 0, len(m.GetConditions()))
	for name := range m.GetConditions() {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		c, err := lowerCondition(m.GetConditions()[name])
		if err != nil {
			return nil, fmt.Errorf("lowering condition %q: %w", name, err)
		}
		out.Conditions = append(out.Conditions, c)
	}

	return out, nil
}

func lowerType(td *openfgav1.TypeDefinition) (Type, error) {
	t := Type{Name: td.GetType()}

	// Relations live in a map; collect keys and sort them. The relation
	// rewrite tree in td.Relations is irrelevant for code generation —
	// what matters is the directly-related user types, which live in
	// the metadata. See the package doc for why.
	relNames := make([]string, 0, len(td.GetRelations()))
	for name := range td.GetRelations() {
		relNames = append(relNames, name)
	}
	sort.Strings(relNames)

	metaRelations := td.GetMetadata().GetRelations()
	for _, name := range relNames {
		rel := Relation{Name: name}

		meta, ok := metaRelations[name]
		if !ok {
			// A relation without type restrictions is only legal in
			// schema 1.0, which we don't support. Surface this as an
			// error so the user knows to upgrade their model.
			return Type{}, fmt.Errorf(
				"relation %q has no type restrictions (schema 1.0 models are not supported)",
				name,
			)
		}

		for _, ref := range meta.GetDirectlyRelatedUserTypes() {
			rel.AllowedUsers = append(rel.AllowedUsers, lowerUserTypeRef(ref))
		}
		t.Relations = append(t.Relations, rel)
	}

	return t, nil
}

func lowerUserTypeRef(ref *openfgav1.RelationReference) UserTypeRef {
	out := UserTypeRef{
		Type:      ref.GetType(),
		Condition: ref.GetCondition(),
	}
	switch r := ref.GetRelationOrWildcard().(type) {
	case *openfgav1.RelationReference_Relation:
		out.Relation = r.Relation
	case *openfgav1.RelationReference_Wildcard:
		out.Wildcard = true
	}
	return out
}

func lowerCondition(c *openfgav1.Condition) (Condition, error) {
	out := Condition{Name: c.GetName()}

	// Parameters are a map; sort by name for deterministic output.
	names := make([]string, 0, len(c.GetParameters()))
	for name := range c.GetParameters() {
		names = append(names, name)
	}
	sort.Strings(names)

	for _, name := range names {
		p := c.GetParameters()[name]
		typeStr, err := lowerParamType(p)
		if err != nil {
			return Condition{}, fmt.Errorf("parameter %q: %w", name, err)
		}
		out.Parameters = append(out.Parameters, ConditionParam{
			Name: name,
			Type: typeStr,
		})
	}
	return out, nil
}

// lowerParamType converts a ConditionParamTypeRef to the IR's string
// representation. Generic types (list<T>, map<K,V>) recurse.
func lowerParamType(p *openfgav1.ConditionParamTypeRef) (string, error) {
	base, err := paramTypeName(p.GetTypeName())
	if err != nil {
		return "", err
	}

	switch p.GetTypeName() {
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_LIST:
		if len(p.GetGenericTypes()) != 1 {
			return "", fmt.Errorf("list expects 1 generic type, got %d", len(p.GetGenericTypes()))
		}
		inner, err := lowerParamType(p.GetGenericTypes()[0])
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("list<%s>", inner), nil

	case openfgav1.ConditionParamTypeRef_TYPE_NAME_MAP:
		// CEL maps are always string-keyed in practice; the value type
		// is the single generic parameter.
		if len(p.GetGenericTypes()) != 1 {
			return "", fmt.Errorf("map expects 1 generic type, got %d", len(p.GetGenericTypes()))
		}
		inner, err := lowerParamType(p.GetGenericTypes()[0])
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("map<string,%s>", inner), nil

	default:
		return base, nil
	}
}

func paramTypeName(t openfgav1.ConditionParamTypeRef_TypeName) (string, error) {
	switch t {
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_STRING:
		return "string", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_INT:
		return "int", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_UINT:
		return "uint", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_DOUBLE:
		return "double", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_BOOL:
		return "bool", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_TIMESTAMP:
		return "timestamp", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_DURATION:
		return "duration", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_IPADDRESS:
		return "ipaddress", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_ANY:
		return "any", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_LIST:
		return "list", nil
	case openfgav1.ConditionParamTypeRef_TYPE_NAME_MAP:
		return "map", nil
	default:
		return "", fmt.Errorf("unknown condition parameter type: %v", t)
	}
}
