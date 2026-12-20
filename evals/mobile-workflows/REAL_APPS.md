# Joplin and Immich MCP evaluation

The iOS typing and gesture experiments require a build with the Focused
constructor options documented in [the plugin guide](../../docs/experimental-agent-ui.md)
and support for preserving an explicit maxTypingFrequency capability in
embedded sessions. Rebuild after applying those changes. Earlier builds can
override the frequency with 45 after session creation. Check the driver log
before interpreting a frequency comparison.


[Local report](results/real-apps/README.md) · [Build records](results/real-apps/environment.json)

Run on disposable devices only. The runner stops apps, restores the Joplin database
and resets a test user's albums and photos. Never use a personal profile, existing
server, production account or real photo library. A matching device name alone
does not establish ownership.

## Reproducing the setup

Use the [Travel setup](../README.md#five-provider-travel-preferences-evaluation)
for the compiled checkout, Codex ChatGPT login, isolated provider executables
and WDA. Reuse the verified simulator WDA_APP download across dedicated iOS simulators. Use distinct data
directories and free loopback ports. Keep credentials and raw logs outside
version control. Use Python 3.10 or newer.

- Android used a fresh AVD named `OssMobileBench`, API 36 Google APIs
  arm64, Pixel 6. Use a dedicated `ANDROID_AVD_HOME` and a non-Play image
  with `adb -s "$SERIAL" root` for host access to the Joplin database.
  Install the [Joplin APK](https://github.com/laurent22/joplin-android/releases/tag/android-v3.7.15)
  and the [Immich arm64 APK](https://github.com/immich-app/immich/releases/tag/v4.0.0).
- iOS used fresh iPhone 17 simulators on iOS 27.3, named `OssMobileBench19`
  for Joplin and `OssMobileBench19-Immich` for Immich. Install the apps
  with `xcrun simctl install` targeting each simulator by UDID.
- For [Joplin](https://github.com/laurent22/joplin/tree/v3.7.24), run
  `corepack yarn install` at the root, then `pod install` in
  `packages/app-mobile/ios`. Build Joplin.xcworkspace with scheme Joplin,
  configuration Release, simulator destination, `FORCE_BUNDLING=1` and
  `CODE_SIGNING_ALLOWED=NO`. Launch once, let the English starter notes
  appear and close the app. Set location permission before testing with
  `xcrun simctl privacy "$UDID" revoke location net.cozic.joplin`.
- For [Immich](https://github.com/immich-app/immich/tree/v4.0.0/mobile),
  use the pinned Flutter and Rust toolchains. Follow the repository's
  `open-api-dart` and mobile `codegen` tasks for API, native bindings,
  translations, Pigeon, Drift and build_runner. Use the project's Flutter
  Xcode patch. Run `pod install` and build Runner.xcworkspace, scheme Runner,
  Debug, for the simulator with ad hoc signing enabled. The local build
  omitted the two Podfile writes to global Xcode preferences and used
  the per-build Xcode macro validation option for the pinned Swift packages.
  No evaluation hooks were added to either app.
- Start the [Immich Compose stack](https://docs.immich.app/install/docker-compose/)
  for v4.0.0 with new volumes and a random database password. Bind only
  `127.0.0.1:19283:2283`. Start immich-server with its database and Redis
  dependencies. This run used a separate Colima profile, without machine
  learning. Create two unprivileged users named `android@example.invalid`
  and `ios@example.invalid`. Store each user's login access token in
  its own private file. The harness accepts file paths only. Never pass
  a token to Codex. Seed each empty account once with the command below.
  Log in on the respective app using `http://10.0.2.2:19283` on the emulator
  or `http://127.0.0.1:19283` on the simulator. Do not enable backup.
  Ensure only three server photos appear after restarting the app. Android
  had an empty device library. iOS library access was denied.

```sh
python3 evals/mobile-workflows/immich_eval.py android "$ANDROID_TOKEN_FILE"
python3 evals/mobile-workflows/immich_eval.py ios "$IOS_TOKEN_FILE"
```

## Running

Set `AD` and `ARGENT` to the two isolated executables. Use one queue per
device. The following shell example runs both platforms for Immich.

```sh
python3 evals/mobile-workflows/real_apps.py --app immich --platform android \
  --serial "$SERIAL" --port 19461 --agent-device "$AD" --argent "$ARGENT" \
  --token-file "$ANDROID_TOKEN_FILE" --output test-reports/immich-android
python3 evals/mobile-workflows/real_apps.py --app immich --platform ios \
  --serial "$PHOTO_UDID" --port 19472 --wda-port 19473 --wda-app "$WDA_APP" \
  --agent-device "$AD" --argent "$ARGENT" --token-file "$IOS_TOKEN_FILE" \
  --output test-reports/immich-ios
python3 evals/mobile-workflows/provider_report.py test-reports/immich-android \
  test-reports/immich-ios --output test-reports/immich-export
```

For Joplin, use `--app joplin`, omit the token files and supply the Joplin
UDID, WDA app and new output directories. Restore the original fresh
Joplin profile before a new invocation. Use `--task` to select a subset
or `--repeats 2` to add a reversed round. Export each app separately.

The host launches each app and waits four seconds before checking state.
Every model receives the same app-specific task text across all providers.
No test locators, account details, action sequences or fixture hints are
provided. Tool discovery, UI guards, ephemeral contexts, timing and scoring
follow the Travel runner. Provider startup includes the discovery probe.
App resets, external state checks, build and cleanup are excluded from both
startup and the 150-second Codex turn. Device queues may overlap.

Joplin compares the original note IDs, titles, body hashes, to-do and
completion flags, trash status, notebook names, tags and tag links. The
iOS snapshot uses SQLite backup to include the WAL. Android copied the
rollback-journal database. The check excludes timestamps, editor preferences
and other internal tables. Immich checks the server's photo IDs, file names,
visibility, favorites, trash flags, descriptions, album names, descriptions
and exact membership. It allows a new ID for a newly created album. It polls
for up to three seconds after the turn. These checks do not establish that
all other app or OS state stayed unchanged. The phone's cache can lag the
server. A fresh server baseline alone does not prove the app is signed in.

## Isolated iOS timing runs

For new iOS comparisons, use a dedicated disposable simulator and pass
`--reboot-ios-before-attempt` to either workflow runner. This shuts down and
boots only the selected UDID before **each** attempt, including the first.
It preserves app data. Always pass the exact UDID created for this run.
The restart is opt-in and recorded separately from provider startup and
Codex time. Use the same isolation policy for every arm. The runners count
`testmanagerd` touch completion timeouts in the simulator log over the
attempt including setup and teardown, rounded up to the nearest second.
A null count means collection failed. No raw device log is exported.
A timeout can occur on a successful task. Retain these attempts.

Use `--arms focused argent` on the runner and report exporter to restrict a
new comparison to those providers. The default still requires all five.
For separate Appium diagnostics use `--arms focused --ios-timing short` to
set `appium:waitForIdleTimeout` to 1 second and
`appium:settings[animationCoolOffTimeout]` to 0. This can expose intermediate
screens. Check both state and subsequent calls before interpreting a speedup.
Use `--ios-timing idle` or `--ios-timing cool` for only the first or second
change respectively. Default sessions retain the original settings. Keep each profile in its own
output directory.

To isolate Appium settings from model variation, use a **fresh disposable**
Joplin simulator named `OssMobileBench19` with its original five notes.
Run it alone after a clean boot. The diagnostic reuses one WDA process,
opens a fresh Focused session per pass, restores the database, replays
the To-do task, and verifies persisted state independently. The order is
default, idle, cool, short, followed by the reverse. The client can issue
extra snapshots while waiting for transitions. Compare counts as well
as time. Failure details stay in the local client log. This code is
separate from the prompts and the autonomous comparison.

```sh
MJPEG_SERVER_PORT=19864 python3 evals/mobile-workflows/ios_replay.py \
  --serial "$UDID" --port 19862 --wda-port 19863 --wda-build "$WDA_BUILD" \
  --output test-reports/ios-replay
```

See the [XCTest investigation and replay results](results/real-apps/ios-latency/README.md).

For iOS suites that include agent-device, use the tested 0.22.7 CLI with
`daemon stop --clean --state-dir` support. The runners allocate a private
daemon directory per attempt and release retained XCTest runners even
after bridge failures. Keep the per-attempt reboot in comparative runs.
See the [isolated iOS results](results/real-apps/ios-isolated/README.md).

### Experimental iOS typing

Use the same app setup and protected Codex execution as above. Select
`--task notebook --task note --task rename --task tag` for Joplin or
`--task rename --task caption --task album` for Immich. Keep one dedicated
simulator booted and pass `--reboot-ios-before-attempt`. New Appium iOS runs default to
`--ios-typing-frequency 30`. Use `--arms focused --ios-text-input` for the first
pass. To reproduce the original measurements, explicitly select
`--ios-typing-frequency 15` for both passes. For the paired
pass add `--ios-input-refs` and use `--arms focused argent` on Joplin and
`--arms argent focused` on Immich. Restore a clean baseline between invocations.

The frequency flag sets the Appium session capability. The two feature
switches affect only the experimental Focused plugin. They enable
`appium_agent_type` and projection of otherwise unnamed text/search fields
with a placeholder, respectively. These options do not change the prompt.
[Investigation, traces and results](results/real-apps/ios-typing/README.md)

### iOS provider startup

With the downloaded WDA, add `--ios-startup lean` to the iOS real-app
commands for a host-launched AUT with driver log capture disabled. The
host still launches and checks the app after discovery on every arm.
Use this only where the app can be controlled through the active application
and driver syslog, crash and Safari logs are unnecessary. Separate diagnostic
profiles are `host-launch` (autoLaunch=false), `no-logs` (skipLogCapture=true)
and `default` (original settings). Other providers do not receive these caps.

On a clean dedicated Joplin simulator, replay the same To-do operation
twice per profile in reverse order on the second pass. This uses the
official downloaded WDA and reboots the simulator before every attempt.

```sh
MJPEG_SERVER_PORT=19864 python3 evals/mobile-workflows/ios_replay.py \
  --serial "$UDID" --port 19862 --wda-port 19863 --wda-app "$WDA_APP" \
  --output test-reports/ios-startup-replay
```

For the autonomous comparison use the paired typing options above with
`--ios-startup lean`, `--wda-app "$WDA_APP"` and frequency 30.
`discovery_seconds` is included in `startup_seconds`.
`through_oracle_seconds` times each attempt from before reboot through
host verification, including the initial install when applicable.
`through_teardown_seconds` extends that interval through backend shutdown.
Neither includes the subsequent system log query.
See [startup profiles and paired results](results/real-apps/ios-startup/README.md).

### Parallel simulator startup and gesture observations

For a disposable, rebooted iOS simulator with the downloaded runner, add
`--parallel-wda --observe-gestures` to the paired lean run. Keep separate
free loopback ports for MCP, WDA and MJPEG, for example 19862, 19863 and
`MJPEG_SERVER_PORT=19864`. The Appium harness starts the installed runner
via simctl alongside the Node server, loads XCUITest, checks WDA status
and passes webDriverAgentUrl to the driver. This changes the launcher as
well as the scheduling. The runner is terminated during backend cleanup.
The simulator restart and initial installation stay outside startup timing.

`--observe-gestures` opts only Focused into returning a compact snapshot
after a successful gesture or perform_actions. The gesture result remains
first. The snapshot is best effort and can capture an intermediate screen.
No retry is dispatched. Collection counts immediate reads and exact snapshot
ID reuse on the next call. An action using coordinates or the focused field
can still benefit without referencing a snapshot ID.

To repeat the serial and parallel comparison on the current build, add
`--compare-parallel` to the preinstalled replay command above. It runs lean,
parallel, parallel, lean with a fresh boot per attempt. This comparison
holds driver loading constant. See [the combined study](results/real-apps/ios-parallel/README.md)
for the separate module-loading experiment and autonomous results.
