import {expect, jest, test} from '@jest/globals';

import AgentBatchPlugin from '../experimental/agent-batch.js';
import AgentUiPlugin from '../experimental/agent-ui.js';
import {controlsFromXml} from '../experimental/snapshot.js';
import type {AppiumMcpCore, McpRegistry} from '../plugin.js';

const button = (label: string) => `<XCUIElementTypeButton name="${label}" enabled="true"/>`;
const xml = (...labels: string[]) => '<app>' + labels.map(button).join('') + '</app>';

function fixture(automationName = 'UiAutomator2', plugin = new AgentUiPlugin()) {
  const driver = {
    executeScript: jest.fn(async (_command: string, _args: unknown[]): Promise<unknown> => ({})),
    getAppiumContext: jest.fn(async () => 'NATIVE_APP'),
    getPageSource: jest.fn(async () => xml('One', 'Two')),
    findElements: jest.fn(async (_strategy: string, _selector: string): Promise<unknown[]> => [{ELEMENT: 'button-id'}]),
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
  const tap = (snapshot: string, ref = 0, sessionId = 'a') => call('appium_agent_tap', {snapshot, ref, sessionId});
  const batch = (snapshot: string, refs: number[], sessionId = 'a') =>
    call('appium_agent_batch_tap', {snapshot, refs, sessionId});
  return {driver, snapshot, full, tap, batch, sessions, plugin, core, tools};
}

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
  expect(same).toMatchObject({base, length: 2, updates: []});
  driver.getPageSource.mockResolvedValue(xml('One', 'Three', 'Four'));
  const changed = JSON.parse((await tap(same.snapshot, 1)).content[0].text);
  expect(driver.elementClick).toHaveBeenCalledWith('button-id');
  expect(changed).toMatchObject({
    base: same.snapshot,
    length: 3,
    updates: [
      [1, ['Button', 'Three']],
      [2, ['Button', 'Four']],
    ],
  });
  driver.getPageSource.mockResolvedValue(xml('One'));
  expect(JSON.parse((await snapshot({since: changed.snapshot})).content[0].text)).toMatchObject({
    length: 1,
    updates: [],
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
        node('Other', '', {isVisible: '0', children: [button]}),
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
    ['Link', 'Details'],
  ]);
  expect(driver.executeScript).toHaveBeenCalledWith('mobile: source', [
    {
      format: 'json',
      excludedAttributes:
        'accessible,nativeAccessibilityElement,frame,nativeFrame,focused,traits,customActions,placeholderValue,minValue,maxValue',
    },
  ]);
  driver.executeScript.mockResolvedValue(node('Application', '', {children: [node('Button', 'Done')]}));
  const result = await tap(initial.snapshot);
  expect(JSON.parse(result.content[0].text)).toMatchObject({length: 1, updates: [[0, ['Button', 'Done']]]});
  expect(driver.findElements).toHaveBeenCalledWith('xpath', expect.stringContaining('@type="XCUIElementTypeButton"'));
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

const batchFixture = () => fixture('UiAutomator2', new AgentBatchPlugin());

test('batch discovery is opt-in, rejects invalid requests before mutating the driver', async () => {
  expect(fixture().tools.has('appium_agent_batch_tap')).toBe(false);
  const {full, batch, driver} = batchFixture();
  const {snapshot} = await full();
  for (const refs of [[], Array(9).fill(0), [-1], [0.5]]) {
    await expect(batch(snapshot, refs)).rejects.toThrow();
  }
  expect((await batch(snapshot, [0, 2])).isError).toBe(true);
  expect((await batch(snapshot, [0], 'b')).isError).toBe(true);
  expect(driver.elementClick).not.toHaveBeenCalled();
});

test('serializes batch with other tools, emits a single diff and consumes the input generation', async () => {
  const {driver, full, batch, tap} = batchFixture();
  const {snapshot} = await full();
  driver.findElements.mockImplementation(async (_, selector) => [{ELEMENT: selector.includes('One') ? 'id1' : 'id2'}]);
  driver.getPageSource.mockResolvedValue(xml('Done'));
  const [result, overlap] = await Promise.all([batch(snapshot, [1, 0]), tap(snapshot)]);
  expect(overlap.content[0].text).toMatch(/busy/i);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    completed: 2,
    base: snapshot,
    length: 1,
    updates: [[0, ['Button', 'Done']]],
  });
  expect(driver.elementClick.mock.calls).toEqual([['id2'], ['id1']]);
  expect(driver.getPageSource).toHaveBeenCalledTimes(2);
  expect((await batch(snapshot, [0])).isError).toBe(true);
});

test('preflight failure dispatches nothing, and replacement after a tap stops the remainder', async () => {
  const {driver, full, batch} = batchFixture();
  driver.findElements.mockResolvedValueOnce(['a']).mockResolvedValueOnce([]);
  expect((await batch((await full()).snapshot, [0, 1])).content[0].text).toMatch(/Confirmed 0\/2/);
  expect(driver.elementClick).not.toHaveBeenCalled();
  driver.findElements
    .mockResolvedValueOnce(['a'])
    .mockResolvedValueOnce(['b'])
    .mockResolvedValueOnce(['a'])
    .mockResolvedValueOnce(['replacement']);
  expect((await batch((await full()).snapshot, [0, 1])).content[0].text).toMatch(/Confirmed 1\/2.*replaced/);
  expect(driver.elementClick.mock.calls).toEqual([['a']]);
});

test('reports confirmed progress on ambiguous dispatch and observation errors', async () => {
  const {driver, full, batch} = batchFixture();
  const first = await full();
  driver.elementClick.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('timeout'));
  expect((await batch(first.snapshot, [0, 1, 0])).content[0].text).toMatch(/Confirmed 1\/3.*outcome unknown/);
  const second = await full();
  driver.getPageSource.mockRejectedValueOnce(new Error('source unavailable'));
  expect((await batch(second.snapshot, [1, 0])).content[0].text).toMatch(/Confirmed 2\/2.*observation failed/);
});
