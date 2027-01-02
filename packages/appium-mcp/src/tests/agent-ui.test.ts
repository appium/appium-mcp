import {runInNewContext} from 'node:vm';

import {describe, expect, jest, test} from '@jest/globals';

import {adapterFor} from '../drivers/adapter.js';
import AgentFocusedPlugin from '../experimental/agent-focused.js';
import AgentRecordingPlugin from '../experimental/agent-recording.js';
import AgentTracePlugin from '../experimental/agent-trace.js';
import {AgentUiPlugin} from '../experimental/agent-ui.js';
import {watchLabel} from '../experimental/label-watch.js';
import {controlsFromWda, controlsFromXml} from '../experimental/snapshot.js';
import type {AppiumMcpCore, McpRegistry, ToolCallContext, ToolCallResult} from '../plugin.js';
import {withToolLogMask} from '../utils/sensitive.js';

const button = (label: string) => `<XCUIElementTypeButton name="${label}" enabled="true"/>`;
const xml = (...labels: string[]) => '<app>' + labels.map(button).join('') + '</app>';

function fixture(automationName = 'UiAutomator2', plugin = new AgentUiPlugin()) {
  const driver = {
    executeScript: jest.fn(async (_command: string, _args: unknown[]): Promise<unknown> => ({})),
    getAppiumContext: jest.fn(async () => 'NATIVE_APP'),
    getPageSource: jest.fn(async () => xml('One', 'Two')),
    findElements: jest.fn(async (_strategy: string, _selector: string): Promise<unknown[]> => [{ELEMENT: 'button-id'}]),
    getWindowRect: jest.fn(async () => ({x: 0, y: 0, width: 400, height: 800})),
    getElementRect: jest.fn(async (_id: string) => ({x: 0, y: 100, width: 400, height: 400})),
    performActions: jest.fn(async (_actions: unknown[]) => {}),
    elementClear: jest.fn(async (_id: string) => {}),
    elementSendKeys: jest.fn(async (_id: string, _text: string) => {}),
    elementClick: jest.fn(async (_id: string) => {}),
  };
  const sessions = new Map(['a', 'b'].map((sessionId) => [sessionId, {sessionId, driver, metadata: {automationName}}]));
  const core = {getSessionInfo: (id = 'a') => sessions.get(id)};
  type Execute = (args: object) => Promise<{isError?: boolean; content: {text: string}[]}>;
  const tools = new Map<string, Execute>();
  plugin.register(
    {
      addTool: ({name, execute}: {name: string; execute: Execute}) => tools.set(name, execute),
    } as unknown as McpRegistry,
    core as unknown as AppiumMcpCore,
  );
  function call(name: string, args: object) {
    const execute = tools.get(name);
    if (!execute) {
      throw new Error('Missing tool ' + name);
    }
    return execute(args);
  }
  const snapshot = (args = {}) => call('appium_agent_snapshot', args);
  const full = async (sessionId = 'a') => JSON.parse((await snapshot({sessionId})).content[0].text);
  const batch = (snapshot: string, refs: number[], sessionId = 'a') =>
    call('appium_agent_actions', {snapshot, steps: refs.map((ref) => ({action: 'tap', ref})), sessionId});
  const tap = (snapshot: string, ref = 0, sessionId = 'a') => batch(snapshot, [ref], sessionId);
  const before = (toolName: string, action: string, sessionId?: string) =>
    plugin.beforeCall({toolName, args: {sessionId, action}, session: core as unknown as AppiumMcpCore});
  return {driver, snapshot, full, tap, batch, sessions, plugin, core, tools, call, before};
}

describe('native Android tap sequence', () => {
  const buttonXml = (name: string) =>
    `<android.widget.Button class="android.widget.Button" package="sample" clickable="true" enabled="true" displayed="true" text="${name}"/>`;
  const tree = (...items: string[]) => '<hierarchy>' + items.join('') + '</hierarchy>';
  function setup(plugin = new AgentUiPlugin()) {
    const f = fixture('UiAutomator2', plugin);
    Object.assign(f.core.getSessionInfo()?.metadata ?? {}, {capabilities: {'appium:appPackage': 'sample'}});
    const run = (labels: string[]) => f.call('appium_agent_tap_sequence', {labels});
    return {...f, run};
  }
  test('preserves saved trace evidence when the path stops', async () => {
    const {full, call, run, driver} = setup(new AgentTracePlugin());
    const since = (await full()).snapshot;
    const {id} = JSON.parse((await call(traceTool, {...trace, since, save: true})).content[0].text);
    driver.getPageSource.mockResolvedValue(tree(buttonXml('A'), buttonXml('A')));
    expect(JSON.parse((await run(['A'])).content[0].text).completed).toBe(0);
    expect((await call(traceTool, {id})).isError).toBeFalsy();
  });
  test.each(['selected', 'checked'])('matches the source label without the %s annotation', async (state) => {
    const {driver, run} = setup();
    driver.getPageSource
      .mockResolvedValueOnce(tree(buttonXml('A').replace('/>', ' ' + state + '="true"/>')))
      .mockResolvedValueOnce(tree(buttonXml('End')));
    expect(JSON.parse((await run(['A'])).content[0].text).completed).toBe(1);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });
  test('rechecks an unchanged final screen without replaying the last tap', async () => {
    const {driver, run} = setup();
    driver.getPageSource
      .mockResolvedValueOnce(tree(buttonXml('A')))
      .mockResolvedValueOnce(tree(buttonXml('B')))
      .mockResolvedValueOnce(tree(buttonXml('B')))
      .mockResolvedValueOnce(tree(buttonXml('Done')));
    expect(JSON.parse((await run(['A', 'B'])).content[0].text)).toMatchObject({
      completed: 2,
      rows: [['Button', 'Done']],
    });
    expect(driver.elementClick).toHaveBeenCalledTimes(2);
  });
  test('reads again on each screen and expires the previous snapshot', async () => {
    const {full, tap, driver, run} = setup();
    const old = await full();
    driver.getPageSource
      .mockResolvedValueOnce(tree(buttonXml('A, description')))
      .mockResolvedValueOnce(tree(buttonXml('B&#10;details')))
      .mockResolvedValueOnce(tree(buttonXml('End')));
    const result = await run(['A', 'B']);
    expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 2, rows: [['Button', 'End']]});
    expect(driver.elementClick).toHaveBeenCalledTimes(2);
    expect((await tap(old.snapshot)).isError).toBe(true);
  });
  test.each([
    tree(buttonXml('A'), buttonXml('A')),
    tree(buttonXml('A').replace('/>', ' selected="true" resource-id="first"/>'), buttonXml('A')),
    tree(buttonXml('A, one'), buttonXml('A, two')),
    tree(buttonXml('A'), '<android.app.Dialog/>'),
    tree(buttonXml('A'), '<node package="other"/>'),
  ])('stops before an ambiguous or blocked tap %s', async (source) => {
    const {driver, run} = setup();
    driver.getPageSource.mockResolvedValue(source);
    expect(JSON.parse((await run(['A'])).content[0].text)).toMatchObject({completed: 0, stopped: expect.any(String)});
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('does not dispatch the same selector twice', async () => {
    const {driver, run} = setup();
    driver.getPageSource.mockResolvedValue(tree(buttonXml('A')));
    expect(JSON.parse((await run(['A', 'A'])).content[0].text)).toMatchObject({
      completed: 1,
      stopped: expect.any(String),
    });
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });
  test.each(['UiAutomator2', 'XCUITest'])('requires a native Android package before reading with %s', async (name) => {
    const {driver, call} = fixture(name);
    expect((await call('appium_agent_tap_sequence', {labels: ['A']})).isError).toBe(true);
    expect(driver.getPageSource).not.toHaveBeenCalled();
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('never retries a rejected click', async () => {
    const {driver, run} = setup();
    driver.getPageSource.mockResolvedValue(tree(buttonXml('A')));
    driver.elementClick.mockRejectedValueOnce(new Error('lost response'));
    expect((await run(['A'])).isError).toBe(true);
    expect(driver.getPageSource).toHaveBeenCalledTimes(1);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });
});

test('tvOS reports focus on the filtered rows even when only focus changes', async () => {
  const {driver, full, snapshot, sessions} = fixture('XCUITest', new AgentFocusedPlugin());
  const metadata = {automationName: 'XCUITest', capabilities: {platformName: 'tvOS'}};
  sessions.set('a', {sessionId: 'a', driver, metadata});
  const source = (focused: number) =>
    wdaNode(
      'Application',
      '',
      ['Duplicate', 'Duplicate', 'General', 'Profiles', 'Audio', 'Apps', 'System'].map((label, index) => ({
        ...wdaNode('Cell', label),
        isFocused: index === focused ? '1' : '0',
      })),
    );
  driver.executeScript.mockResolvedValue(source(2));
  const first = await full();
  expect(first.focused).toBe(0);
  expect(first.rows[0]).toEqual(['Cell', 'General']);
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: source', [
    {format: 'json', excludedAttributes: expect.not.stringContaining('focused')},
  ]);
  driver.executeScript.mockResolvedValue(source(3));
  const next = JSON.parse((await snapshot({since: first.snapshot})).content[0].text);
  expect(next).toMatchObject({focused: 1, updates: [], base: first.snapshot});
  driver.executeScript.mockResolvedValue(source(0));
  expect(JSON.parse((await snapshot({since: next.snapshot})).content[0].text)).toMatchObject({focused: null});
  expect(await full('b')).not.toHaveProperty('focused');
});

test('a tvOS tap rechecks transient focus loss without replaying the tap', async () => {
  const {driver, full, sessions, tap} = fixture('XCUITest');
  const metadata = {automationName: 'XCUITest', capabilities: {platformName: 'tvOS'}};
  sessions.set('a', {sessionId: 'a', driver, metadata});
  const cell = wdaNode('Cell', 'About');
  driver.executeScript
    .mockResolvedValueOnce({...wdaNode('Cell', 'General'), isFocused: true})
    .mockResolvedValueOnce({...cell, isFocused: false})
    .mockResolvedValue({...cell, isFocused: true});
  const result = await tap((await full()).snapshot);
  expect(JSON.parse(result.content[0].text)).toMatchObject({focused: 0, rows: [['Cell', 'About']]});
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

const traceTool = 'appium_agent_failure';
const record = 'appium_agent_record';
const history = 'appium_agent_history';

test('trace authoring keeps verified selectors across screens without edit values or runner data', async () => {
  const {driver, call, full} = fixture('UiAutomator2', new AgentTracePlugin());
  const read = async (sessionId = 'a') =>
    JSON.parse((await call(history, {authoring: true, sessionId})).content[0].text);
  await call(record, {action: 'author'});
  driver.getPageSource
    .mockResolvedValueOnce('<app><android.widget.Button text="Next" resource-id="demo:id/next"/></app>')
    .mockResolvedValue('<app><android.widget.EditText resource-id="demo:id/field" text="private"/></app>');
  const act = async (snapshot: string, step: object) =>
    JSON.parse(
      (await call('appium_agent_actions', {snapshot, steps: [step], includeLocator: 'identifier'})).content[0].text,
    );
  const first = await act((await full()).snapshot, {action: 'tap', ref: 0});
  await act(first.snapshot, {action: 'type', ref: 0, text: 'secret'});
  await call(record, {action: 'finish'});
  expect(await read()).toEqual({
    active: false,
    stopped: 'finished',
    steps: [
      {action: 'tap', target: {strategy: 'id', selector: 'demo:id/next'}},
      {action: 'type', target: {strategy: 'id', selector: 'demo:id/field'}},
    ],
  });
  expect((await read('b')).steps).toEqual([]);
  expect((await call(history, {})).content[0].text).not.toContain('demo:id');
  await call(record, {action: 'clear'});
  expect((await read()).steps).toEqual([]);
});
test('trace authoring stops on an uncertain action and bounds the confirmed prefix', async () => {
  const {call, driver, batch, full, tap} = fixture('UiAutomator2', new AgentTracePlugin());
  const read = async () => JSON.parse((await call(history, {authoring: true})).content[0].text);
  await call(record, {action: 'author'});
  driver.elementClick.mockRejectedValueOnce(new Error('lost'));
  await tap((await full()).snapshot);
  expect(await read()).toEqual({active: false, stopped: 'interrupted', steps: []});
  await call(record, {action: 'author'});
  driver.getPageSource.mockResolvedValue('<app><android.widget.Button text="Go"/></app>');
  for (let i = 0; i < 5; i++) {
    await batch((await full()).snapshot, Array(8).fill(0));
  }
  expect((await read()).steps).toHaveLength(32);
  expect((await read()).stopped).toBe('limit');
});

test('runner history samples existing snapshots without polling or consuming the latest refs', async () => {
  const compact = fixture();
  expect(compact.tools.has(history)).toBe(false);
  expect(compact.tools.has(record)).toBe(false);
  const {call, driver, full, snapshot} = fixture('UiAutomator2', new AgentTracePlugin());
  const read = async (sessionId = 'a') => JSON.parse((await call(history, {sessionId})).content[0].text);
  const first = await full();
  await call(record, {action: 'start', snapshot: first.snapshot, atMs: 0, refs: [1, 0]});
  const commands = [{op: 'click', startMs: 1, endMs: 5}];
  const second = await full();
  await call(record, {action: 'mark', snapshot: second.snapshot, atMs: 6, commands});
  driver.getPageSource.mockResolvedValueOnce(xml('Two'));
  const last = await full();
  await call(record, {action: 'mark', snapshot: last.snapshot, atMs: 20});
  const evidence = await read();
  const rows = [
    ['Button', 'Two'],
    ['Button', 'One'],
  ];
  expect(evidence).toEqual({
    refs: [1, 0],
    samples: [
      {atMs: 0, commands: [], length: 2, rows},
      {atMs: 6, commands, length: 2, rows},
      {atMs: 20, commands: [], length: 1, rows: [null, ['Button', 'Two']]},
    ],
  });
  expect(await read()).toEqual(evidence);
  expect((await read('b')).samples).toEqual([]);
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect((await snapshot({since: last.snapshot})).isError).toBeFalsy();
  await call(record, {action: 'clear'});
  expect((await read()).samples).toEqual([]);
});

test('history rejects invalid marks without losing the preceding evidence', async () => {
  const {call, full, core, plugin} = fixture('UiAutomator2', new AgentTracePlugin());
  const first = await full();
  const start = {action: 'start', snapshot: first.snapshot, atMs: 4, refs: [0]};
  expect((await call(record, {...start, refs: [2]})).isError).toBe(true);
  await call(record, start);
  expect((await call(record, {action: 'mark', snapshot: first.snapshot, atMs: 7})).isError).toBe(true);
  const mark = {action: 'mark', snapshot: (await full()).snapshot, atMs: 9};
  expect((await call(record, start)).isError).toBe(true);
  for (const invalid of [{atMs: 3}, {refs: []}, {includeText: false}]) {
    expect((await call(record, {...mark, ...invalid})).isError).toBe(true);
  }
  for (const [startMs, endMs] of [
    [2, 5],
    [6, 10],
    [7, 5],
  ]) {
    expect((await call(record, {...mark, commands: [{op: 'click', startMs, endMs}]})).isError).toBe(true);
  }
  await expect(call(record, {...mark, commands: [{op: 'type', startMs: 4, endMs: 8, value: 'raw'}]})).rejects.toThrow();
  // A failed mark must not consume the snapshot or advance the runner clock.
  expect((await call(record, {...mark, atMs: 4})).isError).toBeFalsy();
  expect((await call(record, {...mark, action: 'clear'})).isError).toBe(true);
  expect(JSON.parse((await call(history, {})).content[0].text).samples).toHaveLength(2);
  await plugin.beforeCall({
    toolName: 'appium_context',
    args: {action: 'switch'},
    session: core,
  } as unknown as ToolCallContext);
  expect(JSON.parse((await call(history, {})).content[0].text).samples).toEqual([]);
});

test('history preserves a selection before a delayed reorder even when the final status is unchanged', async () => {
  const {call, driver, full} = fixture('UiAutomator2', new AgentTracePlugin());
  const screen = (status: string, ...items: string[]) =>
    '<app><android.widget.TextView displayed="true" text="' + status + '"/>' + items.map(button).join('') + '</app>';
  driver.getPageSource
    .mockResolvedValueOnce(screen('Ready', 'A', 'B'))
    .mockResolvedValueOnce(screen('A selected', 'A', 'B'))
    .mockResolvedValueOnce(screen('A selected', 'B', 'A'));
  await call(record, {action: 'start', snapshot: (await full()).snapshot, atMs: 0, refs: [0], includeText: true});
  const commands = [
    {op: 'click', startMs: 1, endMs: 2},
    {op: 'click', startMs: 3, endMs: 4},
  ];
  await call(record, {action: 'mark', snapshot: (await full()).snapshot, atMs: 5, commands});
  await call(record, {action: 'mark', snapshot: (await full()).snapshot, atMs: 10});
  expect(JSON.parse((await call(history, {})).content[0].text).samples).toMatchObject([
    {text: ['Ready'], rows: [['Button', 'A']]},
    {text: ['A selected'], rows: [['Button', 'A']], commands},
    {text: ['A selected'], rows: [['Button', 'B']], commands: []},
  ]);
});

test('history bounds all commands and samples, then starts cleanly with optional status text', async () => {
  const {call, full, driver, sessions} = fixture('UiAutomator2', new AgentTracePlugin());
  const read = async () => JSON.parse((await call(history, {})).content[0].text);
  const mark = async (atMs: number, commands: object[] = []) =>
    call(record, {action: 'mark', snapshot: (await full()).snapshot, atMs, commands});
  await call(record, {action: 'start', snapshot: (await full()).snapshot, atMs: 0, refs: [1]});
  const click = {op: 'click', startMs: 0, endMs: 0};
  expect((await mark(0, Array(32).fill(click))).isError).toBeFalsy();
  expect((await mark(0, [click])).isError).toBe(true);
  for (let i = 1; i <= 6; i++) {
    expect((await mark(i)).isError).toBeFalsy();
  }
  expect((await mark(7)).isError).toBe(true);
  expect((await read()).samples).toHaveLength(8);
  driver.getPageSource.mockResolvedValueOnce(
    '<hierarchy><android.widget.TextView displayed="true" text="Accepted"/></hierarchy>',
  );
  await call(record, {action: 'start', snapshot: (await full()).snapshot, atMs: 0, includeText: true});
  expect((await read()).samples).toEqual([{atMs: 0, commands: [], length: 0, rows: [], text: ['Accepted']}]);
  sessions.set('a', {sessionId: 'a', driver, metadata: {automationName: 'UiAutomator2'}});
  expect((await read()).samples).toEqual([]);
  sessions.delete('a');
  expect((await call(history, {})).isError).toBe(true);
});

const trace = {
  commands: Array.from({length: 9}, (_, i) => ({
    op: i === 4 ? 'click' : 'find',
    startMs: i * 10,
    endMs: i * 10 + 5,
  })),
  at: 4,
  reason: 'stale',
};

test('live locator batches preserve order and ambiguity in one observation', async () => {
  const {snapshot, driver} = fixture();
  driver.getPageSource.mockResolvedValueOnce(xml('Buy', 'Book', 'Book'));
  const buy = {label: 'Buy', ref: 0, labelSource: 'name', locator: {strategy: 'xpath', selector: '//*[@name="Buy"]'}};
  const result = await snapshot({locatorFor: ['Buy', 'Missing', 'Book', 'Buy']});
  expect(JSON.parse(result.content[0].text).targets).toEqual([
    buy,
    {label: 'Missing', locator: null},
    {label: 'Book', locator: null},
    buy,
  ]);
  for (const locatorFor of [[], [''], ['x'.repeat(97)], Array(9).fill('Buy')]) {
    await expect(snapshot({locatorFor})).rejects.toThrow();
  }
  expect((await snapshot({webview: 'start', locatorFor: ['Buy']})).isError).toBe(true);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
});

test('a runner can share frozen failure evidence and attach a later observation without consuming live refs', async () => {
  const {call, full, driver, snapshot} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  driver.getPageSource.mockResolvedValueOnce(`<app>
    <android.widget.Button content-desc="Refresh" enabled="true" displayed="true"/>
    <android.widget.Button content-desc="Reserve" enabled="false" displayed="true"/>
    <android.widget.TextView text="Calculating" resource-id="app:id/fare" displayed="true"/>
  </app>`);
  const saved = await call(traceTool, {...trace, since, save: true, refs: [0], includeText: true});
  const {id} = JSON.parse(saved.content[0].text);
  expect(id).toEqual(expect.any(String));
  const read = async (args = {}) => JSON.parse((await call(traceTool, {id, ...args})).content[0].text);
  const summary = await read();
  expect(summary).toMatchObject({text: [[], ['Calculating']], disabled: ['Reserve'], lengths: [2, 1]});
  expect(summary).not.toHaveProperty('snapshot');
  expect((await call(traceTool, {id, sessionId: 'b'})).isError).toBe(true);
  expect((await call(traceTool, {id: 'unknown'})).isError).toBe(true);
  expect((await snapshot({since})).isError).toBe(true);
  const latest = (await full()).snapshot;
  const settle = {action: 'settle', id, snapshot: latest, atMs: 100};
  expect((await call(record, {...settle, atMs: 84})).isError).toBe(true);
  expect((await call(record, settle)).isError).toBeFalsy();
  expect((await call(record, settle)).isError).toBe(true);
  expect(await read()).toEqual({
    ...summary,
    settled: {atMs: 100, length: 2, refs: [0], rows: [['Button', 'One']], text: []},
  });
  const refresh = {ref: 0, labelSource: 'content-desc', locator: {strategy: 'accessibility id', selector: 'Refresh'}};
  expect(await read({locatorFor: 'Refresh'})).toEqual({target: refresh});
  expect(await read({locatorFor: 'Unknown'})).toEqual({target: null});
  const details = await read({snapshot: true, locatorFor: ['Calculating', 'Reserve', 'Unknown', 'Refresh']});
  expect(details).toEqual({
    snapshot: {rows: [['Button', 'Refresh']], text: ['Calculating'], disabled: ['Reserve']},
    targets: [
      {label: 'Calculating', labelSource: 'text', locator: {strategy: 'id', selector: 'app:id/fare'}},
      {
        label: 'Reserve',
        labelSource: 'content-desc',
        enabled: false,
        locator: {strategy: 'accessibility id', selector: 'Reserve'},
      },
      {label: 'Unknown', locator: null},
      {label: 'Refresh', ...refresh},
    ],
  });
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect((await snapshot({since: latest})).isError).toBeFalsy();
  await call(record, {action: 'clear'});
  expect((await call(traceTool, {id})).isError).toBe(true);
});

test('saved failures reject mixed requests and expire on replacement or context switch', async () => {
  const {call, driver, full, core, plugin} = fixture('UiAutomator2', new AgentTracePlugin());
  const save = async () => {
    const since = (await full()).snapshot;
    return JSON.parse((await call(traceTool, {...trace, since, save: true})).content[0].text).id;
  };
  const id = await save();
  for (const args of [
    {id, ...trace},
    {id, save: true},
    {id, locatorFor: []},
    {id, locatorFor: Array(9).fill('One')},
    {snapshot: true},
  ]) {
    await expect(call(traceTool, args)).rejects.toThrow();
  }
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  const next = await save();
  expect((await call(traceTool, {id})).isError).toBe(true);
  await plugin.beforeCall({
    toolName: 'appium_context',
    args: {action: 'switch'},
    session: core,
  } as unknown as ToolCallContext);
  expect((await call(traceTool, {id: next})).isError).toBe(true);
});

test('reading permissions preserves a saved failure but resetting permissions expires it', async () => {
  const {call, full, before} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  const {id} = JSON.parse((await call(traceTool, {...trace, since, save: true})).content[0].text);
  await before('appium_mobile_permissions', 'get');
  expect((await call(traceTool, {id})).isError).toBeFalsy();
  await before('appium_mobile_permissions', 'reset');
  expect((await call(traceTool, {id})).isError).toBe(true);
});

test('the summary limits disabled labels without truncating the saved snapshot or locator index', async () => {
  const {call, driver, full} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  const labels = ['A', 'B', 'C', 'D'];
  driver.getPageSource.mockResolvedValueOnce(
    '<app>' +
      labels
        .map((label) => `<android.widget.Button content-desc="${label}" displayed="true" enabled="false"/>`)
        .join('') +
      '</app>',
  );
  const saved = await call(traceTool, {...trace, since, save: true});
  const {id} = JSON.parse(saved.content[0].text);
  const summary = await call(traceTool, {id});
  expect(JSON.parse(summary.content[0].text).disabled).toEqual(labels.slice(0, 3));
  const details = await call(traceTool, {id, snapshot: true, locatorFor: 'D'});
  expect(JSON.parse(details.content[0].text)).toMatchObject({
    snapshot: {disabled: labels},
    target: {locator: {selector: 'D'}},
  });
});

test('a redacted input still makes a matching control label ambiguous', async () => {
  const {call, driver, full, snapshot} = fixture('UiAutomator2', new AgentTracePlugin());
  const source = `<app>
    <android.widget.Button content-desc="Book"/>
    <android.widget.EditText text="Book" resource-id="app:id/input"/>
  </app>`;
  driver.getPageSource.mockResolvedValue(source);
  expect(JSON.parse((await snapshot({locatorFor: 'Book'})).content[0].text).target).toBeNull();
  const since = (await full()).snapshot;
  const saved = await call(traceTool, {...trace, since, save: true});
  const {id} = JSON.parse(saved.content[0].text);
  const result = await call(traceTool, {id, locatorFor: 'Book', snapshot: true});
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    target: null,
    snapshot: {
      rows: [
        ['Button', 'Book'],
        ['EditText', ''],
      ],
    },
  });
});

test('clear cannot acknowledge deletion while a failure snapshot is being saved', async () => {
  const {call, driver, full} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  let clearRejected: boolean | undefined;
  driver.getPageSource.mockImplementationOnce(async () => {
    clearRejected = (await call(record, {action: 'clear'})).isError;
    return xml('Updated');
  });
  const saved = await call(traceTool, {...trace, since, save: true});
  expect(clearRejected).toBe(true);
  expect(saved.isError).toBeFalsy();
  const {id} = JSON.parse(saved.content[0].text);
  expect((await call(record, {action: 'clear'})).isError).toBeFalsy();
  expect((await call(traceTool, {id})).isError).toBe(true);
});

test('saved evidence omits input values, hidden buttons and ambiguous Android locators', async () => {
  const {call, driver, full} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  driver.getPageSource.mockResolvedValueOnce(`<app>
    <android.widget.EditText text="private" resource-id="app:id/input"/>
    <android.widget.Button password="true" content-desc="sensitive" displayed="true" enabled="false"/>
    <android.widget.Button content-desc="hidden" displayed="false" enabled="false"/>
    <android.widget.Button content-desc="Buy" displayed="true" enabled="false"/>
    <android.widget.Button content-desc="Buy" displayed="true" enabled="true"/>
    <android.widget.TextView text="Fare" resource-id="app:id/title" displayed="true"/>
    <android.widget.TextView text="Price" resource-id="app:id/title" displayed="true"/>
  </app>`);
  const saved = await call(traceTool, {...trace, since, save: true, includeText: true});
  const {id} = JSON.parse(saved.content[0].text);
  for (const options of [{}, {snapshot: true}]) {
    expect((await call(traceTool, {id, ...options})).content[0].text).not.toMatch(
      /private|sensitive|hidden|app:id\/input/,
    );
  }
  for (const locatorFor of ['Buy', 'Fare', 'Price', 'private']) {
    const result = await call(traceTool, {id, locatorFor});
    expect(JSON.parse(result.content[0].text)).toEqual({target: null});
  }
});

