// Package model parses and validates OpenFGA models written in the DSL.
package model

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	openfgav1 "github.com/openfga/api/proto/openfga/v1"
	"github.com/openfga/language/pkg/go/transformer"
)

// Error is a problem at a position in the source. Line and Column are
// one-based, and Column counts characters.
type Error struct {
	Line   int
	Column int
	Msg    string
}

func (e Error) Error() string {
	return fmt.Sprintf("%d:%d: %s", e.Line, e.Column, e.Msg)
}

// Errors lists every problem found in a model, in source order.
type Errors []Error

func (e Errors) Error() string {
	msgs := make([]string, len(e))
	for i, err := range e {
		msgs[i] = err.Error()
	}

	return strings.Join(msgs, "\n")
}

// Parse reads a single-file model and checks its syntax and semantics.
// Problems in the model are returned as Errors.
func Parse(src string) (*openfgav1.AuthorizationModel, error) {
	lines := cleanLines(src)

	m, err := transformer.TransformDSLToProto(strings.Join(lines, "\n"))
	if err != nil {
		return nil, syntaxErrors(err)
	}

	if errs := validate(m, lines); len(errs) > 0 {
		return nil, sorted(errs)
	}

	return m, nil
}

// cleanLines blanks comment lines and drops trailing comments and whitespace,
// which keeps every position. The Go transformer does the same but, unlike the
// JS one, it doesn't handle tabs or CRLF line endings.
func cleanLines(src string) []string {
	lines := strings.Split(src, "\n")
	for i, line := range lines {
		if strings.HasPrefix(strings.TrimSpace(line), "#") {
			lines[i] = ""
			continue
		}

		line, _, _ = strings.Cut(line, " #")
		lines[i] = strings.TrimRight(line, " \t\r")
	}

	return lines
}

// The transformer doesn't export the position of a syntax error, only a
// message that includes it (zero-based).
var syntaxError = regexp.MustCompile(`(?s)^syntax error at line=(\d+), column=(\d+): (.*)$`)

func syntaxErrors(err error) error {
	var multi *transformer.OpenFgaDslSyntaxMultipleError
	if !errors.As(err, &multi) {
		return err
	}

	errs := make(Errors, 0, len(multi.Errors))

	for _, e := range multi.Errors {
		m := syntaxError.FindStringSubmatch(e.Error())
		if m == nil {
			return err
		}

		line, _ := strconv.Atoi(m[1])
		column, _ := strconv.Atoi(m[2])
		errs = append(errs, Error{Line: line + 1, Column: column + 1, Msg: m[3]})
	}

	return sorted(errs)
}

func sorted(errs Errors) Errors {
	slices.SortFunc(errs, func(a, b Error) int {
		return cmp.Or(cmp.Compare(a.Line, b.Line), cmp.Compare(a.Column, b.Column), cmp.Compare(a.Msg, b.Msg))
	})

	return slices.Compact(errs)
}
