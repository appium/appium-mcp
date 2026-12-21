#!/bin/bash
set -eu
serial=${1:?Pass an emulator serial}
[[ "$serial" =~ ^emulator-[0-9]+$ ]]
[[ "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
here=$(cd "$(dirname "$0")" && pwd)
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
tools="$ANDROID_HOME/build-tools/36.0.0"
platform="$ANDROID_HOME/platforms/android-36/android.jar"
mkdir "$build/classes"
cd "$build"
cat > AndroidManifest.xml <<'MANIFEST'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="io.appium.mcp.workflow">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="28" />
  <application android:label="Travel preferences" android:debuggable="true" android:theme="@android:style/Theme.Material.Light.NoActionBar">
    <activity android:name=".WorkflowActivity" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>
MANIFEST
javac --release 8 -cp "$platform" -d classes "$here/WorkflowActivity.java"
jar cf app.jar -C classes .
"$tools/d8" --lib "$platform" --min-api 26 --output . app.jar
"$tools/aapt" package -M AndroidManifest.xml -I "$platform" -F base.apk
zip -q base.apk classes.dex
"$tools/zipalign" -f 4 base.apk aligned.apk
keytool -genkeypair -keystore fixture.p12 -storepass android -keypass android -alias fixture -keyalg RSA -dname CN=Fixture -validity 3 >/dev/null 2>&1
"$tools/apksigner" sign --ks fixture.p12 --ks-pass pass:android --out fixture.apk aligned.apk
adb -s "$serial" install fixture.apk