test('trace is opt-in and reports bounded command and UI evidence, never actionable refs', async () => {
  expect(fixture().tools.has(traceTool)).toBe(false);
  const {call, full, driver, snapshot} = fixture('UiAutomator2', new AgentTracePlugin());
  const labels = Array.from({length: 72}, (_, i) => 'Item ' + i);
  driver.getPageSource.mockResolvedValueOnce(xml(...labels)).mockResolvedValueOnce(xml(...labels.reverse()));
  const {snapshot: since} = await full();
  const result = await call(traceTool, {...trace, since, refs: [24]});
  const report = JSON.parse(result.content[0].text);
  expect(report).toMatchObject({
    base: since,
    at: 4,
    first: 2,
    total: 9,
    reason: 'stale',
    commands: trace.commands.slice(2, 7),
    lengths: [72, 72],
    changed: 72,
  });
  expect(report.rows).toEqual([24, 0, 1, 2].map((i) => [i, ['Button', 'Item ' + i], ['Button', 'Item ' + (71 - i)]]));
  expect(report).not.toHaveProperty('snapshot');
  expect(report).not.toHaveProperty('text');
  expect((await snapshot({since})).isError).toBe(true);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('trace reports unchanged, added and removed rows and clips the window at the edges', async () => {
  const {call, full, driver} = fixture('XCUITest', new AgentTracePlugin());
  const screen = (...labels: string[]) => ({
    type: 'Application',
    isEnabled: '1',
    isVisible: '1',
    children: labels.map((name) => ({type: 'Button', name, isEnabled: '1', isVisible: '1'})),
  });
  const from = screen('One', 'Two');
  const to = screen('One', 'Two', 'Three');
  driver.executeScript
    .mockResolvedValueOnce(from)
    .mockResolvedValueOnce(to)
    .mockResolvedValueOnce(to)
    .mockResolvedValueOnce(from);
  const read = async (at: number) =>
    JSON.parse(
      (
        await call(traceTool, {
          ...trace,
          since: (await full()).snapshot,
          refs: [0],
          at,
        })
      ).content[0].text,
    );
  expect(await read(0)).toMatchObject({
    first: 0,
    commands: trace.commands.slice(0, 3),
    changed: 1,
    rows: [
      [0, ['Button', 'One'], ['Button', 'One']],
      [2, null, ['Button', 'Three']],
    ],
  });
  expect(await read(8)).toMatchObject({
    first: 6,
    commands: trace.commands.slice(6),
    changed: 1,
    rows: [
      [0, ['Button', 'One'], ['Button', 'One']],
      [2, ['Button', 'Three'], null],
    ],
  });
});

test('trace refuses unrelated sessions, invalid windows and protocol payloads', async () => {
  const {call, full, driver} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  const request = (overrides: object) => call(traceTool, {...trace, since, ...overrides});
  expect((await request({sessionId: 'b'})).isError).toBe(true);
  await expect(request({at: 9})).rejects.toThrow();
  for (const commands of [
    [],
    Array(33).fill(trace.commands[0]),
    [{op: 'type', startMs: 0, endMs: 1, value: 'private'}],
    [{op: 'click', startMs: 2, endMs: 1}],
    trace.commands.slice(0, 2).reverse(),
  ]) {
    await expect(request({commands, at: 0})).rejects.toThrow();
  }
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  driver.getAppiumContext.mockResolvedValue('WEBVIEW_app');
  expect((await request({})).isError).toBe(true);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
});

test('trace limits long labels and counts changes outside the prefix', async () => {
  const {call, full, driver} = fixture('UiAutomator2', new AgentTracePlugin());
  const prefix = 'x'.repeat(94);
  driver.getPageSource.mockResolvedValueOnce(xml(prefix + '🚂 ABC')).mockResolvedValueOnce(xml(prefix + '🚂 DEF'));
  const result = await call(traceTool, {...trace, since: (await full()).snapshot});
  const clipped = ['Button', prefix + '…'];
  expect(JSON.parse(result.content[0].text)).toMatchObject({changed: 1, rows: [[0, clipped, clipped]]});
});

test('an invalid trace ref preserves the baseline for a corrected request without reading the UI', async () => {
  const {call, full, driver} = fixture('UiAutomator2', new AgentTracePlugin());
  const since = (await full()).snapshot;
  const invalid = await call(traceTool, {...trace, since, refs: [0, 2]});
  expect(invalid.isError).toBe(true);
  expect(invalid.content[0].text).toContain('Unknown pre-operation ref');
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  driver.getPageSource.mockResolvedValueOnce(xml('Two', 'One'));
  const corrected = await call(traceTool, {...trace, since, refs: [0]});
  expect(JSON.parse(corrected.content[0].text)).toMatchObject({base: since, changed: 2});
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('trace includes status text only on request, and does not infer success from identical rows', async () => {
  const {call, full, driver} = fixture('UiAutomator2', new AgentTracePlugin());
  const status = (s: string) => '<app><android.widget.TextView text="' + s + '" displayed="true"/></app>';
  driver.getPageSource.mockResolvedValueOnce(status('Ready')).mockResolvedValueOnce(status('Done'));
  const since = (await full()).snapshot;
  const r = await call(traceTool, {...trace, since, includeText: true});
  expect(JSON.parse(r.content[0].text)).toMatchObject({
    changed: 0,
    rows: [],
    reason: 'stale',
    text: [['Ready'], ['Done']],
  });
});

function webFixture() {
  const f = fixture();
  f.driver.getAppiumContext.mockResolvedValue('WEBVIEW_demo');
  const read = async (webview: string, sessionId = 'a') => {
    const result = await f.snapshot({sessionId, webview});
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  return {...f, read};
}

const frame = (...rows: [string, string, string][]) => ({
  truncated: false,
  rows: rows.map(([key, label, id]) => ({key, state: ['button', label], element: {ELEMENT: id}})),
});

test('WebView timeline skips the inner text of containers with editable descendants', async () => {
  const {driver, read} = webFixture();
  const group = {
    localName: 'div',
    innerText: 'private input',
    getClientRects: () => [{}],
    closest: () => null,
    matches: (selector: string) => selector.includes('[role]'),
    getAttribute: () => null,
    querySelector: (selector: string) => (selector.includes('[contenteditable]') ? {} : null),
  };
  driver.executeScript.mockImplementation(async (script) =>
    runInNewContext(`(() => {${script}})()`, {
      document: {querySelectorAll: () => [group, {...group, innerText: 'Ready', querySelector: () => null}]},
      getComputedStyle: () => ({visibility: 'visible'}),
    }),
  );
  expect((await read('diff')).rows).toEqual([
    ['@0', 'div', ''],
    ['@1', 'div', 'Ready'],
  ]);
});

test('compact WebView diff detects a new ID with identical text and a later change without returning IDs', async () => {
  const {driver, read} = webFixture();
  driver.executeScript
    .mockResolvedValueOnce(frame(['#seat', '5A', 'old-id']))
    .mockResolvedValueOnce(frame(['#seat', '5A', 'new-id']))
    .mockResolvedValue(frame(['#seat', 'Booked', 'new-id']));
  expect(await read('start')).toEqual({saved: 'start'});
  expect(await read('mark')).toEqual({saved: 'mark'});
  const result = await read('diff');
  expect(result).toEqual({
    rows: [['#seat', 'button', '5A']],
    changes: [
      {afterMs: expect.any(Number), replaced: ['#seat']},
      {afterMs: expect.any(Number), changed: [['#seat', 'button', 'Booked']]},
    ],
  });
  expect((await read('diff')).changes).toHaveLength(2);
  expect((await read('diff', 'b')).changes).toEqual([]);
});

test('WebView timeline bounds history and reports order, insertions, removals and truncation', async () => {
  const {driver, read} = webFixture();
  driver.executeScript
    .mockResolvedValueOnce(frame())
    .mockResolvedValueOnce(frame(['#a', 'A', 'a'], ['#b', 'B', 'b']))
    .mockResolvedValueOnce(frame(['#b', 'B', 'b'], ['#a', 'A', 'a']))
    .mockResolvedValue({...frame(['#c', 'C', 'c']), truncated: true});
  await read('start');
  await read('mark');
  await read('mark');
  expect(await read('diff')).toEqual({
    rows: [
      ['#a', 'button', 'A'],
      ['#b', 'button', 'B'],
    ],
    changes: [
      {afterMs: expect.any(Number), order: ['#b', '#a']},
      {afterMs: expect.any(Number), changed: [['#c', 'button', 'C']], removed: ['#b', '#a'], order: ['#c']},
    ],
    truncated: true,
  });
  await read('start');
  expect((await read('diff')).changes).toEqual([{afterMs: expect.any(Number)}]);
});

test('WebView samples reject mixed options and native contexts and invalidate on a context switch', async () => {
  const {driver, read, snapshot, plugin, core} = webFixture();
  expect((await snapshot({webview: 'diff', since: 'native'})).isError).toBe(true);
  driver.getAppiumContext.mockResolvedValueOnce('NATIVE_APP');
  expect((await snapshot({webview: 'start'})).isError).toBe(true);
  expect(driver.executeScript).not.toHaveBeenCalled();
  driver.executeScript.mockResolvedValue(frame());
  expect((await snapshot({webview: 'diff', includeText: true})).isError).toBeFalsy();
  await read('start');
  await plugin.beforeCall({
    toolName: 'appium_context',
    args: {action: 'switch'},
    session: core,
  } as unknown as ToolCallContext);
  expect((await read('diff')).changes).toEqual([]);
  driver.getAppiumContext.mockResolvedValueOnce('WEBVIEW_demo').mockResolvedValueOnce('WEBVIEW_other');
  expect((await snapshot({webview: 'mark'})).isError).toBe(true);
  expect((await read('diff')).changes).toEqual([]);
});

test('WebView samples share the session lock and discard results after session replacement', async () => {
  const {driver, read, snapshot, sessions} = webFixture();
  driver.executeScript.mockResolvedValue(frame());
  const pending = snapshot({webview: 'start'});
  expect((await snapshot({webview: 'mark'})).isError).toBe(true);
  sessions.set('a', {sessionId: 'a', driver, metadata: {automationName: 'UiAutomator2'}});
  expect((await pending).isError).toBe(true);
  expect((await read('diff')).changes).toEqual([]);
});

test('native filtering, hidden subtrees, duplicate controls and secure fields', () => {
  const controls = controlsFromXml(`<app><layout displayed="false">${button('hidden')}</layout>
    <XCUIElementTypeStaticText name="decoration"/>${button('repeat')}${button('repeat')}
    <node class="android.widget.EditText" resource-id="password" password="true" text="secret"/>
    <XCUIElementTypeButton label="Say &quot;it's ok&quot;" selected="true"/></app>`);
  expect(controls.map((c) => c.row)).toEqual([
    ['EditText', 'password'],
    ['Button', `Say "it's ok" (selected)`],
  ]);
  expect(JSON.stringify(controls)).not.toContain('secret');
  expect(controls[1].selector).toContain('concat(');
});

test('refs require the latest generation of the same session instance', async () => {
  const {full, tap, sessions, driver} = fixture();
  const a = await full();
  const b = await full('b');
  expect((await tap(a.snapshot, 0, 'b')).isError).toBe(true);
  expect((await tap(b.snapshot)).isError).toBe(true);
  expect((await tap(a.snapshot, 20)).isError).toBe(true);
  await full();
  expect((await tap(a.snapshot)).isError).toBe(true);
  sessions.set('b', {sessionId: 'b', driver, metadata: {automationName: 'UiAutomator2'}});
  expect((await tap(b.snapshot, 0, 'b')).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('full, unchanged, changed, inserted and removed rows reconstruct each screen', async () => {
  const {driver, full, snapshot, tap} = fixture();
  const {rows, snapshot: base} = await full();
  expect(rows).toEqual([
    ['Button', 'One'],
    ['Button', 'Two'],
  ]);
  const same = JSON.parse((await snapshot({since: base})).content[0].text);
  expect(same.rows).toEqual(rows);
  driver.getPageSource.mockResolvedValue(xml('One', 'Three', 'Four'));
  const changed = JSON.parse((await tap(same.snapshot, 1)).content[0].text);
  expect(driver.elementClick).toHaveBeenCalledWith('button-id');
  expect(changed).toMatchObject({
    completed: 1,
    rows: [
      ['Button', 'One'],
      ['Button', 'Three'],
      ['Button', 'Four'],
    ],
  });
  driver.getPageSource.mockResolvedValue(xml('One'));
  expect(JSON.parse((await snapshot({since: changed.snapshot})).content[0].text)).toMatchObject({
    rows: [['Button', 'One']],
  });
});

test.each([[], [{ELEMENT: 'a'}, {ELEMENT: 'b'}], [{}]])(
  'fails closed on missing or ambiguous live match %#',
  async (...matches) => {
    const {driver, full, tap} = fixture();
    driver.findElements.mockResolvedValue(matches);
    const {snapshot} = await full();
    expect((await tap(snapshot)).isError).toBe(true);
    expect((await tap(snapshot)).content[0].text).toMatch(/stale/i);
    expect(driver.elementClick).not.toHaveBeenCalled();
  },
);

test('session or context change during lookup prevents tap', async () => {
  const {driver, full, tap, snapshot} = fixture();
  expect((await snapshot({sessionId: 'missing'})).isError).toBe(true);
  const initial = await full();
  driver.getAppiumContext.mockResolvedValueOnce('NATIVE_APP').mockResolvedValueOnce('WEBVIEW_1');
  expect((await tap(initial.snapshot)).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('concurrent tap on the same generation dispatches once', async () => {
  const {driver, full, tap} = fixture();
  const {snapshot} = await full();
  const [first, second] = await Promise.all([tap(snapshot), tap(snapshot)]);
  expect(first.isError).toBeFalsy();
  expect(second.content[0].text).toMatch(/busy/i);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

test('reports uncertain and completed action outcomes and consumes the ref on failure', async () => {
  const {driver, full, tap} = fixture();
  const first = await full();
  driver.elementClick.mockRejectedValueOnce(new Error('timeout'));
  expect((await tap(first.snapshot)).content[0].text).toMatch(/outcome unknown/);
  const second = await full();
  driver.getPageSource.mockRejectedValueOnce(new Error('source unavailable'));
  expect((await tap(second.snapshot)).content[0].text).toMatch(/Tap completed, observation failed/);
  expect((await tap(second.snapshot)).content[0].text).toMatch(/Stale/);
});

test.each([
  {ignoreUnimportantViews: true},
  {ignoreUnimportantViews: false, waitForIdleTimeout: 100},
  {snapshotMaxDepth: 3},
])('hierarchy settings invalidate refs and watch baselines for the affected session: %j', async (settings) => {
  const {plugin, core, full, snapshot, tap, driver} = fixture();
  const a = await full();
  const b = await full('b');
  await plugin.beforeCall({
    toolName: 'appium_driver_settings',
    args: {sessionId: 'a', action: 'update', settings},
    session: core as unknown as AppiumMcpCore,
  });
  const watch = {label: 'One', until: 'gone', ms: 0};
  expect((await snapshot({since: a.snapshot, watch})).content[0].text).toMatch(/stale/i);
  expect((await tap(a.snapshot)).content[0].text).toMatch(/stale/i);
  expect(driver.findElements).not.toHaveBeenCalled();
  expect((await tap(b.snapshot, 0, 'b')).isError).toBeFalsy();
  expect((await tap((await full()).snapshot)).isError).toBeFalsy();
});

test('a hierarchy update during a watch discards the in-flight result', async () => {
  const {plugin, core, full, snapshot, driver} = fixture();
  const first = await full();
  driver.getPageSource.mockImplementationOnce(async () => {
    await plugin.beforeCall({
      toolName: 'appium_driver_settings',
      args: {action: 'update', settings: {ignoreUnimportantViews: true}},
      session: core as unknown as AppiumMcpCore,
    });
    return xml('Two');
  });
  const result = await snapshot({since: first.snapshot, watch: {label: 'One', until: 'gone', ms: 0}});
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('screen or native context changed');
});

test('reading driver settings and updating timeouts preserve current refs', async () => {
  const {plugin, core, full, tap} = fixture();
  const first = await full();
  for (const args of [
    {action: 'get'},
    {action: 'update', settings: {waitForIdleTimeout: 100, waitForSelectorTimeout: 200}},
  ]) {
    await plugin.beforeCall({
      toolName: 'appium_driver_settings',
      args,
      session: core as unknown as AppiumMcpCore,
    });
  }
  expect((await tap(first.snapshot)).isError).toBeFalsy();
});

test('an MCP context switch invalidates the generation even after returning to native', async () => {
  const {plugin, core, full, tap, driver} = fixture();
  const {snapshot} = await full();
  await plugin.beforeCall({
    toolName: 'appium_context',
    args: {action: 'switch'},
    session: core as unknown as AppiumMcpCore,
  });
  expect((await tap(snapshot)).content[0].text).toMatch(/Stale/);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test.each([
  {inputRefs: false, excluded: 'placeholderValue,minValue,maxValue'},
  {inputRefs: true, excluded: 'minValue,maxValue'},
])('selects WDA exclusions for inputRefs=$inputRefs', async ({inputRefs, excluded}) => {
  const {driver, full} = fixture('XCUITest', new AgentFocusedPlugin({iosInputRefs: inputRefs}));
  driver.executeScript.mockResolvedValue({type: 'Button', name: 'Next', isEnabled: '1', isVisible: '1'});
  await full();
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: source', [
    {
      format: 'json',
      excludedAttributes: 'accessible,nativeAccessibilityElement,frame,nativeFrame,focused,customActions,' + excluded,
    },
  ]);
});

test('requests WDA JSON with source-side exclusions and keeps actionable descendants in source order', async () => {
  const {driver, full, tap} = fixture('XCUITest');
  const node = (type: string, label: string, extra: Record<string, unknown> = {}) => ({
    type,
    label,
    isEnabled: '1',
    isVisible: '1',
    ...extra,
  });
  const button = node('Button', 'Continue');
  driver.executeScript.mockResolvedValue(
    node('Application', 'Demo', {
      children: [
        node('StaticText', 'Heading'),
        node('Other', '', {children: [button]}),
        node('Other', '', {isVisible: '0', children: [node('Button', 'Add')]}),
        node('Button', 'Disabled', {isEnabled: '0'}),
        node('Button', ''),
        node('Button', 'Repeated'),
        node('Button', 'Repeated'),
        node('Link', 'Details'),
      ],
    }),
  );
  const initial = await full();
  expect(initial.rows).toEqual([
    ['Button', 'Continue'],
    ['Button', 'Add'],
    ['Link', 'Details'],
  ]);
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: source', [
    {
      format: 'json',
      excludedAttributes:
        'accessible,nativeAccessibilityElement,frame,nativeFrame,focused,customActions,placeholderValue,minValue,maxValue',
    },
  ]);
  driver.executeScript.mockResolvedValue(node('Application', '', {children: [node('Button', 'Done')]}));
  const result = await tap(initial.snapshot);
  expect(JSON.parse(result.content[0].text)).toMatchObject({rows: [['Button', 'Done']]});
  expect(driver.findElements).toHaveBeenCalledWith(
    '-ios class chain',
    expect.stringContaining('XCUIElementTypeButton'),
  );
  expect(driver.getPageSource).not.toHaveBeenCalled();
});

test('rejects malformed WDA JSON and invalidates the old snapshot', async () => {
  const {driver, full, snapshot, tap} = fixture('XCUITest');
  driver.executeScript.mockResolvedValueOnce({type: 'Button', name: 'Start', isEnabled: '1', isVisible: '1'});
  const initial = await full();
  driver.executeScript.mockResolvedValue({type: 'Button', name: 'Unknown visibility', isEnabled: '1'});
  expect((await snapshot({since: initial.snapshot})).isError).toBe(true);
  expect((await tap(initial.snapshot)).content[0].text).toMatch(/Stale/);
});

function desktopFixture(browserName?: string, platform = 'Windows', plugin = new AgentUiPlugin()) {
  const f = fixture('Other', plugin);
  for (const session of f.sessions.values()) {
    Object.assign(session.metadata, {platform, capabilities: {browserName}});
  }
  const driver = Object.assign(f.driver, {
    getWindowHandle: jest.fn(async () => 'window-1'),
    getAppiumExtensions: jest.fn(async (): Promise<unknown> => ({rest: {driver: {'windows: invoke': {}}}})),
  });
  const act = (snapshot: string, action = 'tap', ref = 0) =>
    f.call('appium_agent_actions', {snapshot, steps: [{action, ref}]});
  return {...f, driver, act};
}

const webButton = {role: 'Button', label: 'Book', element: {ELEMENT: 'stable'}};

test('locatorFor reports only the requested label and stays current even when rows do not change', async () => {
  const {driver, snapshot, full} = desktopFixture('browser');
  const row = {...webButton, source: 'aria-label', value: 'Book'};
  const rows = [
    row,
    ...Array.from({length: 12}, (_, i) => ({...row, label: 'Link ' + i, element: {ELEMENT: 'link' + i}})),
  ];
  driver.executeScript.mockResolvedValue(rows);
  const baseline = await full();
  expect(baseline).not.toHaveProperty('target');
  const read = async (since: string) => JSON.parse((await snapshot({since, locatorFor: 'Book'})).content[0].text);
  const next = await read(baseline.snapshot);
  expect(next.updates).toEqual([]);
  expect(next.target).toEqual({
    ref: 0,
    labelSource: 'aria-label',
    locator: {strategy: 'css selector', selector: 'button[aria-label="Book"]'},
  });
  driver.executeScript.mockResolvedValue([{...row, source: 'innerText'}, ...rows.slice(1)]);
  const changed = await read(next.snapshot);
  expect(changed.updates).toEqual([]);
  expect(changed.target).toEqual({
    ref: 0,
    labelSource: 'innerText',
    locator: {strategy: 'xpath', selector: '//button[normalize-space(.)="Book"]'},
  });
  expect(driver.executeScript).toHaveBeenCalledTimes(3);
  expect(driver.findElements).not.toHaveBeenCalled();
  expect(driver.getPageSource).not.toHaveBeenCalled();
});

test('browser candidates escape quotes and backslashes, and never emit browser element IDs', async () => {
  const {driver, snapshot} = desktopFixture('browser');
  const value = 'Go "east" \\ west';
  driver.executeScript.mockResolvedValue([{...webButton, role: 'Link', label: value, source: 'aria-label', value}]);
  const raw = (await snapshot({locatorFor: value})).content[0].text;
  expect(raw).not.toContain('stable');
  expect(JSON.parse(raw).target.locator.selector).toEqual('a[href][aria-label="Go \\"east\\" \\\\ west"]');
});

test('Windows locatorFor uses the observed Name rather than a positional AutomationId or RuntimeId', async () => {
  const {driver, snapshot} = desktopFixture();
  driver.getPageSource.mockResolvedValue(uiaScreen('Ready'));
  const raw = (await snapshot({locatorFor: 'Book'})).content[0].text;
  expect(JSON.parse(raw).target).toEqual({
    ref: 0,
    labelSource: 'Name',
    locator: {strategy: 'name', selector: 'Book'},
  });
  expect(raw).not.toMatch(/42\.123|submit|private/);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
});

test('native locatorFor follows the label precedence and omits ambiguous, sensitive or missing targets', async () => {
  const {driver, snapshot} = fixture('Espresso');
  driver.getPageSource.mockResolvedValue(`<app>
    <android.widget.Button content-desc="Book" text="Other"/>
    <android.widget.Button text="Repeat" resource-id="a"/>
    <android.widget.Button text="Repeat" resource-id="b"/>
    <android.widget.EditText resource-id="input" text="Private"/>
    <android.widget.Button password="true" content-desc="Password"/>
  </app>`);
  const read = async (locatorFor: string) => JSON.parse((await snapshot({locatorFor})).content[0].text).target;
  expect(await read('Book')).toEqual({
    ref: 0,
    labelSource: 'content-desc',
    locator: {strategy: 'accessibility id', selector: 'Book'},
  });
  for (const label of ['Repeat', 'Password', 'Private', 'Missing']) {
    expect(await read(label)).toBeNull();
  }
  await expect(snapshot({locatorFor: ''})).rejects.toThrow();
  await expect(snapshot({locatorFor: 'x'.repeat(97)})).rejects.toThrow();
  expect((await snapshot({webview: 'diff', locatorFor: 'Book'})).isError).toBe(true);
});

test.each([
  ['\u00a0Book', false],
  ['Book\u00a0', false],
  ['\t Book \r\n', true],
] as const)('desktop XPath uses XML whitespace for %j', async (text, matches) => {
  const {driver, snapshot} = desktopFixture('browser');
  const button = {
    ELEMENT: 'book',
    innerText: text,
    textContent: text,
    getAttribute: () => null,
    matches: (selector: string) => selector === 'button',
    closest: () => null,
    querySelector: () => null,
    getClientRects: () => [{}],
  };
  driver.executeScript.mockImplementation(async (script) =>
    runInNewContext(`(() => {${script}})()`, {
      document: {querySelectorAll: () => [button]},
      getComputedStyle: () => ({visibility: 'visible'}),
    }),
  );
  const result = JSON.parse((await snapshot({locatorFor: 'Book'})).content[0].text);
  expect(result.target).toEqual({
    ref: 0,
    labelSource: 'innerText',
    locator: matches ? {strategy: 'xpath', selector: '//button[normalize-space(.)="Book"]'} : null,
  });
});

test('history rejects a mark from another desktop window without disclosing handles', async () => {
  const {driver, full, call} = desktopFixture('browser', 'linux', new AgentTracePlugin());
  driver.executeScript.mockResolvedValue([webButton]);
  const first = await full();
  await call(record, {action: 'start', snapshot: first.snapshot, refs: [0], atMs: 0});
  driver.getWindowHandle.mockResolvedValue('window-2');
  const second = await full();
  expect((await call(record, {action: 'mark', snapshot: second.snapshot, atMs: 10})).isError).toBe(true);
  const result = (await call(history, {})).content[0].text;
  expect(result).not.toContain('window-');
  expect(JSON.parse(result).samples).toHaveLength(1);
  expect((await call(record, {action: 'start', snapshot: second.snapshot, refs: [0], atMs: 0})).isError).toBeFalsy();
});

test('desktop DOM uses referenced names and ignores decorative icons without dropping their controls', async () => {
  const {driver, full, snapshot, act} = desktopFixture('browser');
  const makeNode = (innerText: string, attrs: Record<string, string> = {}) => ({
    innerText,
    getAttribute: (key: string) => attrs[key],
    matches: (selector: string) => selector === 'button',
    closest: () => null,
    querySelector: (selector: string) => (selector.includes('aria-hidden') && !innerText ? {} : null),
    getClientRects: () => [{}],
  });
  const close = {...makeNode('', {'aria-label': 'Close'}), ELEMENT: 'close'};
  const retry = {...makeNode(''), textContent: 'Retry×', ELEMENT: 'retry'};
  const icon = {...makeNode('×'), closest: () => ({})};
  const createTreeWalker = () => {
    const nodes = [
      {parentElement: retry, data: 'Re'},
      {parentElement: makeNode('try'), data: 'try'},
      {parentElement: icon, data: '×'},
    ];
    let index = -1;
    return {
      get currentNode() {
        return nodes[index];
      },
      nextNode: () => nodes[++index],
    };
  };
  const train = {
    ...makeNode('Select', {'aria-labelledby': 'time name', 'aria-label': 'fallback'}),
    ELEMENT: 'train',
  };
  const labels: Record<string, string> = {time: '08:30', name: 'Express'};
  driver.executeScript.mockImplementation(async (script) =>
    runInNewContext(`(() => {${script}})()`, {
      document: {
        querySelectorAll: () => [close, train, retry],
        getElementById: (id: string) => makeNode(labels[id]),
        createTreeWalker,
      },
      NodeFilter: {SHOW_TEXT: 4},
      getComputedStyle: () => ({visibility: 'visible'}),
    }),
  );
  const before = await full();
  expect(before.rows).toEqual([
    ['Button', 'Close'],
    ['Button', '08:30 Express'],
    ['Button', 'Retry'],
  ]);
  const retrySnapshot = JSON.parse((await snapshot({locatorFor: 'Retry'})).content[0].text);
  expect(retrySnapshot.target).toEqual({ref: 2, labelSource: 'innerText', locator: null});
  labels.name = 'Local';
  const result = await act(retrySnapshot.snapshot, 'tap', 1);
  expect(result.isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('ambiguous desktop controls do not suppress a matching heading', async () => {
  const {driver, snapshot} = desktopFixture('browser');
  driver.executeScript.mockResolvedValue([
    {role: 'Text', label: 'Book', element: null},
    webButton,
    {...webButton, element: {ELEMENT: 'other'}},
  ]);
  expect(JSON.parse((await snapshot({includeText: true})).content[0].text)).toMatchObject({
    rows: [],
    text: ['Book'],
  });
});

test('desktop browser snapshots read rendered controls and revalidate element identity before dispatch', async () => {
  const {driver, full, act} = desktopFixture('browser', 'linux');
  driver.executeScript
    .mockResolvedValueOnce([webButton])
    .mockResolvedValueOnce([webButton])
    .mockResolvedValueOnce([{role: 'Text', label: 'Booked', element: null}]);
  const before = await full();
  expect(before.rows).toEqual([['Button', 'Book']]);
  const result = await act(before.snapshot);
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, text: ['Booked']});
  expect(driver.elementClick).toHaveBeenCalledWith('stable');
  expect(driver.getAppiumContext).not.toHaveBeenCalled();
  expect(driver.getPageSource).not.toHaveBeenCalled();
});

test('untilLabel uses the same desktop observation and never clicks again while waiting', async () => {
  const {driver, full, call} = desktopFixture('browser', 'linux');
  driver.executeScript
    .mockResolvedValueOnce([webButton])
    .mockResolvedValueOnce([webButton])
    .mockResolvedValueOnce([webButton])
    .mockResolvedValueOnce([{role: 'Text', label: 'Booked', element: null}]);
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [{action: 'tap', ref: 0}],
    untilLabel: 'Booked',
  });
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, targetReached: true, text: ['Booked']});
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).not.toHaveBeenCalled();
});

test('browser snapshots reject a changed window, a replaced node, a renamed control or an ambiguous label', async () => {
  const {driver, full, act} = desktopFixture('browser');
  for (const [next, reason] of [
    [[{...webButton, element: {ELEMENT: 'new'}}], 'replaced (stale)'],
    [[{...webButton, label: 'Cancel'}], 'No matching control'],
    [[webButton, webButton], 'ambiguous'],
  ] as const) {
    driver.executeScript.mockResolvedValueOnce([webButton]).mockResolvedValueOnce(next);
    const failed = await act((await full()).snapshot);
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain(reason);
  }
  driver.executeScript.mockResolvedValue([webButton]);
  const before = await full();
  driver.getWindowHandle.mockResolvedValue('window-2');
  expect((await act(before.snapshot)).isError).toBe(true);
  expect((await act((await full()).snapshot, 'double_tap')).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('a browser name on a mobile session cannot bypass the native context check', async () => {
  const {driver, snapshot} = desktopFixture('chrome', 'Android');
  driver.getAppiumContext.mockResolvedValue('WEBVIEW_test');
  expect((await snapshot()).isError).toBe(true);
  expect(driver.executeScript).not.toHaveBeenCalled();
});

const uiaAttrs = 'IsEnabled="True" IsOffscreen="False" IsPassword="False"';
const uiaButton = `<Button ${uiaAttrs} Name="Book" AutomationId="submit" RuntimeId="42.123"/>`;
const uiaScreen = (status: string) => `<Window ${uiaAttrs}>
  <Text ${uiaAttrs} Name="${status}" Value="private"/>
  <TitleBar ${uiaAttrs}>${uiaButton}</TitleBar><Edit ${uiaAttrs}><Text ${uiaAttrs} Name="private"/></Edit>
  <Button IsEnabled="True" IsOffscreen="False" IsPassword="True" Name="private"/>
  <Button IsEnabled="True" IsOffscreen="True" IsPassword="False" Name="hidden"/>
  <Button IsEnabled="False" IsOffscreen="False" IsPassword="False" Name="disabled"/>
  ${uiaButton}
</Window>`;

test.each(['browser', 'uia'])('desktop watch distinguishes duplicate labels from disappearance on %s', async (kind) => {
  const {driver, snapshot, full} = desktopFixture(kind === 'browser' ? 'chrome' : undefined);
  const show = (count: number) => {
    driver.executeScript.mockResolvedValue(
      Array.from({length: count}, (_, i) => ({...webButton, element: {ELEMENT: String(i)}})),
    );
    driver.getPageSource.mockResolvedValue(`<Window ${uiaAttrs}>${uiaButton.repeat(count)}</Window>`);
  };
  const observe = async (since: string, until: string) => {
    const result = await snapshot({since, locatorFor: 'Book', watch: {label: 'Book', until, ms: 0}});
    return JSON.parse(result.content[0].text);
  };
  show(1);
  const first = await full();
  show(2);
  const duplicate = await observe(first.snapshot, 'gone');
  expect(duplicate).toMatchObject({
    targetReached: false,
    transitions: [[expect.any(Number), 'ambiguous']],
    rows: [],
    target: null,
  });
  const ordinary = await full();
  show(1);
  const unique = await observe(ordinary.snapshot, 'appeared');
  expect(unique).toMatchObject({before: 'ambiguous', targetReached: false, rows: [['Button', 'Book']]});
  show(0);
  expect(await observe(unique.snapshot, 'gone')).toMatchObject({targetReached: true, rows: []});
});

test('UI Automation reads Name and invokes only advertised buttons after a unique lookup', async () => {
  const {driver, snapshot, act} = desktopFixture();
  driver.getPageSource
    .mockResolvedValueOnce(uiaScreen('Ready'))
    .mockResolvedValueOnce(uiaScreen('Ready'))
    .mockResolvedValue(uiaScreen('Booked'));
  const before = JSON.parse((await snapshot({includeText: true})).content[0].text);
  expect(before).toMatchObject({rows: [['Button', 'Book']], text: ['Ready']});
  const result = await act(before.snapshot);
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, text: ['Booked']});
  expect(driver.findElements).toHaveBeenCalledWith('xpath', expect.stringContaining('@RuntimeId="42.123"'));
  expect(driver.executeScript).toHaveBeenCalledWith('windows: invoke', [{elementId: 'button-id'}]);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('unsupported XML, missing invoke support and uncertain outcomes never trigger a pointer fallback', async () => {
  const {driver, full, snapshot, act} = desktopFixture();
  expect((await snapshot()).isError).toBe(true);
  driver.getPageSource.mockResolvedValue(uiaScreen('Ready'));
  driver.getAppiumExtensions.mockResolvedValueOnce({rest: {driver: {}}});
  expect((await act((await full()).snapshot)).isError).toBe(true);
  expect(driver.executeScript).not.toHaveBeenCalled();
  driver.executeScript.mockRejectedValueOnce(new Error('connection lost'));
  expect((await act((await full()).snapshot)).content[0].text).toMatch(
    /Tap outcome unknown.*Do not repeat.*named display.*stop if uncertain/,
  );
  expect(driver.executeScript).toHaveBeenCalledTimes(1);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('multi-tap actions reject invalid requests before mutating the driver', async () => {
  const {full, batch, driver} = fixture();
  const {snapshot} = await full();
  for (const refs of [[], Array(9).fill(0), [-1], [0.5]]) {
    await expect(batch(snapshot, refs)).rejects.toThrow();
  }
  expect((await batch(snapshot, [0, 2])).isError).toBe(true);
  expect((await batch(snapshot, [0], 'b')).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('serializes a batch with other actions, emits a single observation and consumes the input generation', async () => {
  const {driver, full, batch, tap} = fixture();
  const {snapshot} = await full();
  driver.findElements.mockImplementation(async (_, selector) => [{ELEMENT: selector.includes('One') ? 'id1' : 'id2'}]);
  driver.getPageSource.mockResolvedValue(xml('Done'));
  const [result, overlap] = await Promise.all([batch(snapshot, [1, 0]), tap(snapshot)]);
  expect(overlap.content[0].text).toMatch(/busy/i);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    completed: 2,
    rows: [['Button', 'Done']],
  });
  expect(driver.elementClick.mock.calls).toEqual([['id2'], ['id1']]);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect((await batch(snapshot, [0])).isError).toBe(true);
});

test('preflight failure dispatches nothing, and replacement after a tap stops the remainder', async () => {
  const {driver, full, batch} = fixture();
  driver.findElements.mockResolvedValueOnce(['a']).mockResolvedValueOnce([]);
  expect((await batch((await full()).snapshot, [0, 1])).content[0].text).toMatch(/Confirmed 0\/2/);
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  driver.findElements.mockResolvedValueOnce(['b']).mockResolvedValueOnce(['a']).mockResolvedValueOnce(['replacement']);
  expect((await batch((await full()).snapshot, [0, 1])).content[0].text).toMatch(/Confirmed 1\/2.*replaced/);
  expect(driver.elementClick.mock.calls).toEqual([['a']]);
});

test.each([
  {matches: [], next: ['One', 'Reload'], cause: 'No matching control', transition: false},
  {matches: ['a', 'b'], next: ['One', 'Two', 'Two'], cause: 'ambiguous', transition: false},
  {matches: ['replacement'], next: ['One', 'Two'], cause: 'replaced (stale)', transition: false},
  {matches: [], next: ['Receipt', 'Close'], cause: 'No matching control', transition: true},
])('diagnoses a stopped batch and returns usable refs for $next', async ({matches, next, cause, transition}) => {
  const {driver, full, batch, tap} = fixture();
  const first = await full();
  driver.findElements.mockResolvedValueOnce(['second']).mockResolvedValueOnce(['first']).mockResolvedValueOnce(matches);
  driver.getPageSource.mockResolvedValue(xml(...next));
  const failed = await batch(first.snapshot, [0, 1]);
  expect(failed.isError).toBe(true);
  const text = failed.content[0].text;
  expect(text).toContain('Confirmed 1/2 actions. Next tap not dispatched');
  expect(text).toContain(cause);
  expect(text.includes('Possible screen transition')).toBe(transition);
  expect(text).not.toContain('//*');
  expect(driver.elementClick.mock.calls).toEqual([['first']]);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  const current = JSON.parse(text.slice(text.indexOf('{')));
  expect(current.rows[0]).toEqual(['Button', next[0]]);
  if (matches.length > 1) {
    expect(current.rows).toHaveLength(1);
  }
  expect((await tap(first.snapshot)).content[0].text).toMatch(/Stale/);
  expect((await tap(current.snapshot)).isError).toBeFalsy();
});

test('recovery returns full rows even when a diff would be smaller and becomes the next baseline', async () => {
  const {driver, full, batch, snapshot} = fixture();
  const labels = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
  driver.getPageSource.mockResolvedValue(xml(...labels));
  const first = await full();
  driver.findElements.mockResolvedValueOnce(['second']).mockResolvedValueOnce(['first']).mockResolvedValueOnce([]);
  const failed = await batch(first.snapshot, [0, 1]);
  const text = failed.content[0].text;
  const fresh = JSON.parse(text.slice(text.indexOf('{')));
  expect(fresh).toEqual({snapshot: expect.any(String), rows: first.rows});
  expect(fresh.snapshot).not.toBe(first.snapshot);
  const next = await snapshot({since: fresh.snapshot});
  expect(JSON.parse(next.content[0].text)).toMatchObject({base: fresh.snapshot, length: labels.length, updates: []});
});

test.each(['read', 'context', 'session', 'input', 'custom field'])(
  'falls back to the original lookup failure on %s',
  async (failure) => {
    const {driver, full, batch, sessions} = fixture();
    const first = await full();
    driver.findElements.mockResolvedValueOnce(['second']).mockResolvedValueOnce(['first']).mockResolvedValueOnce([]);
    driver.getPageSource.mockImplementationOnce(async () => {
      if (failure === 'read') {
        throw new Error('private source error');
      }
      if (failure === 'input') {
        return '<app><android.widget.EditText text="private content" /></app>';
      }
      if (failure === 'custom field') {
        return '<app><android.widget.Button editable="true" text="private content" /></app>';
      }
      if (failure === 'context') {
        driver.getAppiumContext.mockResolvedValue('WEBVIEW_other');
      } else {
        sessions.delete('a');
      }
      return xml('private content');
    });
    const failed = await batch(first.snapshot, [0, 1]);
    expect(failed.content[0].text).toContain('No matching control. Request a full snapshot.');
    expect(failed.content[0].text).not.toContain('private');
    expect(driver.elementClick.mock.calls).toEqual([['first']]);
  },
);

test('reports confirmed progress on ambiguous dispatch and observation errors', async () => {
  const {driver, full, batch} = fixture();
  const first = await full();
  driver.elementClick.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('timeout'));
  expect((await batch(first.snapshot, [0, 1, 0])).content[0].text).toMatch(/Confirmed 1\/3.*outcome unknown/);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  const second = await full();
  driver.getPageSource.mockRejectedValueOnce(new Error('source unavailable'));
  expect((await batch(second.snapshot, [1, 0])).content[0].text).toMatch(/Confirmed 2\/2.*observation failed/);
});

const form = (value: string) =>
  `<app><android.widget.EditText resource-id="id/name" text="${value}" enabled="true"/>${button('Submit')}</app>`;

test.each([{action: 'type', text: 'private'}, {action: 'clear'}])(
  'a failed lookup before a pending $action skips recovery reads',
  async (edit) => {
    const {driver, full, call} = fixture();
    driver.getPageSource.mockResolvedValue(form('old'));
    const {snapshot} = await full();
    driver.findElements.mockResolvedValueOnce(['field']).mockResolvedValueOnce(['submit']).mockResolvedValueOnce([]);
    const failed = await call('appium_agent_actions', {
      snapshot,
      steps: [
        {action: 'tap', ref: 1},
        {...edit, ref: 0},
      ],
    });
    expect(failed.content[0].text).toMatch(/Confirmed 1\/2 actions.*No matching control\. Request a full snapshot\./);
    expect(driver.getPageSource).toHaveBeenCalledTimes(1);
    expect(driver.elementClick.mock.calls).toEqual([['submit']]);
  },
);

test('mixed actions edit a bound field then tap and return one observation', async () => {
  const {driver, full, call, tap} = fixture();
  let text = 'old';
  driver.getPageSource.mockImplementation(async () => form(text));
  driver.findElements.mockImplementation(async (_, selector) => {
    if (selector.includes('@text="old"') && text !== 'old') {
      return [];
    }
    return [selector.includes('id/name') ? 'field' : 'submit'];
  });
  driver.elementClear.mockImplementation(async () => {
    text = '';
  });
  driver.elementSendKeys.mockImplementation(async (_, input) => {
    text += input;
  });
  const {snapshot} = await full();
  const [result, concurrent] = await Promise.all([
    call('appium_agent_actions', {
      snapshot,
      steps: [
        {action: 'clear', ref: 0},
        {action: 'type', ref: 0, text: '東京'},
        {action: 'tap', ref: 1},
      ],
    }),
    tap(snapshot),
  ]);
  expect(concurrent.content[0].text).toMatch(/busy/i);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    completed: 3,
    rows: [
      ['EditText', '東京'],
      ['Button', 'Submit'],
    ],
  });
  expect(driver.elementClear).toHaveBeenCalledWith('field');
  expect(driver.elementSendKeys).toHaveBeenCalledWith('field', '東京');
  expect(driver.elementClick).toHaveBeenCalledWith('submit');
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('rejects malformed steps and non-editable targets before the first mutation', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  for (const step of [
    {action: 'type', ref: 0},
    {action: 'clear', ref: 0, text: 'unused'},
    {action: 'swipe', ref: 0},
    {action: 'long_press', ref: 0, text: 'unexpected'},
  ]) {
    await expect(call('appium_agent_actions', {snapshot, steps: [step]})).rejects.toThrow();
  }
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'tap', ref: 0},
      {action: 'type', ref: 1, text: 'x'},
    ],
  });
  expect(result.isError).toBe(true);
  expect(driver.findElements).not.toHaveBeenCalled();
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('stops on uncertain input without echoing driver text or replaying the batch', async () => {
  const {driver, full, call, tap} = fixture();
  driver.getPageSource.mockResolvedValue(form(''));
  driver.elementSendKeys.mockRejectedValueOnce(new Error('sendKeys failed: private input'));
  const {snapshot} = await full();
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text: 'private input'},
      {action: 'tap', ref: 1},
    ],
  });
  expect(result.content[0].text).toMatch(/Confirmed 1\/3 actions.*Text entry outcome unknown/);
  expect(result.content[0].text).not.toContain('private input');
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect((await tap(snapshot)).content[0].text).toMatch(/stale/i);
});

test('stops before typing when an edited field is replaced', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue(form('old'));
  driver.findElements.mockResolvedValueOnce(['field']).mockResolvedValueOnce(['replacement']);
  const {snapshot} = await full();
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text: 'x'},
    ],
  });
  expect(result.content[0].text).toMatch(/Confirmed 1\/2 actions.*replaced/);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect(driver.elementSendKeys).not.toHaveBeenCalled();
});

