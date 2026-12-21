import {describe, test, expect, jest} from '@jest/globals';
import {DOMParser} from '@xmldom/xmldom';
import type {Element} from '@xmldom/xmldom';

import {generateAllElementLocators} from '../locators/generate-all-locators.js';
import {createBatchSelector} from '../locators/locator-generation.js';
import {selectNodes} from '../utils/xpath.js';

describe('generateAllElementLocators', () => {
  test('reuses repeated XPath matches only in the same batch and context', () => {
    const doc = new DOMParser().parseFromString('<hierarchy><View><View/></View><View/></hierarchy>', 'text/xml');
    const query = 'descendant-or-self::View';
    const lookup = createBatchSelector();
    const matches = lookup(query, doc);
    expect(matches).toHaveLength(3);
    expect(lookup(query, doc)).toBe(matches);
    expect(lookup(query, doc.getElementsByTagName('View')[0])).toHaveLength(2);
    expect(createBatchSelector()(query, doc)).not.toBe(matches);
  });

  test('distinguishes carriage returns from line feeds without changing the generated XPath', () => {
    const xml = `<hierarchy>
      <Button text="line&#13;break"/>
      <Button text="line&#13;break"/>
      <Button text="line&#10;break"/>
    </hierarchy>`;
    const results = generateAllElementLocators(xml, true, 'uiautomator2');
    expect(results.map((entry) => entry.locators.xpath)).toEqual([
      '(//Button[@text="line\rbreak"])[1]',
      '(//Button[@text="line\rbreak"])[2]',
      '//Button[@text="line\nbreak"]',
    ]);
  });

  // Sample XML for testing
  const sampleXML = `
    <hierarchy>
      <android.widget.FrameLayout resource-id="android:id/content">
        <android.widget.LinearLayout>
          <android.widget.TextView text="Hello World" resource-id="com.example:id/text_view" clickable="true" enabled="true" displayed="true" />
          <android.widget.Button text="Click Me" resource-id="com.example:id/button" clickable="true" enabled="true" displayed="true" />
          <android.widget.EditText text="" resource-id="com.example:id/edit_text" clickable="true" enabled="true" displayed="true" />
        </android.widget.LinearLayout>
      </android.widget.FrameLayout>
    </hierarchy>
  `;

  // Sample iOS XML for testing
  const sampleIOSXML = `
    <hierarchy>
      <XCUIElementTypeApplication>
        <XCUIElementTypeWindow>
          <XCUIElementTypeButton name="Click Me" enabled="true" visible="true" />
          <XCUIElementTypeTextField name="Enter text" enabled="true" visible="true" />
          <XCUIElementTypeStaticText name="Hello World" enabled="true" visible="true" />
        </XCUIElementTypeWindow>
      </XCUIElementTypeApplication>
    </hierarchy>
  `;

  test('parses the source once per generation, including Android window lookups', () => {
    const parse = jest.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      expect(generateAllElementLocators(sampleXML, true, 'uiautomator2').length).toBeGreaterThan(1);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(generateAllElementLocators(sampleIOSXML, true, 'xcuitest').length).toBeGreaterThan(1);
      expect(parse).toHaveBeenCalledTimes(2);
    } finally {
      parse.mockRestore();
    }
  });

  test('counts the last window root and its descendants but ignores earlier windows', () => {
    const xml = '<hierarchy><View text="OK"/><View text="OK"><View text="OK"/></View></hierarchy>';
    const elements = generateAllElementLocators(xml, true, 'uiautomator2');
    expect(elements.map((element) => element.locators['-android uiautomator'])).toEqual([
      undefined,
      'new UiSelector().text("OK").instance(0)',
      'new UiSelector().text("OK").instance(1)',
    ]);
  });

  test('should return an array when given valid XML', () => {
    // Call the function with the sample XML
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2');

    // Basic validation of the result
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);

    // Verify the structure of the returned elements
    if (result.length > 0) {
      const element = result[0];
      expect(element).toHaveProperty('tagName');
      expect(element).toHaveProperty('locators');
      expect(element).toHaveProperty('text');
      expect(element).toHaveProperty('contentDesc');
      expect(element).toHaveProperty('resourceId');
      expect(element).toHaveProperty('clickable');
      expect(element).toHaveProperty('enabled');
      expect(element).toHaveProperty('displayed');
    }
  });

  test('should return an empty array when given invalid XML', () => {
    // Call the function with invalid XML (just a root element with no content)
    const result = generateAllElementLocators('<hierarchy></hierarchy>', true, 'uiautomator2');

    // Verify the result is an empty array or at least doesn't throw an error
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBe(0);
  });

  test('should apply includeTagNames filter correctly', () => {
    // Call the function with filters
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2', {
      includeTagNames: ['android.widget.Button'],
    });

    // If the filter works, either the result will be empty (if no buttons found)
    // or all elements will be buttons
    if (result.length > 0) {
      expect(result.every((element) => element.tagName.includes('Button'))).toBe(true);
    }
  });

  test('should apply excludeTagNames filter correctly', () => {
    // Call the function with excludeTagNames filter
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2', {
      excludeTagNames: ['android.widget.Button'],
    });

    // Verify no Button elements are included
    expect(result.every((element) => !element.tagName.includes('Button'))).toBe(true);
  });

  test('should apply minAttributeCount filter correctly', () => {
    // Call the function with minAttributeCount filter
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2', {
      minAttributeCount: 3,
    });

    // All elements should have at least 3 attributes
    if (result.length > 0) {
      // We can't directly check the attributes count since we only have the processed elements
      // But we can verify that elements with fewer attributes are filtered out
      expect(result.length).toBeLessThanOrEqual(generateAllElementLocators(sampleXML, true, 'uiautomator2').length);
    }
  });

  test('should handle fetchableOnly filter for Android', () => {
    // Call the function with fetchableOnly filter
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2', {
      fetchableOnly: true,
    });

    // Verify the result contains only interactable elements
    if (result.length > 0) {
      const interactableTags = [
        'EditText',
        'Button',
        'ImageButton',
        'CheckBox',
        'RadioButton',
        'Switch',
        'ToggleButton',
        'TextView',
      ];

      expect(
        result.every(
          (element) => interactableTags.some((tag) => element.tagName.includes(tag)) || element.clickable === true,
        ),
      ).toBe(true);
    }
  });

  test('should handle fetchableOnly filter for iOS', () => {
    // Call the function with fetchableOnly filter for iOS
    const result = generateAllElementLocators(sampleIOSXML, true, 'xcuitest', {
      fetchableOnly: true,
    });

    // Verify the result contains only interactable iOS elements
    if (result.length > 0) {
      const interactableTags = [
        'XCUIElementTypeTextField',
        'XCUIElementTypeSecureTextField',
        'XCUIElementTypeButton',
        'XCUIElementTypeImage',
        'XCUIElementTypeSwitch',
        'XCUIElementTypeStaticText',
        'XCUIElementTypeTextView',
        'XCUIElementTypeCell',
        'XCUIElementTypeLink',
      ];

      expect(result.every((element) => interactableTags.some((tag) => element.tagName.includes(tag)))).toBe(true);
    }
  });

  test('should handle clickableOnly filter correctly', () => {
    // Call the function with clickableOnly filter
    const result = generateAllElementLocators(sampleXML, true, 'uiautomator2', {
      clickableOnly: true,
    });

    // Verify all elements are clickable
    expect(result.every((element) => element.clickable === true)).toBe(true);
  });
});

