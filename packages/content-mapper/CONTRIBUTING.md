# Working on the content mapper

```sh
npm ci
npm test
```

`npm ci` and `npm test` also build `dist/`, which is what the package runs. After a change, run `npm run build` before you
try it in an example.

- `src/server.ts` speaks the [content mapper protocol](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)
  over stdio.
- `src/transform.ts` turns `.fga` text into TypeScript, diagnostics and span mappings.
- `src/modular.ts` combines the modules of an `fga.mod`, and `src/modular-transform.ts` generates TypeScript for each file.
- `test/typescript.test.ts` runs the mapper inside TypeScript, through its API (`typescript/sync`).
- `example/` and `example-runtime/` are projects that use the mapper. Run `npm ci` and
  `npx tsc --noEmit --runExternalCode -p .` in either.

CI also runs with the latest TypeScript release and the nightly build. To test with the nightly build yourself, run
`npm install --no-save typescript@next` before `npm test`. `npm ci` puts the usual version back.

To see the messages between TypeScript and the mapper, set `TS_CONTENT_MAPPER_DEBUG=1` when you run `tsc`. The
[Content Mapper Inspector](https://marketplace.visualstudio.com/items?itemName=andrewbranch.vscode-content-mapper-inspector)
for VS Code shows the generated TypeScript and the mappings.