test('embedded drivers clear and type into the resolved field ID', async () => {
  const {setValue} = await import('../command.js');
  class Embedded {
    clear = jest.fn(async (_id: string) => {});
    setValue = jest.fn(async (_text: string, _id: string) => {});
  }
  class XCUITestDriver extends Embedded {}
  class AndroidUiautomator2Driver extends Embedded {
    isWebContext() {
      return false;
    }
  }
  for (const driver of [new XCUITestDriver(), new AndroidUiautomator2Driver()]) {
    await adapterFor(driver as never).clearElement('field-id');
    await setValue(driver as never, 'field-id', '東京');
    expect(driver.clear).toHaveBeenCalledWith('field-id');
    expect(driver.setValue).toHaveBeenCalledWith('東京', 'field-id');
  }
  const remote = {elementClear: async () => ({error: 'stale element reference', message: 'field disappeared'})};
  await expect(adapterFor(remote as never).clearElement('field-id')).rejects.toThrow(/field disappeared/);
});

test('compact iOS search fields support clear and type using the same native ref', async () => {
  const {driver, full, call} = fixture('XCUITest');
  driver.executeScript.mockResolvedValue(wdaNode('Application', '', [wdaNode('SearchField', 'Search cities')]));
  const {snapshot, rows} = await full();
  expect(rows).toEqual([['SearchField', 'Search cities']]);
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text: 'Oslo'},
    ],
  });
  expect(JSON.parse(result.content[0].text).completed).toBe(2);
  expect(driver.elementClear).toHaveBeenCalledWith('button-id');
  expect(driver.elementSendKeys).toHaveBeenCalledWith('button-id', 'Oslo');
  expect(driver.findElements).toHaveBeenCalledTimes(2);
  expect(driver.findElements).toHaveBeenCalledWith(
    '-ios class chain',
    expect.stringContaining('XCUIElementTypeSearchField'),
  );
});

test('Android rechecks the content description and bound ID after a clear without a resource ID', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue('<android.widget.EditText content-desc="Display name" text="Guest"/>');
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text: 'Alex'},
    ],
  });
  expect(JSON.parse(result.content[0].text).completed).toBe(2);
  const selectors = driver.findElements.mock.calls.map(([, selector]) => selector);
  expect(selectors).toHaveLength(2);
  expect(selectors[0]).toContain('@text="Guest"');
  expect(selectors[1]).toContain('@content-desc="Display name"');
  expect(selectors[1]).not.toContain('@text=');
});

test('WDA secure fields use element-scoped typing even when their compact row stays unchanged', async () => {
  const {driver, full, call} = fixture('XCUITest');
  driver.executeScript.mockResolvedValue({
    type: 'SecureTextField',
    name: 'PIN',
    label: 'PIN',
    value: '••••',
    isVisible: '1',
    isEnabled: '1',
  });
  const first = await full();
  const response = await call('appium_agent_actions', {
    snapshot: first.snapshot,
    steps: [{action: 'type', ref: 0, text: '4567'}],
  });
  expect(driver.elementSendKeys).toHaveBeenCalledWith('button-id', '4567');
  expect(JSON.parse(response.content[0].text)).toMatchObject({completed: 1, rows: first.rows});
  expect(response.content[0].text).not.toContain('4567');
  expect(driver.getPageSource).not.toHaveBeenCalled();
});

test('reports known iOS switch state and emits state-only changes after a tap', async () => {
  const {driver, full, tap} = fixture('XCUITest');
  const toggle = {type: 'Switch', label: 'Automatic Time Zone', isVisible: true, isEnabled: true};
  driver.executeScript.mockResolvedValueOnce({...toggle, value: '1'}).mockResolvedValueOnce({...toggle, value: '0'});
  const initial = await full();
  expect(initial.rows).toEqual([['Switch', toggle.label, true]]);
  const result = await tap(initial.snapshot);
  expect(JSON.parse(result.content[0].text).rows).toEqual([['Switch', toggle.label, false]]);
  driver.executeScript.mockResolvedValueOnce({...toggle, value: null});
  expect((await full()).rows).toEqual([['Switch', toggle.label]]);
});

test.each([
  ['XCUITest', 'mobile: touchAndHold', undefined, 2],
  ['UiAutomator2', 'mobile: longClickGesture', undefined, 2000],
  ['XCUITest', 'mobile: touchAndHold', 'true', 0.8],
  ['UiAutomator2', 'mobile: longClickGesture', 'true', 800],
] as const)(
  'compact long press on %s uses %s with short hold %s and duration %d',
  async (automation, command, shortHold, duration) => {
    const env = jest.replaceProperty(process, 'env', {...process.env});
    let plugin;
    try {
      if (shortHold === undefined) {
        delete process.env.APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD;
      } else {
        process.env.APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD = shortHold;
      }
      plugin = new AgentUiPlugin();
    } finally {
      env.restore();
    }
    const {driver, full, call} = fixture(automation, plugin);
    let label = 'Route 3';
    driver.getPageSource.mockImplementation(async () => xml(label));
    driver.executeScript.mockImplementation(async (name) => {
      if (name === command) {
        label = 'Confirm';
        return null;
      }
      return {type: 'Button', label, isVisible: true, isEnabled: true};
    });
    const {snapshot} = await full();
    const request = {snapshot, includeGesture: true, steps: [{action: 'long_press', ref: 0}]};
    const result = await call('appium_agent_actions', request);
    expect(JSON.parse(result.content[0].text)).toMatchObject({rows: [['Button', 'Confirm']], completed: 1});
    const {gestures} = JSON.parse(result.content[0].text);
    if (automation === 'XCUITest') {
      expect(gestures).toEqual({
        long_press: `XCUITest mobile: touchAndHold with elementId and duration ${duration} s.`,
      });
    } else {
      expect(gestures.long_press).toContain(
        `mobile: longClickGesture with elementId and duration ${duration} ms. W3C alternative:`,
      );
      expect(gestures.long_press).toContain(`pause ${duration} ms, up.`);
    }
    expect(driver.executeScript).toHaveBeenCalledWith(command, [{elementId: 'button-id', duration}]);
    expect((await call('appium_agent_actions', request)).content[0].text).toMatch(/stale/i);
    expect(driver.executeScript.mock.calls.filter(([name]) => name === command)).toHaveLength(1);
    expect(driver.elementClick).not.toHaveBeenCalled();
  },
);

test('an uncertain long press invalidates refs without retrying or issuing the next action', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.executeScript.mockRejectedValueOnce(new Error('response lost'));
  const request = {
    snapshot,
    steps: [
      {action: 'long_press', ref: 0},
      {action: 'tap', ref: 1},
    ],
  };
  expect((await call('appium_agent_actions', request)).content[0].text).toMatch(
    /Confirmed 0\/2 actions.*Long press outcome unknown/,
  );
  expect((await call('appium_agent_actions', request)).content[0].text).toMatch(/stale/i);
  expect(driver.executeScript).toHaveBeenCalledTimes(1);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('an unsupported long press rejects the whole request before any mutation', async () => {
  const {driver, full, call} = fixture('Espresso');
  const {snapshot} = await full();
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'tap', ref: 0},
      {action: 'long_press', ref: 1},
    ],
  });
  expect(result.content[0].text).toMatch(/No action dispatched.*requires XCUITest or UiAutomator2/);
  expect(driver.findElements).not.toHaveBeenCalled();
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test.each([
  ['down', 'up'],
  ['up', 'down'],
  ['left', 'right'],
  ['right', 'left'],
])('scroll %s rotates refs and stops at the target', async (direction, swipe) => {
  const {driver, full, call} = fixture('XCUITest');
  Object.assign(driver, {isIOS: true});
  let label = 'Route 1';
  driver.executeScript.mockImplementation(async (command) => {
    if (command === 'mobile: swipe') {
      label = 'Route 28';
      return null;
    }
    return {type: 'Button', label, isVisible: '1', isEnabled: '1'};
  });
  const initial = await full();
  const args = {snapshot: initial.snapshot, direction, untilLabel: 'Route 28'};
  const scroll = async (params: object) => call('appium_agent_scroll', params);
  const result = JSON.parse((await scroll(args)).content[0].text);
  expect(result).toMatchObject({rows: [['Button', 'Route 28']], scrolls: 1});
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: swipe', [{direction: swipe}]);
  expect((await scroll(args)).isError).toBe(true);
  const alreadyVisible = JSON.parse((await scroll({...args, snapshot: result.snapshot})).content[0].text);
  expect(alreadyVisible).toMatchObject({rows: result.rows, scrolls: 0});
  const missing = JSON.parse(
    (await scroll({...args, snapshot: alreadyVisible.snapshot, untilLabel: 'Absent'})).content[0].text,
  );
  expect(missing.scrolls).toBe(2);
});

test('failed experimental scroll invalidates its snapshot and never retries the gesture', async () => {
  const {driver, full, call, tap} = fixture('XCUITest');
  Object.assign(driver, {isIOS: true});
  driver.executeScript.mockResolvedValueOnce({type: 'Button', label: 'Start', isVisible: '1', isEnabled: '1'});
  const initial = await full();
  driver.executeScript.mockRejectedValueOnce(new Error('interrupted'));
  const result = await call('appium_agent_scroll', {snapshot: initial.snapshot, direction: 'down'});
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('Scroll outcome unknown');
  expect(driver.executeScript).toHaveBeenCalledTimes(2);
  expect((await tap(initial.snapshot)).isError).toBe(true);
});

test('compact exposes four tools and reconstructs replacements and sparse diffs', async () => {
  const {driver, tools, full, call, snapshot} = fixture();
  expect([...tools.keys()].sort()).toEqual([
    'appium_agent_actions',
    'appium_agent_scroll',
    'appium_agent_snapshot',
    'appium_agent_tap_sequence',
  ]);
  const first = await full();
  driver.getPageSource.mockResolvedValueOnce(xml('New'));
  const replacement = JSON.parse(
    (
      await call('appium_agent_actions', {
        snapshot: first.snapshot,
        steps: [{action: 'tap', ref: 0}],
      })
    ).content[0].text,
  );
  expect(replacement).toMatchObject({rows: [['Button', 'New']], completed: 1});
  expect(replacement.base).toBeUndefined();
  expect((await snapshot({since: first.snapshot})).isError).toBe(true);
  const labels = Array.from({length: 20}, (_, index) => String(index));
  driver.getPageSource.mockResolvedValue(xml(...labels));
  const large = await full();
  labels[5] = 'updated';
  driver.getPageSource.mockResolvedValue(xml(...labels));
  const patch = JSON.parse((await snapshot({since: large.snapshot})).content[0].text);
  expect(patch).toMatchObject({base: large.snapshot, length: 20, updates: [[5, ['Button', 'updated']]]});
});

test('iOS double-tap dispatches once to the bound id and observes a new generation', async () => {
  const {driver, full, call} = fixture('XCUITest');
  const node = {type: 'Button', label: 'Pass', isVisible: true, isEnabled: true};
  driver.executeScript.mockResolvedValue(node);
  const first = await full();
  const args = {snapshot: first.snapshot, includeGesture: true, steps: [{action: 'double_tap', ref: 0}]};
  const response = await call('appium_agent_actions', args);
  expect(JSON.parse(response.content[0].text).completed).toBe(1);
  expect(JSON.parse(response.content[0].text).gestures).toEqual({
    double_tap: 'XCUITest mobile: doubleTap with elementId.',
  });
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: doubleTap', [{elementId: 'button-id'}]);
  expect((await call('appium_agent_actions', args)).isError).toBe(true);
});

test('Android double-tap does not dispatch after native context changes during rectangle lookup', async () => {
  const {driver, full, call} = fixture();
  const performActions = jest.fn();
  Object.assign(driver, {
    performActions,
    getElementRect: async () => {
      driver.getAppiumContext.mockResolvedValue('WEBVIEW');
      return {x: 0, y: 0, width: 32, height: 32};
    },
  });
  const first = await full();
  const result = await call('appium_agent_actions', {
    snapshot: first.snapshot,
    steps: [{action: 'double_tap', ref: 0}],
  });
  expect(result.isError).toBe(true);
  expect(performActions).not.toHaveBeenCalled();
});

test('an uncertain iOS double-tap invalidates its ref and is never replayed', async () => {
  const {driver, full, call} = fixture('XCUITest');
  driver.executeScript.mockResolvedValueOnce({type: 'Button', label: 'Pass', isVisible: true, isEnabled: true});
  const initial = await full();
  driver.executeScript.mockClear().mockRejectedValueOnce(new Error('Lost driver response'));
  const args = {snapshot: initial.snapshot, steps: [{action: 'double_tap', ref: 0}]};
  const failed = await call('appium_agent_actions', args);
  expect(failed.isError).toBe(true);
  expect(failed.content[0].text).toContain('Confirmed 0/1 actions. Double tap outcome unknown');
  expect((await call('appium_agent_actions', args)).content[0].text).toContain('Stale snapshot');
  expect(driver.executeScript).toHaveBeenCalledTimes(1);
});

function wdaNode(type: string, label: string, children: unknown[] = []) {
  return {type, label, children, isVisible: true, isEnabled: true};
}

const androidLabel = (text: string, attrs = '') =>
  `<node class="android.widget.TextView" displayed="true" text="${text}" ${attrs}/>`;

test.each([
  ['Espresso', 'visible'],
  ['Other', 'displayed'],
])('compact %s observations use the visibility in the Android XML for status feedback', async (name, flag) => {
  const {driver, snapshot, call} = fixture(name);
  const screen = (status: string) => `<app>
    <android.widget.TextView ${flag}="true" text="${status}" hint="false"/>
    <android.widget.Button ${flag}="true" text="Book"/>
  </app>`;
  driver.getPageSource.mockResolvedValueOnce(screen('Ready')).mockResolvedValue(screen('Booked'));
  const first = JSON.parse((await snapshot({includeText: true})).content[0].text);
  expect(first).toMatchObject({rows: [['Button', 'Book']], text: ['Ready']});
  const result = await call('appium_agent_actions', {snapshot: first.snapshot, steps: [{action: 'tap', ref: 0}]});
  const after = JSON.parse(result.content[0].text);
  expect(after).toMatchObject({completed: 1, text: ['Booked']});
  expect(JSON.parse((await snapshot({since: after.snapshot})).content[0].text)).not.toHaveProperty('text');
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.executeScript).not.toHaveBeenCalled();
});

test('visible XML labels require explicit visibility and keep input and hidden subtrees private', () => {
  const labels = new Set<string>();
  const label = '<android.widget.TextView visible="true" text="private"/>';
  controlsFromXml(
    `<app>
    <node visible="false">${label}</node><node password="true">${label}</node>
    <android.widget.EditText>${label}</android.widget.EditText>
    <android.widget.TextView displayed="false" visible="true" text="hidden"/>
    <android.widget.TextView displayed="true" visible="false" text="hidden"/>
    <android.widget.TextView visible="true" hint="true" text="placeholder"/>
    <android.widget.TextView text="unknown"/>
    <android.widget.TextView visible="true" text="Ready"/>
  </app>`,
    labels,
  );
  expect([...labels]).toEqual(['Ready']);
});

test('compact UiAutomator2 actions return newly displayed text from the existing source; labels have no refs', async () => {
  const {driver, full, call, snapshot} = fixture();
  const screen = (name: string, labels: string) => `<hierarchy>${button(name)}${labels}</hierarchy>`;
  driver.getPageSource.mockResolvedValue(screen('Save', androidLabel('Travel preferences')));
  const first = await full();
  expect(first.text).toBeUndefined();
  driver.getPageSource.mockResolvedValue(
    screen('Done', androidLabel('Travel preferences') + androidLabel('Favorite saved')),
  );
  const act = async (id: string) =>
    JSON.parse((await call('appium_agent_actions', {snapshot: id, steps: [{action: 'tap', ref: 0}]})).content[0].text);
  const saved = await act(first.snapshot);
  expect(saved).toMatchObject({completed: 1, rows: [['Button', 'Done']], text: ['Favorite saved']});
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect((await act(saved.snapshot)).text).toBeUndefined();
  expect(JSON.parse((await snapshot()).content[0].text).text).toBeUndefined();
});

test('Android text skips controls, fields, input-method subtrees and ineligible labels without pruning their controls', () => {
  const labels = new Set<string>();
  const child = androidLabel('private');
  const tree = `<hierarchy>
    <node enabled="false">${child}</node><node displayed="false">${child}</node>
    <node class="android.widget.EditText">${child}</node><node password="true">${child}</node>
    <node clickable="true">${child}${button('Child control')}</node>
    <node resource-id="android:id/candidatesArea">${child}</node><node class="android.inputmethodservice.KeyboardView">${child}</node>
    ${androidLabel('key', 'text-entry-key="true"')}${androidLabel('hint', 'showing-hint="true"')}
    <android.widget.TextView text="unknown visibility"/>
    ${androidLabel('Child control')}${androidLabel('')}${androidLabel('x'.repeat(97))}
    <android.widget.TextView displayed="true" text="  Favorite   saved "/>${androidLabel('Favorite saved')}
    ${androidLabel('東京')}${androidLabel('x'.repeat(96))}
  </hierarchy>`;
  expect(controlsFromXml(tree, labels).map((c) => c.row)).toContainEqual(['Button', 'Child control']);
  expect([...labels]).toEqual(['Favorite saved', '東京', 'x'.repeat(96)]);
});

test('UiAutomator2 text is bounded on a diff', async () => {
  const screen = (labels: string) =>
    '<hierarchy>' + Array.from({length: 15}, (_, i) => button('B' + i)).join('') + labels + '</hierarchy>';
  const {driver, full, call} = fixture();
  driver.getPageSource
    .mockResolvedValueOnce(screen(''))
    .mockResolvedValueOnce(screen(['First', 'Second', 'Third', 'Fourth'].map((x) => androidLabel(x)).join('')));
  const {snapshot} = await full();
  const r = JSON.parse(
    (await call('appium_agent_actions', {snapshot, steps: [{action: 'tap', ref: 0}]})).content[0].text,
  );
  expect(r).toMatchObject({base: snapshot, updates: [], completed: 1});
  expect(r.text).toEqual(['First', 'Second', 'Third']);
});

test('compact actions report new standalone iOS text without assigning refs or reading a second source', async () => {
  const {driver, full, call, snapshot} = fixture('XCUITest');
  const label = (s: string) => wdaNode('StaticText', s);
  const tree = (...children: unknown[]) => wdaNode('Application', '', children);
  const select = wdaNode('Button', 'Oslo Central', [label('Oslo Central')]);
  driver.executeScript.mockResolvedValue(tree(label('City search'), select));
  const first = await full();
  expect(first.text).toBeUndefined();
  expect(first.rows).toEqual([['Button', 'Oslo Central']]);
  driver.executeScript.mockResolvedValue(tree(label('Oslo Central')));
  const args = {snapshot: first.snapshot, steps: [{action: 'tap', ref: 0}]};
  const result = JSON.parse((await call('appium_agent_actions', args)).content[0].text);
  expect(result).toMatchObject({rows: [], completed: 1, text: ['Oslo Central']});
  expect(driver.executeScript).toHaveBeenCalledTimes(2);
  expect((await call('appium_agent_actions', {...args, snapshot: result.snapshot})).isError).toBe(true);
  const followUp = JSON.parse((await snapshot({since: result.snapshot})).content[0].text);
  expect(followUp.text).toBeUndefined();
});

test('only visible direct status labels cross an anonymous native full-window layout', () => {
  const rect = {x: 0, y: 0, width: 375, height: 667};
  const label = (text: string) => ({
    ...wdaNode('StaticText', text),
    traits: 'StaticText',
    rect: {x: 22, y: 88, width: 180, height: 37},
  });
  const layout = (...children: unknown[]) => ({...wdaNode('Other', '', children), isVisible: '0', rect});
  const tree = {
    ...wdaNode('Window', '', [
      layout(
        label('Trip booked!'),
        wdaNode('Button', 'Start over'),
        {...label('hidden'), isVisible: '0'},
        {...label('disabled'), isEnabled: false},
        {...label('offscreen'), rect: {...rect, x: -1}},
        {...label('no bounds'), rect: undefined},
        {...label('not a leaf'), children: [label('nested')]},
        {...label('sensitive'), traits: 'SecureTextField'},
        wdaNode('Other', '', [label('nested')]),
        wdaNode('SecureTextField', '', [label('secret')]),
      ),
      {...layout(label('named')), name: 'group'},
      {...layout(label('identified')), rawIdentifier: 'group'},
      {...layout(label('partial')), rect: {...rect, height: 400}},
      {...layout(label('interactive')), traits: 'Button'},
      {...layout(label('value')), value: 'private'},
      {...layout(label('disabled group')), isEnabled: false},
      ...['Keyboard', 'SecureTextField', 'TextField', 'TextView', 'Button'].map((type) =>
        wdaNode(type, '', [layout(label('private'))]),
      ),
      layout(layout(label('hidden ancestor'))),
    ]),
    rect,
  };
  const labels = new Set<string>();
  controlsFromWda(tree, labels);
  expect([...labels]).toEqual(['Trip booked!']);
});

