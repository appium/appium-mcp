# Travel preferences on Android and iOS, 19 December 2026

**Refs, Focused and Argent passed all 12 tasks each.** Refs used the fewest
model tokens and returned the smallest volume of MCP results. Focused took the
least total agent time among those three. Argent had the shortest measured
process startup and the fastest successful six-task iOS run.

This is a single local round of six tasks on each platform. Each cell is one
attempt. The sample supports comparisons within this run only. The experiment
changes both tool definitions and execution behavior, so it cannot isolate the
effect of catalog size.

## First attempts

All 60 turns finished within 150 seconds with complete usage and no observed
HTTP 429s. Totals include failures and corrections. Seconds are sums of
prepared turns, excluding setup. The queues overlapped.

| Provider | Android | iOS | Model tokens | Seconds | Calls | Result bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 6/6 | 4/6 | 3,383,130 | 442.83 | 184 | 401,965 |
| Refs | 6/6 | 6/6 | 1,368,062 | 277.51 | 59 | 15,750 |
| Focused | 6/6 | 6/6 | 1,774,795 | 253.80 | 60 | 40,705 |
| agent-device | 6/6 | 1/6 | 2,422,302 | 252.33 | 65 | 32,087 |
| Argent | 6/6 | 6/6 | 2,109,329 | 269.59 | 62 | 643,008 |

Against Standard, Refs used 59.6% fewer tokens and 37.3% less agent time.
Focused used 47.5% fewer tokens and 42.7% less agent time. Token counts
include cached input and output. They do not establish monetary cost.
Result bytes include images and can differ substantially from model tokens.

## Timing by platform

Medians in seconds across all six attempts. A short failed attempt can lower
the median. Compare pass counts before interpreting speed.

| Provider | Android startup | Android turn | iOS startup | iOS turn |
| --- | ---: | ---: | ---: | ---: |
| Standard | 2.70 | 21.12 | 9.11 | 42.62 |
| Refs | 2.66 | 15.73 | 7.69 | 29.28 |
| Focused | 2.68 | 16.68 | 7.83 | 27.69 |
| agent-device | 2.20 | 19.57 | 2.11 | 22.60 |
| Argent | 0.67 | 22.61 | 0.65 | 23.58 |

Startup covers a fresh provider process through discovery, including
eager session setup. Argent defers device work into the turn. WDA was built
once and started for each iOS Appium attempt. Daemons and caches can persist.
The warm measurement starts Codex against an already running MCP server and
freshly launched fixture. It includes discovery by Codex and any deferred
work. These clocks do not measure installation or a model launching a stopped
app. See [methodology and reproduction](../../../README.md#five-provider-travel-preferences-evaluation).

## What failed

- **Standard on iOS** acknowledged the double-tap but did not save a favorite.
  On scroll, the model reported selecting Route 28 and did save that route.
  The unrelated cancellation flag also changed to yes, failing exact equality.
  That turn alone consumed 107.71 seconds and 499,098 tokens.
- **agent-device on iOS** passed double-tap. Each of search, pin, scroll,
  edit and cancel produced two failed tap requests. The provider reported
  `UNSUPPORTED_OPERATION` because no touchscreen HID service matched the
  simulator display. Search also attempted `open`, which the UI guard
  refused. The other four failures had no guard refusals. This run does
  not establish why the display mismatch occurred or whether it generalizes
  beyond this simulator, runtime and sequence of providers.
- Android had two recovered tool errors, one each for Standard and agent-device.
  No failed MCP calls were recorded for Refs, Focused or Argent on either platform.

## Discovery and evidence

The live schemas were identical across attempts for each provider. The
historical Focused count was 12. This build includes `appium_perform_actions`.
Standard used the default catalog with no experimental plugin. Refs used
fixed hosted mode. Focused used the experimental focused plugin.

| Discovered definitions | Tools | Compact JSON bytes |
| --- | ---: | ---: |
| [Standard](30197e75ba36163b158ac2fcc9c274395c55707492bda3e018e68e38278d6396.json) | 32 | 43,042 |
| [Refs](7df403d59bda130cb7719a8e6fc07e717bb530c045a386b2ed821cae8157d4d1.json) | 3 | 2,518 |
| [Focused](c6bf70c18879207b3aa047ce3636b3ee56516f0db9d41ad7f3d88c6d42c18d09.json) | 13 | 21,494 |
| [agent-device](b606f60ea61a9e3e259c05ad9708de7f3d9ac47d25406ebf2825442a06871653.json) | 65 | 131,673 |
| [Argent](34d5d0e142e7be72c40e424f24d97c8ee2302e7fa1f6ea4eb58893a56692a94b.json) | 90 | 145,807 |

[Attempts](attempts.jsonl) include the full fixture state, tool sequence,
failures, usage, timings and catalog hash. [Summary](summary.json) separates
platforms. [Environment](environment.json) records binaries, source revisions
and package versions. The [agent-device](agent-device-lock.json) and
[Argent](argent-lock.json) locks record the temporary npm installations.

The method follows [Appium MCP #652](https://github.com/appium/appium-mcp/pull/652).
The [AppControlBench harness](https://github.com/software-mansion/app-control-bench/blob/c18a5b63a3f6b375f3de29a1e45d71f750037fab/docs/harness.md)
and [Argent article](https://argent.swmansion.com/blog/ai-agent-ios-app-control-benchmark/)
use different apps, timing boundaries and judging. Their scores are not
directly comparable. Here the official [agent-device](https://github.com/callstack/agent-device)
and [Argent](https://github.com/software-mansion/argent) MCP servers both
receive UI requests through the scoped relay. No app code was changed.