test('search finds iOS icons by literal attribute substring without matching their ancestors', () => {
  const xml =
    '<AppiumAUT><XCUIElementTypeApplication><XCUIElementTypeIcon name="Calendar" label="Calendar" visible="false"/><XCUIElementTypeButton name="Maps"/></XCUIElementTypeApplication></AppiumAUT>';
  const results = generateAllElementLocators(xml, true, 'xcuitest', {query: '  cAlEnD  ', fetchableOnly: false});
  expect(results).toHaveLength(1);
  expect(results[0].tagName).toBe('XCUIElementTypeIcon');
  expect(Object.values(results[0].locators).some((value) => value.includes('Calendar'))).toBe(true);
  expect(generateAllElementLocators(xml, true, 'xcuitest', {query: 'missing'})).toEqual([]);
  expect(generateAllElementLocators(xml, true, 'xcuitest', {query: '.*'})).toEqual([]);
  expect(generateAllElementLocators(xml, true, 'xcuitest', {fetchableOnly: true}).map((item) => item.tagName)).toEqual([
    'XCUIElementTypeButton',
  ]);
});

test('search matches Android text, resource IDs and element types', () => {
  const xml =
    '<hierarchy><android.widget.Button text="Continue" resource-id="app:id/next"/><android.widget.TextView text="Welcome"/></hierarchy>';
  for (const query of ['continue', 'APP:ID/NEXT', 'widget.Button']) {
    const results = generateAllElementLocators(xml, true, 'uiautomator2', {query});
    expect(results).toHaveLength(1);
    expect(results[0].text).toBe('Continue');
  }
});