test('a full-window SwiftUI scroll view exposes a heading and adjacent form feedback only', () => {
  const rect = {x: 0, y: 0, width: 375, height: 667};
  const node = (type: string, children: unknown[] = []) => ({...wdaNode(type, '', children), rect, traits: ''});
  const line = (label: string, traits = 'StaticText') => ({
    ...node('StaticText'),
    label,
    name: label,
    value: label,
    traits,
    rect: {x: 20, y: 200, width: 220, height: 24},
  });
  const group = (...children: unknown[]) => ({...node('Other', children), rect: {...rect, height: 360}});
  const scroll = (...children: unknown[]) => node('ScrollView', children);
  const status = (...children: unknown[]) => {
    const labels = new Set<string>();
    controlsFromWda(node('Window', [{...node('Other', children), isVisible: false}]), labels);
    return [...labels];
  };
  const title = line('Booking', 'Header, StaticText');
  const message = line('Check the address');
  const field = {...node('SecureTextField', [line('secret')]), value: 'secret'};
  const button = node('Button');
  const form = group(title, line('private body'), field, message, button);
  const empty = {...node('TextField'), name: 'Email', label: 'Email', value: 'Email'};
  const error = line('Enter a valid email address');
  expect(status(scroll(group(empty, error, button)))).toEqual([error.label]);
  expect(status(scroll(group({...empty, value: 'invalid'}, line('Invalid address'), button)))).toEqual([]);
  expect(status(scroll(group(field, line('A SECRET'), button)))).toEqual([]);
  const echo = line('Review TEST code', 'Header, StaticText');
  let reads = 0;
  const hidden = {
    ...field,
    isVisible: false,
    isEnabled: false,
    get value() {
      reads++;
      return ' test\n  CODE ';
    },
  };
  const headings = Array.from({length: 100}, (_, i) => line('Section ' + i, 'Header, StaticText'));
  expect(status(scroll(group(echo, hidden)))).toEqual([]);
  const singleLabelReads = reads;
  reads = 0;
  const rows = group(...headings, echo, hidden);
  expect(status(scroll(rows))).toEqual(headings.map((item) => item.label));
  expect(reads).toBe(singleLabelReads);
  expect(status(scroll(rows, group({...echo})))).toContain(echo.label);
  rows.children.pop();
  expect(status(scroll(rows))).toContain(echo.label);
  expect(status(scroll(group(field, button, message)))).toEqual([]);
  expect(status(scroll(group(node('TextField'), button, line('No results'))))).toEqual(['No results']);
  expect(status(scroll(form))).toEqual(['Booking', 'Check the address']);
  expect(status(scroll(group(node('SearchField'), button, line('No results'))))).toEqual(['No results']);
  expect(status(scroll(group(title, line('private body'), button)))).toEqual(['Booking']);
  for (const change of [
    {isVisible: false},
    {isEnabled: false},
    {rawIdentifier: 'id'},
    {label: 'group'},
    {name: 'group'},
    {traits: 'Button'},
    {value: 'private'},
    {rect: {...rect, x: -1}},
  ]) {
    expect(status({...scroll(form), ...change})).toEqual([]);
    expect(status(scroll({...form, ...change}))).toEqual([]);
  }
  for (const change of [
    {isVisible: false},
    {isEnabled: false},
    {name: 'other'},
    {value: 'private'},
    {rawIdentifier: 'id'},
    {traits: 'Button'},
    {children: [title]},
    {rect: {...rect, y: 300}},
  ]) {
    expect(status(scroll(group(field, {...message, ...change}, button)))).toEqual([]);
  }
  for (const role of ['SecureTextField', 'TextField', 'SearchField', 'TextView', 'Keyboard', 'Link', 'Button']) {
    expect(status(scroll(group(node(role, [title, message]))))).toEqual([]);
  }
});

test('a full-window WebKit page exposes bounded search and validation labels, not field content', () => {
  const rect = {x: 0, y: 0, width: 375, height: 667};
  const area = {x: 10, y: 40, width: 340, height: 300};
  const box = (type: string, children: unknown[] = []) => ({...wdaNode(type, '', children), rect, traits: ''});
  const group = (...children: unknown[]) => ({...box('Other', children), rect: area, name: 'group', label: 'group'});
  const line = (label: string) => ({
    ...box('StaticText'),
    label,
    name: label,
    value: label,
    traits: 'StaticText',
    rect: {x: 20, y: 200, width: 220, height: 24},
  });
  const status = (...contents: unknown[]) => {
    const page = {...group(group(...contents)), rect};
    const host = {...box('Other', [box('WebView', [page])]), isVisible: false};
    const labels = new Set<string>();
    controlsFromWda(box('Window', [host]), labels);
    return [...labels];
  };
  const field = {...box('TextField', [line('private child')]), value: 'private'};
  const pin = {...box('SecureTextField', [line('secret')]), value: '••••'};
  const button = box('Button');
  const message = group(line('Required'));
  const form = group(field, pin, message, button);
  const search = group({...box('SearchField'), value: 'query'}, button);
  const result = {...group(line('No matches')), name: '', label: ''};
  expect(status(group(line('body')), form)).toEqual(['Required']);
  expect(status(search, result)).toEqual(['No matches']);
  expect(status(search, {...result, children: [line('Results for QUERY')]})).toEqual([]);
  expect(status(group(field, group(line('Private data')), button))).toEqual([]);
  expect(status(group(field, pin, message, button, line('body')))).toEqual([]);
  expect(status(search, group(line('named body')))).toEqual([]);
  expect(status(search, {...result, children: [line('first'), line('second')]})).toEqual([]);
  for (const change of [
    {isVisible: false},
    {isEnabled: false},
    {rawIdentifier: 'id'},
    {value: 'private'},
    {traits: 'Button'},
    {rect: {...area, x: -1}},
    {name: 'mismatch'},
  ]) {
    expect(status({...form, ...change})).toEqual([]);
    expect(status(group(field, {...message, ...change}, button))).toEqual([]);
  }
  for (const role of ['Keyboard', 'SearchField', 'TextField', 'TextView', 'SecureTextField', 'Button', 'Link']) {
    expect(status({...form, type: role})).toEqual([]);
    expect(status(group(field, {...message, type: role}, button))).toEqual([]);
  }
});

test('a hidden full-window native host admits only a visible WebKit heading, never the page body', () => {
  const rect = {x: 0, y: 0, width: 375, height: 667};
  const box = (type: string, children: unknown[]) => ({...wdaNode(type, '', children), rect, traits: ''});
  const host = (child: unknown) => ({...box('Other', [child]), isVisible: '0'});
  const web = (...children: unknown[]) => box('WebView', children);
  const title = 'Order complete';
  const line = {x: 22, y: 85, width: 331, height: 37};
  const leaf = {
    ...wdaNode('StaticText', title),
    name: title,
    traits: 'Header, StaticText',
    rect: {...line, width: 175},
  };
  const heading = {
    ...wdaNode('Other', title, [leaf]),
    name: title,
    value: '1',
    traits: 'Header',
    rect: line,
  };
  const status = (...nodes: unknown[]) => {
    const labels = new Set<string>();
    controlsFromWda(box('Window', nodes), labels);
    return [...labels];
  };
  const page = {...box('Other', [heading, wdaNode('StaticText', 'private body')]), label: 'Page', name: 'Page'};
  expect(status(host(web(web(web(host(box('Other', [page])))))))).toEqual([title]);
  expect(
    status(
      host(heading),
      host(host(web(heading))),
      {...host(web(heading)), rawIdentifier: 'private'},
      {...host(web(heading)), rect: line},
      {...host(web(heading)), children: [web(heading), web(heading)]},
      host({...web(heading), isVisible: false}),
      host({...web(heading), rect: line}),
      host(
        web(
          wdaNode('StaticText', 'private'),
          leaf,
          {...heading, isVisible: false},
          {...heading, isEnabled: false},
          {...heading, value: '2'},
          {...heading, traits: 'Button, Header'},
          {...heading, rect: {...line, x: -1}},
          {...heading, children: [leaf, leaf]},
          {...heading, label: 'different'},
          {...host(heading), name: 'hidden'},
          {...host(heading), rawIdentifier: 'hidden'},
          ...['Keyboard', 'SecureTextField', 'TextField', 'TextView', 'SearchField', 'Button', 'Link'].map((type) =>
            box(type, [web(heading)]),
          ),
          ...[
            {isVisible: false},
            {isEnabled: false},
            {traits: 'StaticText'},
            {rawIdentifier: 'private'},
            {label: 'private'},
            {children: [leaf]},
            {rect: {...line, y: 200}},
          ].map((change) => ({...heading, children: [{...leaf, ...change}]})),
        ),
      ),
      ...['Keyboard', 'SecureTextField', 'TextField', 'TextView', 'Button'].map((type) =>
        box(type, [host(web(heading))]),
      ),
    ),
  ).toEqual([]);
});

test('WebKit status labels can cross an anonymous layout wrapper but never a hidden or private control', () => {
  const label = (text: string) => wdaNode('StaticText', text);
  const layout = (...children: unknown[]) => ({...wdaNode('Other', '', children), isVisible: '0'});
  const web = (...children: unknown[]) => wdaNode('WebView', '', children);
  const source = wdaNode('Application', '', [
    layout(label('outside WebKit')),
    web(
      layout(wdaNode('Other', '', [label('Saved Juniper'), wdaNode('Button', 'Change trail')])),
      layout({...label('hidden'), isVisible: false}),
      {...layout(label('disabled')), isEnabled: false},
      {...layout(label('named')), name: 'hidden group'},
      {...layout(label('interactive')), traits: 'Button'},
      wdaNode('SecureTextField', '', [layout(label('private'))]),
      layout(wdaNode('Keyboard', '', [label('key')])),
    ),
    layout(web(label('hidden ancestor'))),
  ]);
  const status = new Set<string>();
  expect(controlsFromWda(source, status).map((c) => c.row)).toEqual([['Button', 'Change trail']]);
  expect([...status]).toEqual(['Saved Juniper']);
});

test('iOS text in a diff is bounded, deduplicated, and excludes fields, keyboard and control labels', async () => {
  const {driver, full, call} = fixture('XCUITest');
  const label = (s: string) => wdaNode('StaticText', s);
  const buttons = Array.from({length: 16}, (_, i) => wdaNode('Button', 'Button ' + i));
  const field = (type: string) => wdaNode(type, 'Input', [wdaNode('Other', '', [label('private content')])]);
  const tree = (...nodes: unknown[]) => wdaNode('Application', '', [...buttons, label('unchanged'), ...nodes]);
  driver.executeScript.mockResolvedValue(tree());
  const first = await full();
  const changed = tree(
    wdaNode('Other', '', [{...label('hidden'), isVisible: false}]),
    {...wdaNode('Other', '', [label('disabled')]), isEnabled: false},
    field('SecureTextField'),
    field('TextField'),
    field('TextView'),
    field('SearchField'),
    field('Keyboard'),
    wdaNode('Button', 'Container', [label('embedded')]),
    label('Button 1'),
    label(''),
    label('x'.repeat(97)),
    label('Favorite\n saved'),
    label('Favorite saved'),
    label('東京'),
    label('x'.repeat(96)),
    label('fourth'),
  );
  driver.executeScript.mockResolvedValue(changed);
  const step = {action: 'tap', ref: 1};
  const act = async (snapshot: string) =>
    JSON.parse((await call('appium_agent_actions', {snapshot, steps: [step]})).content[0].text);
  const second = await act(first.snapshot);
  expect(second.base).toBe(first.snapshot);
  expect(second.text).toEqual(['Favorite saved', '東京', 'x'.repeat(96)]);
  expect((await act(second.snapshot)).text).toBeUndefined();
});

test('compact iOS scroll compares the final screen with the base and skips text on a zero-scroll result', async () => {
  const {driver, full, call} = fixture('XCUITest');
  const screen = (title: string, button: string) =>
    wdaNode('Application', '', [wdaNode('StaticText', title), wdaNode('Button', button)]);
  const home = screen('Routes', 'First');
  driver.executeScript.mockResolvedValue(home);
  const base = await full();
  const scroll = async (snapshot: string, untilLabel: string) =>
    JSON.parse((await call('appium_agent_scroll', {snapshot, direction: 'down', untilLabel})).content[0].text);
  driver.executeScript.mockResolvedValueOnce(screen('Already changed', 'First'));
  const noop = await scroll(base.snapshot, 'First');
  expect(noop.scrolls).toBe(0);
  expect(noop.text).toBeUndefined();
  driver.executeScript
    .mockResolvedValueOnce(home)
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce(screen('Intermediate', 'Middle'))
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce(screen('Last page', 'Last'));
  const result = await scroll(noop.snapshot, 'Last');
  expect(result).toMatchObject({text: ['Last page'], scrolls: 2});
});

test('native ref queries check each parent to the application root and repeat identity over the entire app', () => {
  const target = {...wdaNode('TextField', 'Search cities'), name: 'searchInput'};
  const tree = wdaNode('Application', '', [wdaNode('Window', '', [target])]);
  const [control] = controlsFromWda(tree);
  const eligible = 'enabled == 1 AND visible == 1';
  const field = 'XCUIElementTypeTextField[`name == "searchInput" AND label == "Search cities" AND ' + eligible + '`]';
  expect(control.iosClassChain).toBe(
    '*/' +
      field +
      '/..[`' +
      'enabled == 1 AND (visible == 1 OR type == "XCUIElementTypeOther" OR type == "XCUIElementTypeCollectionView")' +
      '`]/..[`type == "XCUIElementTypeApplication" AND ' +
      eligible +
      '`]/**/' +
      field,
  );
  expect(controlsFromWda(wdaNode('Application', '', [target, target]))).toEqual([]);
});

test('native refs preserve localized identities, class-chain delimiters and available identity attributes', () => {
  const control = (type: string, name: string | null, label: string | null) =>
    controlsFromWda(wdaNode('Application', '', [{...wdaNode(type, ''), name, label, value: 'private'}]))[0];
  const quoted = control('Button', null, '予約 "`A`" \\50%');
  expect(quoted.iosClassChain).toContain('label == "予約 \\"``A``\\" \\\\50%"');
  expect(quoted.iosClassChain).not.toContain('name ==');
  expect(control('TextField', '検索', null).iosClassChain).toContain('name == "検索" AND enabled');
  for (const role of ['Switch', 'Cell', 'Link', 'SecureTextField', 'CheckBox', 'RadioButton']) {
    const target = control(role, '通知', 'お知らせ🔔');
    expect(target.iosClassChain).toContain(`XCUIElementType${role}[\`name == "通知" AND label == "お知らせ🔔"`);
    expect(target.iosClassChain).not.toContain('private');
  }
});

test('compact iOS resolves a localized switch with just its label in one native lookup', async () => {
  const {driver, full, call} = fixture('XCUITest');
  driver.executeScript.mockResolvedValue(wdaNode('Application', '', [wdaNode('Switch', '通知🔔')]));
  const observed = await full();
  const result = await call('appium_agent_actions', {
    snapshot: observed.snapshot,
    steps: [{action: 'tap', ref: 0}],
  });
  expect(result.isError).toBeFalsy();
  expect(driver.findElements.mock.calls).toEqual([
    ['-ios class chain', expect.stringContaining('XCUIElementTypeSwitch[`label == "通知🔔"')],
  ]);
  expect(driver.elementClick.mock.calls).toEqual([['button-id']]);
});

test('out-of-bounds depth and unsafe or oversized predicate literals keep their guarded XPath', () => {
  const button = {...wdaNode('Button', 'City search'), name: 'ID'};
  for (const label of ['A'.repeat(97), 'Line\nbreak', 'Null\u0000', 'Lone\ud800', 'Line\u2028end']) {
    const [target] = controlsFromWda(wdaNode('Application', '', [{...button, label}]));
    expect(target.iosClassChain).toBeUndefined();
    expect(target.selector).toContain('not(ancestor-or-self::');
  }
  let tree = wdaNode('Window', '', [button]);
  for (let i = 0; i < 16; i++) {
    tree = wdaNode('Other', '', [tree]);
  }
  expect(controlsFromWda(tree)[0].iosClassChain).toBeUndefined();
});

function nativeRefFixture() {
  const {driver, full, call} = fixture('XCUITest');
  driver.executeScript.mockResolvedValue(
    wdaNode('Application', '', [{...wdaNode('Button', 'Travel pass'), name: 'Travel pass'}]),
  );
  const act = (snapshot: string, count = 1) =>
    call('appium_agent_actions', {
      snapshot,
      steps: Array.from({length: count}, () => ({action: 'tap', ref: 0})),
    });
  return {driver, full, act};
}

test('a unique native result dispatches once without XPath or another source read', async () => {
  const {driver, full, act} = nativeRefFixture();
  const first = await full();
  expect((await act(first.snapshot)).isError).toBeFalsy();
  expect(driver.findElements.mock.calls.map(([strategy]) => strategy)).toEqual(['-ios class chain']);
  expect(driver.elementClick).toHaveBeenCalledWith('button-id');
  expect(driver.executeScript).toHaveBeenCalledTimes(2);
});

test.each(['moved', 'duplicate', 'unsupported'])('falls back to the full guarded XPath for %s', async (reason) => {
  const {driver, full, act} = nativeRefFixture();
  if (reason === 'unsupported') {
    driver.findElements.mockRejectedValueOnce(new Error('invalid selector: unsupported parent axis'));
  } else {
    driver.findElements.mockResolvedValueOnce(
      reason === 'moved' ? [] : [{ELEMENT: 'hidden-ancestor'}, {ELEMENT: 'live'}],
    );
  }
  driver.findElements.mockResolvedValueOnce([{ELEMENT: 'live'}]);
  expect((await act((await full()).snapshot)).isError).toBeFalsy();
  expect(driver.findElements.mock.calls.map(([strategy]) => strategy)).toEqual(['-ios class chain', 'xpath']);
  expect(driver.findElements.mock.calls[1][1]).toContain('not(ancestor-or-self::');
  expect(driver.elementClick.mock.calls).toEqual([['live']]);
});

test('ambiguous XPath fallback consumes the ref and native transport failure does not retry', async () => {
  const {driver, full, act} = nativeRefFixture();
  const first = await full();
  driver.findElements.mockResolvedValueOnce([]).mockResolvedValueOnce([{ELEMENT: 'a'}, {ELEMENT: 'b'}]);
  expect((await act(first.snapshot)).content[0].text).toContain('ambiguous');
  expect((await act(first.snapshot)).content[0].text).toContain('Stale snapshot');
  const second = await full();
  driver.findElements.mockClear().mockRejectedValueOnce(new Error('Connection lost'));
  expect((await act(second.snapshot)).content[0].text).toContain('No action dispatched');
  expect(driver.findElements).toHaveBeenCalledTimes(1);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('a later native lookup cannot replace the element already bound in a batch', async () => {
  const {driver, full, act} = nativeRefFixture();
  driver.findElements.mockResolvedValueOnce(['original']).mockResolvedValueOnce(['new']);
  expect((await act((await full()).snapshot, 2)).content[0].text).toMatch(
    /Confirmed 1\/2 actions.*Target was replaced/,
  );
  expect(driver.elementClick.mock.calls).toEqual([['original']]);
});

test('compact snapshots can read a text-only result and catch delayed changes without exposing field contents', async () => {
  const {driver, full, snapshot} = fixture('XCUITest');
  const screen = (...text: string[]) =>
    wdaNode('Application', '', [
      wdaNode('SecureTextField', '', [wdaNode('StaticText', 'private')]),
      ...text.map((label) => wdaNode('StaticText', label)),
    ]);
  driver.executeScript.mockResolvedValue(screen('Pending'));
  const first = await full();
  expect(first).toMatchObject({rows: [], text: ['Pending']});
  driver.executeScript.mockResolvedValue(screen('Pending', 'Saved', 'Saved', 'One', 'Two', 'Three'));
  const changed = JSON.parse((await snapshot({since: first.snapshot})).content[0].text);
  expect(changed.text).toEqual(['Saved', 'One', 'Two']);
  expect(JSON.parse((await snapshot({since: changed.snapshot})).content[0].text).text).toBeUndefined();
  expect(driver.executeScript).toHaveBeenCalledTimes(3);
});

test('Android text-only snapshots keep read-only labels separate from refs', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue('<hierarchy>' + androidLabel('Receipt') + '</hierarchy>');
  const first = await full();
  expect(first).toMatchObject({rows: [], text: ['Receipt']});
  const response = await call('appium_agent_actions', {snapshot: first.snapshot, steps: [{action: 'tap', ref: 0}]});
  expect(response.content[0].text).toContain('Unknown ref');
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('Android compact checkable rows keep the same label across toggles and expose false explicitly', async () => {
  const {driver, full, call} = fixture();
  const toggle = (on: boolean) => `<hierarchy>
    <android.widget.Switch text="Alerts" checkable="true" checked="${on}"/>
    <android.widget.Button text="Apply" checked="false" checkable="false"/>
  </hierarchy>`;
  driver.getPageSource.mockResolvedValueOnce(toggle(false)).mockResolvedValue(toggle(true));
  const first = await full();
  expect(first.rows).toEqual([
    ['Switch', 'Alerts', false],
    ['Button', 'Apply'],
  ]);
  const result = await call('appium_agent_actions', {snapshot: first.snapshot, steps: [{action: 'tap', ref: 0}]});
  expect(JSON.parse(result.content[0].text).rows[0]).toEqual(['Switch', 'Alerts', true]);
  expect(driver.findElements.mock.calls[0][1]).toContain('@checked="false"');
});

test('compact targeted scroll tolerates a stalled swipe and compares more than projected rows', async () => {
  const {driver, full, call} = fixture('XCUITest');
  const tree = (label: string, page: string) =>
    wdaNode('Application', '', [wdaNode('Button', label), wdaNode('StaticText', page)]);
  const first = tree('Repeated', 'Page 1');
  const second = tree('Repeated', 'Page 2');
  const last = tree('Target', 'Page 3');
  const screens = [first, first, first, second, second, last];
  driver.executeScript.mockImplementation(async (cmd) =>
    cmd === 'mobile: swipe' ? null : structuredClone(screens.shift() ?? last),
  );
  const scroll = async (snapshot: string, untilLabel: string) =>
    JSON.parse((await call('appium_agent_scroll', {snapshot, direction: 'down', untilLabel})).content[0].text);
  const found = await scroll((await full()).snapshot, 'Target');
  expect(found).toMatchObject({scrolls: 4, rows: [['Button', 'Target']]});
  expect(found).not.toHaveProperty('targetReached');
  expect(await scroll(found.snapshot, 'Absent')).toMatchObject({scrolls: 2, targetReached: false});
});

test('permission changes discard WebView history that can belong to a previous app process', async () => {
  const {driver, read, before} = webFixture();
  driver.executeScript.mockResolvedValue(frame());
  await read('start');
  await before('appium_mobile_permissions', 'get');
  expect((await read('diff')).changes).toHaveLength(1);
  await before('appium_mobile_permissions', 'update');
  expect((await read('diff')).changes).toEqual([]);
});

test('switching to a built-in mutation invalidates only the affected session, while reads preserve refs', async () => {
  const {before, full, tap, driver} = fixture();
  const a = await full();
  const b = await full('b');
  await before('appium_app_lifecycle', 'query_state');
  await before('appium_mobile_permissions', 'get');
  await before('appium_alert', 'get_text');
  await before('appium_mobile_keyboard', 'is_shown');
  expect((await tap(a.snapshot)).isError).toBeFalsy();
  for (const [tool, action] of [
    ['appium_session_management', 'reuse'],
    ['appium_gesture', 'back'],
    ['appium_alert', 'accept'],
    ['appium_mobile_keyboard', 'hide'],
    ['appium_app_lifecycle', 'activate'],
    ['appium_mobile_permissions', 'update'],
    ['appium_mobile_permissions', 'reset'],
  ]) {
    const {snapshot} = await full();
    await before(tool, action, 'a');
    expect((await tap(snapshot)).content[0].text).toMatch(/stale/i);
  }
  expect((await tap(b.snapshot, 0, 'b')).isError).toBeFalsy();
  expect(driver.elementClick).toHaveBeenCalledTimes(2);
});

test('visible iOS controls survive invisible layout wrappers without admitting hidden controls or private text', () => {
  const hidden = (type: string, children: unknown[]) => ({...wdaNode(type, '', children), isVisible: false});
  const add = wdaNode('Button', 'Add');
  const labels = new Set<string>();
  const tree = wdaNode('Application', '', [
    hidden('Other', [
      hidden('CollectionView', [add]),
      wdaNode('StaticText', 'private'),
      {...add, label: 'Offscreen', isVisible: false},
    ]),
    hidden('Window', [add]),
    hidden('Cell', [add]),
    {...hidden('Other', [add]), isEnabled: false},
  ]);
  const controls = controlsFromWda(tree, labels);
  expect(controls.map((c) => c.row)).toEqual([['Button', 'Add']]);
  expect(controls[0].selector).toContain('XCUIElementTypeOther');
  expect(controls[0].iosClassChain).toContain('XCUIElementTypeOther');
  expect(labels.size).toBe(0);
  expect(controlsFromWda(wdaNode('Application', '', [add, hidden('Other', [add])]))).toEqual([]);
});

test('Android rows bind a passive caption to its clickable parent and disambiguate by title', () => {
  const row = (body: string) => `<node class="android.view.View" clickable="true">${body}</node>`;
  const title = androidLabel('Display &amp; touch', 'resource-id="android:id/title"');
  const nested = `<node class="android.widget.RelativeLayout">${title}${androidLabel('Summary')}</node>`;
  const contact = row(androidLabel('Kate Bell'));
  const [settings, card] = controlsFromXml(`<hierarchy>${row(nested)}${contact}</hierarchy>`);
  expect(settings.row[1]).toBe('Display & touch');
  expect(settings.selector).toContain('@text="Display & touch"');
  expect(card.row[1]).toBe('Kate Bell');
  expect(card.selector).toContain('@clickable="true"');
  expect(card.selector).toContain('@text="Kate Bell"');
  expect(controlsFromXml(`<hierarchy>${contact}${contact}</hierarchy>`)).toEqual([]);
});

test('Android rows skip hidden, sensitive, interactive and ambiguous child captions', () => {
  for (const body of [
    androidLabel('One') + androidLabel('Two'),
    androidLabel('private', 'password="true"'),
    androidLabel('hint', 'showing-hint="true"'),
    '<android.widget.TextView class="android.widget.TextView" visible="true" hint="true" text="placeholder"/>',
    `<node class="android.widget.EditText">${androidLabel('private')}</node>`,
    `<node class="android.widget.LinearLayout" displayed="false">${androidLabel('private')}</node>`,
    `<node class="android.widget.LinearLayout" enabled="false">${androidLabel('private')}</node>`,
    androidLabel('x'.repeat(97)),
  ]) {
    expect(controlsFromXml(`<node class="android.view.View" clickable="true">${body}</node>`)).toEqual([]);
  }
});

test('a visible-only XML caption binds to its parent and rechecks the observed visibility flag', () => {
  const [card] = controlsFromXml(
    `<android.view.View clickable="true">
    <android.widget.TextView class="android.widget.TextView" visible="true" hint="false" text="Route"/>
  </android.view.View>`,
  );
  expect(card.row).toEqual(['View', 'Route']);
  expect(card.selector).toContain("@visible='true'");
  expect(card.selector).toContain("@hint='true'");
});

test('WDA selected traits annotate controls without adding a nonexistent XPath attribute', () => {
  const [selected, other] = controlsFromWda(
    wdaNode('Application', '', [
      {...wdaNode('Button', 'Dark'), traits: 'Selected, Button'},
      {...wdaNode('Button', 'Light'), value: '1', traits: 'Button'},
    ]),
  );
  expect(selected.row).toEqual(['Button', 'Dark (selected)']);
  expect(other.row).toEqual(['Button', 'Light']);
  expect(selected.selector).not.toMatch(/@selected|@traits/);
  expect(selected.iosClassChain).toContain('label == "Dark"');
});

test('compact Android tap re-reads the outgoing list once without replaying the tap', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource
    .mockResolvedValueOnce(xml('A', 'B', 'C'))
    .mockResolvedValueOnce(xml('A', 'B'))
    .mockResolvedValue(xml('New'));
  const first = await full();
  const result = await call('appium_agent_actions', {snapshot: first.snapshot, steps: [{action: 'tap', ref: 1}]});
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, rows: [['Button', 'New']]});
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

test('untilLabel observes through intermediate feedback without repeating a gesture', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.getPageSource
    .mockResolvedValueOnce(xml('One', 'Two'))
    .mockResolvedValueOnce(`<app>${androidLabel('Working')}</app>`)
    .mockResolvedValueOnce(xml('Opened'));
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [{action: 'double_tap', ref: 0}],
    untilLabel: 'Opened',
    includeGesture: true,
  });
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    completed: 1,
    targetReached: true,
    rows: [['Button', 'Opened']],
    gestures: {double_tap: expect.any(String)},
  });
  expect(driver.performActions).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(4);
});

test('untilLabel reads a passive Android description without issuing a ref or repeating the tap', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.getPageSource.mockResolvedValue(`<hierarchy>
    <android.view.View text="" content-desc="Saved" focusable="true" clickable="false"
      enabled="true" displayed="true" a11y-important="true" bounds="[10,20][80,100]" />
    <android.widget.Button content-desc="Reset" clickable="true" />
  </hierarchy>`);
  const result = await call('appium_agent_actions', {snapshot, steps: [{action: 'tap', ref: 0}], untilLabel: 'Saved'});
  const body = JSON.parse(result.content[0].text);
  expect(body).toMatchObject({
    completed: 1,
    targetReached: true,
    matchedLabel: {value: 'Saved', source: 'content-desc'},
    rows: [['Button', 'Reset']],
  });
  expect(body.text).toBeUndefined();
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect(await full()).not.toHaveProperty('matchedLabel');
});

test('passive Android status matching excludes hidden, sensitive and unrelated descriptions', () => {
  const evidence = {requested: 'Saved', filtered: new Map(), passive: undefined};
  const leaf = (flags: string, label = 'Saved') =>
    `<android.view.View content-desc="${label}" clickable="false" enabled="true" a11y-important="true" bounds="[10,20][80,100]" ${flags}/>`;
  controlsFromXml(
    `<hierarchy>
      ${leaf('displayed="true" password="true"')}
      ${leaf('displayed="false"')}
      ${leaf('displayed="true"', 'Not Saved')}
      <android.widget.EditText>${leaf('displayed="true"')}</android.widget.EditText>
      <android.webkit.WebView>${leaf('displayed="true"')}</android.webkit.WebView>
    </hierarchy>`,
    new Set(),
    undefined,
    evidence,
  );
  expect(evidence.passive).toBeUndefined();
});

test('untilLabel stops on an immediate status even if compact text is truncated', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.getPageSource.mockResolvedValue(`<app>${['A', 'B', 'C', 'Saved'].map((s) => androidLabel(s)).join('')}</app>`);
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [
      {action: 'tap', ref: 0},
      {action: 'tap', ref: 1},
    ],
    untilLabel: 'Saved',
  });
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    completed: 2,
    targetReached: true,
    text: ['A', 'B', 'C'],
    matchedLabel: {value: 'Saved', source: 'text'},
  });
  expect(driver.elementClick).toHaveBeenCalledTimes(2);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('untilLabel bounds reads on a miss and returns the latest actionable snapshot', async () => {
  const {driver, full, call, tap} = fixture();
  const {snapshot} = await full();
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [{action: 'tap', ref: 0}],
    untilLabel: 'On',
  });
  const next = JSON.parse(result.content[0].text);
  expect(next).toMatchObject({completed: 1, targetReached: false});
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(4);
  driver.getPageSource.mockResolvedValue(xml('Next'));
  expect((await tap(next.snapshot)).isError).toBeFalsy();
  expect(driver.elementClick).toHaveBeenCalledTimes(2);
});

