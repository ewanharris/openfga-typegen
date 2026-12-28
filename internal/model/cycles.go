package model

import openfgav1 "github.com/openfga/api/proto/openfga/v1"

// checkCycles finds relations that are defined in terms of themselves, such as
// `define a: [user] or a`. The JS validator accepts them if they have an entry
// point, but OpenFGA rejects the model. Going through tuples is fine, as in
// `viewer from parent` or `[group#member]`.
func (v *validator) checkCycles() {
	for _, td := range v.model.GetTypeDefinitions() {
		for relation := range td.GetRelations() {
			if refersTo(td, relation, relation, map[string]bool{}) {
				v.add(v.source.relationName(td.GetType(), relation),
					"the relation `%s` can't be defined in terms of itself.", relation)
			}
		}
	}
}

// refersTo reports whether a relation leads to the target without going through
// tuples.
func refersTo(td *openfgav1.TypeDefinition, relation, target string, seen map[string]bool) bool {
	for _, leaf := range leaves(td.GetRelations()[relation]) {
		next := leaf.GetComputedUserset().GetRelation()
		if next == "" || seen[next] {
			continue
		}

		seen[next] = true

		if next == target || refersTo(td, next, target, seen) {
			return true
		}
	}

	return false
}
