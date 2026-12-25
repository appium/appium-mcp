import {expect, test} from '@jest/globals';

import {controlsFromXml} from '../experimental/snapshot.js';

const web = (children: string) => `<android.webkit.WebView displayed="true">${children}</android.webkit.WebView>`;
const field = (attrs: string) => `<android.widget.EditText displayed="true" enabled="true" ${attrs}/>`;
const feedback = (attrs = '') =>
  `<android.view.View displayed="true" clickable="false" focusable="false" text="No trips found." ${attrs}/>`;

test('hint-only WebView fields have a stable ref without exposing the editable value', () => {
  const before = controlsFromXml(web(field('hint="Destination" text=""')));
  const after = controlsFromXml(web(field('hint="Destination" text="private"')));
  expect(before.map((c) => c.row)).toEqual([['EditText', 'Destination']]);
  expect(before[0].selector).toContain('@hint="Destination"');
  expect(after).toEqual(before);
  expect(JSON.stringify(after)).not.toContain('private');
  const pin = controlsFromXml(web(field('password="true" hint="Demo PIN" text="secret"')));
  expect(pin.map((c) => c.row)).toEqual([['EditText', 'Demo PIN']]);
  expect(JSON.stringify(pin)).not.toContain('secret');
});

test('only WebView fields use nonblank hints and preserve quotes in locators', () => {
  expect(controlsFromXml(field('hint="Destination"'))).toEqual([]);
  expect(controlsFromXml(web(field('hint="  "')))).toEqual([]);
  const xml = web(`<android.view.View>${field('hint="A &quot;B&quot; &amp; C"')}</android.view.View>`);
  const [control] = controlsFromXml(xml);
  expect(control.row).toEqual(['EditText', 'A "B" & C']);
  expect(control.selector).toContain(`@hint='A "B" & C'`);
});

test('duplicate hints stay ambiguous and content descriptions take priority', () => {
  const a = field('hint="Name" text="one"');
  const b = field('hint="Name" text="two"');
  expect(controlsFromXml(web(a + b))).toEqual([]);
  const labelled = field('hint="Name" content-desc="Traveler" text="private"');
  expect(controlsFromXml(web(labelled))[0].row).toEqual(['EditText', 'Traveler']);
});

test('collect passive WebView text leaves but not input, hidden or sensitive content', () => {
  const visible = new Set<string>();
  controlsFromXml(web(feedback()), visible, true);
  expect([...visible]).toEqual(['No trips found.']);
  for (const node of [
    feedback(),
    web(feedback().replace('focusable="false"', 'focusable="true"')),
    web(feedback().replace('/>', '><android.view.View/></android.view.View>')),
    web(feedback('password="true"')),
    web(feedback('editable="true"')),
    web(feedback('text-entry-key="true"')),
    web(feedback('input-type="1"')),
    web(feedback('hint="Name"')),
    web(`<android.widget.EditText>${feedback()}</android.widget.EditText>`),
    web(`<android.view.View displayed="false">${feedback()}</android.view.View>`),
    web(`<android.view.View clickable="true">${feedback()}</android.view.View>`),
  ]) {
    const labels = new Set<string>();
    controlsFromXml(node, labels, true);
    expect([...labels]).toEqual([]);
  }
});