test.each([
  ['appeared', 'Saved', 'Saved', false],
  ['appeared', 'Ready', 'Saved', true],
  ['gone', 'Saved', 'Ready', true],
  ['gone', 'Ready', 'Ready', false],
  ['present', 'Saved', 'Saved', true],
] as const)('watch %s on status %s → %s', async (until, from, to, expected) => {
  const {driver, full, call} = fixture();
  const view = (status: string) => `<app>${button('Save')}${androidLabel(status)}</app>`;
  driver.getPageSource.mockResolvedValueOnce(view(from)).mockResolvedValueOnce(view(to));
  const first = await full();
  const response = await call('appium_agent_actions', {
    snapshot: first.snapshot,
    steps: [{action: 'tap', ref: 0}],
    watch: {label: 'Saved', until, ms: 0},
  });
  expect(JSON.parse(response.content[0].text)).toMatchObject({
    before: from === 'Ready' ? 'absent' : 'present',
    targetReached: expected,
    completed: 1,
  });
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('verifies the resulting control independently from the tapped ref', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource
    .mockResolvedValueOnce('<app><android.widget.Button text="Save"/></app>')
    .mockResolvedValue('<app><android.widget.Button text="Done" resource-id="demo:id/done"/></app>');
  const args = {snapshot: (await full()).snapshot, steps: [{action: 'tap', ref: 0}], verifyLocator: 'identifier'};
  expect((await call('appium_agent_actions', args)).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
  const result = await call('appium_agent_actions', {...args, watch: {label: 'Done', until: 'appeared', ms: 0}});
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    targetReached: true,
    condition: {
      until: 'appeared',
      ms: 0,
      observed: 'actionable',
      target: {locator: {strategy: 'id', selector: 'demo:id/done'}, unique: true, sameElement: true},
    },
  });
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});
test.each(['gone', 'present'])('avoids post-action lookups for an absent target (%s)', async (until) => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValueOnce(xml('Save')).mockResolvedValue(xml('Done'));
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [{action: 'tap', ref: 0}],
    verifyLocator: true,
    watch: {label: 'Save', until, ms: 0},
  });
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    targetReached: until === 'gone',
    condition: {until, observed: 'absent', target: null},
  });
  expect(driver.findElements).toHaveBeenCalledTimes(1);
});

test('watch records only state changes, keeps the final refs and ignores unrelated text', async () => {
  const {driver, snapshot, tap} = fixture();
  const view = (status: string) => `<app>${button('Save')}${androidLabel(status)}</app>`;
  driver.getPageSource
    .mockResolvedValueOnce(view('Ready'))
    .mockResolvedValueOnce(view('Retry'))
    .mockResolvedValue(view('Ready'));
  const response = await snapshot({watch: {label: 'Retry', ms: 300}});
  const result = JSON.parse(response.content[0].text);
  expect(result.transitions.map(([, state]: [number, string]) => state)).toEqual(['absent', 'present', 'absent']);
  expect(result.targetReached).toBeUndefined();
  expect(response.content[0].text).not.toContain('Ready');
  expect(driver.getPageSource.mock.calls.length).toBeLessThanOrEqual(12);
  expect((await tap(result.snapshot)).isError).toBeFalsy();
});

test('watch waits for a unique checked row and retains its final Android attributes', async () => {
  const {driver, snapshot} = fixture();
  const view = (checked: boolean) =>
    `<app><android.widget.Switch content-desc="Alerts" enabled="true" checkable="true" checked="${checked}" /></app>`;
  driver.getPageSource.mockResolvedValueOnce(view(false)).mockResolvedValue(view(true));
  const response = await snapshot({attributes: ['enabled'], watch: {label: 'Alerts', until: 'checked', ms: 500}});
  expect(JSON.parse(response.content[0].text)).toMatchObject({
    targetReached: true,
    transitions: [
      [expect.any(Number), 'unchecked'],
      [expect.any(Number), 'checked'],
    ],
    attributes: {0: {enabled: true}},
  });
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('a disabled Android button is evidence only, never a live ref', async () => {
  const {driver, snapshot} = fixture();
  const view = (enabled: boolean) =>
    `<app><android.widget.Button content-desc="Book" displayed="true" enabled="${enabled}" /></app>`;
  driver.getPageSource.mockResolvedValueOnce(view(false)).mockResolvedValue(view(true));
  const first = JSON.parse((await snapshot({watch: {label: 'Book', until: 'actionable', ms: 0}})).content[0].text);
  expect(first).toMatchObject({rows: [], targetReached: false, transitions: [[expect.any(Number), 'disabled']]});
  const next = await snapshot({since: first.snapshot, watch: {label: 'Book', until: 'actionable', ms: 0}});
  expect(JSON.parse(next.content[0].text)).toMatchObject({before: 'disabled', targetReached: true});
});

test('watch rejects incompatible options before consuming refs or dispatching', async () => {
  const {driver, snapshot, full, call, tap} = fixture();
  const first = await full();
  const watch = {label: 'One', ms: 0};
  expect((await snapshot({watch, webview: 'start'})).isError).toBe(true);
  expect(
    (
      await call('appium_agent_actions', {
        snapshot: first.snapshot,
        steps: [{action: 'tap', ref: 0}],
        watch,
        untilLabel: 'One',
      })
    ).isError,
  ).toBe(true);
  await expect(snapshot({watch: {...watch, ms: 5001}})).rejects.toThrow();
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect((await tap(first.snapshot)).isError).toBeFalsy();
});

test('watch does not read another context or replay a mutation after a scope change', async () => {
  const {driver, full, call} = fixture();
  const first = await full();
  driver.getPageSource.mockImplementationOnce(async () => {
    driver.getAppiumContext.mockResolvedValue('WEBVIEW_other');
    return xml('One');
  });
  const result = await call('appium_agent_actions', {
    snapshot: first.snapshot,
    steps: [{action: 'tap', ref: 0}],
    watch: {label: 'Done', until: 'appeared', ms: 500},
  });
  expect(result.content[0].text).toContain('Confirmed 1/1 actions');
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

test.each(['UiAutomator2', 'XCUITest'])('a duplicate becoming unique is not a new appearance on %s', async (name) => {
  const {driver, full, snapshot} = fixture(name);
  const save = wdaNode('Button', 'Save');
  driver.executeScript
    .mockResolvedValueOnce(wdaNode('Application', '', [save, save]))
    .mockResolvedValueOnce(wdaNode('Application', '', [save]));
  driver.getPageSource.mockResolvedValueOnce(xml('Save', 'Save')).mockResolvedValueOnce(xml('Save'));
  const first = await full();
  expect(first.rows).toEqual([]);
  const result = await snapshot({since: first.snapshot, watch: {label: 'Save', until: 'appeared', ms: 0}});
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    before: 'ambiguous',
    transitions: [[expect.any(Number), 'actionable']],
    targetReached: false,
  });
});

test('an already visible disabled button becoming enabled is not a new appearance', async () => {
  const {driver, full, snapshot} = fixture();
  const view = (enabled: boolean) =>
    `<app><android.widget.Button content-desc="Book" displayed="true" enabled="${enabled}" /></app>`;
  driver.getPageSource.mockResolvedValueOnce(view(false)).mockResolvedValueOnce(view(true));
  const first = await full();
  expect(first.rows).toEqual([]);
  const next = await snapshot({since: first.snapshot, watch: {label: 'Book', until: 'appeared', ms: 0}});
  expect(JSON.parse(next.content[0].text)).toMatchObject({
    before: 'disabled',
    targetReached: false,
    rows: [['Button', 'Book']],
  });
});

test('ordinary snapshots exclude sensitive and hidden labels from watch baselines', async () => {
  const {driver, full, snapshot} = fixture();
  const field = '<android.widget.EditText content-desc="Secret" editable="true" />';
  driver.getPageSource
    .mockResolvedValueOnce(`<app>
    <android.widget.Button content-desc="Secret" displayed="true" enabled="false" password="true" />
    <android.widget.Button content-desc="Secret" displayed="false" enabled="false" />
    ${field}${field}
  </app>`)
    .mockResolvedValueOnce(xml('Secret'));
  const first = await full();
  expect(JSON.stringify(first)).not.toContain('Secret');
  const next = await snapshot({since: first.snapshot, watch: {label: 'Secret', until: 'appeared', ms: 0}});
  expect(JSON.parse(next.content[0].text)).toMatchObject({before: 'absent', targetReached: true});
});

test('watch leaves ambiguous rows unresolved and never infers a switch from a button', async () => {
  const {driver, snapshot} = fixture();
  driver.getPageSource.mockResolvedValueOnce(xml('Save', 'Save')).mockResolvedValueOnce(xml('Save'));
  const ambiguous = await snapshot({watch: {label: 'Save', until: 'actionable', ms: 0}});
  expect(JSON.parse(ambiguous.content[0].text)).toMatchObject({
    targetReached: false,
    transitions: [[expect.any(Number), 'ambiguous']],
  });
  const ordinary = await snapshot({watch: {label: 'Save', until: 'unchecked', ms: 0}});
  expect(JSON.parse(ordinary.content[0].text).targetReached).toBe(false);
});

test('a disabled button omitted from the baseline is not a new appearance', async () => {
  const {driver, full, snapshot} = fixture();
  driver.getPageSource.mockResolvedValue(
    '<app><android.widget.Button content-desc="Book" displayed="true" enabled="false" /></app>',
  );
  const first = await full();
  const next = await snapshot({since: first.snapshot, watch: {label: 'Book', until: 'appeared', ms: 0}});
  expect(JSON.parse(next.content[0].text)).toMatchObject({
    targetReached: false,
    transitions: [[expect.any(Number), 'disabled']],
  });
});

test.each(['timer', 'scope', 'source'] as const)('watch enforces its deadline across the %s', async (stage) => {
  const screen = {controls: [], staticText: new Set(['Saved'])};
  let time = 0;
  const clock = jest.spyOn(performance, 'now').mockImplementation(() => time);
  const read = jest
    .fn(async () => {
      time = 11;
      return screen;
    })
    .mockImplementationOnce(async () => ({controls: [], staticText: new Set<string>()}));
  const check = jest.fn(async () => {
    if (stage === 'scope') {
      time = 10;
    }
  });
  try {
    if (stage === 'timer') {
      clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(10);
    }
    const result = await watchLabel({label: 'Saved', until: 'present', ms: 10}, undefined, read, check);
    expect(result.observation).toMatchObject({targetReached: false, transitions: [[0, 'absent']]});
    expect(check).toHaveBeenCalledTimes(stage === 'timer' ? 0 : 1);
    expect(read).toHaveBeenCalledTimes(stage === 'source' ? 2 : 1);
    if (stage === 'source') {
      expect(result.screen).toBe(screen);
    }
  } finally {
    clock.mockRestore();
  }
});

test('a targeted snapshot catches silent feedback after a missed action without replaying it', async () => {
  const {driver, full, snapshot, call} = fixture();
  // Keep enough unchanged rows for a diff to be smaller than the full response.
  const buttons = ['Save', 'Cancel', 'Edit', 'Share'].map(button).join('');
  const initial = `<app>${buttons}</app>`;
  driver.getPageSource.mockResolvedValue(initial);
  const first = await full();
  const action = await call('appium_agent_actions', {
    snapshot: first.snapshot,
    steps: [{action: 'tap', ref: 0}],
    untilLabel: 'Saved',
  });
  const missed = JSON.parse(action.content[0].text);
  expect(missed.targetReached).toBe(false);
  driver.getPageSource
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(`<app>${buttons}${androidLabel('Saved')}</app>`);
  const next = await snapshot({since: missed.snapshot, untilLabel: 'Saved', includeText: true});
  expect(JSON.parse(next.content[0].text)).toMatchObject({
    base: missed.snapshot,
    updates: [],
    targetReached: true,
    text: ['Saved'],
  });
  expect(driver.getPageSource).toHaveBeenCalledTimes(6);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

test('snapshot untilLabel stops on a visible row and retains usable refs after a miss', async () => {
  const {driver, snapshot, tap} = fixture();
  const found = await snapshot({untilLabel: 'One'});
  expect(JSON.parse(found.content[0].text).targetReached).toBe(true);
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  const next = JSON.parse((await snapshot({untilLabel: 'On'})).content[0].text);
  expect(next.targetReached).toBe(false);
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect(driver.elementClick).not.toHaveBeenCalled();
  driver.getPageSource.mockResolvedValue(xml('Next'));
  expect((await tap(next.snapshot)).isError).toBeFalsy();
});

test('a targeted snapshot rechecks the context before its delayed read', async () => {
  const {driver, snapshot} = fixture();
  driver.getPageSource.mockImplementationOnce(async () => {
    driver.getAppiumContext.mockResolvedValue('WEBVIEW_other');
    return xml('One');
  });
  const result = await snapshot({untilLabel: 'Saved'});
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('native context changed');
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
});

test('rejecting untilLabel on a WebView timeline preserves the previous refs', async () => {
  const {driver, full, snapshot} = fixture();
  const first = await full();
  const invalid = await snapshot({webview: 'start', untilLabel: 'Saved'});
  expect(invalid.isError).toBe(true);
  expect(invalid.content[0].text).toContain('untilLabel');
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect((await snapshot({since: first.snapshot})).isError).toBeFalsy();
});

test('untilLabel stops reading on a context change after dispatch', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.getPageSource.mockImplementationOnce(async () => {
    driver.getAppiumContext.mockResolvedValue('WEBVIEW_other');
    return xml('One');
  });
  const result = await call('appium_agent_actions', {
    snapshot,
    steps: [{action: 'pinch_zoom', ref: 0, scale: 2}],
    untilLabel: 'Zoomed',
  });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('Confirmed 1/1 actions');
  expect(driver.performActions).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

test('explicit compact status reads use the same projection and suppress input content', async () => {
  const {driver, snapshot} = fixture();
  driver.getPageSource.mockResolvedValue(
    `<app>${button('Done')}${androidLabel('Saved')}<node class="android.widget.EditText">${androidLabel('secret')}</node></app>`,
  );
  const first = JSON.parse((await snapshot()).content[0].text);
  expect(first.text).toBeUndefined();
  const next = await snapshot({since: first.snapshot, includeText: true});
  expect(JSON.parse(next.content[0].text).text).toEqual(['Saved']);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
});

const resultId = 'org.example:id/display';
const resultRead = {includeText: {resourceId: resultId}};
const display = `<node class="android.widget.TextView" package="org.example" resource-id="${resultId}" text="100×"
  displayed="true" enabled="true" long-clickable="true" clickable="false" focusable="false"
  checkable="false" password="false"/>`;

const iosAnswer = {
  type: 'StaticText',
  rawIdentifier: 'Answer',
  name: 'Answer',
  label: '5',
  value: '5',
  isVisible: '1',
  isEnabled: '1',
  traits: 'StaticText',
};
const iosRead = {includeText: {accessibilityId: 'Answer'}};
const iosTree = (...children: unknown[]) => ({type: 'Application', isEnabled: true, isVisible: true, children});
function iosDisplayFixture(...screens: unknown[]) {
  const client = fixture('XCUITest');
  const bundleId = 'org.example';
  Object.assign(client.core.getSessionInfo()?.metadata ?? {}, {capabilities: {platformName: 'iOS', bundleId}});
  client.driver.executeScript.mockImplementation(async (command) => {
    if (command === 'mobile: activeAppInfo') {
      return {bundleId};
    }
    return screens.length > 1 ? screens.shift() : screens[0];
  });
  return client;
}

test('discovers raw iOS identifiers without values and confirms the final display pair', async () => {
  const early = iosTree({...iosAnswer, label: '1', value: '1'});
  const screen = iosTree(iosAnswer);
  const {snapshot, driver} = iosDisplayFixture(screen, screen, early, early, screen, screen);
  const ids = JSON.parse((await snapshot({includeText: 'displayIds'})).content[0].text);
  expect(ids.displayIds).toEqual(['Answer']);
  expect(ids.text).toBeUndefined();
  const read = JSON.parse((await snapshot(iosRead)).content[0].text);
  expect(read.text).toEqual(['5']);
  const changed = await snapshot({since: read.snapshot, includeText: {...iosRead.includeText, changedFrom: '0'}});
  expect(JSON.parse(changed.content[0].text).text).toEqual(['5']);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test.each([
  iosTree({...iosAnswer, rawIdentifier: null}),
  iosTree({...iosAnswer, value: 'other'}),
  iosTree({...iosAnswer, traits: 'Button, StaticText'}),
  iosTree({...iosAnswer, label: 'Answer', value: null}),
  iosTree({...iosAnswer, isVisible: '0'}),
  iosTree({...iosAnswer, children: [iosAnswer]}),
  iosTree(iosAnswer, {...iosAnswer, rawIdentifier: null, isEnabled: false}),
  iosTree(iosAnswer, {type: 'Other', isVisible: false, isEnabled: true, children: [iosAnswer]}),
  ...['Button', 'SecureTextField', 'WebView', 'Keyboard'].map((type) =>
    iosTree({type, isEnabled: true, isVisible: true, children: [iosAnswer]}),
  ),
])('omits unsafe or ambiguous iOS display %# on both discovery and direct reads', async (screen) => {
  const {snapshot} = iosDisplayFixture(screen);
  expect(JSON.parse((await snapshot({includeText: 'displayIds'})).content[0].text).displayIds).toEqual([]);
  expect(JSON.parse((await snapshot(iosRead)).content[0].text).text).toEqual([]);
});

test('fails closed if the foreground app changes during a display read', async () => {
  const {snapshot, driver} = iosDisplayFixture(iosTree(iosAnswer));
  driver.executeScript
    .mockResolvedValueOnce({bundleId: 'org.example'})
    .mockResolvedValueOnce(iosTree(iosAnswer))
    .mockResolvedValueOnce({bundleId: 'other'});
  expect((await snapshot(iosRead)).isError).toBe(true);
  expect((await displayFixture().snapshot(iosRead)).isError).toBe(true);
  expect((await fixture('XCUITest').snapshot(iosRead)).isError).toBe(true);
  await expect(snapshot({includeText: {accessibilityId: 'Answer', resourceId: resultId}})).rejects.toThrow();
});

function displayFixture() {
  const client = fixture();
  Object.assign(client.core.getSessionInfo()?.metadata ?? {}, {capabilities: {'appium:appPackage': 'org.example'}});
  return client;
}

test('display discovery exposes only unique app IDs and no values, even past the response limit', async () => {
  const {driver, snapshot} = displayFixture();
  const candidate = (id: string) => display.replace(resultId, 'org.example:id/' + id);
  driver.getPageSource.mockResolvedValue(`<app>
    ${display}
    ${candidate('secret').replace('password="false"', 'password="true"')}
    ${candidate('external').replaceAll('org.example', 'other')}
    ${candidate('invalid-id')}
    ${candidate('first')}
    ${candidate('second')}
    ${candidate('third')}
    ${candidate('fourth')}
    ${candidate('fifth')}
    ${candidate('sixth')}
    ${candidate('seventh')}
    ${display}
  </app>`);
  const result = JSON.parse((await snapshot({includeText: 'displayIds'})).content[0].text);
  expect(result).toEqual({
    rows: [],
    snapshot: expect.any(String),
    displayIds: ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'].map((name) => 'org.example:id/' + name),
  });
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect(driver.findElements).not.toHaveBeenCalled();
});

test.each([
  {values: ['100', '100', '0×', '0×'], expected: ['0×']},
  {values: ['0×', '0×', '0×', '0×'], expected: ['0×']},
  {values: ['1', '1', '0×', '0×'], expected: ['0×']},
  {values: ['1', '1', '1', '0×'], expected: []},
  {values: ['1', '1', '100', '100'], expected: []},
  {values: ['1', '1', '', '0×'], expected: []},
  {values: ['100', '100', '100', '100'], expected: []},
  {values: ['0×', '', '0×', '100'], expected: []},
  {values: ['1', '2', '3', '4'], expected: []},
])('re-reads the display without repeating an action for $values', async ({values, expected}) => {
  const {driver, snapshot} = displayFixture();
  for (const value of values) {
    driver.getPageSource.mockResolvedValueOnce(`<app>${display.replace('100×', value)}</app>`);
  }
  const result = JSON.parse(
    (await snapshot({includeText: {resourceId: resultId, changedFrom: '100'}})).content[0].text,
  );
  expect(result.text).toEqual(expected);
  if (expected.length) {
    expect(result.displayHint).toBeUndefined();
  } else {
    expect(result.displayHint).toContain('unknown');
    expect(result.displayHint).not.toContain('100');
  }
  expect(driver.getPageSource).toHaveBeenCalledTimes(values.length);
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('a named Android display is read once, without becoming a ref or ordinary status', async () => {
  const {driver, snapshot} = displayFixture();
  driver.getPageSource.mockResolvedValue(`<app>${androidLabel('Other')}${display}</app>`);
  const result = JSON.parse((await snapshot({...resultRead, attributes: ['resource-id']})).content[0].text);
  expect(result).toMatchObject({rows: [], text: ['100×'], textAttributes: {0: {'resource-id': resultId}}});
  expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  expect(driver.findElements).not.toHaveBeenCalled();
  driver.getPageSource.mockResolvedValue(`<app>${display.replace('100×', '0×')}</app>`);
  const next = JSON.parse((await snapshot({...resultRead, since: result.snapshot})).content[0].text);
  expect(next.text).toEqual(['0×']);
  expect(next.textAttributes).toBeUndefined();
  for (const args of [{includeText: true}, {}]) {
    expect(JSON.parse((await snapshot(args)).content[0].text).text).toBeUndefined();
  }
});

test('a display needs unique, visible, non-input evidence in the session package', async () => {
  const {driver, snapshot} = displayFixture();
  for (const xml of [
    display + display,
    display + display.replace('password="false"', 'password="true"'),
    display.replace('org.example"', 'other"'),
    display.replace('displayed="true"', ''),
    display.replace('password="false"', ''),
    display.replace('TextView', 'EditText'),
    display.replace('100×', 'x'.repeat(97)),
    display.replace('100×', 'a&#10;b'),
    ...['password', 'focusable', 'checkable', 'clickable'].map((key) =>
      display.replace(`${key}="false"`, `${key}="true"`),
    ),
    ...['hint="secret"', 'input-type="1"', 'editable="true"', 'text-entry-key="true"', 'showing-hint="true"'].map(
      (flag) => display.replace('/>', ` ${flag}/>`),
    ),
    ...['android.widget.EditText', 'android.webkit.WebView', 'android.inputmethodservice.KeyboardView'].map(
      (role) => `<node class="${role}">${display}</node>`,
    ),
    `<node input-type="1">${display}</node>`,
    `<node clickable="true">${display}</node>`,
  ]) {
    driver.getPageSource.mockResolvedValue(`<app>${androidLabel('Other')}${xml}</app>`);
    const result = JSON.parse((await snapshot(resultRead)).content[0].text);
    expect(result.text).toEqual([]);
  }
});

test('scoped text never falls back to a general read in unsupported contexts', async () => {
  const {driver, snapshot} = displayFixture();
  for (const resourceId of ['', 'display', 'org.example:id/', 'org.example:id/*']) {
    await expect(snapshot({includeText: {resourceId}})).rejects.toThrow();
  }
  expect((await snapshot({includeText: {resourceId: 'other:id/display'}})).isError).toBe(true);
  expect((await snapshot({...resultRead, webview: 'start'})).isError).toBe(true);
  expect((await snapshot({includeText: 'displayIds', webview: 'start'})).isError).toBe(true);
  expect(
    (await snapshot({includeText: {...resultRead.includeText, changedFrom: '100'}, untilLabel: 'Done'})).isError,
  ).toBe(true);
  await expect(snapshot({includeText: {resourceId: resultId, changedFrom: ''}})).rejects.toThrow();
  expect(driver.getPageSource).not.toHaveBeenCalled();
  expect((await fixture().snapshot(resultRead)).isError).toBe(true);
  expect((await fixture('XCUITest').snapshot(resultRead)).isError).toBe(true);
});

test('compact Android projects only requested attributes from the same read, even for unchanged rows', async () => {
  const {driver, snapshot} = fixture();
  const source = (id: string) => `<app>
    <node class="android.widget.Button" content-desc="Reserve" resource-id="${id}" enabled="true"/>
    <node class="android.widget.Button" text="Two" enabled="true"/>
    <node class="android.widget.Button" text="Three"/>
    <node class="android.widget.Button" text="Four"/>
    ${androidLabel('Seats available', 'resource-id="status" enabled="true"')}
  </app>`;
  driver.getPageSource.mockResolvedValue(source('old'));
  const first = JSON.parse((await snapshot({includeText: true, attributes: ['resource-id']})).content[0].text);
  expect(first.attributes).toEqual({0: {'resource-id': 'old'}});
  expect(first.textAttributes).toEqual({0: {'resource-id': 'status'}});
  driver.getPageSource.mockResolvedValue(source('new'));
  const next = await snapshot({
    since: first.snapshot,
    includeText: true,
    attributes: ['resource-id', 'content-desc', 'enabled'],
  });
  const result = JSON.parse(next.content[0].text);
  expect(result).toMatchObject({base: first.snapshot, updates: [], text: ['Seats available']});
  expect(result.attributes).toEqual({
    0: {'resource-id': 'new', 'content-desc': 'Reserve', enabled: true},
    1: {enabled: true},
  });
  expect(result.textAttributes).toEqual({0: {'resource-id': 'status', enabled: true}});
  const plain = JSON.parse((await snapshot({since: result.snapshot})).content[0].text);
  expect(plain).toEqual({snapshot: expect.any(String), base: result.snapshot, length: 4, updates: []});
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
  expect(driver.findElements).not.toHaveBeenCalled();
});

test('attribute indexes follow filtered refs and returned text, skipping ambiguous or sensitive values', async () => {
  const {driver, snapshot} = fixture();
  driver.getPageSource.mockResolvedValue(`<app>
    ${button('repeat')}${button('repeat')}
    <node class="android.widget.Button" resource-id="disabled" enabled="false"/>
    <node class="android.widget.EditText" resource-id="pin" password="true" text="secret"/>
    <node class="android.widget.Button" content-desc="Save" resource-id="${'x'.repeat(97)}"/>
    ${androidLabel('Save', 'resource-id="title"')}
    ${androidLabel(' Ready ', 'resource-id="a"')}${androidLabel('Ready', 'resource-id="b"')}
    ${androidLabel('Confirmed', 'resource-id="status"')}${androidLabel('Other')}${androidLabel('Fourth', 'resource-id="extra"')}
  </app>`);
  const args = {includeText: true, attributes: ['resource-id', 'content-desc']};
  const result = JSON.parse((await snapshot(args)).content[0].text);
  expect(result.rows).toEqual([
    ['EditText', 'pin'],
    ['Button', 'Save'],
  ]);
  expect(result.attributes).toEqual({1: {'content-desc': 'Save'}});
  expect(result.text).toEqual(['Ready', 'Confirmed', 'Other']);
  expect(result.textAttributes).toEqual({1: {'resource-id': 'status'}});
  expect(JSON.stringify(result)).not.toContain('secret');
});

test('attribute selection is limited to compact UiAutomator2 reads and allowlisted keys', async () => {
  const {snapshot, driver} = fixture();
  for (const attributes of [[], ['text'], ['password'], ['enabled', 'enabled', 'enabled', 'enabled']]) {
    await expect(snapshot({attributes})).rejects.toThrow();
  }
  expect(driver.getPageSource).not.toHaveBeenCalled();
  const ios = fixture('XCUITest');
  ios.driver.executeScript.mockResolvedValue(wdaNode('Application', '', [wdaNode('Button', 'Save')]));
  for (const client of [ios, fixture('Espresso')]) {
    const result = JSON.parse((await client.snapshot({attributes: ['enabled']})).content[0].text);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.attributes).toBeUndefined();
  }
});

test('ignored Android attributes still count as an ordinary XCUITest read for auto discovery', async () => {
  const {plugin, driver, snapshot} = fixture('XCUITest');
  driver.executeScript.mockResolvedValue(wdaNode('Application', '', []));
  const observe = jest.fn();
  plugin.onNavigation = observe;
  await snapshot({attributes: ['enabled']});
  expect(observe).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({type: 'read'}));
});

test('compact Android role aliases never change the locator or promote custom editable roles', () => {
  const classes = [
    'android.view.View',
    'com.google.android.material.floatingactionbutton.FloatingActionButton',
    'custom.EditText',
  ];
  const source = '<app>' + classes.map((c) => `<node class="${c}" clickable="true" text="Label"/>`).join('') + '</app>';
  const compact = controlsFromXml(source);
  expect(compact.map((c) => c.row[0])).toEqual(['View', 'FloatingActionButton', 'custom.EditText']);
  classes.forEach((name, index) => expect(compact[index].selector).toContain(name));
});

test('a changed session during Android settling prevents any further driver read or tap', async () => {
  const {driver, full, call, sessions} = fixture();
  const first = await full();
  driver.getPageSource.mockImplementationOnce(async () => {
    sessions.delete('a');
    return xml();
  });
  const result = await call('appium_agent_actions', {snapshot: first.snapshot, steps: [{action: 'tap', ref: 0}]});
  expect(result.isError).toBe(true);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect(driver.elementClick).toHaveBeenCalledTimes(1);
});

test.each([
  [2, 90, 180],
  [0.5, 180, 90],
])('UiAutomator2 pinch at scale %s uses the visible diagonal and observes once', async (scale, start, end) => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  const request = {snapshot, steps: [{action: 'pinch_zoom', ref: 0, scale}]};
  const result = await call('appium_agent_actions', request);
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, snapshot: expect.any(String)});
  expect(driver.getElementRect).toHaveBeenCalledWith('button-id');
  expect(driver.performActions).toHaveBeenCalledWith(
    [-1, 1].map((side, index) => ({
      type: 'pointer',
      id: `finger${index + 1}`,
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: 0, x: 200 + side * start, y: 300 + side * start},
        {type: 'pointerDown', button: 0},
        {type: 'pointerMove', duration: 454, x: 200 + side * end, y: 300 + side * end},
        {type: 'pointerUp', button: 0},
      ],
    })),
  );
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect((await call('appium_agent_actions', request)).isError).toBe(true);
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

test('UiAutomator2 uses independent radii within the visible part of a clipped ref', async () => {
  const {driver, full, call} = fixture();
  driver.getElementRect.mockResolvedValue({x: -100, y: 600, width: 400, height: 300});
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    includeGesture: true,
    steps: [{action: 'pinch_zoom', ref: 0, scale: 2}],
  });
  const {gestures} = JSON.parse(result.content[0].text);
  expect(gestures.pinch_zoom).toContain('D=floor(min(0.45*n,c-p,p+n-1-c))');
  expect(gestures.pinch_zoom).toContain('both axes');
  expect(driver.performActions).toHaveBeenCalledWith(
    [-1, 1].map((side) =>
      expect.objectContaining({
        actions: expect.arrayContaining([
          {type: 'pointerMove', duration: 0, x: 150 + side * 67, y: 700 + side * 45},
          {type: 'pointerMove', duration: 454, x: 150 + side * 135, y: 700 + side * 90},
        ]),
      }),
    ),
  );
});

test('a ref below the window has no usable diagonal even if its width fits', async () => {
  const {driver, full, call} = fixture();
  driver.getElementRect.mockResolvedValue({x: 20, y: 800, width: 300, height: 80});
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [{action: 'pinch_zoom', ref: 0, scale: 0.5}],
  });
  expect(result.content[0].text).toContain('No space for pinch');
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('pinch rejects invalid scales and offscreen refs without sending touch events', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  const pinch = (scale?: number) =>
    call('appium_agent_actions', {snapshot, steps: [{action: 'pinch_zoom', ref: 0, scale}]});
  for (const scale of [undefined, -1, 0, 1]) {
    await expect(pinch(scale)).rejects.toThrow();
  }
  driver.getElementRect.mockResolvedValue({x: 500, y: 100, width: 300, height: 300});
  expect((await pinch(2)).content[0].text).toMatch(/No action dispatched/);
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('focused typing is opt-in, compares the entire value, and never resends partial input', async () => {
  expect(fixture('XCUITest', new AgentFocusedPlugin()).tools.has('appium_agent_type')).toBe(false);
  const {driver, call} = fixture('XCUITest', new AgentFocusedPlugin({iosTextInput: true}));
  Object.assign(driver, {
    getActiveElement: async () => ({ELEMENT: 'edit'}),
    getElementAttribute: async (_id: string, attr: string) =>
      attr === 'type' ? 'XCUIElementTypeTextField' : 'partial',
  });
  driver.executeScript.mockResolvedValue({type: 'Application', isVisible: true, isEnabled: true, children: []});
  const result = await call('appium_agent_type', {text: 'private', replace: true});
  expect(driver.elementClear).toHaveBeenCalledWith('edit');
  expect(driver.elementSendKeys).toHaveBeenCalledTimes(1);
  expect(result.content[0].text).toContain('"readback":"different"');
  expect(result.content[0].text).not.toMatch(/partial|private/);
});

test('focused typing fails closed on secure fields, lost focus and uncertain sends', async () => {
  const {driver, call} = fixture('XCUITest', new AgentFocusedPlugin({iosTextInput: true}));
  let type = 'XCUIElementTypeSecureTextField';
  const active = jest.fn(async () => ({ELEMENT: 'edit'}));
  Object.assign(driver, {getActiveElement: active, getElementAttribute: async () => type});
  const enter = () => call('appium_agent_type', {text: 'private', replace: true});
  expect((await enter()).content[0].text).toContain('[INVALID_INPUT]');
  type = 'XCUIElementTypeTextView';
  active.mockResolvedValueOnce({ELEMENT: 'edit'}).mockResolvedValueOnce({ELEMENT: 'other'});
  expect((await enter()).content[0].text).toContain('[FOCUS_CHANGED]');
  expect(driver.elementClear).not.toHaveBeenCalled();
  driver.elementSendKeys.mockRejectedValueOnce(new Error('private'));
  const error = await enter();
  expect(error.isError).toBe(true);
  expect(error.content[0].text).toContain('[SEND_FAILED]');
  expect(error.content[0].text).not.toContain('private');
  expect(driver.elementSendKeys).toHaveBeenCalledTimes(1);
});

test.each(['FOCUS_CHECK_FAILED', 'CLEAR_FAILED', 'READBACK_FAILED'])(
  'focused typing identifies %s without exposing driver text or retrying',
  async (code) => {
    const {driver, call} = fixture('XCUITest', new AgentFocusedPlugin({iosTextInput: true}));
    const fail = () => {
      throw new Error('private driver data');
    };
    Object.assign(driver, {
      getActiveElement: async () => (code === 'FOCUS_CHECK_FAILED' ? fail() : {ELEMENT: 'edit'}),
      getElementAttribute: async (_id: string, attr: string) => (attr === 'type' ? 'XCUIElementTypeTextField' : fail()),
    });
    if (code === 'CLEAR_FAILED') {
      driver.elementClear.mockRejectedValueOnce(new Error('private driver data'));
    }
    const result = await call('appium_agent_type', {text: 'private input', replace: true});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(`[${code}]`);
    expect(result.content[0].text).not.toContain('private');
    expect(driver.elementSendKeys).toHaveBeenCalledTimes(code === 'READBACK_FAILED' ? 1 : 0);
  },
);

test.each([
  [
    'TextField',
    {label: 'Search', name: 'fallback', rawIdentifier: 'city.field'},
    'identifier',
    {strategy: 'accessibility id', selector: 'city.field'},
  ],
  ['SearchField', {placeholderValue: 'City'}, true, {strategy: 'xpath', selector: '//*[@placeholderValue="City"]'}],
  ['TextField', {label: 'Search', name: 'fallback'}, 'identifier', null],
  ['SearchField', {placeholderValue: 'City'}, 'identifier', null],
  ['SecureTextField', {label: 'Password', rawIdentifier: 'secret.id'}, 'identifier', null],
] as const)('checks only eligible iOS edit attributes for %s %j', async (type, attrs, includeLocator, locator) => {
  const {driver, full, call} = fixture('XCUITest', new AgentFocusedPlugin({iosInputRefs: true}));
  driver.executeScript.mockResolvedValue(
    wdaNode('Application', '', [{...wdaNode(type, ''), ...attrs, value: 'private'}]),
  );
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text: 'typed'},
    ],
    includeLocator,
  });
  const {editLocators} = JSON.parse(result.content[0].text);
  expect(editLocators).toEqual(
    ['clear', 'type'].map((action, step) => ({
      action,
      step,
      locator,
      unique: locator ? true : null,
      sameElement: locator ? true : null,
    })),
  );
  expect(JSON.stringify(editLocators)).not.toMatch(/private|typed|fallback|secret/);
});
test('opt-in iOS input refs use unique placeholders without publishing values or secure hints', () => {
  const field = (type: string, placeholderValue: string) => ({
    ...wdaNode(type, ''),
    placeholderValue,
    value: 'private',
  });
  const source = wdaNode('Application', '', [
    field('TextField', "Friend's name"),
    field('SearchField', 'Search'),
    field('SecureTextField', 'secret'),
    field('TextField', 'Duplicate'),
    field('TextField', 'Duplicate'),
  ]);
  expect(controlsFromWda(source)).toHaveLength(0);
  const controls = controlsFromWda(source, undefined, true);
  expect(controls.map((c) => c.row)).toEqual([
    ['TextField', "Friend's name"],
    ['SearchField', 'Search'],
  ]);
  expect(controls[0].selector).toContain('@placeholderValue=');
  expect(JSON.stringify(controls)).not.toMatch(/private|secret/);
});

