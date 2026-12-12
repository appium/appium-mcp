#!/bin/bash
# Build and install only on the explicitly selected booted simulator.
set -eu
serial=${1:?Pass a booted iOS simulator UDID}
here=$(cd "$(dirname "$0")" && pwd)
source="$here/Fixture.swift"
bundle=io.appium.mcp.AgentABFixture
if [[ "${2:-}" == workflows ]]; then
    source="$here/../mobile-workflows/Fixture.swift"
    bundle=io.appium.mcp.workflow
fi
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
app="$build/Fixture.app"
mkdir "$app"
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
arch=$(uname -m)
xcrun --sdk iphonesimulator swiftc -parse-as-library -target "$arch-apple-ios17.0-simulator" \
    -sdk "$sdk" "$source" -o "$app/Fixture"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$bundle</string>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundleName</key><string>Agent AB Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
</dict></plist>
PLIST
codesign --force --sign - "$app"
xcrun simctl install "$serial" "$app"
