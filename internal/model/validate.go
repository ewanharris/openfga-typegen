package model

import (
	"fmt"

	openfgav1 "github.com/openfga/api/proto/openfga/v1"
	"github.com/openfga/language/pkg/go/validation"
)

// The Go version of openfga/language only checks syntax, so this is a port of
// validateDSL from its JS version (pkg/js/validator/validate-dsl.ts,
// Apache-2.0), which the content mapper uses. The rules and messages are the
// same. Rules that only a JSON or modular model can break are left out, and
// checkCycles is our own.

// inlineExpression is a reserved condition name that models don't declare.
const inlineExpression = "$expression"

type validator struct {
	model  *openfgav1.AuthorizationModel
	types  map[string]*openfgav1.TypeDefinition
	source source
	errs   Errors
}

func validate(m *openfgav1.AuthorizationModel, lines []string) Errors {
	v := &validator{model: m, types: map[string]*openfgav1.TypeDefinition{}, source: lines}
	for _, td := range m.GetTypeDefinitions() {
		v.types[td.GetType()] = td
	}

	v.checkNames()
	namesValid := len(v.errs) == 0

	switch version := m.GetSchemaVersion(); version {
	case "":
		v.add(position{}, "schema version required")
		return v.errs
	case "1.1", "1.2":
	default:
		v.add(v.source.schema(version), "invalid schema %s", version)
		return v.errs
	}

	// Each check relies on the ones before it, so stop at the first that fails.
	for _, check := range []func(){v.checkReferences, v.checkDuplicates, v.checkEntryPoints, v.checkCycles} {
		if len(v.errs) > 0 {
			break
		}

		check()
	}

	if namesValid {
		v.checkUnusedConditions()
	}

	return v.errs
}

func (v *validator) add(at position, format string, args ...any) {
	v.errs = append(v.errs, Error{Line: at.line + 1, Column: at.column + 1, Msg: fmt.Sprintf(format, args...)})
}

func isReserved(name string) bool {
	return name == "self" || name == "this"
}

func (v *validator) checkNames() {
	for _, td := range v.model.GetTypeDefinitions() {
		typeName := td.GetType()
		if isReserved(typeName) {
			v.add(v.source.typeName(typeName), "a type cannot be named 'self' or 'this'.")
		}

		if !validation.ValidateType(typeName) {
			v.add(v.source.typeName(typeName), "type '%s' does not match naming rule: '^%s$'.",
				typeName, validation.RuleType)
		}

		for name := range td.GetRelations() {
			if isReserved(name) {
				v.add(v.source.relationName(typeName, name), "a relation cannot be named 'self' or 'this'.")
			}

			if !validation.ValidateRelation(name) {
				v.add(v.source.relationName(typeName, name),
					"relation '%s' of type '%s' does not match naming rule: '^%s$'.",
					name, typeName, validation.RuleRelation)
			}
		}
	}
}

// checkReferences checks that every type, relation and condition that the
// model refers to exists.
func (v *validator) checkReferences() {
	for _, td := range v.model.GetTypeDefinitions() {
		// If a type is defined twice, the last definition counts. The
		// duplicate itself is reported once the references are valid.
		relations := v.types[td.GetType()].GetRelations()

		for name := range td.GetRelations() {
			for _, leaf := range leaves(relations[name]) {
				v.checkLeaf(td.GetType(), name, leaf)
			}
		}
	}
}

func (v *validator) checkUnusedConditions() {
	used := map[string]bool{}

	for _, td := range v.model.GetTypeDefinitions() {
		for name := range td.GetRelations() {
			for _, ref := range userTypes(td, name) {
				used[ref.GetCondition()] = true
			}
		}
	}

	for name := range v.model.GetConditions() {
		if !used[name] {
			v.add(v.source.condition(name), "`%s` condition is not used in the model.", name)
		}
	}
}

func (v *validator) checkLeaf(typeName, relation string, leaf *openfgav1.Userset) {
	td := v.types[typeName]

	switch rewrite := leaf.GetUserset().(type) {
	case *openfgav1.Userset_This:
		for _, ref := range userTypes(td, relation) {
			v.checkUserType(typeName, relation, ref)
		}

	case *openfgav1.Userset_ComputedUserset:
		if target := rewrite.ComputedUserset.GetRelation(); !hasRelation(td, target) {
			v.add(v.source.reference(typeName, relation, target), "the relation `%s` does not exist.", target)
		}

	case *openfgav1.Userset_TupleToUserset:
		v.checkTupleToUserset(typeName, relation, rewrite.TupleToUserset)
	}
}