test.each(['appium_gesture', 'appium_perform_actions'])('%s can include usable focused refs', async (toolName) => {
  const plugin = new AgentFocusedPlugin({observeGestures: true});
  const {driver, core, call} = fixture('XCUITest', plugin);
  driver.executeScript.mockResolvedValue(wdaNode('Application', '', [wdaNode('Button', 'Save')]));
  const ctx = {toolName, args: {}, session: core} as unknown as ToolCallContext;
  const result: ToolCallResult = {isError: false, content: [{type: 'text', text: 'Done'}]};
  await plugin.beforeCall(ctx);
  const updated = await plugin.afterCall(ctx, result);
  expect(updated?.content[0]).toEqual(result.content[0]);
  const block = updated?.content[1];
  if (block?.type !== 'text') {
    throw new Error('Missing snapshot');
  }
  const state = JSON.parse(block.text);
  expect(state.rows[0]).toContain('Save');
  expect(
    (await call('appium_agent_actions', {snapshot: state.snapshot, steps: [{action: 'tap', ref: 0}]})).isError,
  ).toBeFalsy();
});

test.each(['disabled', 'failed', 'superseded', 'unavailable'])(
  'preserve the original gesture result when %s',
  async (mode) => {
    const plugin = new AgentFocusedPlugin({observeGestures: mode !== 'disabled'});
    const {driver, core} = fixture('XCUITest', plugin);
    const ctx = {toolName: 'appium_gesture', args: {}, session: core} as unknown as ToolCallContext;
    await plugin.beforeCall(ctx);
    if (mode === 'superseded') {
      await plugin.beforeCall({...ctx});
    }
    driver.getAppiumContext.mockRejectedValue(new Error('Unavailable'));
    expect(await plugin.afterCall(ctx, {isError: mode === 'failed', content: []})).toBeUndefined();
    if (mode !== 'unavailable') {
      expect(driver.getAppiumContext).not.toHaveBeenCalled();
    }
  },
);

const drag = {action: 'drag', ref: 0, toRef: 1};
function dragFixture() {
  const f = fixture();
  f.driver.findElements.mockImplementation(async (_, selector) => [{ELEMENT: selector.includes('Two') ? 'B' : 'A'}]);
  f.driver.getElementRect.mockImplementation(async (id) => ({
    x: id === 'A' ? -40 : 340,
    y: 100,
    width: 100,
    height: 80,
  }));
  return f;
}

test('drag uses the visible centers of both refs and consumes the snapshot', async () => {
  const {driver, full, call} = dragFixture();
  const request = {snapshot: (await full()).snapshot, steps: [drag]};
  const result = await call('appium_agent_actions', request);
  expect(JSON.parse(result.content[0].text)).toMatchObject({completed: 1, snapshot: expect.any(String)});
  expect(driver.performActions).toHaveBeenCalledWith([
    expect.objectContaining({
      actions: [
        {type: 'pointerMove', duration: 0, x: 30, y: 140},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 600},
        {type: 'pointerMove', duration: 600, x: 370, y: 140},
        {type: 'pointerUp', button: 0},
      ],
    }),
  ]);
  expect((await call('appium_agent_actions', request)).isError).toBe(true);
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

test('gesture descriptions are opt-in and omitted for unrelated steps', async () => {
  const {full, call} = dragFixture();
  for (const args of [{steps: [drag]}, {steps: [{action: 'tap', ref: 0}], includeGesture: true}]) {
    const result = await call('appium_agent_actions', {snapshot: (await full()).snapshot, ...args});
    expect(JSON.parse(result.content[0].text)).not.toHaveProperty('gestures');
  }
});

test('one description per gesture kind accompanies a diff without extra driver calls', async () => {
  const {driver, full, call} = dragFixture();
  driver.getPageSource.mockResolvedValue(xml('One', 'Two', 'Three', 'Four', 'Five'));
  const {snapshot} = await full();
  const twice = {action: 'double_tap', ref: 1};
  const result = await call('appium_agent_actions', {
    snapshot,
    includeGesture: true,
    steps: [drag, twice, {action: 'tap', ref: 0}, twice],
  });
  const response = JSON.parse(result.content[0].text);
  expect(response).toMatchObject({
    completed: 4,
    base: snapshot,
    updates: [],
    gestures: {
      drag: expect.stringContaining('pause 600 ms, move to destination center in 600 ms'),
      double_tap: expect.stringContaining('in 10 ms, down, up, pause 100 ms, down, up'),
    },
  });
  expect(Object.keys(response.gestures)).toEqual(['drag', 'double_tap']);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect(driver.getWindowRect).toHaveBeenCalledTimes(1);
  expect(driver.getElementRect).toHaveBeenCalledTimes(4);
  expect(driver.performActions).toHaveBeenCalledTimes(3);
});

test('a horizontal pinch description covers both scales and the visible pixel caps', async () => {
  const {full, call} = fixture('Espresso');
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    includeGesture: true,
    steps: [{action: 'pinch_zoom', ref: 0, scale: 2}],
  });
  const {rows, gestures} = JSON.parse(result.content[0].text);
  expect(rows).toHaveLength(2);
  expect(gestures.pinch_zoom).toContain('D=min(max(floor(.3*e),floor(.15*w)),floor(.3*w))');
  expect(gestures.pinch_zoom).toContain('x=floor((max(E.x,W.x)+min(E.x+E.width,W.x+W.width))/2)');
  expect(gestures.pinch_zoom).toContain('last pixel = origin+size-1');
  expect(gestures.pinch_zoom).toContain('floor(D/s)');
  expect(gestures.pinch_zoom).toContain('floor(D*s)');
  expect(gestures.pinch_zoom).toContain('454 ms');
});

test('pinch descriptions floor distances to both fractional element edges', async () => {
  const {driver, full, call} = fixture('Espresso');
  driver.getElementRect.mockResolvedValue({x: 100.5, y: 100, width: 100, height: 200});
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    includeGesture: true,
    steps: [{action: 'pinch_zoom', ref: 0, scale: 2}],
  });
  expect(JSON.parse(result.content[0].text).gestures.pinch_zoom).toContain('floor(x-E.x) and floor(E.x+E.width-1-x)');
  expect(driver.performActions).toHaveBeenCalledWith(
    [101, 199].map((x) =>
      expect.objectContaining({
        actions: expect.arrayContaining([expect.objectContaining({type: 'pointerMove', duration: 454, x, y: 200})]),
      }),
    ),
  );
});

test('invalid drag destinations reject the batch before any tap', async () => {
  const {driver, full, call} = dragFixture();
  const {snapshot} = await full();
  for (const toRef of [0, 2]) {
    const result = await call('appium_agent_actions', {
      snapshot,
      steps: [
        {action: 'tap', ref: 0},
        {...drag, toRef},
      ],
    });
    expect(result.isError).toBe(true);
  }
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('drag stops if an earlier tap replaces the destination', async () => {
  const {driver, full, call} = dragFixture();
  driver.elementClick.mockImplementation(async () => {
    driver.findElements.mockImplementation(async (_, selector) => [
      {ELEMENT: selector.includes('Two') ? 'replacement' : 'A'},
    ]);
  });
  const result = await call('appium_agent_actions', {
    snapshot: (await full()).snapshot,
    steps: [{action: 'tap', ref: 0}, drag],
  });
  expect(result.content[0].text).toContain('Confirmed 1/2 actions. Next drag not dispatched. Target was replaced');
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('drag does not dispatch to an offscreen destination', async () => {
  const {driver, full, call} = dragFixture();
  driver.getElementRect
    .mockResolvedValueOnce({x: 0, y: 0, width: 40, height: 40})
    .mockResolvedValueOnce({x: 400, y: 0, width: 40, height: 40});
  const result = await call('appium_agent_actions', {snapshot: (await full()).snapshot, steps: [drag]});
  expect(result.content[0].text).toContain('No action dispatched. Drag endpoint is offscreen');
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('a lost drag response consumes the snapshot without replaying the drag', async () => {
  const {driver, full, call} = dragFixture();
  driver.performActions.mockRejectedValueOnce(new Error('lost'));
  const request = {snapshot: (await full()).snapshot, steps: [drag]};
  expect((await call('appium_agent_actions', request)).content[0].text).toContain('Drag outcome unknown');
  expect((await call('appium_agent_actions', request)).content[0].text).toMatch(/Stale snapshot/);
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

function webCarousel(children: string) {
  return `<android.webkit.WebView>
    <android.view.View scrollable="true" bounds="[55,102][265,222]">${children}</android.view.View>
  </android.webkit.WebView>`;
}

function card(label: string, bounds: string) {
  return `<android.widget.Button text="${label}" displayed="true" bounds="${bounds}"/>`;
}

test.each([
  ['right', 'First', 'Third', '[270,102][320,222]'],
  ['left', 'Third', 'First', '[0,102][55,222]'],
  ['right', 'First', 'Third', '[263,102][265,222]'],
  ['left', 'Third', 'First', '[50,102][57,222]'],
] as const)('scrolling %s from %s skips %s at the WebView edge %s', async (direction, start, goal, bounds) => {
  const {driver, full, call} = fixture();
  const visible = (label: string) => card(label, '[55,102][265,222]');
  const initial = webCarousel(visible(start));
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
  driver.getPageSource
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(webCarousel(visible('Second') + card(goal, bounds)))
    .mockResolvedValueOnce(webCarousel(visible(goal)));
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction, anchorRef: 0, untilLabel: goal});
  expect(JSON.parse(result.content[0].text)).toMatchObject({scrolls: 2, rows: [['Button', goal]]});
  expect(driver.performActions).toHaveBeenCalledTimes(2);
  expect(driver.getPageSource).toHaveBeenCalledTimes(4);
});

test.each([
  ['right', 'Third', '[813,265][819,585]'],
  ['left', 'First', '[262,265][267,585]'],
] as const)('scrolling %s past a WebView edge sliver keeps the label in snapshots', async (direction, goal, edge) => {
  const {driver, full, call} = fixture();
  const viewport = '[262,265][819,585]';
  const carousel = (children: string) => `<android.webkit.WebView>
    <android.view.View scrollable="true" bounds="${viewport}">${children}</android.view.View>
  </android.webkit.WebView>`;
  const second = carousel(card('Second', viewport) + card(goal, edge));
  driver.getWindowRect.mockResolvedValue({x: 0, y: 0, width: 1080, height: 1920});
  driver.getElementRect.mockResolvedValue({x: 262, y: 265, width: 557, height: 320});
  driver.getPageSource
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(carousel(card(goal, viewport)));
  const {snapshot, rows} = await full();
  expect(rows).toEqual([
    ['Button', 'Second'],
    ['Button', goal],
  ]);
  const result = await call('appium_agent_scroll', {snapshot, direction, anchorRef: 0, untilLabel: goal});
  expect(JSON.parse(result.content[0].text)).toMatchObject({scrolls: 1, rows: [['Button', goal]]});
  expect(driver.performActions).toHaveBeenCalledTimes(1);
  expect(driver.getPageSource).toHaveBeenCalledTimes(3);
});

test.each([
  ['right', '[260,102][300,222]'],
  ['left', '[140,102][142,222]'],
  ['right', '[263,102][265,122]'],
  ['down', '[263,102][265,222]'],
  ['right', 'unknown'],
] as const)('scrolling %s still matches a visible WebView target at %s', async (direction, bounds) => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue(webCarousel(card('Target', bounds)));
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction, untilLabel: 'Target'});
  expect(JSON.parse(result.content[0].text).scrolls).toBe(0);
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('an unchanged WebView edge strip reports a missed target after two swipes', async () => {
  const plugin = new AgentUiPlugin();
  const observe = jest.fn();
  plugin.onNavigation = observe;
  const {driver, full, call} = fixture('UiAutomator2', plugin);
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
  driver.getPageSource.mockResolvedValue(
    webCarousel(card('Second', '[55,102][265,222]') + card('Third', '[263,102][265,222]')),
  );
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction: 'right', anchorRef: 0, untilLabel: 'Third'});
  expect(JSON.parse(result.content[0].text)).toMatchObject({scrolls: 2, targetReached: false});
  expect(driver.performActions).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenLastCalledWith(expect.anything(), {type: 'missed'});
});

test('WebView clipping respects nested scroll bounds and leaves partial or unknown geometry alone', () => {
  const inner = `<android.view.View scrollable="true" bounds="[20,130][300,200]">
    ${card('Outside outer', '[10,140][55,180]')}
    ${card('Outside inner', '[90,200][120,215]')}
    ${card('Partial', '[-5,120][80,140]')}
    ${card('Unknown', 'bad')}
    <android.widget.Button text="Missing"/>
  </android.view.View>`;
  const source = `<app>${webCarousel(inner)}
    <android.widget.HorizontalScrollView scrollable="true" bounds="[55,102][265,222]">
      ${card('Native', '[270,102][320,222]')}
    </android.widget.HorizontalScrollView>
  </app>`;
  expect(controlsFromXml(source).map((c) => c.row[1])).toEqual(['Partial', 'Unknown', 'Missing', 'Native']);
});

test('WebView clipping applies to status text and stops at the scroll container boundary', () => {
  const labels = new Set<string>();
  const source = `<app>
    ${webCarousel(`
      <android.widget.TextView displayed="true" text="Offscreen" bounds="[268,104][315,182]"/>
      <android.widget.TextView displayed="true" text="Visible" bounds="[65,105][175,165]"/>
    `)}
    <android.webkit.WebView>
      <android.view.View scrollable="true" bounds="unknown">
        ${card('No viewport', '[268,104][315,182]')}
      </android.view.View>
    </android.webkit.WebView>
  </app>`;
  expect(controlsFromXml(source, labels).map((c) => c.row[1])).toEqual(['No viewport']);
  expect([...labels]).toEqual(['Visible']);
});

function swipeFixture(capabilities: Record<string, unknown>) {
  const setup = fixture();
  const session = setup.sessions.get('a');
  if (!session) {
    throw new Error('Missing test session');
  }
  Object.assign(session.metadata, {capabilities});
  return setup;
}

test.each([
  ['right', 244, 76],
  ['left', 76, 244],
] as const)(
  'a %s swipe uses 80%% of the Android anchor without inspecting its ancestors',
  async (direction, from, to) => {
    const {driver, full, call} = swipeFixture({pixelRatio: '1'});
    driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
    driver.getPageSource.mockResolvedValue(card('First', '[55,102][265,222]'));
    const {snapshot} = await full();
    const result = await call('appium_agent_scroll', {snapshot, direction, anchorRef: 0});
    expect(result.isError).toBeFalsy();
    expect(driver.executeScript).not.toHaveBeenCalled();
    expect(driver.performActions.mock.calls[0][0]).toMatchObject([
      {actions: [{x: from, y: 162}, {type: 'pointerDown'}, {duration: 300, x: to, y: 162}, {type: 'pointerUp'}]},
    ]);
  },
);

test.each([
  ['left', -63, 32, 132],
  ['right', 253, 368, 268],
] as const)('a %s swipe moves only the start away from the Android window edge', async (direction, x, from, to) => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 1, widthPixels: 400}}]);
  driver.getElementRect.mockResolvedValue({x, y: 102, width: 210, height: 120});
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction, anchorRef: 0});
  expect(result.isError).toBeFalsy();
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: listDisplays', [{}]);
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([
    {actions: [{x: from}, {type: 'pointerDown'}, {x: to}, {type: 'pointerUp'}]},
  ]);
});

test.each([
  ['true', 223, 97],
  ['false', 244, 76],
] as const)('a nested scroller with a11y-important=%s controls swipe travel', async (important, from, to) => {
  const {driver, full, call} = swipeFixture({deviceScreenDensity: 160});
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
  driver.getPageSource.mockResolvedValue(`<outer scrollable="true" a11y-important="true">
    <inner scrollable="true" a11y-important="${important}">${card('First', '[55,102][265,222]')}</inner>
  </outer>`);
  const {snapshot} = await full();
  await call('appium_agent_scroll', {snapshot, direction: 'right', anchorRef: 0});
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([
    {actions: [{x: from}, {type: 'pointerDown'}, {x: to}, {type: 'pointerUp'}]},
  ]);
});

const nestedCard = `<outer scrollable="true" a11y-important="true">
  <inner scrollable="true" a11y-important="true">${card('First', '[55,102][265,222]')}</inner>
</outer>`;

test.each([
  ['right', 223, 97],
  ['left', 97, 223],
] as const)('nestedSwipe only runs on an explicit %s request after a fresh observation', async (direction, x, end) => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 1.5, widthPixels: 400}}]);
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
  driver.getPageSource.mockResolvedValue(nestedCard);
  const {snapshot} = await full();
  const args = {snapshot, direction, anchorRef: 0};
  const first = await call('appium_agent_scroll', args);
  expect(driver.performActions).toHaveBeenCalledTimes(1);
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([
    {actions: [{x}, {type: 'pointerDown'}, {x: end}, {type: 'pointerUp'}]},
  ]);
  const retry = {...args, nestedSwipe: true};
  expect((await call('appium_agent_scroll', retry)).isError).toBe(true);
  const result = await call('appium_agent_scroll', {...retry, snapshot: JSON.parse(first.content[0].text).snapshot});
  expect(JSON.parse(result.content[0].text).scrolls).toBe(1);
  expect(driver.performActions).toHaveBeenCalledTimes(2);
  expect(driver.performActions.mock.calls[1][0]).toMatchObject([
    {
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', x, y: 162},
        {type: 'pointerDown'},
        {type: 'pause', duration: 40},
        {type: 'pointerMove', x: x + 12.8, y: 162, duration: 16},
        {type: 'pause', duration: 50},
        {type: 'pointerMove', x: x + 9, y: 162, duration: 32},
        {type: 'pause', duration: 32},
        {type: 'pointerMove', x: end, y: 162, duration: 300},
        {type: 'pointerUp'},
      ],
    },
  ]);
});

test('anchored swipes explain W3C coordinates and timing only on request', async () => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 2, widthPixels: 400}}]);
  driver.getPageSource.mockResolvedValue(nestedCard);
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width: 210, height: 120});
  const scroll = async (options: object) => {
    const result = await call('appium_agent_scroll', {
      snapshot: (await full()).snapshot,
      direction: 'right',
      anchorRef: 0,
      ...options,
    });
    return JSON.parse(result.content[0].text);
  };

  expect(await scroll({})).not.toHaveProperty('gesture');
  const ordinary = await scroll({includeGesture: true});
  expect(ordinary.gesture).toContain('d=default display metrics.density');
  expect(ordinary.gesture).toContain('L=ceil(x+w*0.2), R=floor(x+w*0.8), M=ceil(32*d)');
  expect(ordinary.gesture).toContain('move(S,0), down, move(E,300), up.');
  const nested = await scroll({includeGesture: true, nestedSwipe: true});
  expect(nested.gesture).toContain('P=round(8*d). For right only set S=min(S,floor(x+w)-P-2). T=S+P.');
  expect(nested.gesture).toContain(
    'move(S,0), down, pause(40), move(T+0.8,16), pause(50), move(T-round(2*d),32), pause(32), move(E,300), up.',
  );
  expect(driver.getElementRect).toHaveBeenCalledTimes(3);
  expect(driver.performActions).toHaveBeenCalledTimes(3);
});

test('checks a swipe anchor once against the resolved element and skips zero swipes', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue('<app><android.widget.Button resource-id="demo:id/card" text="Card"/></app>');
  const scroll = async (untilLabel: string) =>
    call('appium_agent_scroll', {
      snapshot: (await full()).snapshot,
      direction: 'left',
      anchorRef: 0,
      includeLocator: 'identifier',
      untilLabel,
    });
  expect(JSON.parse((await scroll('Card')).content[0].text)).not.toHaveProperty('anchorLocator');
  expect(driver.findElements).not.toHaveBeenCalled();
  driver.findElements.mockResolvedValueOnce([{ELEMENT: 'bound'}]);
  const result = JSON.parse((await scroll('Missing')).content[0].text);
  expect(result).toMatchObject({
    scrolls: 2,
    anchorLocator: {locator: {strategy: 'id', selector: 'demo:id/card'}, unique: true, sameElement: false},
  });
  expect(driver.findElements).toHaveBeenCalledTimes(2);
  expect(driver.performActions).toHaveBeenCalledTimes(2);
});

test('does not publish anchor selectors while recording', async () => {
  const {driver, call, full} = fixture('UiAutomator2', new AgentRecordingPlugin());
  driver.getPageSource.mockResolvedValue('<app><android.widget.Button text="Card"/></app>');
  await call('appium_agent_recording', {action: 'start'});
  const result = await call('appium_agent_scroll', {
    snapshot: (await full()).snapshot,
    direction: 'left',
    anchorRef: 0,
    includeLocator: true,
  });
  expect(result.isError).toBeFalsy();
  expect(JSON.parse(result.content[0].text)).not.toHaveProperty('anchorLocator');
  expect(driver.findElements).toHaveBeenCalledTimes(1);
});

test('gesture uses the selected inset, survives a diff, and is absent for zero scrolls', async () => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 2, widthPixels: 400}}]);
  driver.getPageSource.mockResolvedValue(xml('One', 'Two', 'Three', 'Four', 'Five'));
  const {snapshot} = await full();
  const args = {snapshot, direction: 'left', includeGesture: true};
  expect((await call('appium_agent_scroll', args)).isError).toBe(true);
  const anchored = {...args, anchorRef: 0};
  const skipped = await call('appium_agent_scroll', {...anchored, untilLabel: 'One'});
  const before = JSON.parse(skipped.content[0].text);
  expect(before.scrolls).toBe(0);
  expect(before).not.toHaveProperty('gesture');
  const result = await call('appium_agent_scroll', {...anchored, snapshot: before.snapshot});
  const after = JSON.parse(result.content[0].text);
  expect(after.base).toBe(before.snapshot);
  expect(after.gesture).toContain('L=ceil(x+w*0.1), R=floor(x+w*0.9)');
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

test.each([
  [{pixelRatio: 2, deviceScreenDensity: 480}, 'pixelRatio', 64],
  [{'appium:deviceScreenDensity': 480}, 'dpi/160', 96],
] as const)('swipe formula uses the same density source as dispatch for %j', async (capabilities, scale, start) => {
  const {driver, full, call} = swipeFixture(capabilities);
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction: 'left', anchorRef: 0, includeGesture: true});
  expect(JSON.parse(result.content[0].text).gesture).toContain(`d=${scale}.`);
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([{actions: [{x: start}, {}, {}, {}]}]);
  expect(driver.executeScript).not.toHaveBeenCalled();
});

test('a swipe without Android density describes a zero margin', async () => {
  const {full, call} = fixture();
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction: 'right', anchorRef: 0, includeGesture: true});
  expect(JSON.parse(result.content[0].text).gesture).toContain('d=0. Y=floor(y+h/2), L=ceil(x+w*0.2)');
});

test('nestedSwipe rejects missing, non-nested, vertical and multi-swipe requests', async () => {
  const {driver, full, call} = fixture();
  driver.getPageSource.mockResolvedValue(`<app>${nestedCard}${card('Second', '[55,250][265,370]')}</app>`);
  const {snapshot} = await full();
  for (const opts of [{}, {anchorRef: 1}, {anchorRef: 0, direction: 'up'}, {anchorRef: 0, untilLabel: 'Other'}]) {
    const result = await call('appium_agent_scroll', {snapshot, nestedSwipe: true, direction: 'left', ...opts});
    expect(result.isError).toBe(true);
  }
  expect(driver.findElements).not.toHaveBeenCalled();
  expect(driver.performActions).not.toHaveBeenCalled();
});

test.each([
  ['Espresso', 1, 210, 'UiAutomator2'],
  ['UiAutomator2', 0, 210, 'density'],
  ['UiAutomator2', 1, 17, 'too narrow'],
  ['UiAutomator2', 2, 30, 'too narrow'],
] as const)(
  'nestedSwipe fails before dispatch without %s prerequisites (%s, %s)',
  async (automation, density, width, reason) => {
    const {driver, full, call} = fixture(automation);
    driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density, widthPixels: 400}}]);
    driver.getPageSource.mockResolvedValue(nestedCard);
    driver.getElementRect.mockResolvedValue({x: 55, y: 102, width, height: 120});
    const result = await call('appium_agent_scroll', {
      snapshot: (await full()).snapshot,
      direction: 'right',
      anchorRef: 0,
      nestedSwipe: true,
    });
    expect(result.content[0].text).toContain(reason);
    expect(driver.performActions).not.toHaveBeenCalled();
  },
);

test.each([
  [39, 1, [84, 92.8, 90, 63]],
  [19, 1, [64, 72.8, 70, 59]],
  [18, 1, [63, 71.8, 69, 59]],
  [29, 1.5, [70, 82.8, 79, 61]],
] as const)('nestedSwipe keeps the probe and final drag inside a %ipx child', async (width, density, xs) => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density, widthPixels: 400}}]);
  driver.getPageSource.mockResolvedValue(nestedCard);
  driver.getElementRect.mockResolvedValue({x: 55, y: 102, width, height: 120});
  const result = await call('appium_agent_scroll', {
    snapshot: (await full()).snapshot,
    direction: 'right',
    anchorRef: 0,
    nestedSwipe: true,
  });
  expect(result.isError).toBeFalsy();
  const [pointer] = driver.performActions.mock.calls[0][0] as {actions: {x?: number}[]}[];
  expect(pointer.actions.filter((a) => a.x !== undefined).map((a) => a.x)).toEqual(xs);
});

test('nestedSwipe checks the final drag after adjusting for the Android back margin', async () => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 1, widthPixels: 400}}]);
  driver.getPageSource.mockResolvedValue(nestedCard);
  driver.getElementRect.mockResolvedValue({x: 355, y: 102, width: 30, height: 120});
  const swipe = async (nestedSwipe: boolean) =>
    call('appium_agent_scroll', {snapshot: (await full()).snapshot, direction: 'right', anchorRef: 0, nestedSwipe});

  expect((await swipe(false)).isError).toBe(true);
  expect((await swipe(true)).isError).toBeFalsy();
  expect(driver.performActions).toHaveBeenCalledTimes(1);
  const [pointer] = driver.performActions.mock.calls[0][0] as {actions: {x?: number}[]}[];
  expect(pointer.actions.filter((a) => a.x !== undefined).map((a) => a.x)).toEqual([368, 376.8, 374, 361]);

  driver.getElementRect.mockResolvedValue({x: 362, y: 102, width: 30, height: 120});
  expect((await swipe(true)).isError).toBe(true);
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

