# Developing the npm packages

The private root owns the Lerna configuration, website and mobile evaluations.
The workspaces use npm without a root lockfile.
Run the following from the root with a [supported Node.js version](docs/getting-started.md#prerequisites).

```sh
git submodule update --init --depth 1
npm install
npm run setup-submodules -w @appium/mcp-documentation
npm run build
npm run check
npm test
npm run test:documentation
npm run test:images
npm run check:packages
```

| Workspace | Published package | Tests |
| --- | --- | --- |
| [Images tools](packages/images) | `@appium/mcp-images-plugin` | `npm run test:images` |
| [Server](packages/appium-mcp) | `appium-mcp` | `npm test` |
| [Documentation tools](packages/documentation) | `@appium/mcp-documentation` | `npm run test:documentation` |

For server-only work, skip submodule checkout and use `npm run build -w appium-mcp`.
For plugin work, run commands such as `npm run eval-docs -w @appium/mcp-documentation`.
The retrieval evaluation workflow checks both packaged and rebuilt indexes.

A workspace install links all three packages locally. Build the server before building
the images plugin so its public types are available. Load it with `--plugin @appium/mcp-images-plugin`.
The documentation plugin remains an optional peer of the server. To enable it,
install it alongside the server and set `APPIUM_MCP_DOCS_ENABLED=true`.
The [website](docs/README.md) is built separately. Packing the server copies the root README,
license and Markdown guides into ignored paths under `packages/appium-mcp`.

## Releases

[Release](.github/workflows/publish.yml) runs on main. The server and documentation plugin
use npm trusted publishing from `appium/appium-mcp` and `publish.yml`. Follow the
[initial release steps](#first-images-plugin-release) for the images plugin.
Stop releases from the old repository at cutover. Keep the old repository available for
[plugin history through 7661e4a](https://github.com/appium/appium-mcp-documentation/commits/7661e4aa634e00508be0c45caea565c44bdb3662/).
The import commit has that revision as a second parent. Squash merges omit the second parent.

The first workflow run tags the existing versions at the migration commit. These baseline
tags do not publish packages. Later runs use Lerna independent versioning with Conventional
Commits. Each changed workspace has its own changelog, GitHub release and tag, for example
`appium-mcp@3.3.8` or `@appium/mcp-documentation@1.0.16`. Use `npx lerna changed` to inspect
pending changes after the baseline tags exist. Keep unrelated package changes in separate PRs.

npm publishes only workspaces whose versions changed. The server version hook updates
`server.json`. Only a server release also updates the MCP Registry. Root-only website
changes use the Pages workflow. After updating documentation submodule pins, run the following from the root.

```sh
npm run build -w @appium/mcp-documentation
npm run index-docs -w @appium/mcp-documentation
npm run test:documentation
npm run check:packages
```

Commit the pins and `packages/documentation/src/uploads/documents.json` together.
Review any moved sources in the retrieval dataset. The package check compares both
the source and the rebuilt index with the pinned Markdown before versioning.

### First images plugin release

npm requires the package to exist before you can [configure trusted publishing](https://docs.npmjs.com/cli/v11/commands/npm-trust/).
Until the repository variable `IMAGES_NPM_TRUSTED_PUBLISHING` is set to `true`,
each release that versions the images plugin uploads an `images-plugin` artifact
for a maintainer to publish. Server and documentation releases remain automatic.

1. Download and extract `images-plugin` from the Release run on `main`. In the
   extracted directory, check the contents and version against the Lerna tag
   `@appium/mcp-images-plugin@<version>`. Use an npm account with publish access
   to the `@appium` scope and complete the npm authentication prompts.

   ```sh
   npm publish ./appium-mcp-images-plugin-*.tgz --access public --dry-run
   npm publish ./appium-mcp-images-plugin-*.tgz --access public
   ```

2. Confirm the version on npm, then authorize the release workflow for direct
   publishing. Set the GitHub variable only after the trust configuration succeeds.

   ```sh
   npm view @appium/mcp-images-plugin version
   npm trust github @appium/mcp-images-plugin --repo appium/appium-mcp --file publish.yml --allow-publish
   gh variable set IMAGES_NPM_TRUSTED_PUBLISHING --repo appium/appium-mcp --body true
   ```

Future version changes publish through OIDC with provenance. If the artifact
expires, check out the corresponding Lerna tag, run `npm install`,
`npm run build -w appium-mcp` and `npm pack -w @appium/mcp-images-plugin` to
rebuild the tarball. Rerunning the workflow on an unchanged version will not
set the `images` output again.