func (v *validator) checkUserType(typeName, relation string, ref *openfgav1.RelationReference) {
	userType := v.types[ref.GetType()]
	if userType == nil {
		v.add(v.source.reference(typeName, relation, ref.GetType()), "`%s` is not a valid type.", ref.GetType())
	}

	condition := ref.GetCondition()
	if condition != "" && condition != inlineExpression && v.model.GetConditions()[condition] == nil {
		v.add(v.source.conditionReference(typeName, relation, condition),
			"`%s` is not a defined condition in the model.", condition)
	}

	if userRelation := ref.GetRelation(); userRelation != "" && !hasRelation(userType, userRelation) {
		v.add(v.source.reference(typeName, relation, ref.GetType()+"#"+userRelation),
			"`%s` is not a valid relation for `%s`.", userRelation, ref.GetType())
	}
}

// checkTupleToUserset checks `target from tupleset`.
func (v *validator) checkTupleToUserset(typeName, relation string, ttu *openfgav1.TupleToUserset) {
	td := v.types[typeName]
	target := ttu.GetComputedUserset().GetRelation()
	tupleset := ttu.GetTupleset().GetRelation()
	at := v.source.reference(typeName, relation, target+" from "+tupleset)

	if !hasRelation(td, tupleset) {
		v.add(at, "`%s` is not a valid relation for `%s`.", tupleset, typeName)
		return
	}

	parents := userTypes(td, tupleset)
	_, direct := td.GetRelations()[tupleset].GetUserset().(*openfgav1.Userset_This)

	for _, ref := range parents {
		if ref.GetRelationOrWildcard() != nil {
			direct = false
		}
	}

	if !direct {
		v.add(v.source.tupleset(typeName, relation, tupleset),
			"`%s` relation used inside from allows only direct relation.", tupleset)
		return
	}

	// One parent type with the target relation is enough.
	for _, ref := range parents {
		if hasRelation(v.types[ref.GetType()], target) {
			return
		}
	}

	for _, ref := range parents {
		v.add(at, "the `%s` relation definition on type `%s` is not valid: "+
			"`%s` does not exist on `%s`, which is of type `%s`.",
			target, typeName, target, tupleset, ref.GetType())
	}
}

// checkDuplicates finds repeated types, type restrictions and operands.
func (v *validator) checkDuplicates() {
	seenTypes := map[string]bool{}

	for _, td := range v.model.GetTypeDefinitions() {
		typeName := td.GetType()
		if seenTypes[typeName] {
			v.add(v.source.typeName(typeName), "the type `%s` is a duplicate.", typeName)
		}

		seenTypes[typeName] = true

		for relation, rewrite := range td.GetRelations() {
			seen := map[string]bool{}

			for _, ref := range userTypes(td, relation) {
				name := restriction(ref)
				if seen[name] {
					v.add(v.source.reference(typeName, relation, name),
						"the type restriction `%s` is a duplicate in the relation `%s`.", name, relation)
				}

				seen[name] = true
			}

			seen = map[string]bool{}

			for _, child := range children(rewrite) {
				name := rewriteName(child)
				if name != "" && seen[name] {
					v.add(v.source.reference(typeName, relation, name),
						"the partial relation definition `%s` is a duplicate in the relation `%s`.", name, relation)
				}

				seen[name] = true
			}
		}
	}
}

func hasRelation(td *openfgav1.TypeDefinition, relation string) bool {
	return td.GetRelations()[relation] != nil
}

func userTypes(td *openfgav1.TypeDefinition, relation string) []*openfgav1.RelationReference {
	return td.GetMetadata().GetRelations()[relation].GetDirectlyRelatedUserTypes()
}

// children returns the operands of a union, intersection or exclusion.
func children(rewrite *openfgav1.Userset) []*openfgav1.Userset {
	switch r := rewrite.GetUserset().(type) {
	case *openfgav1.Userset_Union:
		return r.Union.GetChild()
	case *openfgav1.Userset_Intersection:
		return r.Intersection.GetChild()
	case *openfgav1.Userset_Difference:
		return []*openfgav1.Userset{r.Difference.GetBase(), r.Difference.GetSubtract()}
	default:
		return nil
	}
}

// leaves returns the parts of a rewrite that aren't operators.
func leaves(rewrite *openfgav1.Userset) []*openfgav1.Userset {
	operands := children(rewrite)
	if len(operands) == 0 {
		return []*openfgav1.Userset{rewrite}
	}

	var out []*openfgav1.Userset
	for _, operand := range operands {
		out = append(out, leaves(operand)...)
	}

	return out
}

// rewriteName renders `relation` or `relation from tupleset`, and is empty for
// anything else.
func rewriteName(rewrite *openfgav1.Userset) string {
	if ttu := rewrite.GetTupleToUserset(); ttu != nil {
		return ttu.GetComputedUserset().GetRelation() + " from " + ttu.GetTupleset().GetRelation()
	}

	return rewrite.GetComputedUserset().GetRelation()
}

// restriction renders a type restriction as written in the DSL.
func restriction(ref *openfgav1.RelationReference) string {
	name := ref.GetType()

	switch {
	case ref.GetWildcard() != nil:
		name += ":*"
	case ref.GetRelation() != "":
		name += "#" + ref.GetRelation()
	}

	if ref.GetCondition() != "" {
		name += " with " + ref.GetCondition()
	}

	return name
}