test('a rejected nestedSwipe never falls back to a second gesture', async () => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 2, widthPixels: 400}}]);
  driver.getPageSource.mockResolvedValue(nestedCard);
  driver.performActions.mockRejectedValueOnce(new Error('Fractional coordinates rejected'));
  const result = await call('appium_agent_scroll', {
    snapshot: (await full()).snapshot,
    direction: 'left',
    anchorRef: 0,
    nestedSwipe: true,
  });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain('Scroll outcome unknown');
  expect(driver.performActions).toHaveBeenCalledTimes(1);
});

test('a protected start must not reverse a short swipe near the edge', async () => {
  const {driver, full, call} = swipeFixture({'appium:deviceScreenDensity': 320});
  driver.getElementRect.mockResolvedValue({x: 0, y: 102, width: 38, height: 120});
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction: 'left', anchorRef: 0});
  expect(result.isError).toBe(true);
  expect(driver.performActions).not.toHaveBeenCalled();
});

test.each(['UiAutomator2', 'XCUITest'])('%s keeps 60%% travel without Android density', async (automation) => {
  const {driver, full, call} = fixture(automation);
  if (automation === 'XCUITest') {
    driver.executeScript.mockResolvedValue({type: 'Button', name: 'Next', isEnabled: '1', isVisible: '1'});
  } else {
    driver.executeScript.mockRejectedValue(new Error('Unsupported command'));
  }
  driver.getElementRect.mockResolvedValue({x: 40, y: 102, width: 210, height: 120});
  const {snapshot} = await full();
  const result = await call('appium_agent_scroll', {snapshot, direction: 'left', anchorRef: 0});
  expect(result.isError).toBeFalsy();
  expect(driver.executeScript.mock.calls.filter(([cmd]) => cmd === 'mobile: listDisplays')).toHaveLength(
    automation === 'UiAutomator2' ? 1 : 0,
  );
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([
    {actions: [{x: 82}, {type: 'pointerDown'}, {x: 208}, {type: 'pointerUp'}]},
  ]);
});

test('Android scroll stays within the original visible card after the anchor card leaves the screen', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  driver.getElementRect.mockResolvedValue({x: 90, y: 100, width: 220, height: 150});
  driver.getPageSource
    .mockResolvedValueOnce(xml('One'))
    .mockResolvedValueOnce(xml('Two'))
    .mockResolvedValueOnce(xml('Third'));
  const result = await call('appium_agent_scroll', {snapshot, direction: 'right', anchorRef: 0, untilLabel: 'Third'});
  expect(JSON.parse(result.content[0].text)).toMatchObject({scrolls: 2, rows: [['Button', 'Third']]});
  expect(driver.getElementRect).toHaveBeenCalledTimes(1);
  expect(driver.performActions).toHaveBeenCalledTimes(2);
  for (const [actions] of driver.performActions.mock.calls) {
    expect(actions).toEqual([
      expect.objectContaining({
        actions: [
          {type: 'pointerMove', duration: 0, x: 266, y: 175},
          {type: 'pointerDown', button: 0},
          {type: 'pointerMove', duration: 300, x: 134, y: 175},
          {type: 'pointerUp', button: 0},
        ],
      }),
    ]);
  }
});

test('an Android swipe stays inside the clipped card and leaves space for Back', async () => {
  const {driver, full, call} = fixture();
  driver.executeScript.mockResolvedValue([{isDefault: true, metrics: {density: 1, widthPixels: 400}}]);
  driver.getElementRect.mockResolvedValue({x: -80, y: 100, width: 210, height: 120});
  driver.getPageSource.mockResolvedValue(`<android.widget.HorizontalScrollView scrollable="true">
    ${card('First', '[-80,100][130,220]')}
  </android.widget.HorizontalScrollView>`);
  const {snapshot} = await full();
  await call('appium_agent_scroll', {snapshot, direction: 'left', anchorRef: 0});
  expect(driver.performActions.mock.calls[0][0]).toMatchObject([
    {actions: [{x: 32, y: 160}, {type: 'pointerDown'}, {x: 117, y: 160}, {type: 'pointerUp'}]},
  ]);
});

