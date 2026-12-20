## Architecture

Read [the component model](architecture/model.c4) before adding or moving source files.
Each file under `src` must match exactly one component's `metadata.paths`. Arrows
show which components may import one another. Use driver adapters from tools
and keep session lifecycle logic in the session component.

Run `npm run check:architecture` to check the model or `npm run check` for all
static checks. CI checks boundaries, file ownership, runtime and type-only
cycles, relative imports, unused edges and public entry points of `@appium` packages.

Update paths, descriptions and edges in the same change as an intentional
architecture change. Explain new dependencies in the PR. Fix accidental imports
in code instead of adding exceptions or baselining violations.
