# Agent mode experiment results

For a prepared device, [start with Focused](experimental-agent-ui.md#choose-a-mode).
The [Travel preferences comparison](experimental-agent-ui.md#performance-comparison) reports
success, time and token usage for Standard, Focused and fixed Refs.

The separate [PR #652 experiments](https://github.com/appium/appium-mcp/pull/652) below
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
- **Budget for discovery separately.** Local `o200k_base` estimates for tool definitions were 9,718 tokens for OFF, 520 for refs, 1,066 for interaction and 4,150 for focused. [Publishing one notification per change](https://github.com/appium/appium-mcp/pull/652#issuecomment-7759754481) reduced list requests from ten to six over six switches for a client that refreshed immediately.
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
