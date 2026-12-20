## Architecture

Read the [documentation plugin model](packages/documentation/architecture/model.c4) or
[the server model](packages/appium-mcp/architecture/model.c4) before adding or moving source files.
Server source paths are relative to `packages/appium-mcp`. Each file under `src` must match exactly one component's `metadata.paths`. Arrows
show which components may import one another. Tools use driver adapters and the public session
operations. Only the session component calls the driver factory. Access the
registry and lifecycle manager through `src/session-store.ts`. Driver code
imports session contracts from `src/session/types.ts`.

Run `npm run check:architecture` to check the model or `npm run check` for all
static checks. CI checks boundaries, file ownership, runtime and type-only
cycles, relative imports, unused edges and public entry points of `@appium` packages.

Update paths, descriptions and edges in the same change as an intentional
architecture change. Explain new dependencies in the PR. Fix accidental imports
in code instead of adding exceptions or baselining violations.
