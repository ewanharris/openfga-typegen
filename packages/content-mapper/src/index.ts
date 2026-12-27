// The package's public API. Other modules are internal.
export { DiagnosticCode } from "./diagnostics.ts";
export type { Diagnostic } from "./diagnostics.ts";
export { transformModFileToJS } from "./mod-file.ts";
export { transform, transformToJS } from "./transform.ts";
export type { SpanMapSegment, TransformOptions, TransformResult } from "./transform.ts";