test('anchored scrolling rejects invalid and offscreen refs without a screen-wide fallback', async () => {
  const {driver, full, call} = fixture();
  const {snapshot} = await full();
  const scroll = (anchorRef: number, direction = 'left') =>
    call('appium_agent_scroll', {snapshot, direction, anchorRef});
  expect((await scroll(2)).isError).toBe(true);
  expect((await scroll(0, 'up')).isError).toBe(true);
  driver.getElementRect.mockResolvedValue({x: 0, y: 820, width: 40, height: 50});
  expect((await scroll(0)).content[0].text).toContain('Scroll anchor is offscreen');
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('a narrow anchor cannot turn a horizontal swipe into a tap', async () => {
  const {driver, full, call} = fixture();
  driver.getElementRect.mockResolvedValue({x: -92, y: 20, width: 100, height: 150});
  const result = await call('appium_agent_scroll', {
    snapshot: (await full()).snapshot,
    direction: 'left',
    anchorRef: 0,
  });
  expect(result.content[0].text).toContain('Scroll anchor is too narrow');
  expect(driver.performActions).not.toHaveBeenCalled();
});

test('rejects misspelled safety options before dispatch and preserves the snapshot', async () => {
  const {call, full, tap, driver} = fixture();
  const {snapshot} = await full();
  await expect(
    call('appium_agent_actions', {
      snapshot,
      steps: [{action: 'tap', ref: 0}],
      includeLocators: 'verified',
    }),
  ).rejects.toThrow();
  await expect(
    call('appium_agent_scroll', {
      snapshot,
      direction: 'left',
      anchorRefs: 0,
    }),
  ).rejects.toThrow();
  expect(driver.elementClick).not.toHaveBeenCalled();
  expect(driver.performActions).not.toHaveBeenCalled();
  expect((await tap(snapshot)).isError).toBeFalsy();
});

describe('native action recording', () => {
  const home =
    '<hierarchy><android.widget.Button class="android.widget.Button" content-desc="Next" clickable="true" displayed="true" enabled="true"/></hierarchy>';
  const done =
    '<hierarchy><android.widget.TextView class="android.widget.TextView" displayed="true" enabled="true" text="Done"/></hierarchy>';
  function setup() {
    const f = fixture('UiAutomator2', new AgentRecordingPlugin());
    f.driver.getPageSource.mockResolvedValue(home);
    const manage = (action: string, args = {}) => f.call('appium_agent_recording', {action, ...args});
    const start = () => manage('start');
    const finish = async () => {
      await manage('stop', {visibleText: 'Done'});
      return JSON.parse((await manage('export')).content[0].text);
    };
    return {...f, manage, start, finish};
  }
  test('rejects misplaced fields without clearing the recording or replaying it', async () => {
    const {manage, driver, record} = await recorded();
    driver.elementClick.mockClear();
    expect((await manage('clear', {record})).isError).toBe(true);
    expect((await manage('replay', {record, visibleText: 'Done'})).isError).toBe(true);
    expect(JSON.parse((await manage('export')).content[0].text)).toEqual(record);
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  const step = {action: 'tap', target: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u)};
  const incomplete = {version: 2, platform: 'android', nonce: expect.any(String), complete: false, steps: [step]};
  async function recorded(count = 1) {
    const f = setup();
    await f.start();
    const page = await f.full();
    for (let i = 1; i < count; i++) {
      f.driver.getPageSource.mockResolvedValueOnce(home);
    }
    f.driver.getPageSource.mockResolvedValue(done);
    await f.batch(
      page.snapshot,
      Array.from({length: count}, () => 0),
    );
    const record = await f.finish();
    expect(record.complete).toBe(true);
    f.driver.getPageSource.mockResolvedValue(home);
    f.driver.elementClick.mockClear();
    return {...f, record};
  }
  const both = home
    .replace('</hierarchy>', home.replace('Next', 'Drop').slice('<hierarchy>'.length))
    .replace('</hierarchy>', done.slice('<hierarchy>'.length));
  const drag = {action: 'drag', ref: 0, toRef: 1};
  const mixed = [
    {action: 'double_tap', ref: 0},
    {action: 'long_press', ref: 1},
    drag,
    {action: 'pinch_zoom', ref: 0, scale: 1.75},
    {action: 'tap', ref: 0},
  ];
  function gestures(shortHold = false, key?: string) {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD: String(shortHold),
      ...(key ? {APPIUM_MCP_RECORDING_KEY: key} : {}),
    });
    let f;
    try {
      f = setup();
    } finally {
      env.restore();
    }
    f.driver.getPageSource.mockResolvedValue(both);
    f.driver.findElements.mockImplementation(async (_, selector) => [
      {ELEMENT: selector.includes('Drop') ? 'drop-id' : 'next-id'},
    ]);
    f.driver.getElementRect.mockImplementation(async (id) => ({
      x: 0,
      y: id === 'drop-id' ? 400 : 0,
      width: 300,
      height: 300,
    }));
    const run = async (steps: object[], includeLocator = false, includeGesture = false) =>
      f.call('appium_agent_actions', {snapshot: (await f.full()).snapshot, steps, includeLocator, includeGesture});
    return {...f, run};
  }
  async function capture(steps: object[], f = gestures()) {
    await f.start();
    const result = await f.run(steps, true);
    expect(result.isError).toBeFalsy();
    const record = await f.finish();
    expect(record).toMatchObject({version: 3, complete: true});
    f.driver.performActions.mockClear();
    f.driver.executeScript.mockClear();
    f.driver.findElements.mockClear();
    return {...f, record, response: JSON.parse(result.content[0].text)};
  }
  test('round trips a mixed batch with tap-only evidence and no raw bindings', async () => {
    const {record, response, manage, driver} = await capture(mixed);
    expect(response.tapLocators).toEqual([{step: 4, locator: null, unique: true, sameElement: true}]);
    expect(record.steps).toEqual([
      {action: 'double_tap', target: step.target},
      {action: 'long_press', target: step.target, durationMs: 2000},
      {action: 'drag', target: step.target, destination: step.target},
      {action: 'pinch_zoom', target: step.target, scale: 1.75},
      step,
    ]);
    expect(JSON.stringify(record)).not.toMatch(
      /"(?:Next|Drop|Done|next-id|drop-id|selector|snapshot|ref|content-desc)"/u,
    );
    expect(JSON.parse((await manage('replay', {record})).content[0].text)).toEqual({completed: 5, matched: true});
    expect(driver.performActions).toHaveBeenCalledTimes(3);
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: longClickGesture', [
      {elementId: 'drop-id', duration: 2000},
    ]);
  });
  test('replays the recorded short hold even when the next server uses the default', async () => {
    const key = 'ab'.repeat(32);
    const {record} = await capture([{action: 'long_press', ref: 0}], gestures(true, key));
    expect(record.steps[0].durationMs).toBe(800);
    const {manage, driver} = gestures(false, key);
    expect((await manage('replay', {record})).isError).toBeFalsy();
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: longClickGesture', [
      {elementId: 'next-id', duration: 800},
    ]);
  });
  test('refreshes both drag endpoints together and refuses a missing destination after a double tap', async () => {
    const {driver, start, run, finish} = gestures();
    await start();
    driver.getPageSource.mockResolvedValueOnce(both).mockResolvedValueOnce(home);
    await run([mixed[0], drag]);
    expect(driver.getPageSource).toHaveBeenCalledTimes(3);
    expect(await finish()).toMatchObject({complete: false, steps: [{action: 'double_tap', target: step.target}]});
  });
  test('reports verified gesture endpoints by completed step only on joint opt-in', async () => {
    const {run, driver, start} = gestures();
    const read = async (both: boolean) => JSON.parse((await run(mixed, both, true)).content[0].text);
    expect((await read(false)).gestureLocators).toBeUndefined();
    const reads = driver.getPageSource.mock.calls.length;
    const result = await read(true);
    const endpoint = (step: number, action: string, destination = false) => ({
      step,
      action,
      endpoint: destination ? 'destination' : 'target',
      locator: {strategy: 'accessibility id', selector: destination || step === 1 ? 'Drop' : 'Next'},
      unique: true,
      sameElement: true,
    });
    expect(result.gestureLocators).toEqual([
      endpoint(0, 'double_tap'),
      endpoint(1, 'long_press'),
      endpoint(2, 'drag'),
      endpoint(2, 'drag', true),
      endpoint(3, 'pinch_zoom'),
    ]);
    expect(result.tapLocators).toMatchObject([{step: 4}]);
    expect(driver.getPageSource).toHaveBeenCalledTimes(2 * reads);
    await start();
    expect((await read(true)).gestureLocators).toBeUndefined();
  });
  test('masks both confirmed drag endpoints when the next action fails', async () => {
    const {run, driver} = gestures();
    driver.elementClick.mockRejectedValueOnce(new Error('lost'));
    const result = await withToolLogMask(
      (value) => (['Next', 'Drop'].includes(value) ? 'MASKED' : value),
      () => run([drag, mixed[4]], true, true),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text.match(/"selector":"MASKED"/g)).toHaveLength(2);
    expect(result.content[0].text).not.toContain('tapLocators');
  });
  test('omits gesture evidence when the dispatch outcome is unknown', async () => {
    const {run, driver} = gestures();
    driver.performActions.mockRejectedValueOnce(new Error('lost'));
    const result = await run([drag], true, true);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain('gestureLocators');
  });
  test('keeps ordinary gesture batches free of evidence reads even with includeLocator', async () => {
    for (const include of [false, true]) {
      const {run, driver} = gestures();
      const result = await run(mixed.slice(0, 4), include);
      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).not.toContain('tapLocators');
      expect(driver.getPageSource).toHaveBeenCalledTimes(2);
      expect(driver.findElements).toHaveBeenCalledTimes(6);
    }
  });
  test('authenticates the whole gesture plan before lookup', async () => {
    const {driver, record, manage} = await capture(mixed);
    const [dbl, hold, move, pinch, tap] = record.steps;
    const reordered = {destination: move.destination, target: move.target, action: move.action};
    const changed = {...record, steps: [dbl, hold, reordered, pinch, tap]};
    expect((await manage('replay', {record: changed})).isError).toBeFalsy();
    driver.findElements.mockClear();
    for (const steps of [
      [tap, hold, move, pinch, dbl],
      [{...dbl, action: 'tap'}, hold, move, pinch, tap],
      [dbl, {...hold, durationMs: 800}, move, pinch, tap],
      [dbl, hold, {...move, target: move.destination, destination: move.target}, pinch, tap],
      [dbl, hold, move, {...pinch, scale: 0.5}, tap],
    ]) {
      expect((await manage('replay', {record: {...record, steps}})).isError).toBe(true);
    }
    for (const invalid of [
      {...hold, durationMs: 0},
      {...pinch, scale: 1},
      {...pinch, scale: Infinity},
      {...move, toRef: 1},
      {...dbl, text: 'secret'},
    ]) {
      await expect(manage('replay', {record: {...record, steps: [invalid]}})).rejects.toThrow();
    }
    await expect(manage('replay', {record: {...record, version: 2}})).rejects.toThrow();
    expect(driver.findElements).not.toHaveBeenCalled();
  });
  test.each(['Next', 'Drop'])('blocks missing, ambiguous and replaced drag endpoint %s', async (label) => {
    const {driver, record, manage} = await capture([drag]);
    for (const matches of [[], [{ELEMENT: 'a'}, {ELEMENT: 'b'}], [{ELEMENT: 'replacement'}]]) {
      driver.findElements.mockImplementation(async (strategy, selector) =>
        strategy === 'accessibility id' && selector === label
          ? matches
          : [{ELEMENT: selector.includes('Drop') ? 'drop-id' : 'next-id'}],
      );
      expect((await manage('replay', {record})).isError).toBe(true);
    }
    expect(driver.performActions).not.toHaveBeenCalled();
  });
  test('never retries a drag or saves it after a timeout', async () => {
    const {driver, start, run, finish} = gestures();
    await start();
    driver.performActions.mockRejectedValueOnce(new Error('timeout'));
    expect((await run([drag])).isError).toBe(true);
    expect(await finish()).toMatchObject({complete: false, steps: []});
    expect(driver.performActions).toHaveBeenCalledTimes(1);
    const replay = await capture([drag]);
    replay.driver.performActions.mockRejectedValueOnce(new Error('timeout'));
    expect((await replay.manage('replay', {record: replay.record})).isError).toBe(true);
    expect(replay.driver.performActions).toHaveBeenCalledTimes(1);
  });
  test('records the live switch state before each tap in one batch', async () => {
    const {driver, full, batch, call} = fixture('XCUITest', new AgentRecordingPlugin());
    const manage = (action: string, args = {}) => call('appium_agent_recording', {action, ...args});
    let on = false;
    driver.executeScript.mockImplementation(async () => {
      const toggle = {...wdaNode('Switch', 'Notifications'), value: on ? '1' : '0', name: 'demo.toggle'};
      return wdaNode('Application', '', [
        ...(on ? [wdaNode('Button', 'Other')] : []),
        toggle,
        wdaNode('StaticText', 'Ready'),
      ]);
    });
    driver.elementClick.mockImplementation(async () => {
      on = !on;
    });
    await manage('start');
    await batch((await full()).snapshot, [0, 0]);
    await manage('stop', {visibleText: 'Ready'});
    const record = JSON.parse((await manage('export')).content[0].text);
    expect(record.complete).toBe(true);
    driver.elementClick.mockClear();
    const result = await manage('replay', {record});
    expect(result.isError).toBeFalsy();
    expect(driver.elementClick).toHaveBeenCalledTimes(2);
    expect(on).toBe(false);
  });
  test.each(['missing', 'ambiguous', 'unavailable'])(
    'keeps only the confirmed prefix when the refreshed target is %s',
    async (reason) => {
      const {driver, start, full, batch, finish} = setup();
      await start();
      const page = await full();
      if (reason === 'unavailable') {
        driver.getPageSource.mockRejectedValueOnce(new Error('source unavailable'));
      } else {
        driver.getPageSource.mockResolvedValueOnce(
          reason === 'missing' ? done : home.replace('</hierarchy>', home.slice('<hierarchy>'.length)),
        );
      }
      driver.getPageSource.mockResolvedValue(done);
      await batch(page.snapshot, [0, 0]);
      expect(driver.elementClick).toHaveBeenCalledTimes(2);
      expect(await finish()).toEqual(incomplete);
    },
  );
  test('checks only the Android edit resource ID for acknowledged edits', async () => {
    const {driver, full, call} = setup();
    driver.getPageSource.mockResolvedValue(
      '<app><android.widget.EditText resource-id="demo:id/name" text="before"/></app>',
    );
    const edit = async () =>
      call('appium_agent_actions', {
        snapshot: (await full()).snapshot,
        includeLocator: 'identifier',
        steps: [
          {action: 'clear', ref: 0},
          {action: 'type', ref: 0, text: 'after'},
        ],
      });
    const expected = {locator: {strategy: 'id', selector: 'demo:id/name'}, unique: true, sameElement: true};
    const result = await edit();
    expect(JSON.parse(result.content[0].text).editLocators).toEqual([
      {action: 'clear', step: 0, ...expected},
      {action: 'type', step: 1, ...expected},
    ]);
    driver.elementSendKeys.mockRejectedValueOnce(new Error('after'));
    const failed = await edit();
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain('"action":"clear"');
    expect(failed.content[0].text).not.toMatch(/before|after|"action":"type"/);
  });
  test.each(['password="true" resource-id="demo:id/pin"', 'content-desc="Name"'])(
    'never uses a value or password ID as edit evidence (%s)',
    async (attrs) => {
      const {driver, full, call} = setup();
      driver.getPageSource.mockResolvedValue(`<app><android.widget.EditText ${attrs} text="before"/></app>`);
      const result = await call('appium_agent_actions', {
        snapshot: (await full()).snapshot,
        includeLocator: 'identifier',
        steps: [{action: 'type', ref: 0, text: 'after'}],
      });
      expect(JSON.parse(result.content[0].text).editLocators).toEqual([
        {action: 'type', step: 0, locator: null, unique: null, sameElement: null},
      ]);
      expect(driver.findElements).toHaveBeenCalledTimes(1);
    },
  );
  test.each([
    ['missing', []],
    ['ambiguous', [{ELEMENT: 'x'}, {ELEMENT: 'y'}]],
    ['different', [{ELEMENT: 'old'}]],
    ['same', [{ELEMENT: 'button-id'}]],
    ['unidentified', [{}]],
  ] as const)('diagnoses a %s previous locator without touching the app', async (status, matches) => {
    const {driver, snapshot} = setup();
    driver.findElements.mockImplementation(async (_, selector) =>
      selector === 'legacy' ? [...matches] : [{ELEMENT: 'button-id'}],
    );
    const result = await snapshot({
      locatorFor: 'Next',
      verifyLocator: true,
      compareLocator: {strategy: 'id', selector: 'legacy'},
    });
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      previousMatch: status,
      unique: true,
      sameElement: true,
    });
    expect(result.content[0].text).not.toMatch(/legacy|button-id/);
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('checks the previous selector even when the control has no resource ID', async () => {
    const {driver, snapshot} = setup();
    driver.findElements.mockResolvedValue([{ELEMENT: 'button-id'}]);
    const result = await snapshot({
      locatorFor: 'Next',
      verifyLocator: 'identifier',
      compareLocator: {strategy: 'accessibility id', selector: 'Next'},
    });
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      locator: null,
      unique: null,
      sameElement: null,
      previousMatch: 'same',
    });
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('shares identical lookups and never treats lookup errors as missing locators', async () => {
    const {driver, snapshot} = setup();
    const compareLocator = {strategy: 'accessibility id', selector: 'Next'};
    expect((await snapshot({locatorFor: 'Next', compareLocator})).isError).toBe(true);
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'x'}]).mockRejectedValueOnce(new Error('private'));
    const result = await snapshot({locatorFor: 'Next', verifyLocator: true, compareLocator});
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      previousMatch: 'unknown',
      unique: null,
      sameElement: null,
    });
    expect(driver.findElements).toHaveBeenCalledTimes(2);
    expect(result.content[0].text).not.toContain('private');
  });
  test('checks a resource ID before and during a tap without changing label evidence or recording', async () => {
    const {driver, snapshot, call, start, full} = setup();
    driver.getPageSource.mockResolvedValue(home.replace('content-desc=', 'resource-id="demo:id/next" content-desc='));
    const read = async (verifyLocator: boolean | string) =>
      JSON.parse((await snapshot({locatorFor: 'Next', verifyLocator})).content[0].text);
    expect((await read(true)).target.locator.selector).toBe('Next');
    const page = await read('identifier');
    const locator = {strategy: 'id', selector: 'demo:id/next'};
    expect(page.target).toMatchObject({locator, unique: true, sameElement: true});
    const tap = async (snapshot: string) =>
      JSON.parse(
        (await call('appium_agent_actions', {snapshot, steps: [{action: 'tap', ref: 0}], includeLocator: 'identifier'}))
          .content[0].text,
      );
    expect((await tap(page.snapshot)).tapLocators).toEqual([{step: 0, locator, unique: true, sameElement: true}]);
    await start();
    expect((await tap((await full()).snapshot)).tapLocators[0].locator).toBeNull();
  });
  test('never substitutes a display label for a missing Android resource ID', async () => {
    const {driver, snapshot} = setup();
    const result = await snapshot({locatorFor: 'Next', verifyLocator: 'identifier'});
    expect(JSON.parse(result.content[0].text).target).toMatchObject({locator: null, unique: null, sameElement: null});
    expect(driver.findElements).not.toHaveBeenCalled();
  });
  test('reports ambiguous iOS accessibility IDs without falling back to the predicate', async () => {
    const {driver, snapshot} = fixture('XCUITest');
    driver.executeScript.mockResolvedValue(
      wdaNode('Application', '', [{...wdaNode('Button', 'Next'), name: 'demo.next'}]),
    );
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'x'}]).mockResolvedValueOnce([{ELEMENT: 'x'}, {ELEMENT: 'y'}]);
    const result = await snapshot({locatorFor: 'Next', verifyLocator: 'identifier'});
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      locator: {strategy: 'accessibility id', selector: 'demo.next'},
      unique: false,
      sameElement: null,
    });
  });
  test.each([true, 'identifier'])(
    'guards a single verified tap with %s and rejects stale bindings',
    async (verifyLocator) => {
      const {driver, snapshot, call} = setup();
      driver.getPageSource.mockResolvedValue(home.replace('content-desc=', 'resource-id="demo:id/next" content-desc='));
      const read = async () => JSON.parse((await snapshot({locatorFor: 'Next', verifyLocator})).content[0].text);
      const tap = (id: string) =>
        call('appium_agent_actions', {
          snapshot: id,
          steps: [{action: 'tap', ref: 0}],
          includeLocator: 'verified',
        });
      const old = await read();
      const plain = JSON.parse((await snapshot({})).content[0].text);
      expect((await tap(old.snapshot)).isError).toBe(true);
      expect((await tap(plain.snapshot)).isError).toBe(true);
      const first = await read();
      const result = await tap(first.snapshot);
      expect(JSON.parse(result.content[0].text).tapLocators[0].locator).toEqual(first.target.locator);
      const second = await read();
      driver.findElements.mockClear().mockResolvedValue([{ELEMENT: 'replacement'}]);
      expect((await tap(second.snapshot)).isError).toBe(true);
      expect(driver.findElements).toHaveBeenCalledTimes(1);
      expect(driver.elementClick).toHaveBeenCalledTimes(1);
    },
  );

  test('checks a live locator without a tap or exposing element IDs', async () => {
    const {driver, call, start} = setup();
    const read = async () => call('appium_agent_snapshot', {locatorFor: 'Next', verifyLocator: true});
    const target = async () => JSON.parse((await read()).content[0].text).target;
    expect(await target()).toEqual({
      ref: 0,
      labelSource: 'content-desc',
      locator: {strategy: 'accessibility id', selector: 'Next'},
      unique: true,
      sameElement: true,
    });
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'old'}]).mockResolvedValueOnce([{ELEMENT: 'other'}]);
    expect(await target()).toMatchObject({unique: true, sameElement: false});
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'old'}]).mockResolvedValueOnce([]);
    expect(await target()).toMatchObject({unique: false, sameElement: null});
    driver.findElements.mockRejectedValueOnce(new Error('private'));
    expect(await target()).toMatchObject({unique: null, sameElement: null});
    expect(driver.findElements).toHaveBeenCalledTimes(7);
    expect(driver.elementClick).not.toHaveBeenCalled();
    await start();
    expect((await read()).isError).toBe(true);
  });
  test('stops before the candidate lookup if the session changes during ref resolution', async () => {
    const {driver, sessions, snapshot} = setup();
    driver.findElements.mockImplementationOnce(async () => {
      sessions.delete('a');
      return [{ELEMENT: 'original'}];
    });
    const result = await snapshot({locatorFor: 'Next', verifyLocator: true});
    expect(result.isError).toBe(true);
    expect(driver.findElements).toHaveBeenCalledTimes(1);
    expect(result.content[0].text).not.toContain('selector');
  });
  test('checks a role-qualified iOS predicate against the resolved ref', async () => {
    const {driver, snapshot} = fixture('XCUITest');
    driver.executeScript.mockResolvedValue(wdaNode('Application', '', [wdaNode('Button', 'Next')]));
    driver.findElements.mockResolvedValue([{ELEMENT: 'original'}]);
    const result = await snapshot({locatorFor: 'Next', verifyLocator: true});
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      locator: {strategy: '-ios predicate string', selector: expect.stringContaining('XCUIElementTypeButton')},
      unique: true,
      sameElement: true,
    });
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('skips lookups for missing labels and rejects bulk verification', async () => {
    const {driver, call} = setup();
    const verify = (locatorFor?: string | string[]) => call('appium_agent_snapshot', {locatorFor, verifyLocator: true});
    expect((await verify()).isError).toBe(true);
    expect((await verify(['Next'])).isError).toBe(true);
    driver.getAppiumContext.mockClear();
    expect(JSON.parse((await verify('Gone')).content[0].text).target).toBeNull();
    expect(driver.getAppiumContext).toHaveBeenCalledTimes(2);
    expect(driver.findElements).not.toHaveBeenCalled();
  });
  test('only verifies on request and uses the pre-tap ref', async () => {
    const {driver, full, tap, call} = setup();
    const first = await tap((await full()).snapshot);
    expect(driver.findElements).toHaveBeenCalledTimes(1);
    expect(first.content[0].text).not.toContain('tapLocators');
    driver.getPageSource.mockResolvedValue(done);
    const result = await call('appium_agent_actions', {
      snapshot: JSON.parse(first.content[0].text).snapshot,
      steps: [{action: 'tap', ref: 0}],
      includeLocator: true,
    });
    expect(JSON.parse(result.content[0].text).tapLocators).toEqual([
      {step: 0, locator: {strategy: 'accessibility id', selector: 'Next'}, unique: true, sameElement: true},
    ]);
    expect(driver.findElements).toHaveBeenCalledTimes(3);
  });
  test('qualifies iOS labels by type and distinguishes a different unique match', async () => {
    const {driver, full, call} = fixture('XCUITest');
    driver.executeScript.mockResolvedValue(
      wdaNode('Application', '', [wdaNode('Button', 'Next'), wdaNode('StaticText', 'Next')]),
    );
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'original'}]).mockResolvedValueOnce([{ELEMENT: 'other'}]);
    const result = await call('appium_agent_actions', {
      snapshot: (await full()).snapshot,
      steps: [{action: 'tap', ref: 0}],
      includeLocator: true,
    });
    expect(JSON.parse(result.content[0].text).tapLocators[0]).toMatchObject({
      locator: {selector: 'type == "XCUIElementTypeButton" AND label == "Next"'},
      unique: true,
      sameElement: false,
    });
    expect(driver.elementClick).toHaveBeenCalledWith('original');
  });
  test('round trips without ref IDs, isolates sessions and clears state', async () => {
    const {driver, start, full, tap, finish, manage} = setup();
    await start();
    expect((await manage('export', {sessionId: 'b'})).isError).toBe(true);
    const page = await full();
    driver.getPageSource.mockResolvedValue(done);
    await tap(page.snapshot);
    const exported = await finish();
    expect(exported).toEqual({
      ...incomplete,
      complete: true,
      visibleTextTag: expect.any(String),
      seal: expect.any(String),
    });
    expect(JSON.stringify(exported)).not.toMatch(/"(?:Next|Done|button-id|content-desc|selector)"/u);
    await manage('clear');
    expect((await manage('export')).isError).toBe(true);
    driver.getPageSource.mockResolvedValueOnce(home);
    expect(JSON.parse((await manage('replay', {record: exported})).content[0].text)).toEqual({
      completed: 1,
      matched: true,
    });
    expect(driver.elementClick).toHaveBeenCalledTimes(2);
  });
  test.each(['lookup', 'uncertain'])('retains only the confirmed prefix after %s failure', async (reason) => {
    const {driver, start, full, batch, finish} = setup();
    await start();
    if (reason === 'lookup') {
      driver.findElements
        .mockResolvedValueOnce([{ELEMENT: 'x'}])
        .mockResolvedValueOnce([{ELEMENT: 'x'}])
        .mockResolvedValueOnce([]);
    } else {
      driver.elementClick.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('lost'));
    }
    const result = await batch((await full()).snapshot, [0, 0]);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('tapLocators');
    expect(driver.elementClick).toHaveBeenCalledTimes(reason === 'lookup' ? 1 : 2);
    expect(await finish()).toEqual(incomplete);
  });
  test('masks confirmed selectors on partial dispatch failure', async () => {
    const {driver, full, call} = setup();
    const {snapshot} = await full();
    driver.elementClick.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('lost'));
    const result = await withToolLogMask(
      (text) => (text === 'Next' ? 'MASKED' : text),
      () =>
        call('appium_agent_actions', {
          snapshot,
          steps: [
            {action: 'tap', ref: 0},
            {action: 'tap', ref: 0},
          ],
          includeLocator: true,
        }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('"selector":"MASKED"');
    expect(result.content[0].text).not.toContain('"selector":"Next"');
  });
  test('stale snapshot invalidates a prefix without dispatch', async () => {
    const {driver, start, full, tap, finish} = setup();
    await start();
    const page = await full();
    await tap(page.snapshot);
    expect((await tap(page.snapshot)).isError).toBe(true);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
    expect((await finish()).complete).toBe(false);
  });
  test('never retains typed values or private labels', async () => {
    const {driver, start, full, call, finish, tap, manage} = setup();
    await start();
    driver.getPageSource.mockResolvedValue(home.replace('Next', 'private'));
    const page = await full();
    driver.getPageSource.mockResolvedValue(done);
    const result = await tap(page.snapshot);
    expect(JSON.parse(result.content[0].text).tapLocators).toEqual([
      {step: 0, locator: null, unique: true, sameElement: true},
    ]);
    const record = await finish();
    expect(record.complete).toBe(true);
    expect(JSON.stringify(record)).not.toContain('private');
    await manage('clear');
    await start();
    driver.getPageSource.mockResolvedValue(
      '<hierarchy><android.widget.EditText class="android.widget.EditText" resource-id="field" text="private" enabled="true" displayed="true"/></hierarchy>',
    );
    const edit = await call('appium_agent_actions', {
      snapshot: (await full()).snapshot,
      steps: [{action: 'type', ref: 0, text: 'password'}],
      includeLocator: 'identifier',
    });
    expect(edit.content[0].text).not.toContain('editLocators');
    expect(driver.elementSendKeys).toHaveBeenCalledTimes(1);
    expect(await finish()).toMatchObject({complete: false, steps: []});
  });
  test.each(['7', '０１２３', '٤'])('excludes numeric keypad taps including %s', async (value) => {
    const {start, full, driver, tap, call, finish} = setup();
    await start();
    driver.getPageSource.mockResolvedValue(home.replace('Next', value));
    const page = await full();
    const first = await tap(page.snapshot);
    const result = await call('appium_agent_actions', {
      snapshot: JSON.parse(first.content[0].text).snapshot,
      steps: [{action: 'tap', ref: 0}],
      includeLocator: true,
    });
    expect(JSON.parse(result.content[0].text).tapLocators[0].locator).toBeNull();
    expect(driver.findElements).toHaveBeenCalledTimes(2);
    expect(await finish()).toEqual({...incomplete, steps: []});
  });
  test.each([
    ['checked', 'checkable="true" checked="false"', 'checkable="true" checked="true"'],
    ['selected', 'selected="false"', 'selected="true"'],
    ['resource ID', 'resource-id="demo:id/first"', 'resource-id="demo:id/second"'],
  ])('rejects a same-label target with changed %s before dispatch', async (_field, before, after) => {
    const {start, driver, full, tap, finish, manage} = setup();
    await start();
    const screen = (attrs: string) => home.replace('clickable=', attrs + ' clickable=');
    driver.getPageSource.mockResolvedValueOnce(screen(before)).mockResolvedValueOnce(done);
    await tap((await full()).snapshot);
    const record = await finish();
    expect(record.complete).toBe(true);
    driver.elementClick.mockClear();
    driver.getPageSource.mockResolvedValueOnce(screen(after)).mockResolvedValue(done);
    expect((await manage('replay', {record})).isError).toBe(true);
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test.each(['text-entry-key="true"', 'text="７"'])(
    'excludes Android keys with a separate description and %s',
    async (attrs) => {
      const {start, driver, full, tap, finish} = setup();
      await start();
      driver.getPageSource
        .mockResolvedValueOnce(home.replace('clickable=', attrs + ' clickable='))
        .mockResolvedValueOnce(done);
      await tap((await full()).snapshot);
      expect(await finish()).toEqual({...incomplete, steps: []});
      expect(driver.findElements).toHaveBeenCalledTimes(1);
    },
  );
  test.each([{value: '1'}, {name: 'another.toggle'}])(
    'rejects a changed iOS switch before tapping: %j',
    async (change) => {
      const {full, driver, tap, call} = fixture('XCUITest', new AgentRecordingPlugin());
      const manage = (action: string, args = {}) => call('appium_agent_recording', {action, ...args});
      const toggle = {...wdaNode('Switch', 'Notifications'), value: '0', name: 'first.toggle'};
      const app = (node: unknown) => wdaNode('Application', '', [node]);
      driver.executeScript
        .mockResolvedValueOnce(app(toggle))
        .mockResolvedValueOnce(app(wdaNode('StaticText', 'Done')))
        .mockResolvedValueOnce(app({...toggle, ...change}));
      await manage('start');
      await tap((await full()).snapshot);
      await manage('stop', {visibleText: 'Done'});
      const record = JSON.parse((await manage('export')).content[0].text);
      expect(record.complete).toBe(true);
      expect(JSON.stringify(record)).not.toContain('first.toggle');
      expect((await manage('replay', {record})).isError).toBe(true);
      expect(driver.elementClick).toHaveBeenCalledTimes(1);
    },
  );
  test('rejects a control that became an input key after recording', async () => {
    const {driver, manage, record} = await recorded();
    driver.getPageSource.mockResolvedValue(home.replace('clickable=', 'text-entry-key="true" clickable='));
    expect((await manage('replay', {record})).isError).toBe(true);
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('does not tag an Android password control', async () => {
    const {start, full, driver, tap, finish} = setup();
    await start();
    driver.getPageSource.mockResolvedValue(home.replace('clickable=', 'password="true" clickable='));
    const result = await tap((await full()).snapshot);
    expect(JSON.parse(result.content[0].text).tapLocators[0].locator).toBeNull();
    expect(await finish()).toEqual({...incomplete, steps: []});
  });
  test('stops retaining taps after the limit', async () => {
    const {start, full, batch, finish} = setup();
    await start();
    for (let i = 0; i < 5; i++) {
      await batch(
        (await full()).snapshot,
        Array.from({length: 8}, () => 0),
      );
    }
    const result = await finish();
    expect(result.steps).toHaveLength(32);
    expect(result.complete).toBe(false);
  });
  test('rejects incomplete or unsupported records before dispatch', async () => {
    const {manage, driver, record} = await recorded();
    for (const invalid of [
      {complete: false},
      {version: 1},
      {steps: [...record.steps, {...record.steps[0], action: 'type'}]},
      {steps: []},
      {visibleTextTag: ''},
    ]) {
      await expect(manage('replay', {record: {...record, ...invalid}})).rejects.toThrow();
    }
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test.each([[], [{ELEMENT: 'other'}], [{ELEMENT: 'a'}, {ELEMENT: 'b'}]].map((matches) => ({matches})))(
    'fails closed on $matches',
    async ({matches}) => {
      const {manage, driver, record} = await recorded();
      driver.findElements.mockResolvedValueOnce([{ELEMENT: 'a'}]).mockResolvedValueOnce(matches);
      expect((await manage('replay', {record})).isError).toBe(true);
      expect(driver.elementClick).not.toHaveBeenCalled();
    },
  );
  test('reports unavailable verification without exporting the driver error', async () => {
    const {start, driver, full, tap, finish} = setup();
    await start();
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'original'}]).mockRejectedValueOnce(new Error('private'));
    const result = await tap((await full()).snapshot);
    expect(JSON.parse(result.content[0].text).tapLocators[0]).toMatchObject({unique: null, sameElement: null});
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
    expect(await finish()).toEqual({...incomplete, steps: []});
  });
  test('rejects the old binding if the second target changes during a batch', async () => {
    const {start, driver, full, batch, finish} = setup();
    await start();
    driver.findElements
      .mockResolvedValueOnce([{ELEMENT: 'original'}])
      .mockResolvedValueOnce([{ELEMENT: 'original'}])
      .mockResolvedValueOnce([{ELEMENT: 'replacement'}]);
    expect((await batch((await full()).snapshot, [0, 0])).isError).toBe(true);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
    expect(await finish()).toMatchObject({complete: false, steps: [step]});
  });
  test('stops replay on a lost acknowledgment and discards the old snapshot', async () => {
    const {manage, driver, full, tap, record} = await recorded(2);
    const page = await full();
    driver.elementClick.mockRejectedValueOnce(new Error('lost'));
    const result = await manage('replay', {record});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('outcome unknown');
    expect((await tap(page.snapshot)).isError).toBe(true);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });
  test('checks the complete record before dispatch and binds repeated labels to positions', async () => {
    const {manage, driver, record} = await recorded(2);
    expect(record.steps[0].target).not.toEqual(record.steps[1].target);
    for (const edit of [
      {steps: record.steps.slice(0, 1)},
      {steps: [...record.steps].reverse()},
      {visibleTextTag: record.steps[0].target},
      {platform: 'ios'},
    ]) {
      expect((await manage('replay', {record: {...record, ...edit}})).isError).toBe(true);
    }
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('uses distinct tags across recordings and rejects a changed label', async () => {
    const {manage, driver, record, start, full, tap, finish} = await recorded();
    await manage('clear');
    await start();
    const page = await full();
    driver.getPageSource.mockResolvedValue(done);
    await tap(page.snapshot);
    const second = await finish();
    expect(second.nonce).not.toEqual(record.nonce);
    expect(second.steps).not.toEqual(record.steps);
    expect(second.visibleTextTag).not.toEqual(record.visibleTextTag);
    driver.elementClick.mockClear();
    driver.getPageSource.mockResolvedValue(home.replace('Next', 'Unknown'));
    expect((await manage('replay', {record})).isError).toBe(true);
    expect(driver.elementClick).not.toHaveBeenCalled();
  });
  test('does not expose app-provided credentials in tags, including the assertion', async () => {
    const {start, driver, full, call, manage} = setup();
    await start();
    driver.getPageSource.mockResolvedValue(home.replace('Next', 'demo@example.test'));
    const page = await full();
    driver.getPageSource.mockResolvedValue(done.replace('Done', 'PIN 012345'));
    const result = await call('appium_agent_actions', {
      includeLocator: true,
      snapshot: page.snapshot,
      steps: [{action: 'tap', ref: 0}],
    });
    expect(JSON.parse(result.content[0].text).tapLocators[0].locator).toBeNull();
    await manage('stop', {visibleText: 'PIN 012345'});
    const exported = (await manage('export')).content[0].text;
    expect(JSON.parse(exported).complete).toBe(true);
    expect(exported).not.toMatch(/demo@example|PIN 012345|content-desc/u);
  });
  test('enables cross-instance replay only with the same configured key', async () => {
    const previous = process.env.APPIUM_MCP_RECORDING_KEY;
    try {
      process.env.APPIUM_MCP_RECORDING_KEY = 'invalid';
      expect(() => setup()).toThrow('64 hex digits');
      process.env.APPIUM_MCP_RECORDING_KEY = 'aa'.repeat(32);
      const {record} = await recorded();
      const other = setup();
      other.driver.getPageSource.mockResolvedValueOnce(home).mockResolvedValueOnce(done);
      expect((await other.manage('replay', {record})).isError).toBeFalsy();
      process.env.APPIUM_MCP_RECORDING_KEY = 'bb'.repeat(32);
      const wrong = setup();
      expect((await wrong.manage('replay', {record})).isError).toBe(true);
      expect(wrong.driver.getPageSource).not.toHaveBeenCalled();
      expect(wrong.driver.elementClick).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.APPIUM_MCP_RECORDING_KEY;
      } else {
        process.env.APPIUM_MCP_RECORDING_KEY = previous;
      }
    }
  });
  test('blocks concurrent replay and stops before tapping if the session is replaced during verification', async () => {
    const {manage, driver, record, sessions} = await recorded();
    const session = sessions.get('a');
    if (!session) {
      throw new Error('Missing test session');
    }
    driver.findElements.mockResolvedValueOnce([{ELEMENT: 'button-id'}]).mockImplementationOnce(async () => {
      const concurrent = await manage('replay', {record});
      expect(concurrent.isError).toBe(true);
      sessions.set('a', {...session});
      return [{ELEMENT: 'button-id'}];
    });
    expect((await manage('replay', {record})).isError).toBe(true);
    expect(driver.elementClick).not.toHaveBeenCalled();
    expect(sessions.get('a')).not.toBe(session);
    expect((await manage('export')).isError).toBe(true);
    sessions.set('a', session);
    expect((await manage('clear')).isError).toBeFalsy();
  });
  test('invalidates a recording when a gesture changes the screen outside ref actions', async () => {
    const {start, driver, full, tap, before, finish} = setup();
    await start();
    const page = await full();
    driver.getPageSource.mockResolvedValue(done);
    await tap(page.snapshot);
    await before('appium_gesture', 'swipe', 'a');
    await full();
    expect(await finish()).toEqual(incomplete);
  });
  test('waits for an unchanged Android screen after a confirmed tap without resending the tap', async () => {
    const {driver, start, full, tap, finish, manage} = setup();
    const next = home.replace('Next', 'Confirm');
    await start();
    const page = await full();
    driver.getPageSource.mockResolvedValueOnce(next).mockResolvedValueOnce(done);
    const first = await tap(page.snapshot);
    await tap(JSON.parse(first.content[0].text).snapshot);
    const record = await finish();
    expect(record.complete).toBe(true);
    driver.elementClick.mockClear();
    driver.getPageSource
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(next)
      .mockResolvedValueOnce(done);
    const result = await manage('replay', {record});
    expect(result.isError).toBeFalsy();
    expect(driver.elementClick).toHaveBeenCalledTimes(2);
  });
  test('does not repeat a tap when the assertion fails', async () => {
    const {manage, driver, record} = await recorded();
    expect((await manage('replay', {record})).isError).toBe(true);
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });
});

describe('role-scoped native identifiers', () => {
  const query = {locatorFor: {label: 'Motion', role: 'Cell'}};
  function setup(second = 'Button') {
    const f = fixture('XCUITest');
    const motion = (role: string) => ({...wdaNode(role, 'Motion'), name: 'MOTION_TITLE'});
    f.driver.executeScript.mockResolvedValue(wdaNode('Application', '', [motion('Cell'), motion(second)]));
    const read = async (args = query) => JSON.parse((await f.snapshot(args)).content[0].text);
    const guarded = (snapshot: string, ref = 0) =>
      f.call('appium_agent_actions', {snapshot, steps: [{action: 'tap', ref}], includeLocator: 'verified'});
    return {...f, read, guarded};
  }

  test('only the verified row can be tapped and element IDs stay private', async () => {
    const {driver, snapshot, read, guarded} = setup();
    await expect(snapshot({locatorRole: 'Cell', locatorFor: 'Motion'})).rejects.toThrow();
    expect((await snapshot({...query, verifyLocator: true})).isError).toBe(true);
    expect(
      JSON.parse((await snapshot({locatorFor: 'Motion', verifyLocator: 'identifier'})).content[0].text).target,
    ).toBeNull();
    expect((await guarded((await read()).snapshot, 1)).isError).toBe(true);
    const page = await read();
    const locator = {
      strategy: '-ios predicate string',
      selector: 'type == "XCUIElementTypeCell" AND name == "MOTION_TITLE"',
    };
    expect(page.target).toMatchObject({ref: 0, locator, unique: true, sameElement: true});
    const result = await guarded(page.snapshot);
    expect(JSON.parse(result.content[0].text).tapLocators).toEqual([
      {step: 0, locator, unique: true, sameElement: true},
    ]);
    expect(JSON.stringify([page, result])).not.toContain('button-id');
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });

  test('same-role duplicates never authorize a tap', async () => {
    const {driver, read, guarded} = setup('Cell');
    const page = await read();
    expect(page.target).toBeNull();
    expect((await guarded(page.snapshot)).isError).toBe(true);
    expect(driver.findElements).not.toHaveBeenCalled();
    expect(driver.elementClick).not.toHaveBeenCalled();
  });

  test.each(['replaced', 'ambiguous', 'different', 'missing', 'unknown'])(
    'blocks %s target before dispatch',
    async (change) => {
      const {driver, read, guarded} = setup();
      const page = await read();
      expect(page.target.sameElement).toBe(true);
      const same = {ELEMENT: 'button-id'};
      const other = {ELEMENT: 'other'};
      driver.findElements.mockImplementation(async (strategy) => {
        if (change === 'replaced') {
          return [other];
        }
        if (strategy !== '-ios predicate string') {
          return [same];
        }
        if (change === 'unknown') {
          throw new Error('private');
        }
        if (change === 'ambiguous') {
          return [same, other];
        }
        return change === 'different' ? [other] : [];
      });
      const result = await guarded(page.snapshot);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).not.toContain('private');
      expect(driver.elementClick).not.toHaveBeenCalled();
    },
  );

  test('Android retains the full class in the scoped selector', async () => {
    const {driver, snapshot} = fixture();
    driver.getPageSource.mockResolvedValue(
      '<hierarchy><node class="android.widget.Button" text="Motion" resource-id="sample:id/motion" clickable="true" displayed="true" enabled="true"/></hierarchy>',
    );
    const result = await snapshot({locatorFor: {...query.locatorFor, role: 'Button'}});
    expect(JSON.parse(result.content[0].text).target).toMatchObject({
      locator: {strategy: 'xpath', selector: expect.stringContaining('android.widget.Button')},
      sameElement: true,
    });
  });
});

describe('Android repeated row titles', () => {
  const query = {locatorFor: {label: 'Open', role: 'LinearLayout', title: 'South'}};
  const title = (text: string, attrs = '') =>
    `<node class="android.widget.TextView" resource-id="android:id/title" text="${text}" displayed="true" ${attrs}/>`;
  const row = (body: string) =>
    `<node class="android.widget.LinearLayout" content-desc="Open" resource-id="app:id/card" clickable="true" displayed="true"><node class="android.widget.FrameLayout">${body}</node></node>`;
  function setup(...items: string[]) {
    const f = fixture();
    f.driver.getPageSource.mockResolvedValue('<hierarchy>' + items.map(row).join('') + '</hierarchy>');
    return f;
  }

  test('an omitted duplicate reports only its role, without a selector or ref', async () => {
    const {driver, snapshot} = setup();
    driver.getPageSource.mockResolvedValue(
      '<hierarchy>' +
        row(title('North')).replace('Open', 'app:id/card') +
        row(title('South')).replace('Open', 'app:id/card') +
        '</hierarchy>',
    );
    const page = JSON.parse((await snapshot()).content[0].text);
    expect(page.locatorHint).toMatchObject({reason: 'omittedDuplicates', roles: ['LinearLayout']});
    expect(JSON.stringify(page.locatorHint)).not.toContain('app:id/card');
    expect(driver.findElements).not.toHaveBeenCalled();
  });
  test('duplicate hints stay out of recording, diffs and unrelated queries', async () => {
    const {driver, call, snapshot} = fixture('UiAutomator2', new AgentRecordingPlugin());
    const item = row(title('North')).replace('Open', 'app:id/card');
    driver.getPageSource.mockResolvedValue(`<hierarchy>${item}${item}</hierarchy>`);
    const read = async (options = {}) => JSON.parse((await snapshot(options)).content[0].text);
    const page = await read();
    expect(page.locatorHint.roles).toEqual(['LinearLayout']);
    expect((await read({since: page.snapshot})).locatorHint).toBeUndefined();
    expect((await read({locatorFor: 'unrelated'})).locatorHint).toBeUndefined();
    await call('appium_agent_recording', {action: 'start'});
    expect((await read()).locatorHint).toBeUndefined();
  });
  test('verifies a passive Android title against its clickable parent for a label check and a tap', async () => {
    const {snapshot, driver, call} = fixture();
    const card = row(title('Apps')).replace('content-desc="Open" resource-id="app:id/card"', '');
    driver.getPageSource.mockResolvedValue('<hierarchy>' + card + '</hierarchy>');
    const read = async (verifyLocator: boolean | string) =>
      JSON.parse((await snapshot({locatorFor: 'Apps', verifyLocator})).content[0].text);
    expect((await read('identifier')).target.locator).toBeNull();
    const page = await read(true);
    expect(page.target).toMatchObject({unique: true, sameElement: true, labelSource: 'caption'});
    expect(page.target.locator.selector).toContain('@clickable="true"');
    expect(page.target.locator.selector).toContain('@resource-id="android:id/title"');
    expect(page.target.locator.selector).toContain('@text="Apps"');
    const result = await call('appium_agent_actions', {
      snapshot: page.snapshot,
      steps: [{action: 'tap', ref: page.target.ref}],
      includeLocator: true,
    });
    expect(JSON.parse(result.content[0].text).tapLocators[0]).toMatchObject({
      locator: page.target.locator,
      sameElement: true,
    });
    expect(driver.elementClick).toHaveBeenCalledTimes(1);
  });

  test('does not treat arbitrary child text as a reusable title', async () => {
    const {snapshot, driver} = fixture();
    const card = row(title('Label'))
      .replace('content-desc="Open" resource-id="app:id/card"', '')
      .replace('android:id/title', 'app:id/child');
    driver.getPageSource.mockResolvedValue('<hierarchy>' + card + '</hierarchy>');
    const page = JSON.parse((await snapshot({locatorFor: 'Label', verifyLocator: true})).content[0].text);
    expect(page.target.locator).toBeNull();
    expect(driver.findElements).not.toHaveBeenCalled();
  });

  test('binds the named child to its own row in both lookups, independent of order', async () => {
    for (const index of [0, 1]) {
      const items = [title('North')];
      items.splice(index, 0, title('South'));
      const {driver, snapshot, call} = setup(...items);
      const plain = await snapshot({locatorFor: {...query.locatorFor, title: undefined}});
      expect(JSON.parse(plain.content[0].text).target).toBeNull();
      const page = JSON.parse((await snapshot(query)).content[0].text);
      expect(page.target).toMatchObject({ref: index, unique: true, sameElement: true});
      expect(page.target.locator.selector).toContain('android:id/title');
      driver.findElements.mockClear();
      const result = await call('appium_agent_actions', {
        snapshot: page.snapshot,
        steps: [{action: 'tap', ref: index}],
        includeLocator: 'verified',
      });
      expect(result.isError).toBeFalsy();
      expect(driver.findElements).toHaveBeenCalledTimes(2);
      for (const [, selector] of driver.findElements.mock.calls) {
        expect(selector).toContain('@text="South"');
      }
      expect(driver.elementClick).toHaveBeenCalledTimes(1);
    }
  });

  test.each([
    ['duplicate rows', title('South'), title('South')],
    ['duplicate titles', title('South') + title('North')],
    ['missing', title('North')],
    ['password', title('South', 'password="true"')],
    ['clickable', title('South', 'clickable="true"')],
    ['editable', title('South', 'editable="true"')],
    ['hidden ancestor', '<node class="android.widget.LinearLayout" displayed="false">' + title('South') + '</node>'],
  ])('does not fall back to an unscoped match for %s', async (_, ...bodies) => {
    const {driver, snapshot} = setup(...bodies);
    const page = JSON.parse((await snapshot(query)).content[0].text);
    expect(page.target).toBeNull();
    expect(driver.findElements).not.toHaveBeenCalled();
  });

  test('does not select the remaining row when two identical selectors are filtered', async () => {
    const {driver, snapshot} = setup();
    const card = row(title('South'));
    driver.getPageSource.mockResolvedValue(
      '<hierarchy>' + card + card + card.replace('app:id/card', 'app:id/other') + '</hierarchy>',
    );
    expect(JSON.parse((await snapshot(query)).content[0].text).target).toBeNull();
    expect(driver.findElements).not.toHaveBeenCalled();
  });
  test('requires a scoped request', async () => {
    await expect(fixture().snapshot({locatorFor: {label: 'Open', title: 'South'}})).rejects.toThrow();
  });
});

describe('iOS controls in named containers', () => {
  const query = {locatorFor: {label: 'Pick', role: 'Button', title: 'Ends, 8 PM'}};
  const pick = {...wdaNode('Button', 'Pick'), name: 'picker'};
  const cell = (label: string, id: string, children: unknown[] = [pick]) => ({
    ...wdaNode('Cell', label, children),
    name: id,
    rawIdentifier: id,
  });
  const wrap = (child: unknown) => wdaNode('Other', '', [child]);
  const start = cell('Starts, 7 PM', 'start');
  const end = cell(query.locatorFor.title, 'end');
  function setup(...children: unknown[]) {
    const f = fixture('XCUITest');
    f.driver.executeScript.mockResolvedValue(wdaNode('Application', '', children));
    return f;
  }
  test.each(['\u202f', '\u00a0'])('keeps the observed iOS time separator %j in the binding', async (space) => {
    const label = `Ends, 8${space}PM`;
    const {driver, snapshot} = setup(start, cell(label, 'end'));
    const page = JSON.parse((await snapshot(query)).content[0].text);
    expect(page.target).toMatchObject({unique: true, sameElement: true});
    expect(driver.findElements.mock.calls[0][1]).toContain(`@label="${label}"`);
    expect(page.target.locator.selector).not.toContain(label);
  });
  test('a corrected label requires a fresh verified read before any tap', async () => {
    const {snapshot, driver, call} = setup(start, end);
    const page = JSON.parse((await snapshot({locatorFor: {...query.locatorFor, label: 'wrong'}})).content[0].text);
    expect(page.target).toBeNull();
    expect(page.locatorHint).toMatchObject({reason: 'labelMismatch', label: 'Pick'});
    expect(driver.findElements).not.toHaveBeenCalled();
    const ref = page.rows.findIndex(([role]: string[]) => role === 'Button');
    expect(
      (
        await call('appium_agent_actions', {
          snapshot: page.snapshot,
          steps: [{action: 'tap', ref}],
          includeLocator: 'verified',
        })
      ).isError,
    ).toBe(true);
    expect(driver.elementClick).not.toHaveBeenCalled();
    const verified = JSON.parse((await snapshot(query)).content[0].text);
    expect(verified.target.sameElement).toBe(true);
    expect(verified.locatorHint).toBeUndefined();
  });
  test('an ambiguous title never suggests a replacement label', async () => {
    const {snapshot} = setup(end, cell(query.locatorFor.title, 'other'));
    expect(
      JSON.parse((await snapshot({locatorFor: {...query.locatorFor, label: 'wrong'}})).content[0].text).locatorHint,
    ).toBeUndefined();
  });
  test('checks the exact live title but exports only identifiers regardless of order', async () => {
    for (const children of [
      [start, end],
      [end, start],
    ]) {
      const {driver, snapshot, call} = setup(...children);
      const plain = JSON.parse((await snapshot({locatorFor: {...query.locatorFor, title: undefined}})).content[0].text);
      expect(plain.target).toBeNull();
      const page = JSON.parse((await snapshot(query)).content[0].text);
      expect(page.target).toMatchObject({
        unique: true,
        sameElement: true,
        locator: {
          strategy: 'xpath',
          selector: '//XCUIElementTypeCell[@name="end"]/XCUIElementTypeButton[@name="picker"]',
        },
      });
      expect(driver.findElements.mock.calls[0][1]).toContain(
        'parent::XCUIElementTypeCell[@name="end" and @label="Ends, 8 PM"]',
      );
      driver.findElements.mockResolvedValueOnce([]);
      const result = await call('appium_agent_actions', {
        snapshot: page.snapshot,
        steps: [{action: 'tap', ref: page.target.ref}],
        includeLocator: 'verified',
      });
      expect(result.isError).toBe(true);
      expect(driver.findElements.mock.calls.every(([strategy]) => strategy === 'xpath')).toBe(true);
      expect(driver.elementClick).not.toHaveBeenCalled();
    }
  });
  test.each(['Button', 'Switch', 'CheckBox', 'RadioButton', 'Link'])(
    'only taps the nested %s inside the requested cell',
    async (locatorRole) => {
      const item = {...pick, type: locatorRole, value: '0'};
      const nested = wrap(wrap(item));
      const {driver, snapshot, call} = setup(cell('Start', 'start', [nested]), cell('', 'end', [nested]));
      const page = JSON.parse(
        (await snapshot({locatorFor: {label: 'Pick', role: locatorRole, title: 'end'}})).content[0].text,
      );
      const {selector} = page.target.locator;
      expect(selector).toMatch(/^\/\/XCUIElementTypeCell\[@name="end"\]\//);
      expect(selector.match(/XCUIElementTypeOther/g)).toHaveLength(2);
      expect(selector.endsWith(`/XCUIElementType${locatorRole}[@name="picker"]`)).toBe(true);
      const result = await call('appium_agent_actions', {
        snapshot: page.snapshot,
        steps: [{action: 'tap', ref: page.target.ref}],
        includeLocator: 'verified',
      });
      expect(result.isError).toBeFalsy();
      const binding = driver.findElements.mock.calls[2][1];
      expect(binding).toContain('parent::XCUIElementTypeOther');
      expect(binding.includes('@value="0"')).toBe(locatorRole === 'Switch');
      expect(selector).not.toContain('@value="0"');
      expect(driver.elementClick).toHaveBeenCalledTimes(1);
    },
  );
  test.each(['NavigationBar', 'Toolbar', 'SegmentedControl'])('limits a target to the identified %s', async (type) => {
    const {snapshot} = setup({...end, type}, start);
    const {target} = JSON.parse((await snapshot(query)).content[0].text);
    expect(target.locator.selector).toBe(`//XCUIElementType${type}[@name="end"]/XCUIElementTypeButton[@name="picker"]`);
  });
  test.each([
    ['missing title', start],
    ['missing native ID', {...end, rawIdentifier: undefined}],
    ['same title across containers', end, {...end, type: 'Toolbar', rawIdentifier: undefined}],
    ['space variants of the same title', end, cell('Ends, 8\u202fPM', 'other', [])],
    ['extra space', cell('Ends, 8  PM', 'end')],
    ['similar identifier without a label', cell('', 'Ends, 8\u202fPM')],
    ['duplicate title', end, cell(query.locatorFor.title, 'other', [])],
    ['duplicate buttons', cell(query.locatorFor.title, 'end', [pick, pick])],
    ['hidden cell', {...end, isVisible: false}],
    ['disabled cell', {...end, isEnabled: false}],
    ['three wrappers', cell(query.locatorFor.title, 'end', [wrap(wrap(wrap(pick)))])],
    ['different depths', cell(query.locatorFor.title, 'end', [pick, wrap(pick), wrap(pick)])],
    ['named wrapper', cell(query.locatorFor.title, 'end', [{...wrap(pick), name: 'other'}])],
    ['hidden wrapper', cell(query.locatorFor.title, 'end', [{...wrap(pick), isVisible: false}])],
    ['interactive wrapper', cell(query.locatorFor.title, 'end', [wdaNode('Button', 'Another', [pick])])],
    ['web content', wdaNode('WebView', '', [end])],
    ['secure input', wdaNode('SecureTextField', '', [end])],
  ])('refuses %s without a broader lookup', async (_, ...children) => {
    const {driver, snapshot} = setup(...children);
    expect(JSON.parse((await snapshot(query)).content[0].text).target).toBeNull();
    expect(driver.findElements).not.toHaveBeenCalled();
  });
});
