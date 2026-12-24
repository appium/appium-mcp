#!/usr/bin/env bash
set -euo pipefail

# The legacy repositories both used v* tags. Start independent changelogs at
# the migration commit, without releasing either already-published version.
baseline=$(git log --first-parent --diff-filter=A -1 --format=%H -- lerna.json)
if [[ -z "$baseline" ]]; then
  echo "Cannot locate the workspace migration. Fetch the full main history." >&2
  exit 1
fi
for name in appium-mcp documentation; do
  tag=$(git show "$baseline:packages/$name/package.json" | jq -er '.name + "@" + .version')
  if ! git show-ref --verify --quiet "refs/tags/$tag"; then
    git tag -a "$tag" "$baseline" -m "Workspace baseline for $tag"
    git push origin "refs/tags/$tag"
  fi
done

before=$(git rev-parse HEAD)
npm run version:packages -- --yes
for name in appium-mcp documentation images; do
  path="packages/$name/package.json"
  previous=$(git show "$before:$path" | jq -er .version)
  current=$(jq -er .version "$path")
  if [[ "$previous" != "$current" ]]; then
    echo "$name=true" >> "$GITHUB_OUTPUT"
  fi
done
