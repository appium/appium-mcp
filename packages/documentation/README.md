# @appium/mcp-documentation

Appium MCP documentation query tools and indexed documentation assets.

This package provides an Appium documentation plugin for MCP servers. It exposes
tools that can answer Appium documentation questions and return ordered setup or
troubleshooting guidance from the vendored Appium skills content.

## Tools

- `appium_documentation_query`: queries indexed Appium documentation with RAG.
- `appium_skills`: returns ordered Appium setup or troubleshooting skills for
  Android and iOS local environments.

## Documentation versions

| Source | Pinned version | Tool |
| --- | --- | --- |
| [Appium](https://github.com/appium/appium/tree/appium%404.1.0) | 4.1.0 | `appium_documentation_query` |
| [UiAutomator2](https://github.com/appium/appium-uiautomator2-driver/tree/v10.8.8) | 10.8.8 | `appium_documentation_query` |
| [XCUITest](https://github.com/appium/appium-xcuitest-driver/tree/v13.11.1) | 13.11.1 | `appium_documentation_query` |
| [Appium Skills](https://github.com/appium/skills/tree/8e5b3ffbc026b9965d5a10182b13b32429114330) | `8e5b3ff` | `appium_skills` |

These versions identify the bundled reference material. Installing the plugin does
not change the Appium server or drivers installed on your device host.

## Use With appium-mcp

Install this package alongside `appium-mcp` in the server project that starts
your MCP server.

```bash
npm install appium-mcp
npm install @appium/mcp-documentation
```

When developing against a local checkout, build this package first and install
it by path from the appium-mcp server project:

```bash
cd /path/to/appium-mcp
git submodule update --init --depth 1
npm ci
npm run setup-submodules -w @appium/mcp-documentation
npm run build

cd /path/to/your-appium-mcp-server
npm install /path/to/appium-mcp/packages/documentation
```

Register the documentation plugin when creating the Appium MCP server:

```ts
import { createAppiumMcpServer } from 'appium-mcp/core';
import { AppiumDocumentation } from '@appium/mcp-documentation';

const server = await createAppiumMcpServer({
  plugins: [new AppiumDocumentation()],
});

await server.start({
  transportType: 'stdio',
});
```

For HTTP stream transport:

```ts
await server.start({
  transportType: 'httpStream',
  httpStream: {
    endpoint: '/sse',
    port: 8080,
  },
});
```

Once registered, the Appium MCP server exposes the normal Appium automation
tools plus `appium_documentation_query` and `appium_skills`.

For the standard CLI, set `APPIUM_MCP_DOCS_ENABLED=true` to load the installed plugin.

## Direct API

You can also use the documentation query API directly:

```ts
import {
  answerAppiumQuery,
  initializeAppiumDocumentation,
} from '@appium/mcp-documentation';

await initializeAppiumDocumentation();

const result = await answerAppiumQuery({
  query: 'How do I configure UiAutomator2 capabilities?',
});

console.log(result.answer);
```

## Development

From the repository root, install the workspaces and fetch their pinned assets.

```bash
npm ci
git submodule update --init --depth 1
npm run setup-submodules -w @appium/mcp-documentation
cd packages/documentation
```

Build the package:

```bash
npm run build
```

Run tests and lint:

```bash
npm test
npm run lint
```

Rebuild the documentation index:

```bash
npm run build
npm run index-docs
```

With the pinned submodules checked out, the default command writes both
`src/uploads/documents.json` and `dist/uploads/documents.json` without downloading
an embedding model. Commit the source index with any submodule updates. Use
`npm run index-docs -- --check` to verify both copies without writing. Passing an
explicit Markdown file or directory only updates the local build.

Query the built index from the command line:

```bash
npm run query-docs -- "How do I start an Appium session?"
```

## Dependency Notes

The runtime dependencies are the packages used by the shipped tools and RAG
implementation. `fastmcp` is a development dependency here because this package
only imports its types.

## Experimental hybrid retrieval

Set `APPIUM_MCP_DOCS_HYBRID=true` in the server environment to try hybrid
retrieval. The default remains off. This setting preserves the first ten
results and fills the remaining slots using reciprocal rank fusion of the
primary model, `Xenova/all-MiniLM-L6-v2` and BM25. BM25 searches filenames
and Markdown content. The standard documentation tool requests 25 chunks.

The first query above ten results may download MiniLM (about 22 MiB of
quantized weights) and embed the corpus again. Each model has its own cache.
Requests for ten or fewer results and installations already using MiniLM as
the primary model skip the extra work. If the secondary search fails, the
server logs a warning and returns the primary results. The evaluator reports
a failure instead so a fallback cannot be counted as a hybrid run.

From the documentation workspace, compare both modes using the same build.

```sh
npm run eval-docs -- --top-k=25 --label=primary
APPIUM_MCP_DOCS_HYBRID=true npm run eval-docs -- --top-k=25 --label=hybrid
```

Repeat both commands with `--holdout` to run the additional 30 questions.
See the [hybrid comparison](https://github.com/appium/appium-mcp/blob/main/packages/documentation/evals/BASELINE.md#experimental-hybrid-retrieval).

## Evaluation

`npm test` checks deterministic implementation correctness (indexing, chunking,
tools, and schemas). `npm run eval-docs` evaluates retrieval quality against the
golden dataset using the production retriever, without an LLM/API credential.

```bash
npm run build
npm run eval-docs
npm run eval-docs -- --strict # nonzero exit on source/evidence failures
```

The first eval may download the local embedding model and build its cache. JSON
reports go to `src/scripts/eval-results/`; the default command reports quality
misses without failing the process. See [the evaluation design](evals/DESIGN.md)
for metrics, dataset maintenance, CI prerequisites, and future query-generation,
answer, and real-client evaluation layers.

CI runs implementation tests and retrieval evaluation on PRs to `main`, including
Dependabot updates. Retrieval runs against both the packaged index and an index
rebuilt from the PR's documentation submodule commits. Results and failures appear
in the job summary and downloadable artifacts. Execution/indexing errors fail CI;
retrieval quality misses are currently observational. See the
[CI design](evals/DESIGN.md#dependency-update-ci-coverage) for details.
