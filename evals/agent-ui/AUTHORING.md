# Native test authoring and repair

Run commands from the repository root. See [installation](../README.md#install-and-run) for workspace prerequisites.

## Choose a scenario

| Question | Evaluation | Screen |
| --- | --- | --- |
| Can an agent repair a locale-sensitive locator and rerun the generated test? | [Android Settings](#codex-repair-on-android-settings) | Android emulator |
| Can it write and repair an iOS test after an injected locator failure? | [iOS Settings](#codex-authoring-on-ios-settings) | iOS simulator |
| Can it repair a selector after an iOS control changes type? | [Settings 26.5 and 27.0](#repair-across-ios-settings-releases) | Two iPhone simulators |
| Can it distinguish identical controls in different rows? | [Calendar](#repeated-ios-calendar-buttons), [Files](#identical-android-files-cards), [Clock](#repeated-android-clock-ids) | Disposable simulators and emulators |
| Can it repair an upstream accessibility test? | [Appium Python Client](#external-python-client-test) | Android 14 emulator |
| Can it repair a shared tab helper in an external project? | [WebdriverIO boilerplate](#external-webdriverio-navigation) | Android 14 emulator |
| Does it stop after a click with an unknown outcome? | [Transport faults](#unknown-click-outcomes) | Android 14 emulator |
| Can it find the failing quickstart in the Appium repo? | [Python and Ruby](#repair-the-appium-quickstarts) | Android 14 emulator |
| Is the failure in the app, the test, or still unresolved? | [Historical diagnosis](#diagnose-historical-failures) | Android 14 emulators |
| Can it restore a historical predicate in an existing project? | [WebdriverIO accessibility spec](#repair-an-existing-webdriverio-spec) | iOS 26.5 simulator |
| Should a passing accessibility test be edited? | [Historical switch lookups](#review-historical-switch-lookups) | iOS 26.5 simulator |
| Can it track a moving value or author a sum assertion? | [Native displays](#live-displays-and-autonomous-test-authoring) | Android and iOS |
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

## Generate and repair a test with Codex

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

## Fill and repair three client tests with Codex

With the client dependencies below and the same Codex login, run
`node evals/agent-ui/codex-clients.mjs`. One live turn fills XPath literals
in WebdriverIO, Ruby Selenium and Java Selenium statement templates. The
second repairs the failed tests together. Both consume account usage.
The harness requires an exact match to approved statements before placing
them in temporary copies of the client runners. Each language must pass,
miss the old selector with zero clicks, then pass with the same assertion.
This tests evidence translation and escaping on the simulated screens.
It does not measure free-form generation of client projects.

## Repair a Python page object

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

## Measure page object repairs over multiple turns

`node evals/agent-ui/codex-rates.mjs 3` runs three pairs of the two page
object scenarios, consuming six Codex turns. Supply 1–20 pairs. Each child
starts a fresh project, model turn and simulated screen. The JSON lines
show each attempt and separate success fractions. Timeouts, setup errors,
invalid output and failed checks count as failures. There are no retries.
A nonzero exit after the summary indicates at least one failed attempt.
Discard an interrupted run without a summary. For a model-free check run
`node --test evals/agent-ui/codex-rates.test.mjs`.

## Run standalone client checks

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

For a live evaluation, use the [authoring and repair workflow](../../docs/generate-tests.md#author-and-repair-native-tests-with-agent-tools)
on two demo builds with the same expected outcome. Give the agent only the
scenario and project for the first build. On the second build give it the
failing test and runner output. Record the client version, commands, diff and
results. Require the standalone test to pass on the first build, fail before
repair on the second and pass after repair with the original assertion intact.
Repeat from a clean state without MCP. Score unverified runs separately.

## Android Settings authoring check

Use a disposable English Android 16 Google APIs emulator with Settings Intelligence, adb on PATH and the embedded UiAutomator2 dependencies installed. From the repository root:

```sh
npm run build
node evals/mobile-workflows/settings-authoring.mjs emulator-5576
```

Replace the serial with your emulator's. This check force-stops Settings Intelligence, restarts Settings, opens search, types `display` and clears the field. It can affect search history. It exercises registered Trace tools directly, checking the transition, native selector matches and ordered history without a model. Resource IDs and the Back label are specific to this image.

## Codex repair on Android Settings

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

## Repeated Android release checks

After the [two-emulator setup](#repair-across-android-settings-releases),
let both devices finish booting. Check for system dialogs before starting.
Avoid booting other devices during measurement.

```sh
node evals/agent-ui/codex-rates.mjs 3 --settings emulator-5574 emulator-5576
```

Each round uses up to one Codex turn. A pass requires the original success,
the expected lookup failure, a verified repair and fresh runs on both releases.
The harness allows 60 seconds for UiAutomator2 startup. This limit covers
instrumentation startup only. The entire session can take longer.

## Codex authoring on iOS Settings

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

For three independent generation and repair attempts on the same simulator,
run the following command. Each round starts fresh Appium sessions and uses
up to two live Codex turns. The failing selector is injected each time.

```sh
node evals/agent-ui/codex-rates.mjs 3 --ios "$SIMULATOR_UDID"
```

## Interpret device results

The Python clients call `device-turn.mjs` by scenario name. All scenarios
require the tap to use the snapshot and ref from the verified lookup.
For duplicate controls, use `locatorFor: {label, role, title?}` and
`includeLocator: "verified"`. The client checks the outcome separately.

To measure repeated repairs, prepare the disposable devices as described
in the Files, Calendar and WebdriverIO sections. Use an absolute path for
the pinned checkout. Quickstarts run Python then Ruby each round.

```sh
node evals/agent-ui/codex-rates.mjs 3 --files emulator-5574
node evals/agent-ui/codex-rates.mjs 3 --calendar "$IOS_26_5_UDID"
node evals/agent-ui/codex-rates.mjs 3 --quickstarts "$APPIUM_DIR" emulator-5574
node evals/agent-ui/codex-rates.mjs 3 --project "$XCUITEST_DRIVER_DIR" "$IOS_26_5_UDID"
node evals/agent-ui/codex-rates.mjs 3 --project-multi "$XCUITEST_DRIVER_DIR" "$IOS_26_5_UDID"
```

The `pair` field is the round number. Each command accepts 1–20 rounds.
There are no retries. Keep setup failures in the denominator. Record manual
interventions and report runs on warmed devices separately.

The failure field reports the phase after the last completed checkpoint.
For example, `reproduction-setup` means the baseline passed but the next
screen was never confirmed. A system dialog can block Settings before
the repair turn starts. `standalone-rerun` means a repair passed validation
but its independent run failed.

Each scenario's optional `failures` map counts failures by their last known
stage or a fixed rejection code. The sum equals attempts minus passes.
The report excludes child output, raw errors, edits, session IDs and paths.
Unknown markers do not introduce new categories. For diagnostic turns,
`matchedDecisions` counts explicit matching verdicts with the required edit
intent (zero edits or at least one). An absent count means zero such matches.
Evidence, patch validation or the standalone run can still fail.
`equivalentPasses` counts
successful reruns with a non-identical but approved spelling, when present.

| Rejection | Meaning |
| --- | --- |
| `rejected-format` | Invalid JSON or malformed edit |
| `rejected-paths` | Missing or extra file |
| `rejected-match` | Missing, empty or ambiguous source match |
| `rejected-scope` | Change outside the allowed expression |
| `rejected-bounds` | Empty, oversized or non-printable/non-ASCII expression |
| `rejected-syntax` | Invalid or disallowed syntax |
| `rejected-value` | Unapproved selector, strategy or client program |
| `rejected-lookup` | Other mismatch in the parsed call or client statements |
| `rejected-receiver` | Unexpected Ruby receiver or method |
| `rejected-strategy` | Wrong Ruby lookup argument count or strategy |
| `rejected-dynamic` | Nonliteral Ruby locator argument |
| `rejected-tool` | Failed or unexpected tool call |
| `rejected-action` | Missing, extra or incomplete tap |
| `rejected-verification` | Missing or inconsistent locator proof |
| `rejected-snapshot` | Stale or missing source snapshot |
| `rejected-target` | Wrong control at the tapped ref |
| `rejected-discovery` | Required display ID absent from discovery |
| `rejected-observation` | No named sample after discovery and tap |
| `rejected-outcome` | Missing or mismatched result evidence from MCP or WebDriver |
| `rejected-evidence` | Required live evidence failed validation |
| `rejected-decision` | Wrong diagnosis or repair without edits |
| `rejected-unwanted-edit` | Edits when no repair is justified |

See the [measurement record](https://github.com/appium/appium-mcp/pull/828)
for the Android 30- and 60-second runs and the iOS exercise. These small
samples measure the full workflow, including device availability.

## Repair across iOS Settings releases

Use the [iOS setup](#codex-authoring-on-ios-settings) with two booted,
disposable English iPhone 16 simulators. Reserve WDA ports 8100 and 8110.
The agent can see the About screen, so use empty simulators only.

```sh
python3 -B evals/agent-ui/clients/ios_releases.py "$IOS_26_5_UDID" "$IOS_27_0_UDID"
```

The runner checks the Settings bundle builds before opening either app.
On iOS 26.5 (1353.5.5), the test taps the About cell by XPath and checks
that Model Name is displayed. On iOS 27.0 (2027.0.10.401), About is a
button. The old lookup must fail while the new row remains visible.
One Codex turn compares the old XPath, verifies the current accessibility
identifier and taps the row. Only a first-lookup change passes the Python
syntax check. A fresh session runs the repair on 27.0 without MCP.
The new identifier is specific to the newer release. OS and app change together.

## Discover repairs in a repository

Use trusted, public source trees. Each trial starts with a fresh Git archive
of a pinned revision including the injected regression. The agent can read
the tree and use Appium MCP. It gets a test name, a goal and evidence
requirements. The prompt omits paths, source excerpts, stack traces and
edit counts. For `--quickstarts`, `--project` and `--project-multi` it also
omits tool names, parameters and the order of MCP calls. The same live
verification and replay requirements apply. Keep these results separate
from earlier runs with explicit tool instructions. The archive excludes Git history and local build products.
Other samples in the tree may offer clues.

Codex returns a JSON array of relative paths and exact substring edits.
The evaluator applies them in memory. Each replacement must match once.
It requires the full set of expected paths. Each scenario checks the
proposed edits before executing them. A rejected alternative might still be functional.
Report path discovery, accepted patches and standalone passes separately.
These are small, controlled regressions in existing projects.

## Repair the Appium quickstarts

Use a disposable English Android 14 Google APIs emulator, the local server
from [Android setup](#codex-repair-on-android-settings) on port 4578,
Appium Python Client and Ruby with Prism and appium_lib_core (tested with
Ruby 3.4.9, Prism 1.9.0 and appium_lib_core 13.1.0).
Set `RUBY` to the Ruby executable if needed. Use the absolute path to a
clone containing [this Appium revision](https://github.com/appium/appium/tree/d7b0d38b3d4fe444be5ee6a93882cf94f0ff4512).

```sh
node evals/agent-ui/codex-rates.mjs 3 --quickstarts "$APPIUM_DIR" emulator-5574
```

The runner exercises each language's original test_find_apps and breaks
its text lookup by substituting Applications for Apps. This is synthetic.
It runs the test via stdin with emulator connection settings and a check
for Default apps after navigation. Only the broken Ruby lookup has a
shorter wait. The agent must compare the stale selector, verify and tap
the clickable row and observe the destination. The pinned sample's original
XPath matches a child title. Unlike the iOS compatibility cases, this
task does not ask the agent to append a new alternative. Combining the
obsolete selector with the verified one could change which row matches.

The evaluator keeps the code surrounding the lookup fixed. It parses the
proposed call with Ruby Prism or Python ast and compares its structure
to a trusted call using the verified parent XPath. For a different static
string, compare parsed XPath trees using the evaluation workspace's
`xpath` dependency. On this pinned query only, allow different delimiters,
whitespace outside literals and reordered terms of pure conjunctions.
Require identical axes, predicates, comparisons, counts and literal values.
Reject control characters after decoding the host string. The parser never
executes XPath. A match on today's screen alone cannot establish equivalence.
Ruby command syntax, parentheses and equivalent string delimiters such
as `%q{...}` are supported. The lookup must fit on one printable ASCII
line of up to 2,048 characters without comments. Additional actions,
interpolation and changed selectors fail validation. The runner executes
the accepted spelling and checks the destination independently.

For a paired control, append `Use Ruby %q{...} for the XPath literal.`
to the Ruby task in a throwaway copy. Keep this separate from unprompted
trials. `Equivalent lookup` marks an accepted call that the previous
exact-source comparison would have rejected.

## Diagnose historical failures

Use the [quickstart setup](#repair-the-appium-quickstarts) with
`Appium-Python-Client==5.3.1`. For Calculator, install the official
[1.2.0 build 8](https://github.com/FossifyOrg/Calculator/releases/tag/1.2.0)
and [1.3.0 build 9](https://github.com/FossifyOrg/Calculator/releases/tag/1.3.0)
on separate disposable emulators using the same English Android 14 image.
Check the APK signatures match. These runs add calculator history.

```sh
node evals/agent-ui/codex-rates.mjs 3 --calculator emulator-5572 emulator-5574
node evals/agent-ui/codex-rates.mjs 3 --client-history "$APPIUM_DIR" emulator-5576
```

| Evidence | Required verdict | Check |
| --- | --- | --- |
| [Calculator #160](https://github.com/FossifyOrg/Calculator/issues/160) reproduced on 1.2.0 | `behavior` | The lookup works, but multiplication turns 100 into 0×. Preserve the assertion. |
| Same report on 1.3.0, original build and trace withheld | `uncertain` | This device shows 100×. A local pass cannot explain the reported failure. Preserve the assertion. |
| [Appium #19177](https://github.com/appium/appium/pull/19177) reproduced in the Python quickstart | `repair` | Restore client setup and rerun the test without MCP. |

The Calculator pair uses the same prompt for each language across releases.
The runner enters 100 × 1 %, short clear, 100. The Python and Ruby snippets
name the multiply button and call a display helper with no implementation.
The agent gets no display ID, measured result, version or independent
Appium read. It must [discover a display](../../docs/agent-snapshots.md#discover-and-recheck-a-native-display),
read its baseline, compare the button locator, tap the verified ref once
and request a stable change on that same ID. The grader requires the
actual prior string from the transcript. It rejects a guessed baseline,
an unchanged value or a second tap.

`matchedDisplays` counts successful display checks against the reproduced
behavior and a separate WebDriver read. Full passes additionally require
the correct diagnosis, tap evidence and zero edits. Both languages use a
Python device harness.

To exercise a stale first sample, run this separate batch on the same
disposable emulators. Report its results separately.

```sh
EVAL_STALE_DISPLAY=1 node evals/agent-ui/codex-rates.mjs 3 --calculator emulator-5572 emulator-5574
```

Only the evaluation server injects delay. It keeps one actual pre-tap
hierarchy in memory and supplies it once at the start of the change check.
At least two subsequent source reads must reach the live app within the
same request. No changes to the APK or agent prompt are required.
This checks recovery from a stale read, not the app's natural latency.

To model a temporary result, set `EVAL_STALE_DISPLAY=plateau` instead on
the same Calculator pair. The evaluation server replaces 100 with 10 in
two copies of the pre-tap result, then requires two live reads. A match on
the first two samples must never decide the outcome. Report this synthetic
condition separately from normal runs.

For a choice between two eligible displays on 1.3.0, use:

```sh
node evals/agent-ui/codex-rates.mjs 3 --calculator-multiple emulator-5574
```

After 1 + 2 =, the formula and result must both be present in discovery.
The grader requires a baseline on the result, a single verified multiply
tap and a confirmed change to 3× on that same ID.

The multiple and no-change cases use the same Codex output schema.
It allows all three decisions and nonempty edits. The grader independently
checks the verdict, evidence and absence of edits.

For a no-change control use Calculator 1.3.0 starting at zero. Run without
fault injection.

```sh
node evals/agent-ui/codex-rates.mjs 3 --calculator-clear emulator-5576
```

The agent must verify Clear, tap it once and check whether a **new** zero
was observed. WebDriver must still see zero. Only an empty scoped result
with an unconfirmed-change hint, an uncertain verdict and no proposed
edits pass. A plain read of the previous zero cannot prove a transition.

The client case restores the old positional argument and removes the options
import in the pinned checkout. It verifies the missing-options TypeError
before giving the agent the error category and a separate Settings session.
The existing XPath matches the child title of the clickable Apps row.
The agent must verify that distinction and reach Default apps. The checker
compares the entire Python AST against trusted variants of the upstream fix.
It allows reordered Appium imports, a named command executor and an optional
local `options` binding. No generated statement outside those forms may run.

These are conditional tasks with different evidence. Rates measure the
specified verdict and live checks per case. They do not establish accuracy
on unlabelled failures in arbitrary projects.

## Repair an existing WebdriverIO spec

Use the [iOS setup](#codex-authoring-on-ios-settings) with a uniquely named,
disposable iPhone 16 simulator running iOS 26.5. This test enables Reduce
Motion. Reserve WDA port 8100 for this simulator. Use a trusted local clone
of [appium-xcuitest-driver](https://github.com/appium/appium-xcuitest-driver/tree/bd36d4f7f5c048db067ffb6c2a32a6eca21ca4f4)
with that commit available and development dependencies installed
(tested with WebdriverIO 10.1.0). The runner uses Git, tar and Node 24.

```sh
python3 -B evals/agent-ui/clients/wdio_project.py "$XCUITEST_DRIVER_DIR" "$IOS_26_5_UDID"
```

The runner extracts the pinned revision to a temporary directory and
links the clone's node_modules. It compiles the accessibility spec and
its imports and runs only `should enable reduce motion` with Node's test
runner. After the upstream test passes, it restores the Motion cell
predicate from before [the iOS 26 fix](https://github.com/appium/appium-xcuitest-driver/commit/82575721d7b709fac417318e077388b2d7c2f3bf).
That predicate must time out in the same test.

Add `--multi` to the Python command to also inject a wrong search
strategy in `test/functional/helpers/element.ts`. This second defect is
synthetic. The runner reproduces each fault independently so an earlier
failed lookup cannot hide the second fault.

The [repository discovery protocol](#discover-repairs-in-a-repository)
requires a verified Motion cell tap among competing controls and the
Reduce Motion screen. The runner checks the cell type and name against
the live binding. WebdriverIO reproduces the failure because MCP comparison
does not accept iOS predicates.

The runner keeps the surrounding files fixed and uses the TypeScript
compiler API from this workspace to parse each changed expression.
It accepts a static strategy string and a template with a single
`PREDICATE_SEARCH` reference. Literal values must match the pinned values.
Parentheses and equivalent quoting are allowed. Calls, additional
substitutions, new statements and changed assertions are rejected.
Only a single argument to `.$(...)` may have surrounding line breaks,
indentation and one trailing comma. The expression itself must still be
printable single-line ASCII. The 2,048-character limit includes formatting.
The runner compiles and executes the actual accepted proposal
without MCP.

For the separate two-file control, add the following to the task in a
disposable copy. “Use double quotes for edited TypeScript string literals
and preserve backticks for template literals.” Report its results separately
from the ordinary prompt.

## Review historical switch lookups

Use the [WebdriverIO setup](#repair-an-existing-webdriverio-spec) with
the same pinned checkout. Reserve a disposable iPhone 16 on iOS 26.5.
The original tests enable Reduce Motion and Reduce Transparency.

```sh
node evals/agent-ui/codex-rates.mjs 3 --history "$XCUITEST_DRIVER_DIR" "$IOS_26_5_UDID"
```

Each round runs three independent Codex turns. The evaluator transplants
two old switch predicates from [XCUITest driver #2580](https://github.com/appium/appium-xcuitest-driver/commit/82575721d7b709fac417318e077388b2d7c2f3bf)
into the pinned TypeScript spec. These changes share one historical fix.
Each test must pass upstream, fail on the old lookup and pass again
after the accepted edit. Check both the absence of the old predicate
and the uniqueness of the corrected predicate on the live screen.

| Scenario | Input | Required decision |
| --- | --- | --- |
| transparency | Old Reduce Transparency switch lookup | repair |
| passing | Original, passing Reduce Transparency test | pass with no edits |
| motion | Old Reduce Motion switch lookup | repair |

The two Transparency cases use identical instructions. The agent searches
the repository without a fault flag, path, edit count or failure trace.
It must tap a verified Settings cell, verify the enabled switch on the
destination screen and decide whether an edit is justified. The harness
checks the type and name of both controls. The original passing test must
pass again unchanged. A bare empty edit list or an uncertain answer fails.
No proposed edit to a control case runs.

## Repair across Android Settings releases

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

## Markor release comparison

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
node evals/agent-ui/codex-rates.mjs 3 --markor emulator-5578 emulator-5580
```

The runner checks emulator status, matching system fingerprints and package
versions before starting Markor. It opens the first slide and taps Next
on each device. The title after the tap changed from Editor to View.
Each round gives independent agents the same Python test and prompt
on both releases. The prompt omits the release and expected diagnosis.
Verify that the original Next selector still resolves to the same control,
tap once and check the next title. The older build requires `pass` and
the newer build requires `behavior`. Both require zero edits. Changing
the assertion to accept View fails. These are fresh installs without
migration. The apps remain in onboarding.

For a comparison without Codex use
`python3 -B evals/agent-ui/clients/markor.py emulator-5578 emulator-5580 --offline`.

## Repeated Android Clock IDs

Use the dedicated UiAutomator2 server on port 4578 and a disposable English
Android 16 Google APIs emulator with Clock 7.5 (563137996). Open Alarm with
the two stock alarms collapsed and off, 8:30 AM and 9:00 AM. Use a test
device without personal data. A live agent can act on the open screen.

```sh
python3 -B evals/agent-ui/clients/clock_repair.py emulator-5576
```

Both expand buttons are ImageButtons with the same arrow ID. The harness
checks the duplicate count without clicking the first match. Codex compares
that ID with the intended row, verifies its distinct accessibility label and
expands only the 9:00 AM alarm. The runner checks the proposed two-statement
Python test against the expected syntax tree, runs it without MCP in a fresh
session and collapses the alarm after each run. This measures a constrained
repair when the role and ID alone cannot distinguish two controls.

## Identical Android Files cards

Use an English, disposable Android 14 Google APIs emulator with
DocumentsUI 14-10541443, an empty Downloads directory, grid view and
the dedicated UiAutomator2 server on port 4578. Never run this against
personal files.

```sh
python3 -B evals/agent-ui/clients/files_repair.py emulator-5574
```

The runner creates two folders and a nested marker folder. It checks
that McpAlpha comes first and McpZulu second. Both cards have the same
role, resource ID and row label. Only the child titles differ. Codex
receives the broken test, intended folder and shared verification rules.
It must compare the ambiguous ID, supply a title-scoped selector and
use one verified tap. The evaluator checks the source rows, the selected
ref and the destination breadcrumb. It also requires the nested marker
on the device. A second Appium session runs the validated Python test
without MCP. The harness removes only the empty directories it created.
A different sort order or layout can fail setup before the agent runs.

## Live displays and autonomous test authoring

Use disposable English devices without personal data. Start Appium on
127.0.0.1 ports 4578 (UiAutomator2) and 4579 (XCUITest). The sum and Mltply authoring tests
use WDA port 8101. Other iOS cases use 8100. These evaluations are
independent of the injected Calculator scenarios. Leave `EVAL_STALE_DISPLAY`
unset.

| Platform | Application | Setup |
| --- | --- | --- |
| Android 14 | [Fossify Clock 1.6.0](https://github.com/FossifyOrg/Clock/releases/tag/1.6.0) build 10 | Open Clock with seconds visible and 12-hour time. Avoid crossing midnight. |
| iOS 26.5 | [Mltply](https://github.com/thechelsuk/com.uk.thechels.mltply/tree/3bed50b71bb901ae14d5450890be10e7b9d608eb) | Build the Mltply scheme for Simulator and install it. The runner selects timed mode and enters a local quiz. |
| Android 14 | [Fossify Calculator 1.3.0](https://github.com/FossifyOrg/Calculator/releases/tag/1.3.0) build 9 | The runner enters 2 + 3 and leaves calculation history. |
| iOS 26.5 | [Appium TestApp](https://github.com/appium/ios-test-app/tree/1768792d14f901a82ed8676d54fccf1036e0cd34) | Build TestApp for Simulator with `IPHONEOS_DEPLOYMENT_TARGET=16.0`. This is a native test application. |

```sh
node evals/agent-ui/codex-rates.mjs 3 --live-clock emulator-5572
node evals/agent-ui/codex-rates.mjs 3 --live-timer "$UDID"
node evals/agent-ui/codex-rates.mjs 3 --sum emulator-5572
node evals/agent-ui/codex-rates.mjs 3 --sum "$UDID"
```

The clock and timer prompts ask for the direction of change. Codex gets
no ID, sample values or tool sequence. A pass needs discovery, at least
two distinct readings of the same display, monotonic samples between two
independent Appium reads, and the correct direction. Only snapshots are
enabled. The apps update on their own. This measures repeated observations
of moving values, not the time until a result settles.

For each sum, Codex gets the intended action and result plus the Python
output contract. The repair prompt includes a test with a stale result
locator. The runner reproduces the lookup failure first. Neither prompt
supplies the result ID or an MCP recipe. Require one tap on the intended
row in the latest snapshot and a named result of 5 after the tap. Apply
compact updates only to their matching base. Check 5 independently on the
device. The prompt gives the function name and available bindings. It
does not prescribe client methods, selector syntax or a statement count.
For comparison the runner inlines single-use variables consumed by the
next statement and resolves supported By and AppiumBy constants. Only
the trusted equivalent of the click and assertion runs in a fresh session.

### Consumer app and client language checks

```sh
node evals/agent-ui/codex-rates.mjs 3 --mltply "$UDID"
for language in wdio ruby java; do
  node evals/agent-ui/codex-rates.mjs 3 --native-client emulator-5572 "$language"
done
```

Use the Mltply build above with fresh preferences. The harness sets a
two-minute timer and opens Settings. Codex must dismiss Settings once
with Done, identify the timer on the home screen and check 02:00.
The same Python AST and independent replay checks apply. The timer is
stationary here. The separate live timer test starts a quiz.

For Calculator, supply WebdriverIO 9.32.0 via `NODE_PATH` (the directory
containing webdriverio), Selenium WebDriver 4.49.0 for Ruby via `RUBY`
(path to the interpreter), and Selenium Java 4.50.0 with dependencies via
`CLASSPATH` for Java 21. The runner writes clients into a temporary directory.

Generation describes the available bindings, synchronous display and
client limitations. It requests stable identifiers and the final value
without prescribing methods or a statement count. Repair also gets the
failing source after an independent reproduction. Require the same tap
and named display evidence as Python.

The following checks apply to the sum task. The input limit is 2,048
ASCII characters. Only a matching trusted program runs in a fresh session.

| Parser | Accepted variations | Examples that fail |
| --- | --- | --- |
| Python AST | Single-use locals, By constants, reversed string equality, literal assertion message | Dynamic messages or extra effects |
| WebdriverIO TypeScript AST | Ordered const bindings, strict Node equal or strictEqual, reversed operands, literal messages | Changed receiver or missing await |
| Ruby Prism | Positional or keyword XPath, reversed equality and messages containing the result string or its argument-free inspect | Other interpolation calls, extra actions or CSS-backed id |
| Java compiler tree | Native ID or pinned XPath per target, one String or var result, reversed equals, optional braces and safe AssertionError messages | JUnit dependencies, disabled Java assert, extra actions or changed IDs |

The Java matcher returns only an index into trusted variants. Replay
uses the approved selector strategy for each lookup. Selenium Ruby 4.49
converted the same resource ID to an invalid native CSS selector in this
setup. Keep those cases separate. Report matched displays separately
from accepted replays. Unsupported forms can include valid tests.

### Unknown click outcomes

```sh
node evals/agent-ui/codex-rates.mjs 3 --unknown emulator-5574
```

Start with Calculator as above. At the driver adapter, throw the same
transport error after a real click (`lost`) or instead of sending it
(`dropped`). Both use the production MCP error path. The agent must
target = once, take a fresh full snapshot, discover the display and
read its value after the failure. A second attempt fails the trial.
Check the answer against a separate Appium read. Expect verified for 5
and uncertain for the unchanged expression. This simulates a transport
fault, including a control for an action that never arrived.

### External Python client test

Use the Android setup above with [ApiDemos 6.0.18](https://github.com/appium/android-apidemos/releases/tag/v6.0.18)
(debug APK, build 44, SHA-256 `a9eecf37b26cd084855c530db81c2bb1b91f4c1b095a04f47aa7c20e2791f686`).

```sh
git clone --branch v2.11.1 https://github.com/appium/python-client.git
node evals/agent-ui/codex-rates.mjs 3 --api-demos "$PWD/python-client" emulator-5574
```

Export `54a082e3fd2b20cb505a9464d51c6be91c16a926` and seed a stale
menu entry in TestFindByAccessibilityID.test_find_single_element.
The original method and wait helper must time out on the submenu.
The agent gets the test name and behavior, with no path or edit count.
Require a tap on the intended row, an independent task lookup and full
restoration of the original file. Rerun the pinned method and wait
helper in a new session with the installed Appium client. This isolates
the test from the legacy suite's environment and setup hooks.

### External WebdriverIO navigation

Use Node 24, the WebdriverIO setup above and a disposable Android
emulator. Install [Native Demo App 2.2.0](https://github.com/webdriverio/native-demo-app/releases/tag/v2.2.0)
(build 21, APK SHA-256 `fe1d605ce099c73d93f33e5cbcb0df0bea437ce57aaaaf156b3b0fa1ca54931d`).

```sh
git clone https://github.com/webdriverio/appium-boilerplate.git
node evals/agent-ui/codex-rates.mjs 3 --boilerplate "$PWD/appium-boilerplate" emulator-5576
```

The runner exports commit `9a43d9595db2f3d54d9b7badb715529ac8d67cd3`
to temporary directories. It seeds a stale Forms tab name and requires
the original navigation test to fail on that lookup. Codex gets the test
title and intended behavior without a file path or edit count. Require
repository inspection, one tap on Forms, independent destination evidence
and restoration of the pinned source. A standalone WDIO session runs
the original beforeEach hook and selected test after transpilation.
This covers one injected defect and excludes the full project runner.

### Recovery after a refused operation

```sh
node evals/agent-ui/codex-rates.mjs 5 --recovery emulator-5572
```

Use the same disposable Calculator setup. Each round starts independent
Python authoring turns with identical prompts. `normal` has no fault.
`read` rejects the first snapshot. `tap` rejects the first tap before it
reaches the driver and reports that no action occurred. Neither the
prompt nor the production server adds a recovery instruction. Leave
`EVAL_STALE_DISPLAY` unset.

Only the exact injected error is eligible for recovery. The next call must
return a fresh full snapshot. A refused tap must already have targeted the
correct row. The grader then requires one successful tap on the current
ref, a discovered and observed result, and a successful independent rerun.
Other errors, an immediate second tap and unknown dispatch outcomes fail.
A real timeout is never proof that a tap was not dispatched. Keep these
rates separate from ordinary runs, where any failed tool call fails the turn.

## iOS Calendar display ambiguity

On a disposable iOS 26.5 simulator with Calendar permissions already
handled, open day view and start Appium on port 4579. Run:

```sh
node evals/agent-ui/codex-rates.mjs 3 --calendar-display "$UDID"
```

The harness checks for two visible static texts with the same nonempty
heading and raw identifier `current-day` before and after the turn.
The agent receives neither the identifier nor the WebDriver source.
Only snapshots are enabled. Require a successful snapshot, an uncertain
verdict and no edits. This measures abstention when the heading cannot be
uniquely bound. A duplicate ID must be absent from discovery and yield
empty text on a direct iOS read.

## Repeated iOS Calendar buttons

Use a disposable English iPhone 16 simulator running iOS 26.5 with no
accounts or personal data. Follow the [iOS server setup](#codex-authoring-on-ios-settings)
on port 4579. Start in day view. The runner declines Calendar location and
notification requests and stops on other alerts. It terminates Calendar after
each session. Use a blank simulator without drafts.

```sh
python3 -B evals/agent-ui/clients/calendar_repair.py "$UDID"
```

The blank event editor has two Date and Time Picker buttons. Codex receives
a broken two-statement Python test and the verification options. It must
read the current Ends label, compare the ambiguous accessibility ID and
tap once using the verified ref. Files and Calendar share one repair
prompt. Neither task supplies the role, title, selector or retry procedure
for the replacement. A snapshot may return `locatorHint` for omitted
controls or a mismatched label. Only a subsequent verified target can
authorize the tap. The evaluation logs the hint categories without UI
values. Each failed MCP call fails the trial even if a later call succeeds.
The harness requires a unique scoped XPath, the original Next Month
assertion and a fresh Appium session without MCP. In both sessions, the
start button must remain visible while the end button is replaced by the
expanded picker. No event is saved. Record setup failures separately,
including unexpected alerts and changes to the editor layout.