test.each(['windows', 'mac2', 'custom', ''] as const)(
  'generic native driver %s generates XPath without mobile interaction attributes',
  (driverName) => {
    const xml =
      '<hierarchy><Panel><Control id="plain"/><Control id="inactive" clickable="false" focusable="false" enabled="false" visible="false"/></Panel></hierarchy>';
    const results = generateAllElementLocators(xml, true, driverName, {fetchableOnly: true});
    expect(results.map((element) => element.tagName)).toEqual(['Panel', 'Control', 'Control']);
    expect(results.every((element) => Boolean(element.locators.xpath))).toBe(true);
    expect(results.map((element) => element.locators.id)).toContain('inactive');
    const filtered = generateAllElementLocators(xml, true, driverName, {fetchableOnly: true, query: 'inactive'});
    expect(filtered).toHaveLength(1);
    expect(filtered[0].locators.id).toBe('inactive');
    expect(generateAllElementLocators(xml, true, driverName, {fetchableOnly: true, clickableOnly: true})).toEqual([]);
  },
);

test.each(['uiautomator2', 'xcuitest'] as const)(
  'known mobile driver %s still excludes arbitrary non-interactive elements',
  (driverName) => {
    const xml =
      '<hierarchy><Panel><Control id="plain"/><Control id="click" clickable="true"/><Control id="focus" focusable="true"/></Panel></hierarchy>';
    const results = generateAllElementLocators(xml, true, driverName, {fetchableOnly: true});
    expect(results.map((element) => element.locators.id)).toEqual(['click', 'focus']);
  },
);

test('preferred XPath attributes take precedence, retain defaults, and uniquely identify quoted values', () => {
  const xml = `<hierarchy><Control id="first" AutomationId="save" data-testid="save-test"/><Control id="fallback"/><Control id="quoted" AutomationId="He said &quot;it's ready&quot;"/></hierarchy>`;
  const options = {fetchableOnly: true, xpathAttributes: ['AutomationId', 'data-testid']};
  const results = generateAllElementLocators(xml, true, 'custom', options);
  expect(results[0].locators.xpath).toBe('//Control[@AutomationId="save"]');
  expect(results[1].locators.xpath).toBe('//Control[@id="fallback"]');
  expect(results[2].locators.xpath).toContain('concat(');
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  for (const result of results) {
    const nodes = selectNodes<Element>(result.locators.xpath, doc);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].getAttribute('id')).toBe(result.locators.id);
  }
  const reversed = generateAllElementLocators(xml, true, 'custom', {
    xpathAttributes: ['data-testid', 'AutomationId'],
  });
  expect(reversed[0].locators.xpath).toBe('//Control[@data-testid="save-test"]');
  const defaults = generateAllElementLocators(xml, true, 'custom');
  expect(defaults[0].locators.xpath).toBe('//Control[@id="first"]');
});

test('duplicate custom attribute values still produce distinct XPath candidates', () => {
  const xml = '<hierarchy><Control AutomationId="same"/><Control AutomationId="same"/></hierarchy>';
  const results = generateAllElementLocators(xml, true, 'custom', {xpathAttributes: ['AutomationId']});
  expect(results.map((element) => element.locators.xpath)).toEqual([
    '(//Control[@AutomationId="same"])[1]',
    '(//Control[@AutomationId="same"])[2]',
  ]);
});

test('duplicate quoted attribute values are not suggested as unique simple locators', () => {
  const xml =
    '<hierarchy><XCUIElementTypeButton name="Say &quot;hi&quot;" enabled="true" visible="true"/><XCUIElementTypeButton name="Say &quot;hi&quot;" enabled="true" visible="true"/></hierarchy>';
  const results = generateAllElementLocators(xml, true, 'xcuitest');
  expect(results).toHaveLength(2);
  for (const result of results) {
    expect(result.locators['accessibility id']).toBeUndefined();
  }
  const single = generateAllElementLocators(
    '<hierarchy><XCUIElementTypeButton name="Say &quot;hi&quot;" enabled="true" visible="true"/></hierarchy>',
    true,
    'xcuitest',
  );
  expect(single[0].locators['accessibility id']).toBe('Say "hi"');
});

