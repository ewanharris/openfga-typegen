package python

import (
	"fmt"
	"slices"
	"strings"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/names"
)

const language = "Python"

var keywords = []string{
	"and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
	"False", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or",
	"pass", "raise", "return", "True", "try", "while", "with", "yield",
}

// Names at the top of the module that Pascal can return.
var moduleNames = []string{
	"Any", "ClassVar", "ClientBatchCheckItem", "ClientCheckRequest", "ClientListObjectsRequest", "ClientTuple",
	"Condition", "False", "Generic", "None", "NotImplementedError", "Object", "Parameters", "Relation", "RelationshipCondition",
	"Subject", "True", "TypeError", "TypeVar", "ValueError", "Wildcard",
}

type relationKey struct{ typeName, relation string }

// pyNames holds the Python name of everything in the generated module.
type pyNames struct {
	types      map[string]string
	wildcards  map[string]string // only for types that the model uses a wildcard of
	conditions map[string]string
	relations  map[relationKey]relationNames
}

type relationNames struct{ class, property, list string }

// assignNames gives names from the model the plain Python name, and fails if
// two of them get the same one. Names that only the generated code has make way.
func assignNames(m *ir.Model) (*pyNames, error) {
	n := &pyNames{
		types:      map[string]string{},
		wildcards:  map[string]string{},
		conditions: map[string]string{},
		relations:  map[relationKey]relationNames{},
	}
	module := names.NewScope(language, moduleNames...)

	var err error

	for _, t := range m.Types {
		if n.types[t.Name], err = module.Model(names.Pascal(t.Name), fmt.Sprintf("type %q", t.Name)); err != nil {
			return nil, err
		}
	}

	for _, c := range m.Conditions {
		if n.conditions[c.Name], err = module.Model(names.Pascal(c.Name), fmt.Sprintf("condition %q", c.Name)); err != nil {
			return nil, err
		}
	}

	refs := names.AllowedUsers(m)
	// Before the relations, so that a new relation can't take one of these names.
	for _, t := range m.Types {
		if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Wildcard && ref.Type == t.Name }) {
			n.wildcards[t.Name] = module.Generated(n.types[t.Name] + "Wildcard")
		}
	}

	ambiguousClass := names.Ambiguous(m, className)
	ambiguousList := names.Ambiguous(m, listName)

	for _, t := range m.Types {
		// What a type inherits, and the names that its annotations use.
		reserved := append([]string{"id", "parse", "property", "_type"}, keywords...)

		for _, r := range t.Relations {
			class := className(t.Name, r.Name)
			if ambiguousClass[class] {
				class = names.Pascal(t.Name) + "_" + names.Pascal(r.Name)
			}

			class = module.Generated(class)
			n.relations[relationKey{t.Name, r.Name}] = relationNames{class: class}
			reserved = append(reserved, class)
		}

		properties := names.NewScope(language, reserved...)

		for _, r := range t.Relations {
			key, what := relationKey{t.Name, r.Name}, fmt.Sprintf("relation %q of type %q", r.Name, t.Name)
			relation := n.relations[key]

			if relation.property, err = properties.Model(identifier(r.Name), what); err != nil {
				return nil, err
			}

			list := listName(t.Name, r.Name)
			if ambiguousList[list] {
				list = "list_" + identifier(t.Name) + "__" + identifier(r.Name)
			}

			// An error rather than another name, which could be the one that
			// existing code uses for a different relation.
			if relation.list, err = module.Model(list, "list function of "+what); err != nil {
				return nil, err
			}

			n.relations[key] = relation
		}
	}

	if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Condition == names.InlineExpression }) {
		n.conditions[names.InlineExpression] = module.Generated("InlineExpression")
	}

	return n, nil
}

func className(typeName, relation string) string {
	return names.Pascal(typeName) + names.Pascal(relation)
}

func listName(typeName, relation string) string {
	return "list_" + identifier(typeName) + "_" + identifier(relation)
}

// newFieldScope is for the fields of a condition. They can't hide the names that
// their own annotations use.
func newFieldScope() *names.Scope {
	return names.NewScope(language, append([]string{
		"_name", "bool", "context", "datetime", "dict", "float", "int", "list", "str", "timedelta", "Any",
	}, keywords...)...)
}

// user returns the Python type for a type restriction.
func (n *pyNames) user(ref ir.UserTypeRef) string {
	switch {
	case ref.Wildcard:
		return n.wildcards[ref.Type]
	case ref.Relation != "":
		return n.relations[relationKey{ref.Type, ref.Relation}].class
	default:
		return n.types[ref.Type]
	}
}

// identifier replaces the characters of a name that Python doesn't allow. Python
// also changes names with two underscores at the start in a class.
func identifier(name string) string {
	name = strings.NewReplacer("-", "_", ".", "_", "/", "_").Replace(name)
	if strings.HasPrefix(name, "__") {
		return "x" + name
	}

	return name
}
