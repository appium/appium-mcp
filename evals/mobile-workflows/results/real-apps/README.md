# Joplin and Immich on Android and iOS

**Standard, Focused and Argent passed all 24 attempts each.** Argent used
the least agent time and the fewest model tokens among these three. The
benefit of Focused depended on the app. Refs completed every Android Joplin
task and none of the twelve Immich tasks.

On this sample, use Focused when choosing one experimental Appium catalog
for both apps. Its extra tools mattered on Immich. The [Travel results](../five-providers/README.md)
alone would have overstated the coverage of fixed Refs.

See the [Focused and Argent tool-call comparison](focused-argent/README.md) for paired traces and timing (Japanese).

**iOS timing caveat.** A [follow-up experiment](ios-latency/README.md) reproduced
a five-second XCTest touch acknowledgement timeout after switching providers
on the same simulator. Treat the original iOS times as sensitive to run order.
The original scores are unchanged.

See the [isolated iOS rerun and XCTest cleanup fix](ios-isolated/README.md) for the 24 new attempts and the runner handoff tests.

## Results on 19 December 2026

Each provider ran six tasks per app on each OS. All 120 scored attempts
are included, even when the model stopped early or timed out. Time is in
seconds. Setup is a separate median across 24 attempts. Turn time sums
Codex launch through exit, including model inference and MCP discovery.

| Provider | Joplin Android | Joplin iOS | Immich Android | Immich iOS | Total | Median setup | Turn time | Tokens | MCP calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 6/6 | 6/6 | 6/6 | 6/6 | 24/24 | 5.79 | 1,093.56 | 9,587,160 | 470 |
| Refs | 6/6 | 2/6 | 0/6 | 0/6 | 8/24 | 6.53 | 981.48 | incomplete | 257 |
| Focused | 6/6 | 6/6 | 6/6 | 6/6 | 24/24 | 7.02 | 1,160.19 | 8,928,496 | 430 |
| agent-device | 6/6 | 3/6 | 6/6 | 1/6 | 16/24 | 3.80 | 866.58 | 9,596,234 | 305 |
| Argent | 6/6 | 6/6 | 6/6 | 6/6 | 24/24 | 0.68 | 754.98 | 6,551,345 | 205 |

Refs reported 4,966,200 tokens across 23 attempts. The 150-second iOS
Joplin rename timeout had no usage report. There were no observed 429s.
Reported tokens include cached input. Setup includes eager device work,
while lazy initialization happens in the turn. A provider that stops on a
failed action can have a lower time than one that completes the task.

## What changed with the app

| App | Standard seconds | Focused seconds | Standard tokens | Focused tokens |
| --- | ---: | ---: | ---: | ---: |
| Joplin | 555.22 | 493.66 | 5,069,411 | 3,599,690 |
| Immich | 538.34 | 666.53 | 4,517,749 | 5,328,806 |

On Joplin, Focused saved 29.0% of tokens and 11.1% of time over Standard.
On Immich it used 18.0% more tokens and 23.8% more time. Across both,
Focused used 6.9% fewer tokens and 6.1% more time.

- **Joplin** tested notebook and note creation, renaming, conversion to
  a to-do, moving to trash and tagging. On iOS, Refs passed conversion
  and trash. It failed both creation tasks, rename and tagging. For example,
  the model reached the notebook form but reported no name field.
- **Immich** tested favorite, album rename, adding a photo, archive,
  description editing and album creation. In all ten photo-selection
  attempts Refs reported that it could not identify or select the target
  photo. It also struggled with both album title edits. Focused used
  `appium_gesture` in all twelve Immich turns, page source in ten and
  requested screenshots in four. All eleven screenshot requests returned
  only a file path to the agent. This suggests that access to alternative ways to
  inspect and interact with the UI helped. The run does not isolate the
  contribution of any single tool.
- **agent-device** encountered simulator touchscreen HID errors in all
  eight unsuccessful iOS attempts. Joplin note creation, rename and tag
  failed. Only album rename passed on iOS Immich. The same build passed
  all twelve Android tasks. Treat the iOS numbers as specific to this
  environment and run order. Some successful attempts also needed retries.

## Method and caveats

The [runner and reproduction notes](../../REAL_APPS.md) describe the model,
UI guards, fixture data and oracles. See [build metadata](environment.json)
and [exact discovery definitions](../five-providers/README.md#discovery-and-evidence).
Each of the 120 schema hashes matched the corresponding Travel definitions.
Standard exposed 32 tools, fixed Refs 3, Focused 13, agent-device 65 and
Argent 90. No agent had shell access. Agent-device and Argent used their
official stdio MCP servers with the same scope relay as Travel.

The initial prompt named the app, device, platform and task. It contained
no provider-specific hints. Execution was limited to UI actions on an
already prepared session. Guard refusals count toward time and calls.
Standard attempted session management 22 times and agent-device attempted
open 22 times. One Refs snapshot was refused. The policy can affect these
providers differently. The shared server alias was `appium`.

Each task rotated the starting provider. A single round balances the first
five positions once and repeats the first order on task six. This is a
descriptive sample. No error bars or causal claims are warranted. Testing
was serial per device, with overlapping queues and some concurrent iOS
build work. Joplin's Android APK and iOS source tag differ. Immich used
an Android release APK and an iOS simulator debug build. Compare providers
within app and platform. Do not interpret the OS gap as an isolated effect
of a framework or provider. Local cache state, permission prompts and OS
touch delivery can change the result.

### Setup failures and replacement block

The first iOS Joplin note block encountered a location prompt inconsistently.
All five attempts were repeated after revoking location access and restoring
the same starter data. The [original five attempts](joplin/original-note.jsonl)
remain separate. Focused changed from timeout to pass. The other four
pass/fail outcomes stayed the same. The primary result uses all five reruns.
The initial iOS Immich build lost its login after restart. Five completed
favorite attempts on the login screen and an interrupted rename were excluded.
The signed simulator build retained the session across relaunch. The runner
then verified client login records and photo count before every iOS Immich turn
and ran the entire matrix afresh. No scored failure was selectively retried.

## Evidence

| App | Per-attempt state and calls | Initial states | Metrics by platform |
| --- | --- | --- | --- |
| Joplin | [60 attempts](joplin/attempts.jsonl) | [SQLite projection](joplin/baselines.json) | [Summary](joplin/summary.json) |
| Immich | [60 attempts](immich/attempts.jsonl) | [API projection](immich/baselines.json) | [Summary](immich/summary.json) |

The exports contain task state and model usage. Raw messages, screenshots,
server credentials and device IDs are excluded. The independent oracle checks
the fields specified in the reproduction notes, including unrelated notes
and photos. It cannot rule out changes to every internal app preference.

- [iOS typing investigation and seven-task comparison](ios-typing/README.md)

- [Downloaded simulator WDA and startup measurements](ios-preinstalled/README.md)
- [iOS startup profiles and paired evaluation](ios-startup/README.md)
