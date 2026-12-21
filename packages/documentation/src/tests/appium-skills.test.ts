import assert from 'node:assert/strict';
import {describe, test} from 'node:test';

import {appiumSkillsTool} from '../appium-skills.js';

async function runTool(args: any): Promise<string> {
  const result = await (appiumSkillsTool.execute as any)(args, {});
  return result.content[0].text as string;
}

void describe('appium_skills tool contract', () => {
  void test('returns Android UiAutomator2 setup skills', async () => {
    const text = await runTool({
      platform: 'android',
      driver: 'uiautomator2',
      mode: 'setup',
    });

    assert.match(text, /Appium skills for android\/uiautomator2/);
    assert.match(text, /Recommended skill order:/);
    assert.ok(text.includes('skills/setup/drivers/setup-uiautomator2/SKILL.md'));
    assert.ok(text.includes('contexts/platform/android/profile.md'));
    assert.ok(!text.includes('--- contexts/tools/ffmpeg/setup.md ---'));
  });

  for (const driver of ['uiautomator2', 'espresso', 'xcuitest']) {
    void test(`loads ${driver} troubleshooting and optional guides`, async () => {
      const ios = driver === 'xcuitest';
      const text = await runTool({
        platform: ios ? 'ios' : 'android',
        driver,
        mode: 'troubleshoot',
        realDevice: ios,
        includeOptional: ['ffmpeg', 'bundletool'],
      });
      assert.ok(text.includes(`--- contexts/tools/appium/troubleshooting/profiles/${driver}.md ---`));
      assert.ok(text.includes('--- contexts/tools/ffmpeg/setup.md ---'));
      assert.equal(text.includes('--- contexts/platform/android/bundletool.md ---'), !ios);
      assert.equal(text.includes('--- skills/configuration/xcuitest-real-device-config/SKILL.md ---'), ios);
    });
  }

  void test('rejects mismatched platform and driver', async () => {
    await assert.rejects(runTool({platform: 'android', driver: 'xcuitest'}), /only valid for iOS/);
  });
});
