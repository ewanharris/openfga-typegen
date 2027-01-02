package csharp

import (
	"fmt"
	"slices"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/names"
)

const language = "C#"

// Only for the namespace. Names from the model start with an
// upper-case letter, and the private names of the generated code don't.
var keywords = []string{
	"_", "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const",
	"continue", "decimal", "default", "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false",
	"finally", "fixed", "float", "for", "foreach", "goto", "if", "implicit", "in", "int", "interface", "internal", "is",
	"lock", "long", "namespace", "new", "null", "object", "operator", "out", "override", "params", "private",
	"protected", "public", "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc", "static",
	"string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe",
	"ushort", "using", "virtual", "void", "volatile", "while",
}

// Names in the class that holds everything, and names of classes that the
// generated code uses, which a model can't hide. A class can't have the name of
// one of its members either: Id, Parse or ToContext.
var classNames = append([]string{
	"ArgumentNullException", "BatchCheckItem", "ClientBatchCheckItem", "ClientCheckRequest", "ClientListObjectsRequest",
	"ClientTupleKey", "ClientTupleKeyWithoutCondition", "Condition", "ContextualTupleKeys", "CultureInfo",
	"DateTimeOffset", "Dictionary", "FormatException", "IEnumerable", "IEquatable", "IFormattable", "IReadOnlyDictionary",
	"Id", "Parameters", "Parse", "Regex", "RelationshipCondition", "StringComparison", "Subject", "TimeSpan", "ToContext",
	"TupleKey", "Userset",
}, objectMembers...)

var objectMembers = []string{
	"Equals", "Finalize", "GetHashCode", "GetType", "MemberwiseClone", "ReferenceEquals", "ToString",
}

type relationKey struct{ typeName, relation string }

// csharpNames holds the C# name of everything in the generated class.
type csharpNames struct {
	types      map[string]string
	wildcards  map[string]string // only for types that the model uses a wildcard of
	conditions map[string]string
	relations  map[relationKey]relationNames
}

type relationNames struct{ class, property, list string }

// assignNames gives names from the model the plain C# name, and fails if two of
// them get the same one. Names that only the generated code has make way.
func assignNames(m *ir.Model, class string) (*csharpNames, error) {
	n := &csharpNames{
		types:      map[string]string{},
		wildcards:  map[string]string{},
		conditions: map[string]string{},
		relations:  map[relationKey]relationNames{},
	}
	members := names.NewScope(language, append([]string{class}, classNames...)...)

	var err error

	for _, t := range m.Types {
		if n.types[t.Name], err = members.Model(names.Pascal(t.Name), fmt.Sprintf("type %q", t.Name)); err != nil {
			return nil, err
		}
	}

	for _, c := range m.Conditions {
		if n.conditions[c.Name], err = members.Model(names.Pascal(c.Name), fmt.Sprintf("condition %q", c.Name)); err != nil {
			return nil, err
		}
	}

	refs := names.AllowedUsers(m)
	// Before the relations, so that a new relation can't take one of these names.
	for _, t := range m.Types {
		if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Wildcard && ref.Type == t.Name }) {
			n.wildcards[t.Name] = members.Generated(n.types[t.Name] + "Wildcard")
		}
	}

	ambiguous := names.Ambiguous(m, joined)

	for _, t := range m.Types {
		// A member can't have the name of its class.
		properties := names.NewScope(language, append([]string{n.types[t.Name], "Id", "Parse"}, objectMembers...)...)

		for _, r := range t.Relations {
			property, err := properties.Model(names.Pascal(r.Name), fmt.Sprintf("relation %q of type %q", r.Name, t.Name))
			if err != nil {
				return nil, err
			}

			name := joined(t.Name, r.Name)
			if ambiguous[name] {
				name = names.Pascal(t.Name) + "_" + names.Pascal(r.Name)
			}

			n.relations[relationKey{t.Name, r.Name}] = relationNames{
				class:    members.Generated(name),
				property: property,
				list:     members.Generated("List" + name),
			}
		}
	}

	if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Condition == names.InlineExpression }) {
		n.conditions[names.InlineExpression] = members.Generated("InlineExpression")
	}

	return n, nil
}

// joined is the name of a class for a relation.
func joined(typeName, relation string) string {
	return names.Pascal(typeName) + names.Pascal(relation)
}

// user returns the C# type for a type restriction.
func (n *csharpNames) user(ref ir.UserTypeRef) string {
	switch {
	case ref.Wildcard:
		return n.wildcards[ref.Type]
	case ref.Relation != "":
		return n.relations[relationKey{ref.Type, ref.Relation}].class
	default:
		return n.types[ref.Type]
	}
}