test('a quoted iOS name is kept in the predicate and class chain', () => {
  const xml =
    '<hierarchy><XCUIElementTypeApplication><XCUIElementTypeWindow><XCUIElementTypeButton name="Say &quot;hi&quot;" enabled="true" visible="true"/></XCUIElementTypeWindow></XCUIElementTypeApplication></hierarchy>';
  const button = generateAllElementLocators(xml, true, 'xcuitest').find(
    (element) => element.tagName === 'XCUIElementTypeButton',
  );
  expect(button?.locators['accessibility id']).toBe('Say "hi"');
  expect(button?.locators['-ios predicate string']).toBe(`name == 'Say "hi"'`);
  expect(button?.locators['-ios class chain']).toBe(`**/XCUIElementTypeButton[\`name == 'Say "hi"'\`]`);
  expect(button?.locators.xpath).toBe(`//XCUIElementTypeButton[@name='Say "hi"']`);
});

test('a quoted Android text is kept in the uiautomator selector', () => {
  const xml =
    '<hierarchy><android.widget.FrameLayout><android.widget.Button text="Say &quot;hi&quot;" clickable="true" enabled="true" displayed="true"/></android.widget.FrameLayout></hierarchy>';
  const button = generateAllElementLocators(xml, true, 'uiautomator2').find(
    (element) => element.tagName === 'android.widget.Button',
  );
  expect(button?.locators.xpath).toBe(`//android.widget.Button[@text='Say "hi"']`);
  expect(button?.locators['-android uiautomator']).toBe(`new UiSelector().text("Say \\"hi\\"")`);
});

test('a backslash inside Android text is kept as is in the uiautomator selector', () => {
  const xml =
    '<hierarchy><android.widget.FrameLayout><android.widget.Button text="C:\\Temp" clickable="true" enabled="true" displayed="true"/></android.widget.FrameLayout></hierarchy>';
  const button = generateAllElementLocators(xml, true, 'uiautomator2').find(
    (element) => element.tagName === 'android.widget.Button',
  );
  expect(button?.locators['-android uiautomator']).toBe(`new UiSelector().text("C:\\Temp")`);
});

test('Android text ending in a backslash is not used in the uiautomator selector', () => {
  const xml =
    '<hierarchy><android.widget.FrameLayout><android.widget.Button text="C:\\Temp\\" clickable="true" enabled="true" displayed="true"/></android.widget.FrameLayout></hierarchy>';
  const button = generateAllElementLocators(xml, true, 'uiautomator2').find(
    (element) => element.tagName === 'android.widget.Button',
  );
  expect(button?.locators.xpath).toBe(`//android.widget.Button[@text="C:\\Temp\\"]`);
  expect(button?.locators['-android uiautomator']).toBeUndefined();
});

test('backticks in an iOS name are doubled only in the class chain', () => {
  const xml =
    '<hierarchy><XCUIElementTypeButton name="Say &quot;hi&quot; `again`" enabled="true" visible="true"/></hierarchy>';
  const button = generateAllElementLocators(xml, true, 'xcuitest').find(
    (element) => element.tagName === 'XCUIElementTypeButton',
  );
  expect(button?.locators['-ios predicate string']).toBe(`name == 'Say "hi" \`again\`'`);
  expect(button?.locators['-ios class chain']).toBe(`**/XCUIElementTypeButton[\`name == 'Say "hi" \`\`again\`\`'\`]`);
});

test('an apostrophe stays inside double quotes', () => {
  const xml = `<hierarchy><XCUIElementTypeButton name="It's fine" enabled="true" visible="true"/></hierarchy>`;
  const button = generateAllElementLocators(xml, true, 'xcuitest').find(
    (element) => element.tagName === 'XCUIElementTypeButton',
  );
  expect(button?.locators['-ios predicate string']).toBe(`name == "It's fine"`);
  expect(button?.locators['-ios class chain']).toBe(`**/XCUIElementTypeButton[\`name == "It's fine"\`]`);
});

