package java

import (
	"fmt"
	"slices"
	"strings"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/names"
)

const language = "Java"

var keywords = []string{
	"_", "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue",
	"default", "do", "double", "else", "enum", "extends", "false", "final", "finally", "float", "for", "goto", "if",
	"implements", "import", "instanceof", "int", "interface", "long", "native", "new", "null", "package", "private",
	"protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw",
	"throws", "transient", "true", "try", "void", "volatile", "while",
}

// Names of classes that the generated code uses, which a model can't hide.
var classNames = []string{
	"Boolean", "ClientBatchCheckItem", "ClientCheckRequest", "ClientListObjectsRequest", "ClientRelationshipCondition",
	"ClientTupleKey", "ClientTupleKeyWithoutCondition", "Collection", "Collections", "Condition", "Double", "Duration", "Function",
	"IllegalArgumentException", "Instant", "LinkedHashMap", "List", "Long", "Map", "Object", "Objects", "Override",
	"Parameters", "Relation", "String", "Subject",
}

// Names that a method without parameters can't have, because every object has
// them, or the record for a type does.
var methodNames = append([]string{
	"clone", "finalize", "getClass", "hashCode", "id", "notify", "notifyAll", "toString", "wait",
}, keywords...)

// Names that a method with one parameter can't have.
var parameterNames = append([]string{"equals", "wait"}, keywords...)

type relationKey struct{ typeName, relation string }

// javaNames holds the Java name of everything in the generated class.
type javaNames struct {
	types      map[string]string
	wildcards  map[string]string // only for types that the model uses a wildcard of
	conditions map[string]string
	relations  map[relationKey]relationNames
}

type relationNames struct{ class, method, list string }

// assignNames gives names from the model the plain Java name, and fails if two
// of them get the same one. Names that only the generated code has make way.
func assignNames(m *ir.Model, class string) (*javaNames, error) {
	n := &javaNames{
		types:      map[string]string{},
		wildcards:  map[string]string{},
		conditions: map[string]string{},
		relations:  map[relationKey]relationNames{},
	}
	classes := names.NewScope(language, append([]string{class}, classNames...)...)
	// Each class gets its own file, and some file systems ignore case.
	classes.IgnoreCase = true

	var err error

	for _, t := range m.Types {
		if n.types[t.Name], err = classes.Model(names.Pascal(t.Name), fmt.Sprintf("type %q", t.Name)); err != nil {
			return nil, err
		}
	}

	for _, c := range m.Conditions {
		if n.conditions[c.Name], err = classes.Model(names.Pascal(c.Name), fmt.Sprintf("condition %q", c.Name)); err != nil {
			return nil, err
		}
	}

	refs := names.AllowedUsers(m)
	// Before the relations, so that a new relation can't take one of these names.
	for _, t := range m.Types {
		if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Wildcard && ref.Type == t.Name }) {
			n.wildcards[t.Name] = classes.Generated(n.types[t.Name] + "Wildcard")
		}
	}

	ambiguous := names.Ambiguous(m, joined)

	for _, t := range m.Types {
		methods := names.NewScope(language, methodNames...)

		for _, r := range t.Relations {
			method, err := methods.Model(camel(r.Name), fmt.Sprintf("relation %q of type %q", r.Name, t.Name))
			if err != nil {
				return nil, err
			}

			name := joined(t.Name, r.Name)
			if ambiguous[name] {
				name = names.Pascal(t.Name) + "_" + names.Pascal(r.Name)
			}

			n.relations[relationKey{t.Name, r.Name}] = relationNames{
				class:  classes.Generated(name),
				method: method,
				list:   "list" + name,
			}
		}
	}

	if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Condition == names.InlineExpression }) {
		n.conditions[names.InlineExpression] = classes.Generated("InlineExpression")
	}

	return n, nil
}

// joined is the name of a class for a relation.
func joined(typeName, relation string) string {
	return names.Pascal(typeName) + names.Pascal(relation)
}

// camel turns a name such as can_view into canView.
func camel(name string) string {
	name = names.Pascal(name)
	return strings.ToLower(name[:1]) + name[1:]
}

// user returns the Java type for a type restriction.
func (n *javaNames) user(ref ir.UserTypeRef) string {
	switch {
	case ref.Wildcard:
		return n.wildcards[ref.Type]
	case ref.Relation != "":
		return n.relations[relationKey{ref.Type, ref.Relation}].class
	default:
		return n.types[ref.Type]
	}
}
