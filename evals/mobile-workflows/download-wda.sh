#!/bin/sh
# Official iOS Simulator build, pinned independently of the npm WDA package.
set -eu
dest=${1:?Pass a new directory for the WDA download}
test "$(uname -m)" = arm64 || { echo "This artifact requires Apple silicon" >&2; exit 1; }
mkdir "$dest"
cd "$dest"
name=WebDriverAgentRunner-Build-Sim-arm64.zip
curl -fsSL --retry 2 "https://github.com/appium/WebDriverAgent/releases/download/v16.15.3/$name" -o "$name"
echo "02f22b68338bd9c63b30626bb0c639f9e7d6fb260d3b9e30e72c3eb2dd710e1e  $name" | shasum -a 256 -c -
ditto -x -k "$name" .
test -x WebDriverAgentRunner-Runner.app/WebDriverAgentRunner-Runner