test('a name with both quotes is escaped inside the predicate', () => {
  const xml = `<hierarchy><XCUIElementTypeButton name="He said &quot;it's ready&quot;" enabled="true" visible="true"/></hierarchy>`;
  const button = generateAllElementLocators(xml, true, 'xcuitest').find(
    (element) => element.tagName === 'XCUIElementTypeButton',
  );
  expect(button?.locators['-ios predicate string']).toBe(`name == "He said \\"it's ready\\""`);
  expect(button?.locators['-ios class chain']).toBe(`**/XCUIElementTypeButton[\`name == "He said \\"it's ready\\""\`]`);
});

test('a backslash in an iOS name is escaped in the predicate and class chain', () => {
  const xml = `<hierarchy><XCUIElementTypeButton name="\\u0041" enabled="true" visible="true"/></hierarchy>`;
  const button = generateAllElementLocators(xml, true, 'xcuitest').find(
    (element) => element.tagName === 'XCUIElementTypeButton',
  );
  expect(button?.locators['-ios predicate string']).toBe(`name == "\\\\u0041"`);
  expect(button?.locators['-ios class chain']).toBe(`**/XCUIElementTypeButton[\`name == "\\\\u0041"\`]`);
});

test('a name with a line break is kept as is in the accessibility id', () => {
  const xml =
    '<hierarchy><XCUIElementTypeStaticText name="Line 1&#10;Line 2" enabled="true" visible="true"/></hierarchy>';
  const [text] = generateAllElementLocators(xml, true, 'xcuitest');
  expect(text.locators['accessibility id']).toBe('Line 1\nLine 2');
  expect(text.locators['-ios predicate string']).toBe('name == "Line 1\nLine 2"');
});

test('a duplicated name with a line break is not suggested as a unique accessibility id', () => {
  const button = '<XCUIElementTypeButton name="Line 1&#10;Line 2" enabled="true" visible="true"/>';
  const results = generateAllElementLocators(`<hierarchy>${button}${button}</hierarchy>`, true, 'xcuitest');
  expect(results).toHaveLength(2);
  for (const result of results) {
    expect(result.locators['accessibility id']).toBeUndefined();
  }
});

test('Android text and content-desc with a line break are reported as is', () => {
  const xml =
    '<hierarchy><android.widget.FrameLayout><android.widget.TextView text="Hello&#10;World" content-desc="Hello&#10;World" clickable="true" enabled="true" displayed="true"/></android.widget.FrameLayout></hierarchy>';
  const textView = generateAllElementLocators(xml, true, 'uiautomator2').find(
    (element) => element.tagName === 'android.widget.TextView',
  );
  expect(textView?.text).toBe('Hello\nWorld');
  expect(textView?.contentDesc).toBe('Hello\nWorld');
  expect(textView?.locators['accessibility id']).toBe('Hello\nWorld');
});

test('an Android text shared with an element of another class is not a unique uiautomator selector', () => {
  const xml = `<hierarchy>
    <android.widget.FrameLayout class="android.widget.FrameLayout">
      <android.widget.TextView class="android.widget.TextView" text="Login" displayed="true"/>
      <android.widget.Button class="android.widget.Button" text="Login" clickable="true" enabled="true" displayed="true"/>
    </android.widget.FrameLayout>
  </hierarchy>`;
  const button = generateAllElementLocators(xml, true, 'uiautomator2').find(
    (element) => element.tagName === 'android.widget.Button',
  );
  expect(button?.locators['-android uiautomator']).toBe(`new UiSelector().className("android.widget.Button")`);
});

test('the uiautomator instance counts matching elements across classes only in the last window', () => {
  const xml = `<hierarchy>
    <EarlierWindow text="OK"/>
    <android.widget.FrameLayout class="android.widget.FrameLayout">
      <android.widget.TextView class="android.widget.TextView" text="OK" displayed="true"/>
      <android.widget.Button class="android.widget.Button" text="OK" clickable="true" enabled="true" displayed="true"/>
      <android.widget.Button class="android.widget.Button" text="OK" clickable="true" enabled="true" displayed="true"/>
      <android.widget.Button class="android.widget.Button" text="Cancel" clickable="true" enabled="true" displayed="true"/>
    </android.widget.FrameLayout>
  </hierarchy>`;
  const buttons = generateAllElementLocators(xml, true, 'uiautomator2').filter(
    (element) => element.tagName === 'android.widget.Button' && element.text === 'OK',
  );
  expect(buttons.map((button) => button.locators['-android uiautomator'])).toEqual([
    `new UiSelector().text("OK").instance(1)`,
    `new UiSelector().text("OK").instance(2)`,
  ]);
});
