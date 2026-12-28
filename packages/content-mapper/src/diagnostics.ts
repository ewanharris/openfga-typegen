// Problems in the model, as positions in its source.

import { errors } from "@openfga/syntax-transformer";
import { errorMessage } from "./ir.ts";

// Mapper-authored diagnostic codes. TS prefixes them with the diagnosticSource
// ("openfga"), e.g. "openfga1001".
export const DiagnosticCode = {
  Syntax: 1001,
  Validation: 1002,
  Generate: 1003,
  Internal: 1099,
} as const;

/** A problem in the `.fga` source. Offsets are UTF-16 code units. */
export interface Diagnostic {
  messageText: string;
  start: number;
  length: number;
  code: number;
}

/** The offset of the start of each line. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) starts.push(i + 1);
  }
  return starts;
}

function offsetOf(lines: number[], content: string, line: number, column = 0): number {
  if (line < 0) return 0;
  if (line >= lines.length) return content.length;
  const lineEnd = line + 1 < lines.length ? lines[line + 1]! - 1 : content.length;
  return Math.min(lines[line]! + Math.max(column, 0), lineEnd);
}

/**
 * Convert syntax-transformer errors into content-mapper diagnostics
 * (UTF-16 offsets in the original file). Antlr columns are code-unit
 * based for BMP text, so this is exact for ASCII models.
 */
export function toDiagnostics(err: unknown, content: string): Diagnostic[] {
  const lines = lineStarts(content);
  const list: unknown[] = err instanceof errors.BaseMultiError ? err.errors : [err];
  const code =
    err instanceof errors.DSLSyntaxError
      ? DiagnosticCode.Syntax
      : err instanceof errors.ModelValidationError
        ? DiagnosticCode.Validation
        : DiagnosticCode.Internal;

  return list.map((e) => {
    const messageText = e instanceof errors.BaseError ? e.msg : errorMessage(e);
    if (!(e instanceof errors.BaseError) || !e.line) return { messageText, start: 0, length: 0, code };
    const start = offsetOf(lines, content, e.line.start, e.column?.start);
    let end = offsetOf(lines, content, e.line.end ?? e.line.start, e.column?.end ?? e.column?.start);
    if (end < start) end = start;
    return { messageText, start, length: end - start, code };
  });
}
