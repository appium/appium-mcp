# Agent mode experiment results

[Choose an agent mode](experimental-agent-ui.md#choose-a-mode) based on what your task needs.
The [short Roam replay](#roam-on-ios-simulator) checks tap feedback. The [extended flow](#roam-extended-flow) compares Refs, Focused and Auto on a longer form.
The [Travel preferences comparison](#travel-preferences)
measures model time and token usage with an existing session.

## Roam on iOS Simulator

Can the client verify a booking from the last tap alone? In this replay,
the final `appium_agent_actions` response included **Trip booked!** in `text`
and **Start over** in the resulting rows. The client could verify success
without a second snapshot or a screenshot.

| UI | CLI plugin | Interaction path | Passed | UI calls per run | Total tool calls per run |
| --- | --- | --- | ---: | ---: | ---: |
| SwiftUI | Refs | Native refs | 3/3 | 4 | 6 |
| SwiftUI | Focused | Native refs | 3/3 | 4 | 6 |
| WKWebView | Refs | Native refs | 3/3 | 4 | 6 |
| WKWebView | Focused | Native refs | 3/3 | 4 | 6 |
| WKWebView | Focused | DOM | 3/3 | 10 | 15–16 |

**Why four calls?** One snapshot identified the destination. Each tap returned
the next observation, so the client could use the latest refs for the next step.

| Call | Action | Evidence in the response |
| ---: | --- | --- |
| 1 | Read the screen | Lake Kawaguchi |
| 2 | Tap Lake Kawaguchi | Choose a train |
| 3 | Tap 08:30 Express | Review your trip |
| 4 | Tap Confirm trip | Trip booked! and Start over |

Focused used the same four calls when it stayed in `NATIVE_APP`. The DOM
replay read the HTML once and then found, tapped and reread the page for
each target. The difference comes from the interaction path. The larger
catalog alone did not require extra UI calls.

In the initial DOM check, one attempt completed and the next stopped before
the first tap because the first context list contained only `NATIVE_APP`.
The table reports a fresh set of three runs with up to five context queries,
600 ms apart. One run needed a second query. No tap was retried.

Totals include session creation and deletion. The DOM run also listed
contexts, switched to the WebView and returned to native context. Discovery
and a separate Appium XML check are excluded. Two additional standalone
Refs runs attached to an existing session, one per UI. After each detach,
the owner could still read the confirmation screen.

### Repeat the Roam replay

1. Install [Roam](https://github.com/KazuCocoa/roam-ios-demo/tree/9574d4ec89a743ac885d70434a125b3a7d5b94bd) on a dedicated simulator. Start `node serve.mjs` in the Roam checkout for the web variant. All bookings are simulated.
2. Start [standalone Refs or Focused](experimental-agent-ui.md#choose-a-mode). Create a fresh iOS session on your Appium server with the simulator UDID, `appium:bundleId` set to `com.example.RoamDemo` and `appium:forceAppLaunch` set to `true`. For WKWebView, add `"appium:processArguments":{"args":["-web"]}`.
3. Follow the table above. Resolve each target from the latest observation. For the Focused DOM path, add `"appium:additionalWebviewBundleIds":["process-Roam"]` at creation, select the Roam WebView and use CSS selectors `button[aria-label="Lake Kawaguchi"]`, `button[aria-label="08:30 Express"]` and `main button.primary`.
4. Verify the heading and reset button in the final response. For an independent check, read the native XML through Appium and require both labels with `visible="true"`. Set `appium:settings[pageSourceExcludedAttributes]` to `"accessible,customActions"` at creation so the XML includes visibility. Delete the session you created.

The script replayed fixed steps with [Appium MCP aef30c0](https://github.com/appium/appium-mcp/commit/aef30c0b5bb8bd6091c4eb28d68f7427731b8178),
Appium 4.1.0 and XCUITest 13.13.1 on an iPhone SE (2nd generation) simulator
running iOS 26.5. It measured tool calls and response content. Model timing,
model choice of tools and physical devices were outside this comparison.

### Tool discovery size

The earlier build (`aef30c0`) exposed 4 tools for standalone Refs (1,582 tokens), 13 for
Focused (5,027 tokens) and 3 for host-managed Refs (771 tokens).
These `o200k_base` counts cover serialized tool definitions only.
See the [extended flow](#roam-extended-flow) for the four-tool Refs comparison
or run the [profile check](#reproduce-the-benchmarks) on your own build.

## Roam extended flow

**All 24 runs passed.** CLI Refs, host Refs and Auto each started with four
tools, including `appium_session_management`. Each run created a session,
completed the booking and reset the app, then deleted the session. All six
Auto runs stayed at four tools during the flow. The expected validation
errors did not trigger [fallback](agent-host.md#automatic-fallback-for-a-dedicated-server).

### Extended flow measurements

CLI runs used the startup plugins. Host runs used `createAgentServer` with
`mode: 'refs'` or `mode: 'auto'`. Both paths used the same native UI steps.

The table shows median tokens over three runs per UI and mode. Each column is cumulative.
The first token column counts requests and responses for 17 snapshots and 16 action
calls. The second adds the active tool definitions and initial instructions once.
The last also includes creating and deleting a session.

| UI | Mode | UI calls | With definitions and instructions | With session calls |
| --- | --- | ---: | ---: | ---: |
| SwiftUI | CLI Refs | 3,288 | 5,239 | 5,607 |
| SwiftUI | Host Refs | 3,292 | 5,085 | 5,463 |
| SwiftUI | Host Auto | 3,289 | 5,082 | 5,456 |
| SwiftUI | CLI Focused | 3,291 | 8,635 | 8,985 |
| WKWebView | CLI Refs | 3,259 | 5,210 | 5,567 |
| WKWebView | Host Refs | 3,243 | 5,036 | 5,398 |
| WKWebView | Host Auto | 3,252 | 5,045 | 5,410 |
| WKWebView | CLI Focused | 3,251 | 8,595 | 8,961 |

The UI calls were similar across modes. Most of the difference came from
loading the tool definitions once. CLI and host Refs exposed identical tools.
The Refs CLI sent 158 more tokens of startup instructions than the host.

| Mode | Initial tools | Definition tokens | Instruction tokens |
| --- | ---: | ---: | ---: |
| CLI Refs | 4 | 1,746 | 205 |
| Host Refs and Auto | 4 | 1,746 | 47 |
| CLI Focused | 13 | 5,191 | 153 |

The [24 run records](https://github.com/appium/appium-mcp/blob/main/evals/agent-ui/results/roam-extended.csv)
come from a fixed MCP SDK replay on [Appium MCP 983588b](https://github.com/appium/appium-mcp/commit/983588bfc4c4bf587fe100c93569f2e74b88eccc),
Appium 4.1.0 and XCUITest 13.13.1 on an iPhone SE (2nd generation) Simulator
running iOS 26.5. With `NO_UI=true`, we counted the initial instructions as text
and used `JSON.stringify` for the active tool array, each `{name, arguments}`
and each SDK result. We used `o200k_base` and excluded protocol envelopes,
history, independent XML checks and the fallback probe below. No model ran.
The numbers estimate payload size and do not measure billed usage.

### Repeat the extended flow

1. Install [Roam](https://github.com/KazuCocoa/roam-ios-demo/tree/9574d4ec89a743ac885d70434a125b3a7d5b94bd) on a dedicated simulator. For WKWebView, keep `node serve.mjs` running in the Roam checkout.
2. Start [standalone Refs or Focused](experimental-agent-ui.md#choose-a-mode), or run the [host launcher](agent-host.md#nodejs-launcher) with `refs` or `auto`. Check `tools/list` before creating the session.
3. [Create an iOS session](remote.md#create-a-session) with the simulator UDID, `appium:bundleId` set to `com.example.RoamDemo` and `appium:forceAppLaunch` set to `true`. Set `appium:processArguments` to `{"args":["-extended"]}` for SwiftUI or `{"args":["-web","-extended"]}` for WKWebView. Keep both in `NATIVE_APP`.
4. Call `appium_agent_snapshot` with `{"includeText":true}` and check for **Find a day trip**. Follow the [Roam search and traveler form prompt](https://github.com/KazuCocoa/roam-ios-demo/tree/9574d4ec89a743ac885d70434a125b3a7d5b94bd#search-and-traveler-form) using synthetic data. Batch `clear` and `type` on the same ref when replacing a value. After each action call, take a fresh snapshot with `includeText`. Check both responses for feedback.
5. Verify **No trips found.**, the missing name, invalid email and missing PIN errors, **Trip booked!** and the return to the search screen after **Start over**.
6. For Auto, optionally run the separate fallback check below. Delete the session you created with `appium_session_management`. No switch to `off` is needed.

**Separate fallback check.** On the third Auto run for each UI, we left the reset screen unchanged and
called `appium_agent_snapshot` with `{}` three times in succession. On both UIs,
the client received a tool-list change and refreshed from 4 tools to 13
(5,191 definition tokens). Reads with `includeText: true` reset the counter.

## Travel preferences

This earlier benchmark used the three-tool version of host Refs with an existing session.

Among the three Appium MCP catalogs in the [Travel preferences benchmark](https://github.com/appium/appium-mcp/blob/3743e3baeaeeac3ff4ee3cecddab42c8ea282c86/evals/mobile-workflows/results/five-providers/README.md),
**Focused took the least total time and host-managed Refs used the fewest tokens.** Both passed all
12 attempts. Compared with Standard, Focused took 42.7% less time and used 47.5% fewer tokens.

| Catalog | Tools | Android passed | iOS passed | Total agent time | Total model tokens | MCP calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 32 | 6/6 | 4/6 | 442.83 s | 3,383,130 | 184 |
| **Focused** | 13 | 6/6 | 6/6 | **253.80 s** | 1,774,795 | 60 |
| Host-managed Refs | 3 | 6/6 | 6/6 | 277.51 s | **1,368,062** | 59 |

In this local run, Codex ran six tasks once per platform using Appium MCP 3.2.0 and `gpt-6.2-sol` at low reasoning effort.
Totals include failed attempts and retries within a turn. Time excludes server and device
setup. Tokens include cached input and output. The comparison did not measure remote latency or automatic fallback.

## Earlier model experiments

The [PR #652 experiments](https://github.com/appium/appium-mcp/pull/652) below
used an iPhone 17 simulator and an Android API 36 emulator. With the session already
running, fixed `refs` completed the same 16 Settings and Contacts tasks as `off` with
58.7% fewer tokens and 34.8% less total time.

> **Catalog versions.** The tables preserve the tool sets measured in PR #652.
> The [current focused catalog](experimental-agent-ui.md#focused-catalog) exposes 13 tools,
> including `appium_perform_actions`. Use the [reproduction steps](#reproduce-the-benchmarks)
> to measure a new build.

## How to read the results

- **OFF** exposed 32 standard tools. **ON** fixed the catalog at three tools for snapshots, ref actions and scrolling. **AUTO** started with those three and could expand to the 12-tool `focused` catalog. Loading the compact plugin alone also exposes standard tools.
- Codex CLI 0.172.0 ran `gpt-6.2-sol` at low reasoning effort in a fresh context per attempt. The model chose its Appium calls. In the tables below, each task ran twice per mode and platform, reversing the comparison order on the second pass. The harness reset the app and checked the initial state.
- A pass required a clean, in-scope turn and an independent check of the final state. Corrections within a turn count toward all totals. The 150-second limit ran from Codex launch through exit, including discovery, inference, tool calls and the final response. Setup, mode changes and external state checks were outside the timer.
- **Tokens** sum reported input, including cached input, and output. **Seconds** sum individual attempt durations, even when the two platform queues overlapped. Percentages use unrounded totals. Cache hits vary, so token reductions alone cannot predict cost.

## Native apps

Each cell shows **OFF → ON**. Compare modes within a row. The two suites ran at different stages of development.

| Suite and platform | Passed | Total tokens | Total seconds | MCP calls |
| --- | ---: | ---: | ---: | ---: |
| Travel preferences · iOS | 9/12 → 12/12 | 2,994,684 → 1,311,891 | 407.84 → 230.39 | 171 → 56 |
| Travel preferences · Android | 12/12 → 12/12 | 2,483,220 → 1,379,750 | 305.34 → 222.98 | 154 → 62 |
| Settings and Contacts · iOS | 8/8 → 8/8 | 1,613,251 → 620,169 | 213.58 → 128.10 | 58 → 22 |
| Settings and Contacts · Android | 8/8 → 8/8 | 1,544,438 → 685,481 | 182.70 → 130.36 | 58 → 26 |

The [Travel fixture at `7607a6b`](https://github.com/appium/appium-mcp/pull/652#issuecomment-7760394158) covered double-tap, search, long press, scrolling, editing and cancellation. Two iOS double-taps and one scroll in OFF failed the saved-state check. Across both platforms, ON used 50.9% fewer tokens and took 36.4% less time.

The stock apps tested Dark mode, opening Accessibility, opening a named contact and leaving an unsaved draft with both names filled. The contact count had to remain unchanged. ON reduced tokens and elapsed time by 61.6% and 40.0% on iOS, and by 55.6% and 28.6% on Android.

1. [Initial run at `7607a6b`](https://github.com/appium/appium-mcp/pull/652#issuecomment-7760898439). ON passed only **4/16** despite using 25.2% fewer tokens. It missed visible iOS controls under invisible layout wrappers and Android rows labeled by child views.
2. [Snapshot fixes at `6ee8fc7`](https://github.com/appium/appium-mcp/pull/652#issuecomment-7761331887). Both fixed modes passed **16/16**. A separate AUTO run after the fixed comparisons passed 16/16 and expanded once during verification. The model used only the three original tools.
3. [Follow-up during development of `bd852a3`](https://github.com/appium/appium-mcp/pull/652#issuecomment-7761916988). The stock-app rows above include iOS selection traits and a bounded Android reread after a suspected transition. ON used fewer tokens in 16/16 pairs and finished faster in 14/16. Both slower pairs opened an Android contact card. Immediate snapshot calls after actions fell from 14 to 4 versus the previous ON run. The Android reread adds driver work inside the action and never repeats the tap.

## WebViews and browsers

Each cell shows **OFF → ON → AUTO**. All four environments used the same local HTML in `NATIVE_APP`. The model selected Juniper from 12 choices and applied it. The harness required “Saved Juniper” and “Change trail” in the final UI tree with “Apply” gone.

| Environment | Passed | Total tokens | Total seconds | MCP calls |
| --- | --- | --- | --- | --- |
| iOS WKWebView | 2/2 → 2/2 → 2/2 | 453,151 → 162,835 → 162,778 | 48.89 → 28.57 → 30.71 | 14 → 6 → 6 |
| iOS Safari | 2/2 → 2/2 → 2/2 | 500,675 → 163,106 → 163,116 | 46.95 → 26.60 → 27.44 | 14 → 6 → 6 |
| Android WebView | 2/2 → 2/2 → 2/2 | 379,602 → 162,815 → 162,750 | 36.67 → 27.89 → 24.11 | 12 → 6 → 6 |
| Android Chrome | 2/2 → 2/2 → 2/2 | 496,885 → 163,708 → 163,727 | 50.55 → 26.17 → 28.29 | 12 → 6 → 6 |
| All | 8/8 → 8/8 → 8/8 | 1,830,313 → 652,464 → 652,371 | 183.06 → 109.22 → 110.55 | 52 → 24 → 24 |

ON used 64.4% fewer tokens and took 40.3% less time than OFF. AUTO stayed at three tools throughout, so these trials cannot establish a benefit from expansion.

**Check what the model can verify.** Before the WebKit fix, all eight iOS ON and AUTO trials saved the correct choice, yet none returned the saved label to the model. After allowing visible status text through anonymous WebKit layout wrappers, **8/8** returned it. Immediate follow-up snapshots fell from 10 to 0. The [final comparison](https://github.com/appium/appium-mcp/pull/652#issuecomment-7762105147) used Android at `9619843` and iOS at `5cdda9f`, each combined with main at `e4ba628`.

The final evaluation recorded 87 model attempts. These included 48 stock-app attempts (16 each for OFF, ON and numbered rows), 24 web attempts in the table, 12 earlier iOS web attempts and three Android Travel search checks of the CLI. The original Travel comparison and earlier stock-app runs were separate experiments.

## Design decisions

- **Keep zero-based row positions.** The model using explicit row numbers also passed 16/16 stock-app attempts. The numbered format used 4.0% more tokens and three extra MCP calls while finishing 4.1% faster. The longest snapshot had 20 rows. Longer lists remain an open question.
- **Budget for discovery separately.** Local `o200k_base` estimates for tool definitions were 9,718 tokens for OFF, 520 for refs, 1,066 for the [retired interaction mode](agent-host.md#migrating-from-interaction) and 4,150 for focused. [Publishing one notification per change](https://github.com/appium/appium-mcp/pull/652#issuecomment-7759754481) reduced list requests from ten to six over six switches for a client that refreshed immediately.
- **Check client refresh behavior before using AUTO.** In separate SDK checks the third identical plain snapshot expanded the catalog from 3 to 12. The client used the newly available page-source tool, switched to OFF and re-armed AUTO without losing the driver session. [Codex CLI 0.172.0 needed fresh discovery](https://github.com/appium/appium-mcp/pull/652#issuecomment-7761331887) to use newly exposed tools. Host changes affect all connected clients. Use a dedicated server or select tools per client turn.

## Running a follow-up

Follow the [Travel fixture setup](https://github.com/appium/appium-mcp/blob/5cdda9fcf2bd5a176497f89d459817d7a0337e37/evals/README.md#cross-platform-native-interaction-workflows) and add `--arms off refs auto --repeats 2` to the workflow command. The bundled runner starts a fresh server per attempt. The historical comparisons used a host wrapper with a retained Appium session. The stock apps and HTML page used additional local adapters outside the bundled suite. The [fixture benchmarks](#reproduce-the-benchmarks) cover tool size and simulated driver behavior separately.

Treat these results as a small sample from one model. The comparison changes both tool availability and how actions execute. Physical devices, other models, arbitrary sites and DOM-context automation need separate measurements.

## Reproduce the benchmarks

Run the fixture benchmarks from the repository root with a supported Node.js version.

```sh
npm install
npm run build
npm ci --prefix evals/agent-ui
node evals/agent-ui/benchmark.mjs
node evals/agent-ui/benchmark.mjs --batch
node evals/agent-ui/benchmark.mjs --form
node evals/agent-ui/batch-matrix.mjs
node evals/agent-ui/profile-tokens.mjs --focused
```

The profile check compares each host selection with the corresponding tools
from stdio discovery. Its in-memory client fetches the list on every notification.
It reports initial instruction tokens separately from the bytes returned by six
catalog refreshes.

The tap benchmarks use `appium_agent_actions` for both individual and grouped taps. The client accepts full rows and diffs.

The batch matrix starts with eight named buttons and requests 1, 2, 4 or 8 taps, with 0 or 2 ms of simulated delay per backend command. The stable case keeps the layout and IDs. The reorder case reverses the rows after each tap and preserves IDs. The replace case assigns a new WebDriver ID to the second target after the first tap while retaining its label. A multi-tap batch must stop after one confirmed click. Separate calls can use the new snapshot.

The fixture verifies click IDs, order and final rows and exits nonzero on unexpected results. Each JSON line summarizes one scenario and mode over 20 measured trials after two warm-ups, with alternating mode order. Metric pairs give nearest-rank p50 and p95. `totalMs` runs from the initial snapshot through the last response, including client diff application on success. Setup, counter reads and tokenization are outside the timer. Check `stopped` for confirmed early stops when comparing latency.

In a source checkout, `evals/README.md` covers simulator and emulator setup, model settings and scoring. The [recorded agent workflow comparison](https://github.com/appium/appium-mcp/blob/9579e662ad194e717519f85995578dabda27af17/evals/README.md#same-flow-comparison-across-three-mcp-providers) links to per-attempt results.
