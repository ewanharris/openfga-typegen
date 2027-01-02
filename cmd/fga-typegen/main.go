// Command fga-typegen generates typed bindings from an OpenFGA model.
package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/spf13/pflag"

	"github.com/ewanharris/openfga-typegen/internal/golang"
	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/model"
)

const usage = `Usage: fga-typegen --lang go [flags] model.fga

Checks an OpenFGA model and generates types that build requests for the
OpenFGA SDK.

%s
The model must be a single file in the OpenFGA DSL. Modular models (fga.mod)
and JSON models are not supported.

Errors in the model are printed to standard error as file:line:column: message.
The exit code is 0 on success, 1 if generation or --check fails and 2 for wrong
usage.
`

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	var opts options

	flags := opts.flags()
	err := opts.parse(flags, args)

	switch {
	case errors.Is(err, pflag.ErrHelp):
		fmt.Fprintf(stdout, usage, flags.FlagUsages())
		return 0
	case err != nil:
		fmt.Fprintf(stderr, "fga-typegen: %v\nRun 'fga-typegen --help' for usage.\n", err)
		return 2
	}

	err = generateFile(opts, stdout)

	var modelErrs model.Errors

	switch {
	case errors.As(err, &modelErrs):
		for _, e := range modelErrs {
			fmt.Fprintf(stderr, "%s:%v\n", opts.model, e)
		}

		return 1
	case err != nil:
		fmt.Fprintf(stderr, "fga-typegen: %v\n", err)
		return 1
	}

	return 0
}

type options struct {
	lang, pkg, output, model string
	check                    bool
}

func (o *options) flags() *pflag.FlagSet {
	flags := pflag.NewFlagSet("fga-typegen", pflag.ContinueOnError)
	flags.SortFlags = false
	flags.Usage = func() {} // run prints it
	flags.StringVar(&o.lang, "lang", "", "`language` to generate, only \"go\" is supported")
	flags.StringVar(&o.pkg, "package", "fga", "`name` of the generated package")
	flags.StringVarP(&o.output, "output", "o", "", "`file` to write instead of standard output, not touched\nif the model has errors")
	flags.BoolVar(&o.check, "check", false, "write nothing, and fail if the output file is not up to date")

	return flags
}

func (o *options) parse(flags *pflag.FlagSet, args []string) error {
	if err := flags.Parse(args); err != nil {
		return err
	}

	switch {
	case o.lang == "":
		return errors.New("--lang is required (supported: go)")
	case o.lang != "go":
		return fmt.Errorf("unsupported language %q (supported: go)", o.lang)
	case flags.NArg() != 1:
		return fmt.Errorf("expected one model file, got %d", flags.NArg())
	case o.check && o.output == "":
		return errors.New("--check needs the file to compare, given with -o")
	}

	o.model = flags.Arg(0)

	return nil
}

func generateFile(opts options, stdout io.Writer) error {
	switch filepath.Ext(opts.model) {
	case ".mod", ".json", ".yaml", ".yml":
		return fmt.Errorf("%s is not supported, the model must be a single .fga file", opts.model)
	}

	src, err := os.ReadFile(opts.model)
	if err != nil {
		return err
	}

	m, err := model.Parse(string(src))
	if err != nil {
		return err
	}

	lowered, err := ir.From(m)
	if err != nil {
		return err
	}

	out, err := golang.Generate(lowered, golang.Options{
		Package: opts.pkg,
		// Only the name, so the output doesn't depend on the working directory.
		ModelPath: filepath.Base(opts.model),
	})
	if err != nil {
		return err
	}

	if opts.output == "" {
		_, err = stdout.Write(out)
		return err
	}

	if opts.check {
		return checkFile(opts.output, out)
	}

	if sameFile(opts.model, opts.output) {
		return fmt.Errorf("output %s is the model file", opts.output)
	}

	if err := os.MkdirAll(filepath.Dir(opts.output), 0o755); err != nil {
		return err
	}

	return os.WriteFile(opts.output, out, 0o644)
}

func checkFile(name string, want []byte) error {
	got, err := os.ReadFile(name)
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("%s does not exist, run fga-typegen without --check first", name)
	}

	if err != nil {
		return err
	}

	// Git can check files out with CRLF line endings on Windows.
	if !bytes.Equal(bytes.ReplaceAll(got, []byte("\r\n"), []byte("\n")), want) {
		return fmt.Errorf("%s is out of date, run fga-typegen again without --check", name)
	}

	return nil
}

func sameFile(a, b string) bool {
	infoA, errA := os.Stat(a)
	infoB, errB := os.Stat(b)

	return errA == nil && errB == nil && os.SameFile(infoA, infoB)
}
