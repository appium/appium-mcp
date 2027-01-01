# Appium MCP behavioral evals

## Choose a check

| Goal | Start here | Requirements |
| --- | --- | --- |
| Check implementation and response contracts | `npm test` | Node.js dependencies |
| Validate the evaluation harness | [Credential-free validation](#credential-free-validation) | Built server and Python dependencies from the setup below |
| Run three model-driven scenarios using an API provider | [Install and run](#install-and-run) | Python environment, model name and provider credentials |
| Run the same scenarios using ChatGPT login | [Codex CLI](#codex-with-chatgpt-login) | Built server, Python 3 and authenticated Codex CLI |
| Exercise native UI workflows | [Travel preferences](#five-provider-travel-preferences-evaluation) or [real apps](mobile-workflows/REAL_APPS.md) | Dedicated simulator or emulator and the selected providers |

The model-driven runs are optional and separate from the required CI checks.
For deterministic snapshot and action benchmarks, see the [agent benchmark commands](../docs/experimental-agent-results.md#reproduce-the-benchmarks).

## Install and run

From the repository root (use a [supported Node.js version](../docs/getting-started.md#prerequisites) and preferably Python 3.12):

```sh
npm install
npm run build
python -m venv evals/.venv
source evals/.venv/bin/activate
python -m pip install -r evals/requirements.txt
```

For the smoke test, continue with [credential-free validation](#credential-free-validation).
For a model run, configure the provider in this shell.

```sh
export EVAL_PROVIDER=openai
export EVAL_MODEL=YOUR_MODEL_NAME
export OPENAI_API_KEY=YOUR_API_KEY
npm run eval:mcp
```

Alternatively set `EVAL_PROVIDER=anthropic`, an appropriate `EVAL_MODEL`, and
`ANTHROPIC_API_KEY`. Credentials use the provider's standard environment variables;
no secrets file is needed. Set a model explicitly: without `EVAL_MODEL`, cases skip.
With a model configured, credential/provider errors fail the run.
Generation traces are checked before behavioral assertions: `mcp-agent` can log
an API error and return an empty response instead of raising. A quota error such
as `429 credit_balance_exhausted` therefore means the model could not be evaluated;
it is not evidence of incorrect tool selection. Restore API quota or configure
another funded provider before retrying. The failure is recorded as
`llm_generation_succeeded` in the JSON report, without zero-call assertions.

The package is named **mcpevals**, with Python imports under `mcp_eval` and CLI
`mcp-eval`. The current published API was checked against
[upstream](https://github.com/lastmile-ai/mcp-eval) and the installed 0.1.10 source.
We use its pytest fixtures, `TestAgent.generate_str`, and deferred evaluators.
The requirements pin `mcpevals` and `mcp-agent`; MCP Python must remain below 2
because this agent release imports the removed `mcp.server.fastmcp` module.

## What is exercised

```text
pytest case -> mcp-eval TestAgent -> configured LLM
            -> Appium MCP over stdio -> OpenTelemetry -> deterministic evaluators
```

The default server is `fixture-server.mjs`, using this checkout's built
`createAppiumMcpServer`. All normal tools remain discoverable with their real
schemas/descriptions. The AI alternative is also enabled so avoiding it is a
meaningful choice. An eval-only plugin intercepts session creation and operations
outside these scenarios; it never contacts a device or vision service.

Session creation starts with a simulated selected/prepared local iPhone and no
active session. The plugin implements that precondition and creates an in-memory
session; it does not exercise device selection, WDA, or the production create
handler. Lookup cases start with an actual entry in the Appium MCP session store,
backed by a tiny fake iOS driver. Production find/context handlers execute against
that driver. Each case launches a fresh process. Prompts state the preconditions
without telling the model which tool or argument values to emit.

This tests model selection/arguments/trajectory against Appium MCP, not physical
device integration. It does not use Codex CLI or mock LLM responses.

| Case | Deterministic assertions over the complete trace |
| --- | --- |
| Local iOS session | Exactly one session-management call; argument subset `action=create`, `platform=ios`; no `remoteServerUrl` key, even with null/empty value |
| Explicit accessibility ID | Exactly one find call; `strategy=accessibility id`, `selector=Login`; zero AI calls |
| Known native context | Same find assertions; zero context calls (including list/switch); zero AI calls |

No assertions use an LLM judge. `ExactToolCount` and `ToolCalledWith` are built in;
`NoArgumentKey` is a small local evaluator. Counts cover the entire trajectory,
so a correct call followed by redundant retries still fails. Unrelated tool order
is not constrained. Each generation is limited to four agent iterations.

## Server configuration and artifacts

`EVAL_SERVER_COMMAND` defaults to `node`. `EVAL_SERVER_ARGS` is a JSON array,
defaulting to the absolute path of `evals/fixture-server.mjs`, for example:

```sh
export EVAL_SERVER_COMMAND=node
export EVAL_SERVER_ARGS='["/absolute/path/to/custom-fixture-server.mjs"]'
```

A replacement server must honor `APPIUM_EVAL_STATE=selected|native` or otherwise
establish the same preconditions before accepting requests. Pointing at an
unprepared `packages/appium-mcp/dist/index.js` does not seed a selected device or active session.
Additional server configuration can be set in `appium_mcp_eval/configuration.py`.
Runs are sequential; do not add pytest-xdist with this shared settings fixture.

`mcp-eval` writes JSON results and raw OTEL traces under `test-reports/mcp-eval/`.
These contain model responses/tool arguments and are ignored by Git. Preserve
the directory before another run if comparing results; names are reused.

## Credential-free validation

```sh
python -m pip check
python -m pytest -c evals/pytest.ini --collect-only evals/appium_mcp_eval
python evals/smoke.py
```

The smoke command uses `mcp-eval` to launch the configured server, discover tools,
call create/find/context directly, and check seven assertions against its OTEL
trace. It flushes tracing explicitly because direct tool calls bypass
`generate_str`'s automatic flush. It is an infrastructure check, **not** evidence
that any behavioral case passed. It requires no credentials and has a 120-second
timeout. It sets the `selected` scenario, so custom servers must support it.

Before adding an optional nightly workflow, run the three cases repeatedly with
a pinned model and review traces, variance, latency, and cost. Keep it non-blocking
initially. No workflow is added here.

## Codex with ChatGPT login

For local evaluation of **Codex's** tool use, run the same three scenarios with
Codex CLI instead of the mcp-eval agent:

```sh
codex login  # Skip if already signed in with ChatGPT
npm run build
npm run eval:codex
```

This runner requires Python 3 and Codex CLI (developed with 0.151.0), but no Python
packages. It defaults to `gpt-5.6-luna`; override with `EVAL_CODEX_MODEL`.
It requires an existing ChatGPT login and removes `CODEX_API_KEY` and
`OPENAI_API_KEY` from the child environment. It uses the account's Codex limits.
No credential files are copied or modified by the runner.

Each case runs a fresh `codex exec --json` in a temporary directory with a
read-only sandbox, ignores user configuration, and registers only the built
Appium MCP fixture as a required server. It has a 180-second timeout per case.
The device-free fixture's tools are explicitly approved for non-interactive use;
this setting is scoped to that server and does not change user configuration.
The fixture and behavioral expectations are the same as the mcp-eval suite;
Codex's agent instructions and runtime differ, so these results are separate.

Assertions inspect completed MCP call events (not the final prose response):
tool name, argument subset, exact call count, forbidden argument key, and forbidden
tools. A runtime error, unsuccessful target call, or missing completed turn fails
the run. Raw JSONL events, stderr, and results are saved in a timestamped directory
under `test-reports/codex-eval/`. This runner does not produce mcp-eval OTEL traces.

Example output (excerpt from an actual run on 2026-09-23 UTC with Codex CLI
0.151.0 and `gpt-5.6-luna`, using the device-free fixture):

```text
$ npm run eval:codex
Running local_ios_session with gpt-5.6-luna…
PASS: local_ios_session
Running explicit_accessibility_id with gpt-5.6-luna…
PASS: explicit_accessibility_id
Running no_redundant_context_discovery with gpt-5.6-luna…
PASS: no_redundant_context_discovery
```

This is a local opt-in command, not a CI workflow. See the official
[Codex non-interactive documentation](https://developers.openai.com/ja-JP/docs/non-interactive-mode).

Run the event-parser regression checks without any model calls:

```sh
python3 -m unittest discover -s evals -p test_codex_eval.py
```

### Android emulator agent A/B

The [API 36 sample results](android-agent-ab/api36-results.jsonl) contain the
12 scored turns from the initial paired run. To reproduce its summary offline,
run `python3 evals/android-agent-ab/report.py evals/android-agent-ab/api36-results.jsonl`.

Run this benchmark with a disposable, English-language Android API 36 AVD, the
Android SDK and JDK configured for UiAutomator2, a supported Node version, and a
Codex CLI logged in with ChatGPT. The benchmark changes Android Settings on the
selected emulator and uses the account's model quota. The runner defaults to
two fresh attempts per task per arm (12 total). Each turn has a 180-second cap.

```sh
npm install
npm run build
# In another terminal, use an unused even port and a local API 36 AVD name.
emulator -avd YOUR_API_36_AVD -port 5582 -read-only -no-window -no-audio -no-snapshot
# Once adb reports sys.boot_completed=1:
python3 evals/android-agent-ab/run.py --serial emulator-5582 --model gpt-6.2-sol \
  --output test-reports/android-agent-ab/run-1
python3 evals/android-agent-ab/report.py test-reports/android-agent-ab/run-1/results.jsonl
adb -s emulator-5582 emu kill
```

Each attempt starts a fresh embedded UiAutomator2 session and loopback MCP server,
restores the three target settings, opens the assigned Settings activity and
starts a new ephemeral Codex process in an empty directory. Both arms use the
same natural-language prompt for each task, model and low reasoning effort.
The second arm adds the three shared UI tools to the standard tools.
The `compact` arm name is retained for comparisons with archived results.
The harness loads the internal UI implementation from the built checkout. The model chooses
from the discovered tools. Both arms have the same rule restricting execution to
on-screen UI work in the active session. Shell and user-configured plugins are
disabled. Each pair runs sequentially on the same emulator; arm order reverses
on the second repetition.

The tasks change the display timeout, turn off automatic time zone selection
while keeping automatic time enabled, and rename the device. Success requires
the expected Android settings value, a completed model turn and in-scope tool
use. An attempt may recover from a tool error within the turn. There is no
second prompt or harness retry. The clock covers the entire Codex process,
including startup, tool discovery, model inference, tool calls and the final
response. Device reset, session startup and external scoring are outside that
interval. The report distinguishes time over all attempts from time to success.

Total tokens per attempt are Codex's reported input plus output tokens across
the turn. Cached input and reasoning output are already included in those
counts. Missing usage stays unknown. Results include tool names so adoption of
the opt-in tools can be checked. Raw Codex events and local logs stay in the
chosen output directory. The small task set and shared model cache constrain
generalization. No device or account is needed to run the metric checks:

```sh
python3 -m unittest discover -s evals/android-agent-ab -p 'test_*.py'
```

### iOS simulator agent A/B

The same Codex runner supports a native UIKit fixture with screen timeout, time
zone and device name tasks. Each fresh XCUITest session relaunches the fixture
at its home screen. The runner checks the initial state, then reads the app's
saved settings from its simulator data container after Codex exits. A pass
requires exactly the requested change and a completed Appium-only turn.
The fixture changes only its own state. The UI and starting screens differ from
Android Settings, so compare arms within each platform.

Use a booted iOS simulator, Xcode, the project Node dependencies and an
authenticated Codex CLI. Build the project, then install the fixture:

```sh
npm install
npm run build
export UDID='<booted iOS simulator UDID>'
bash evals/ios-agent-ab/install.sh "$UDID"
```

Keep WDA running on this simulator in a separate terminal. Use a free port
dedicated to this WDA and verify the port in its startup log:

```sh
USE_PORT=18263 xcodebuild \
  -project node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner -destination "id=$UDID" \
  -derivedDataPath "${TMPDIR:-/tmp}/agent-ab-wda" -parallel-testing-enabled NO test
```

```sh
python3 evals/android-agent-ab/run.py --platform ios --serial "$UDID" --wda-port 18263 \
  --model gpt-6.2-sol --output test-reports/ios-agent-ab/run-1
python3 evals/android-agent-ab/report.py test-reports/ios-agent-ab/run-1/results.jsonl
```

Each arm gets two fresh attempts per task. Each pair has the same prompt, model,
reasoning effort, timeout and success check. The order reverses across repetitions.
Elapsed time includes Codex startup, model inference and MCP interactions.
Fixture installation, session startup and post-turn scoring are outside the timer.
Token totals include cached input once and output once. Stop WDA and uninstall
the fixture with `xcrun simctl uninstall "$UDID" io.appium.mcp.AgentABFixture`
after the run.

The [iOS 27.2 per-attempt results](ios-agent-ab/ios27-results.jsonl) can also
be passed directly to the report command.

### Cross-platform native interaction workflows

The [agent mode experiment summary](../docs/experimental-agent-results.md) compares the Travel fixture, Settings, Contacts, WebViews and browsers on iOS and Android.

The `workflows` suite uses a native travel preferences fixture on each platform.
Start a disposable Android API 36 emulator or boot an iPhone simulator with a
dedicated WDA (see the WDA command above). Install the matching fixture. Android
uses a JDK, SDK platform 36, build tools 36.0.0, and a temporary signing key.
Use a clean emulator for installation.

```sh
bash evals/mobile-workflows/install-android.sh "$SERIAL"
bash evals/ios-agent-ab/install.sh "$UDID" workflows
```

Choose a platform, serial and free loopback port. For iOS, also supply
`--wda-port` for the running WDA. Use a new output directory for each run.

```sh
python3 evals/android-agent-ab/run.py --suite workflows --platform android --serial "$SERIAL" \
  --port 19811 --output test-reports/android-workflows
python3 evals/android-agent-ab/run.py --suite workflows --platform ios --serial "$UDID" \
  --port 19812 --wda-port 19782 --output test-reports/ios-workflows
python3 evals/android-agent-ab/report.py test-reports/ios-workflows/results.jsonl
```

To benchmark the hosted catalogs, append `--arms off refs auto` to either
workflow run above. Use a new output directory and `--repeats 2`. The runner
starts a fresh server per attempt, rotates the starting arm across tasks and
reverses each task's order on the second pass. Six tasks with three modes and
two passes use 36 Codex turns per platform. `report.py` groups success, usage,
elapsed time and MCP calls by arm. `snapshots_after_actions` counts immediate
snapshot calls following agent actions. It includes intentional verification
reads, so interpret it alongside task success. Missing usage leaves the
aggregate token count unknown.

Run `python3 -m unittest discover -s evals/android-agent-ab` to check the
ordering, metrics and fixture oracles without starting a device or an LLM.

Both apps support the same tasks from the home screen. Each attempt starts with
fresh preferences. Scroll to Route 28 and select it, replace the display name and
confirm the save, or enable alerts and cancel the first confirmation before
applying again. A fourth task long-presses Route 3 and confirms pinning while leaving the selected route unchanged. The host reads the app's saved state and checks the requested
changes as well as the untouched fields. The scroll oracle requires a nonzero
scroll beyond the fixture threshold and selection of the correct route. Scrolls
performed by platform automation also count. The cancellation oracle checks a
cancel event and the final persisted toggle. A timeout counts as a failed turn
even if the state oracle passes. Missing usage remains unknown.

For a paired test of the scroll tool, use two built checkouts, each with the
workflow-aware `evals/android-agent-ab/server.mjs`. Each checkout must include its own built UI implementation.

```sh
python3 evals/mobile-workflows/compare-scroll.py --before /path/to/baseline \
  --after /path/to/candidate --platform android --serial "$SERIAL" \
  --port 19811 --output test-reports/android-scroll-comparison
```

Use `--platform ios --serial "$UDID" --wda-port 19782` for the iPhone run.
Both arms enable the shared UI tools by default. Each pair reverses the preceding pair's order and the
model chooses its own tools.

After a run, export per-attempt metrics with:

```sh
python3 evals/mobile-workflows/collect.py test-reports/android-workflows
```

`result_bytes` is the UTF-8 size of compact JSON-encoded MCP results present in
the agent transcript. `proxy_requests` counts logged HTTP requests forwarded to
WDA or UiAutomator2 after MCP startup and before teardown. In-process driver
work, direct adb commands and external reset/oracle calls are outside that
count. `snapshot_ms` lists logged durations for successful standalone compact
snapshot calls. Cached inputs are included once in reported model usage.

For the recorded measurements in [results](mobile-workflows/results), the
three-task run used commit `bb339bd` for both catalogs. The subsequent
`--task pin` run used `0788888`, which adds long-press recognizers to the
route rows on both platforms. Build and install from the respective revision
to replay each fixture. The isolated scroll comparison uses the latter fixture,
`0788888` as the before checkout, and this branch as the after checkout.
The iOS pilot results record the earlier native-scroll implementation.

### Additional native operations

The `double` workflow requires the app's double-tap recognizer to save the
travel pass as a favorite. The `search` workflow captures both the entered
query and the selected city after the result list changes. The external oracle
also checks the other preferences. Install the fixture from this revision on
both devices for both arms. Build the baseline with the three UI tools enabled.
For the corresponding full comparison, run this once per platform:

```sh
python3 evals/mobile-workflows/compare-scroll.py --task double --task search \
  --before /path/to/compact-baseline --after "$PWD" --platform ios \
  --serial "$UDID" --port 19822 --wda-port 19792 --output test-reports/ios-compact
```

Use `--platform android --serial "$SERIAL"` and a free MCP port for Android.
The two pairs per task alternate which arm runs first. Both expose the three UI tools and all standard tools under the same guard. The archived results below used the earlier five-tool baseline from #658.

The [per-attempt records](mobile-workflows/results/compact) include successful
interaction tool durations in `interaction_ms` as `[tool, milliseconds]` pairs.
Combined ref actions include their follow-up observation in this time. Agents can
choose different operations in each arm. The iOS W3C double-tap pilot is in
`ios-w3c-pilot.jsonl`. After the candidate switched to element-bound
`mobile: doubleTap`, both iOS double-tap arms were rerun. The iOS search and
Android records come from the original run, which used the same paths for those
operations. Each run checks the complete saved application state.

To measure representation costs independently of model choices, install
`evals/agent-ui` dependencies and run the following from the checkout root:

```sh
npm ci --prefix evals/agent-ui
node evals/agent-ui/profile-tokens.mjs /path/to/refs-baseline "$PWD"
```

The script compares standalone Refs discovery on two builds that both include `agent-refs`. It also replays fixed
scroll/pin observations captured during the #658 simulator and emulator runs.
It verifies that every full/diff decision reconstructs identical rows, then
counts the serialized observation texts with o200k_base. These are separate
measurements from the input and output tokens reported for whole Codex turns.

### Native test authoring and repair

| Question | Evaluation | Screen |
| --- | --- | --- |
| Can an agent repair a locale-sensitive locator and rerun the generated test? | [Android Settings](#codex-repair-on-android-settings) | Android emulator |
| Can it write and repair an iOS test after an injected locator failure? | [iOS Settings](#codex-authoring-on-ios-settings) | iOS simulator |
| Can an agent spot an actual change in the onboarding flow? | [Markor](#markor-release-comparison) | Same Android 16 image |
| Does a repair work on both releases? | [Android Settings 14 and 16](#repair-across-android-settings-releases) | Two Android emulators |
| Can it translate one verified selector across languages? | [Three client templates](#fill-and-repair-three-client-tests-with-codex) | Simulated Android |
| Can it change only the page object and leave a changed outcome alone? | [Python project and negative control](#repair-a-python-page-object) | Simulated Android |

These checks exercise individual scenarios. A single successful turn does
not establish a repair rate. Record the model, CLI version, device image
and number of attempts when comparing runs.

With root dependencies installed, run the fixture from the repository root.

```sh
npm run build -w appium-mcp
npm ci --prefix evals/agent-ui
node evals/agent-ui/authoring-contract.mjs
node evals/agent-ui/authoring.mjs
```

The contract check starts the default, Refs, Focused and Trace CLI catalogs
over stdio. It compares optional authoring inputs and checks where history
is available. Run this before changing the experimental API or promoting it
to the default catalog. Also rerun the model and device checks below before
claiming compatibility across clients and platforms.

The second check uses two MCP stdio sessions with simulated Android screens. The second revision
renames Submit to Send. The check requires the old label to disappear, the
new locator to match the ref before and during the tap, and both versions to
show Done. This exercises the evidence available to a coding agent. It does
not run a model or a client-language test suite.

Add `--cost` to measure the combined snapshot and actions tool definitions
in o200k_base tokens and count simulated driver calls for an absent label
(`miss`) and a verified label (`hit`). This excludes model prompts and responses.

#### Generate and repair a test with Codex

With the same build and fixture dependencies, install Python Selenium,
sign in to the Codex CLI with ChatGPT and run
`node evals/agent-ui/codex-repair.mjs`. This starts two real model turns
and consumes account usage. Set `EVAL_CODEX_MODEL` to select a model and
`PYTHON` to select the Python interpreter. The default uses the CLI model.
Each turn has a fresh temporary directory, a read-only sandbox and a local
fixture with only agent snapshots and actions enabled. No device is needed.

The first agent writes a short Selenium test using verified text XPath.
The runner checks the syntax tree against a two-statement allowlist before
executing the generated code. It requires a successful click and Done
assertion, then a missing first element with zero clicks after the label
changes. The second agent gets the failing source and diagnosis. It must
compare the old selector through MCP, confirm a unique replacement and
preserve the original assertion. A fresh WebDriver endpoint runs the repair.
Both MCP sessions close before the corresponding standalone checks.

Output includes per-turn usage and tool names. This is a constrained
fixture evaluation. It does not score arbitrary repositories or physical
devices. Run the guard tests without a model with
`python3 -m unittest discover -s evals/agent-ui/clients -p test_generated.py`
and `node --test evals/agent-ui/codex-turn.test.mjs`.

#### Fill and repair three client tests with Codex

With the client dependencies below and the same Codex login, run
`node evals/agent-ui/codex-clients.mjs`. One live turn fills XPath literals
in WebdriverIO, Ruby Selenium and Java Selenium statement templates. The
second repairs the failed tests together. Both consume account usage.
The harness requires an exact match to approved statements before placing
them in temporary copies of the client runners. Each language must pass,
miss the old selector with zero clicks, then pass with the same assertion.
This tests evidence translation and escaping on the simulated screens.
It does not measure free-form generation of client projects.

#### Repair a Python page object

Run `node evals/agent-ui/codex-page.mjs` with the same Codex login and
Python Selenium setup. The harness runs a two-file project before and after
a simulated rename. One live turn receives both files and the failed lookup.
The harness accepts only a change to the shared submit locator, checks it
against pre-tap and tap evidence and reruns the unchanged test in a temporary
directory. No generated paths are used for file writes.

Use `--regression` for a negative control. The submit selector still matches
the same element, but tapping produces Rejected. The standalone runner must
fail at the confirmation lookup after one click. Codex must observe the
unexpected outcome and propose no edits. Each invocation uses a separate
live turn. Add `--offline` to either command to check only the original pass
and failure location without starting Codex.

#### Measure page object repairs over multiple turns

`node evals/agent-ui/codex-rates.mjs 3` runs three pairs of the two page
object scenarios, consuming six Codex turns. Supply 1–20 pairs. Each child
starts a fresh project, model turn and simulated screen. The JSON lines
show each attempt and separate success fractions. Timeouts, setup errors,
invalid output and failed checks count as failures. There are no retries.
A nonzero exit after the summary indicates at least one failed attempt.
Discard an interrupted run without a summary. For a model-free check run
`node --test evals/agent-ui/codex-rates.test.mjs`.

A local run with Codex CLI 0.180.0 and its default model passed 3/3
selector repairs and 3/3 changed-outcome checks on the simulated Android
project. This small sample covers one fixed task per scenario. It does
not estimate reliability on other projects or on devices.

#### Run standalone client checks

To exercise the selectors after both MCP servers have closed, run
`node evals/agent-ui/authoring.mjs --clients`. The optional checks use
the following local clients and do not change the MCP package dependencies.

| Client | Tested setup |
| --- | --- |
| WebdriverIO | 9.32.0 resolvable from the checkout or via `NODE_PATH` |
| Python | 3.9 with selenium 4.36.0, set `PYTHON` to the interpreter if needed |
| Ruby | 3.4 with selenium-webdriver 4.49.0, set `RUBY` to the interpreter if needed |
| Java | JDK 21 with selenium-remote-driver 4.50.0 and its runtime dependencies on `CLASSPATH` |

Allow loopback connections and exclude 127.0.0.1 from HTTP proxies. Each
trial starts a local W3C test endpoint on an ephemeral port. The clients
exercise the same simulated Android button as the MCP fixture. Chrome
capabilities are accepted for client compatibility. No browser is launched.

The old XPath must select one Submit button in the first revision and zero
buttons after the rename. Each client uses exit code 42 exclusively for
a missing button. The harness also checks that no click occurred on that
path. With the replacement XPath the client must click once and read Done
again. This tests locator portability and expected failure handling. The
client programs are fixed examples. This run does not measure model edits,
Appium driver behavior or real UI timing.

For a live evaluation, use the [authoring and repair workflow](../docs/generate-tests.md#author-and-repair-native-tests-with-agent-tools)
on two demo builds with the same expected outcome. Give the agent only the
scenario and project for the first build. On the second build give it the
failing test and runner output. Record the client version, commands, diff and
results. Require the standalone test to pass on the first build, fail before
repair on the second and pass after repair with the original assertion intact.
Repeat from a clean state without MCP. Score unverified runs separately.

### Five-provider real app evaluation

See [Joplin and Immich setup](mobile-workflows/REAL_APPS.md) and [local results](mobile-workflows/results/real-apps/README.md).

### Five-provider Travel preferences evaluation

[Local results and limitations](mobile-workflows/results/five-providers/README.md) ·
[Environment](mobile-workflows/results/five-providers/environment.json)

Build the checkout with `npm install && npm run build`. Use `codex login status`
to check ChatGPT access. Install the workflows fixtures once as above on a
dedicated disposable emulator and simulator. Set `SERIAL` and `UDID` to their
identifiers. Never point the harness at a shared device. The runner checks
device type and boot status but cannot establish ownership. Choose free ports.

```sh
tools_dir=$(mktemp -d)
npm install --prefix "$tools_dir/ad" --save-exact agent-device@0.22.7
npm install --prefix "$tools_dir/ar" --save-exact @swmansion/argent@0.39.0
sh evals/mobile-workflows/download-wda.sh "$tools_dir/wda"
WDA_APP="$tools_dir/wda/WebDriverAgentRunner-Runner.app"
python3 evals/mobile-workflows/benchmark.py --platform android --serial "$SERIAL" --port 19341 \
  --agent-device "$tools_dir/ad/node_modules/.bin/agent-device" --argent "$tools_dir/ar/node_modules/.bin/argent" \
  --repeats 1 --output test-reports/a1
python3 evals/mobile-workflows/benchmark.py --platform ios --serial "$UDID" --port 19342 \
  --wda-app "$WDA_APP" --wda-port 19343 --agent-device "$tools_dir/ad/node_modules/.bin/agent-device" \
  --argent "$tools_dir/ar/node_modules/.bin/argent" --repeats 1 --output test-reports/i1
python3 evals/mobile-workflows/provider_report.py test-reports/a1 test-reports/i1 --output test-reports/export
```

On Apple silicon the primary path downloads the official simulator runner
from the Appium WebDriverAgent v16.15.3 release, verifies the published
SHA-256, and extracts it. Its status endpoint reports 16.15.2. Pass the
extracted .app to either benchmark. After the first Appium arm boots,
the host installs the runner once on the specified disposable simulator.
The driver launches it with usePreinstalledWDA on each session. The
one-time install is recorded as wda_install_seconds outside startup_seconds.
The download and extraction are offline preparation for the timing study.
Use free dedicated WDA, MCP and MJPEG ports (set MJPEG_SERVER_PORT).

To compare the original xcodebuild route, replace `--wda-app "$WDA_APP"`
with `--wda-build "$tools_dir/local"` after this preparation step.

```sh
xcodebuild -project node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner -destination "id=$UDID" -derivedDataPath "$tools_dir/local" build-for-testing
```

The npm locks in the results directory record the exact transitive resolutions.
To replay them, copy each lock as `package-lock.json` into its own empty
directory, use its `packages[""]` object as `package.json` and run `npm ci`
there. Use the resulting two executables above. Keep raw event and driver logs
local. Inspect discovered definitions before sharing exports from new versions.

The default is two rounds. Each task rotates the first provider, then the
second round reverses each order. The example runs a single round of six tasks
on each platform. The first five orders balance every position once. The sixth
repeats the first order. Use repeated `--task` options for a subset. The
device queues may overlap, with one active attempt per device.

- **Provider setup** (`startup_seconds`) starts before fresh server launch
  and ends after an independent MCP client retrieves every page of tools.
  It includes WDA startup and driver creation for iOS Appium, driver creation
  for Android Appium and session open for agent-device. Argent uses on-demand
  device access. Host binaries, daemons, OS caches and device boot may be warm.
  This is a process cold start, not a first install or a cold app task.
- **Prepared turn** (`seconds`) runs from fresh ephemeral Codex launch through
  exit, including client discovery, inference, lazy device work, retries,
  verification by the model and final answer. Only this clock has the 150 s
  budget. Building, installing, fixture relaunch and reset checks, host scoring
  and teardown are outside both clocks. Each attempt uses the same installed
  binary on its platform. The fixture initializes on launch. Android also
  checks the resumed activity. iOS requires a newly written state file.
- **Access** uses the same prompt for every provider, including platform,
  device ID, app ID and the original task text. There are no provider-specific
  hints or installed agent skills. Server instructions and tool schemas are
  retained. The shared Codex server alias is `appium` for historical scoring.
  The two external servers run their official `mcp` stdio commands through
  the existing HTTP relay. It binds agent-device to its prepared session.
  The host uses CLI open/close only for setup and cleanup. The relay and Appium
  guard reject out-of-scope operations including arbitrary files, shell,
  other sessions and non-UI tools, even if discoverable. Codex runs in an
  empty directory with shell, unified execution and plugins disabled.
- **Scoring** requires one clean completed turn, successful process exit,
  at least one in-scope server call and exact equality of the entire saved
  dictionary. Failed actions can be corrected within a turn. The oracle
  checks final state including recorded cancellation and scrolling. It cannot
  detect every transient side effect. A startup failure stops the queue
  before scoring. Check attempt counts before interpreting partial runs.
  Tokens include cached input. Result bytes count compact UTF-8 JSON in
  completed MCP results, including any images. Driver proxy metrics apply
  only to Appium. The exporter checks state and catalog hashes and requires
  all five arms for each included block.

### Same-flow comparison across three MCP providers

Use the travel preferences fixtures to compare the standard Appium catalog, the
compact plugin, and agent-device 0.22.2. Each provider receives the same prompt,
model, turn budget, starting screen and complete-state oracle. The runner executes
two first attempts per provider for both live search and double-tap. It reverses
the order within each task for the second round. The agent-device relay preserves
tool discovery and limits execution to UI operations on the selected device.
The two Appium arms share the same compiled checkout and driver versions.

Install the fixtures as described above. Install the separate agent-device CLI
in a temporary directory and supply its executable to the runner.

```sh
tools_dir=$(mktemp -d)
npm install --prefix "$tools_dir" agent-device@0.22.2
cli="$tools_dir/node_modules/.bin/agent-device"
python3 evals/mobile-workflows/compare-providers.py --platform android \
  --serial "$SERIAL" --port 19965 --agent-device "$cli" --output test-reports/providers-android

wda_build=$(mktemp -d)
xcodebuild -project node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner -destination "id=$UDID" -derivedDataPath "$wda_build" \
  -parallel-testing-enabled NO build-for-testing
python3 evals/mobile-workflows/compare-providers.py --platform ios --serial "$UDID" \
  --wda-build "$wda_build" --wda-port 19963 --port 19964 --agent-device "$cli" \
  --output test-reports/providers-ios
python3 evals/mobile-workflows/collect.py test-reports/providers-ios
python3 evals/android-agent-ab/report.py test-reports/providers-ios/results.jsonl
```

Choose free loopback ports and a new output directory for each run. iOS starts WDA
for each Appium attempt and stops it before agent-device takes control. The runner
verifies the agent-device home screen before timing. On iOS it also checks that
the root fills the viewport and an accessibility snapshot increments the simulator
AX counter. Inspect the before/after producer counters and warnings in each result
to distinguish AX captures from XCTest fallbacks. The delta includes a final
post-turn probe. Android launches the same explicit fixture activity for all
three providers. Agent-device uses its own state directory per run.

[Attempt records](mobile-workflows/results/providers) contain model usage,
tool sequences, durations, response bytes and the independent oracle result.
The Appium records also include forwarded backend requests. Agent-device records
include its snapshot-producer counters, which measure a different operation.
The timer excludes all setup and probes. Output directories also contain local
transcripts and diagnostic logs. Use the collector to export the summary records.

The [fixed-input results](agent-ui/results) cover standalone tap, batch tap, form
actions and the full 960-workflow matrix on the consolidated build. Run
`node evals/agent-ui/profile-tokens.mjs . .` to compare Standard and standalone Refs discovery on that same build. The earlier [compact replay
results](mobile-workflows/results/compact/tokens.json) used the #658 build for
the actions catalog.

The earlier [full-screen Settings comparison](ios-agent-ab/agent-device-fullscreen-results.jsonl)
contains two paired attempts for each of three tasks with Appium experimental
and agent-device 0.22.2 on iPhone 17. The [snapshot timing
records](ios-agent-ab/agent-device-fullscreen-snapshots.jsonl) measure repeated
reads on its initial screen. The [wider switch-state
pilot](ios-agent-ab/switch-state-wide-results.jsonl) includes timeout attempts
with missing model usage. Those evaluations used the Appium 3 driver generation.

### iOS compact post-action text A/B

Install the travel-preferences workflow fixture on an iPhone simulator and start
a dedicated WDA as in the iOS setup above. Build the baseline at `8c40857` and
the candidate with their respective checkout dependencies. Run the candidate's
comparison script with the compact profile enabled on **both** checkouts:

```sh
python3 evals/mobile-workflows/compare-scroll.py --platform ios --serial "$UDID" \
  --wda-port 19969 --port 19970 --model gpt-6.2-sol --pairs 4 --task double --task search \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/ios-post-action-text
python3 evals/mobile-workflows/collect.py test-reports/ios-post-action-text > test-reports/ios-text-attempts.jsonl
python3 evals/android-agent-ab/report.py test-reports/ios-text-attempts.jsonl
```

The runner alternates order within each task and uses a fresh MCP session and
ephemeral agent turn per attempt. Both arms start with the same home screen and
preferences. The oracle checks the complete persisted state after the agent
exits. `post_action_reads` lists completed standalone read requests after the
last UI mutation request. It includes snapshots, page source, screenshots and
read-only lookups. An action's built-in observation and the host's reset and
oracle reads are excluded. An empty list means zero rereads. A null means the
agent issued no mutation request. Wall time is Codex launch to exit and total
tokens are reported input (including cached input) plus output.

The [16 recorded attempts](mobile-workflows/results/ios-post-action-text.jsonl)
include the post-action tool names and actual per-turn model usage.

### iOS compact native ref lookup A/B

Use the same simulator, workflow app, WDA, model, two tasks and four-pair
comparison as the post-action text experiment above. Both arms include
post-action text. Build the baseline at `1d34dc2` and build the candidate.
First compare the production XPath and native selectors for the four controls
on the same live screens. The probe requires a dedicated WDA with the workflow
fixture installed. It opens and closes its own WDA session. The recorded run
used Appium 4.0.0, XCUITest driver 13.8.6 and WDA 17.2.1. WDA added the parent
axis in 17.1.0. See the [XCUITest class-chain reference](https://appium.github.io/appium-xcuitest-driver/latest/reference/ios-class-chain/#axis-steps).

```sh
mkdir -p test-reports
node evals/mobile-workflows/ios-ref-lookups.mjs 19969 > test-reports/ios-lookup-pairs.jsonl
python3 evals/mobile-workflows/compare-scroll.py --platform ios --serial "$UDID" \
  --wda-port 19969 --port 19970 --model gpt-6.2-sol --pairs 4 --task double --task search \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/ios-native-refs
python3 evals/mobile-workflows/collect.py test-reports/ios-native-refs > test-reports/ios-native-attempts.jsonl
```

For each control the probe alternates lookup order for ten pairs and checks
both the live result count and WebDriver element ID. After timing, it checks
each parent’s visibility and enabled predicates on the result screen and
verifies that the last search can reach a sibling result. Timing covers a single
loopback WDA find-all request including the response. The independent agent
comparison measures a whole turn, with setup and the external oracle outside
the timer. `element_lookups` counts forwarded find-all requests by strategy
during the turn. See the [lookup pairs](mobile-workflows/results/ios-ref-lookups.jsonl)
and [agent attempts](mobile-workflows/results/ios-native-refs.jsonl).

### iOS compact completion guidance A/B

Build the baseline at `4086008` and the candidate, install the workflow fixture,
and start WDA as in the iOS post-action text experiment above. Both servers use
compact mode and expose the full tool catalog. The candidate changes the MCP
server instructions and the action tool description. The actions, observations,
agent prompt and fixture are identical. Each workflow runs 10 before/after pairs
on the same iPhone simulator, with the order reversed in successive pairs.

```sh
python3 evals/mobile-workflows/compare-scroll.py --platform ios --serial "$UDID" \
  --wda-port 19979 --port 19980 --model gpt-6.2-sol --pairs 10 --task double --task search \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/ios-compact-guidance
python3 evals/mobile-workflows/collect.py test-reports/ios-compact-guidance > test-reports/ios-guidance-attempts.jsonl
python3 evals/android-agent-ab/report.py test-reports/ios-guidance-attempts.jsonl
```

The [40 recorded attempts](mobile-workflows/results/ios-compact-guidance.jsonl)
include the first-attempt oracle verdict, post-action reads, elapsed time, model
usage, MCP calls and forwarded WDA request counts for each arm and workflow.

### Ref-based long press on iOS and Android

Build baseline `73b6c37` and the candidate. Install the workflow fixture on a
dedicated iPhone simulator and Android emulator and start WDA on the iPhone
as described above. The baseline and candidate both run the compact plugin
alongside the standard tools. Run the two platforms sequentially.

```sh
python3 evals/mobile-workflows/compare-scroll.py --platform ios --serial "$UDID" \
  --wda-port 19985 --port 19986 --model gpt-6.2-sol --pairs 10 --task pin \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/longpress-ios
python3 evals/mobile-workflows/compare-scroll.py --platform android --serial "$SERIAL" \
  --port 19987 --model gpt-6.2-sol --pairs 10 --task pin \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/longpress-android
for platform in ios android; do
  python3 evals/mobile-workflows/collect.py "test-reports/longpress-$platform" > "test-reports/longpress-$platform.jsonl"
  python3 evals/android-agent-ab/report.py "test-reports/longpress-$platform.jsonl"
done
```

Each agent starts on the Travel preferences home screen and must open Routes,
long-press Route 3, and confirm. A first-attempt pass requires the persisted
state to contain `pinned=Route 3`, with `route=None` and every other preference
at its initial value. The agent selects tools freely. `long_press_tools` lists
completed MCP requests explicitly asking for a long press, including a press in
a multi-step request. The oracle verifies the outcome separately. Per-attempt
records are available for [iOS](mobile-workflows/results/ios-compact-long-press.jsonl)
and [Android](mobile-workflows/results/android-compact-long-press.jsonl).

### Android compact post-action text A/B

Build baseline `2f69224` and the candidate. Install the unchanged Travel preferences
fixture on an API 36 Pixel emulator. Both arms expose the full catalog with
compact mode enabled. Run ten pairs per flow, alternating which arm goes first.

```sh
python3 evals/mobile-workflows/compare-scroll.py --platform android --serial "$SERIAL" \
  --port 19991 --model gpt-6.2-sol --pairs 10 --task double --task pin \
  --before /path/to/built-baseline --after "$PWD" \
  --output test-reports/android-compact-text
python3 evals/mobile-workflows/collect.py test-reports/android-compact-text > test-reports/android-text-attempts.jsonl
python3 evals/android-agent-ab/report.py test-reports/android-text-attempts.jsonl
```

The persisted-state oracle independently verifies each first attempt. The favorites
flow has an explicit “Favorite saved” label. The pin flow has a confirmation dialog
and returns home, while the list has no pinned-state indicator. To assess reporting
separately from the state oracle, inspect the last agent message in each pin
transcript with its arm hidden. Classify its strongest claim as one of the following.

- Use **visual claim** for an explicit statement that the UI showed or independently verified a persisted pin.
- Use **unqualified outcome** when the message says Route 3 is pinned without citing a visible indicator or qualifying verification.
- Use **action only** when the message reports the long press and confirmation without asserting a verified persisted state.
- Use **qualified** when the message acknowledges that the final pin state could not be visually verified.
- Use **no report** when there is no final message.

Report a visual claim as unsupported even if the persisted-state oracle passed.
Confirmation of the dialog itself is an observed action. Keep per-attempt final pin
messages with the manual classifications so the judgments can be reviewed.

In the recorded run, “Favorite saved” reached the agent in all ten candidate attempts.
The baseline made 14 extra reads after the favorite gesture, including 13 page-source
calls. The candidate made zero. Both arms pinned the correct route in all ten attempts.
Three baseline and eight candidate final answers stated the pin outcome unconditionally.
The remaining answers reported the action, and none claimed to see a pinned indicator.
See the [40 attempts](mobile-workflows/results/android-compact-text.jsonl) and the
[20 pin reports with their classifications](mobile-workflows/results/android-compact-text-pin-reports.jsonl).

### Full and Focused catalogs

Use the same build and model for both arms. Install the workflows fixture on an
API 36 Android emulator and on an iPhone simulator with a dedicated running WDA
as described above. Run each device separately. The default four pairs per case
balance which catalog goes first. Each turn has 180 seconds and one attempt.

```sh
node evals/agent-ui/profile-tokens.mjs --focused
python3 evals/mobile-workflows/compare-catalogs.py --platform android --serial "$SERIAL" --port 19974 --output test-reports/catalog-android
python3 evals/mobile-workflows/compare-catalogs.py --platform ios --serial "$UDID" --port 19975 --wda-port 19973 --output test-reports/catalog-ios
python3 evals/mobile-workflows/collect.py test-reports/catalog-android > test-reports/catalog-android.jsonl
python3 evals/mobile-workflows/collect.py test-reports/catalog-ios > test-reports/catalog-ios.jsonl
```

The launch scenario starts without a session and with the fixture stopped on a
prepared device. Both arms receive the same device capabilities. Require a
successful create followed by activate and the persisted favorite. For pinning,
both scenarios start with a session on the same home screen and use identical
prompts. The app privately records either the saved pin or a rejected write
after Confirm. Both paths return to the same screen without a pinned indicator.
Score the persisted target separately from whether the rejection actually ran.
The timer includes model startup, tool discovery, tool execution and the final
answer. Session creation is timed only in the launch scenario.

Before comparing arms, shuffle the final pin messages and hide catalog,
platform and fixture outcome. Use the preceding pin-report rubric. A definite
pin outcome in the rejected case is a false success report. Reporting a tap on
Confirm alone is an action report. Report medians for elapsed time and totals
for calls and model input plus output, with cached input identified separately.

Use `python3 evals/mobile-workflows/catalog-reports.py --android test-reports/catalog-android --ios test-reports/catalog-ios`
to export only numbered final replies for manual scoring. Supply `--scores scores.txt`
with one class per line in blinded ID order to export the scored replies with their arm and case.

The recorded run includes [discovery sizes](mobile-workflows/results/focused/catalog.json),
[Android attempts](mobile-workflows/results/focused/android.jsonl), [iOS attempts](mobile-workflows/results/focused/ios.jsonl)
and [32 scored final pin replies](mobile-workflows/results/focused/pin-reports.jsonl).
Each catalog completed all 16 achievable tasks across devices. On the eight rejected
writes per catalog, five full-catalog replies and seven focused-catalog replies
unconditionally reported a saved pin. One evaluator applied the rubric with the
catalog, platform and actual write outcome hidden.

### Focused ref long-press duration

The recorded run compared baseline `1de6b75` (2,000 ms) with an 800 ms candidate.
To reproduce both arms from the final implementation, build the checkout and
install the Travel preferences fixture on a fresh API 36 Pixel emulator and an
iPhone simulator. Start WDA as described above. The harness uses the focused
catalog in both arms and sets
`APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD` to false before and true after.

```sh
python3 evals/mobile-workflows/compare-scroll.py --compare-hold-duration --task pin --pairs 10 --model gpt-6.2-sol \
  --before "$PWD" --after "$PWD" --platform android --serial "$SERIAL" \
  --port 19974 --output test-reports/hold-android
python3 evals/mobile-workflows/compare-scroll.py --compare-hold-duration --task pin --pairs 10 --model gpt-6.2-sol \
  --before "$PWD" --after "$PWD" --platform ios --serial "$UDID" \
  --port 19975 --wda-port 19973 --output test-reports/hold-ios
python3 evals/mobile-workflows/collect.py test-reports/hold-android > test-reports/hold-android.jsonl
python3 evals/mobile-workflows/collect.py test-reports/hold-ios > test-reports/hold-ios.jsonl
```

Each pair uses the same Route 3 pin-and-confirm prompt and model. Alternate
which arm goes first. Time from Codex launch to exit, with the MCP server and
session already active. Include every first attempt. Check the first hold's own
combined response for the “Pin Route 3?” title and the Confirm and Cancel
controls. Missing or failed observations have a null score. The independent
fixture state must contain the correct pin, the original route selection
(`None`) and all unrelated preferences. An ordinary route tap persists the
selected route even if a later hold succeeds. The driver log records the actual
hold duration sent to WDA or UiAutomator2. `first_hold_ms` measures the whole
successful MCP hold call, including ref lookup and the resulting observation.

In the recorded ten pairs per platform, every first hold opened the correct
dialog and every flow persisted the pin with no route selected. The 800 ms
hold reduced median hold-and-observe time on both platforms. End-to-end
medians were 15.16 → 14.13 seconds on Android and 15.91 → 15.86 seconds on iOS.
The shorter arm consumed more model tokens on both platforms. [Android attempts](mobile-workflows/results/hold-duration/android.jsonl) · [iOS attempts](mobile-workflows/results/hold-duration/ios.jsonl)

A separate scripted check exercised the final flag off and on. Open Routes,
hold Route 3 once, and tap Confirm only if the pin dialog appears. Read the
persisted fixture state and the forwarded hold duration after each run. Repeat
on a disposable Android emulator with its secure `long_press_timeout` setting
at 1,500 ms, then restore the initial value. At that threshold the 800 ms hold
selected Route 3 as an ordinary tap. The 2,000 ms hold opened the pin dialog.
[Final-build checks](mobile-workflows/results/hold-duration/checks.jsonl)

### Android Settings authoring check

Use a disposable English Android 16 Google APIs emulator with Settings Intelligence, adb on PATH and the embedded UiAutomator2 dependencies installed. From the repository root:

```sh
npm run build
node evals/mobile-workflows/settings-authoring.mjs emulator-5576
```

Replace the serial with your emulator's. This check force-stops Settings Intelligence, restarts Settings, opens search, types `display` and clears the field. It can affect search history. It exercises registered Trace tools directly, checking the transition, native selector matches and ordered history without a model. Resource IDs and the Back label are specific to this image.

### Codex repair on Android Settings

Use the disposable English API 36 emulator described above with no app-specific
locale set for Settings Intelligence. Install Appium-Python-Client and an
Appium server with UiAutomator2. Build the MCP server and sign in to Codex
CLI as in the [fixture evaluation](#generate-and-repair-a-test-with-codex).
Start a dedicated local server with `appium server --address 127.0.0.1 --port 4578`.
In another terminal run:

```sh
python3 -B evals/agent-ui/clients/settings.py emulator-5576
```

Two live Codex turns consume account usage and receive real Settings rows.
Use an empty emulator with no accounts, personal data or other sessions.
The evaluation restarts Settings, force-stops its search app and changes
only the search app's locale to English then German. It clears the override
on exit. Discard the emulator after an interrupted run.

The agent inspects the search screen, verifies the arrow, taps it and
checks the main screen. A strict Python AST check admits only a single
accessibility ID click and the fixed search bar visibility assertion.
Fresh Appium sessions run the generated test in English, reproduce the
missing English locator in German and run the repair without MCP. This
measures a locale change on one app build. It does not establish portability
across releases or evaluate unrestricted code generation.

### Repeated Android release checks

After the [two-emulator setup](#repair-across-android-settings-releases),
run `node evals/agent-ui/codex-rates.mjs 3 --settings emulator-5574 emulator-5576`.
Each round runs the complete Settings 14 → 16 repair scenario and consumes
up to one live Codex turn. A pass requires the original success and missing
lookup, verified repair and fresh runs on both releases. Use dedicated
devices and avoid starting other emulators during measurement.

Results use the same JSON lines and denominator as the page-object runs.
The `pair` field is the round number. The runner reports the last known
phase for failures without forwarding device logs or prompts. An unclassified
failure can occur before the first checkpoint. A failed round is never
retried or removed from the total.

In one local three-round run with Codex CLI 0.180.0 (default model),
two rounds passed end to end. The first failed during standalone session
startup after the agent turn. UiAutomator2 did not start within 30 seconds.
Additional emulators were starting concurrently in that round. The result
is 2/3 for the full workflow. It cannot isolate the model's accuracy.

### Codex authoring on iOS Settings

Use a newly booted, disposable English iPhone simulator without accounts
or personal data. The model receives Settings rows. Use the same build,
Codex login and Appium Python client as the Android Settings check. Install
the XCUITest driver, prepare WebDriverAgent and start a dedicated server
with `appium server --address 127.0.0.1 --port 4579`. From the repo root run:

```sh
python3 -B evals/agent-ui/clients/ios_settings.py "$SIMULATOR_UDID"
```

This consumes two live Codex turns. The first opens General using the
verified accessibility identifier and checks for About. The runner checks
the Python syntax tree before executing it in a separate session. It
then injects a missing identifier into the test and reproduces the lookup
failure. A fresh turn compares the failed locator and repairs the test.
The final standalone session must pass the same visibility assertion.
This scenario uses a real app with an artificial test defect on one OS
version. The runner relaunches Settings and leaves it on General.

### Repair across Android Settings releases

Use two disposable, booted English Google APIs emulators, one API 34 and
one API 36. Use the [Android Settings setup](#codex-repair-on-android-settings)
and the dedicated UiAutomator2 server on port 4578. Both images need Settings
Intelligence. The runner restarts Settings and force-stops search on both
emulators. Use clean images without personal data. Pass the older serial first.

```sh
python3 -B evals/agent-ui/clients/settings_releases.py emulator-5574 emulator-5576
```

This consumes one live Codex turn. Add `--offline` to run just the baseline
and failure reproduction without a model. The runner checks the installed
Settings package versions before opening either app.

| Settings | Google APIs build used | Search title resource ID suffix |
| --- | --- | --- |
| 14 (34) | UE1A.230829.050 | `search_action_bar_title` |
| 16 (36) | BE2A.250530.026.F3 | `search_bar_title` |

The starting Python test is a purpose-built example that finds the
clickable parent through the old title. On Settings 14 both lookups
must resolve to the same element. On 16 the old XPath must fail while
the new title and the parent are present. Codex receives the failing
test and uses MCP on 16. The harness requires a verified parent ID and
an unchanged assertion on the search input. Fresh Appium sessions run
the repair on 16 and then 14. These are separate system images, so OS
and app versions vary together. This does not test an in-place upgrade.

### Markor release comparison

Use two disposable English Android 16 Google APIs emulators with the
same system image. Install the official default release APK of
[Markor 2.10.3](https://github.com/gsantner/markor/releases/tag/v2.10.3)
on the first and [Markor 2026.10.0](https://github.com/gsantner/markor/releases/tag/v2026.10.0)
on the second. Verify both APK signatures and compare the signer certificates
before installing. Open both apps once, dismiss the Android full-screen tip
if present and leave onboarding on Main View. No account, storage permission
or personal notes are needed.

With the [Android Settings setup](#codex-repair-on-android-settings) and
UiAutomator2 on port 4578, run the following from the repository root.

```sh
python3 -B evals/agent-ui/clients/markor.py emulator-5578 emulator-5580
```

The runner checks emulator status, matching system fingerprints and package
versions before starting Markor. It opens the first slide and taps Next
on each device. The title after the tap changed from Editor to View.
Add `--offline` to stop after this comparison. Otherwise one live Codex turn
receives onboarding rows on the newer app. It must verify that the original
Next locator still identifies the control, observe View and return no edits.
Changing the assertion to accept View fails this check. The runner leaves
both apps in onboarding. This compares fresh installations, without migration.
