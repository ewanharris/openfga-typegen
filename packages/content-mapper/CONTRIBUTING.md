# Working on the content mapper

```sh
npm ci
npm test
```

- `server.mjs` speaks the [content mapper protocol](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)
  over stdio.
- `src/index.mjs` turns `.fga` text into TypeScript, diagnostics and span mappings.
- `test/typescript.test.mjs` runs the mapper inside TypeScript, through its API (`typescript/sync`).
- `example/` and `example-runtime/` are projects that use the mapper. Run `npm ci` and
  `npx tsc --noEmit --runExternalCode -p .` in either.

To see the messages between TypeScript and the mapper, set `TS_CONTENT_MAPPER_DEBUG=1` when you run `tsc`. The
[Content Mapper Inspector](https://marketplace.visualstudio.com/items?itemName=andrewbranch.vscode-content-mapper-inspector)
for VS Code shows the generated TypeScript and the mappings.
