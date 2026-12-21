import {readFile} from 'node:fs/promises';
import path from 'node:path';

import type {FastMCP} from 'fastmcp';
import {z} from 'zod';

import {log} from './logger.js';
import {resolveAppiumResourcesPath} from './paths.js';
import {textResult} from './tool-response.js';

type Platform = 'android' | 'ios';
type Driver = 'uiautomator2' | 'espresso' | 'xcuitest';
type Mode = 'setup' | 'troubleshoot';
type OptionalSkill = 'ffmpeg' | 'bundletool';
type ToolDef = Parameters<FastMCP['addTool']>[0];

const ROOT = resolveAppiumResourcesPath('submodules', 'appium-skills');
const AGENTS_PATH = path.join(ROOT, 'AGENTS.md');

const ANDROID_CONTEXT = [
  'contexts/platform/android/profile.md',
  'contexts/tools/appium/setup-basics.md',
  'contexts/platform/android/emulator-setup.md',
];
const SETUP_SKILLS: Record<Platform, Partial<Record<Driver, string[]>>> = {
  android: {
    uiautomator2: ['skills/setup/drivers/setup-uiautomator2/SKILL.md', ...ANDROID_CONTEXT],
    espresso: ['skills/setup/drivers/setup-espresso/SKILL.md', ...ANDROID_CONTEXT],
  },
  ios: {
    xcuitest: [
      'skills/setup/drivers/setup-xcuitest/SKILL.md',
      'contexts/platform/macos/profile.md',
      'contexts/tools/appium/setup/profiles/xcuitest.md',
      'contexts/tools/appium/setup-basics.md',
      'contexts/platform/macos/xcode-prereqs.md',
    ],
  },
};

export const appiumSkillsTool: ToolDef = {
  name: 'appium_skills',
  description: `Return ordered Appium setup or troubleshooting skills from the vendored appium/skills repository.
      Use this before preparing a LOCAL Appium environment or diagnosing local prerequisite issues.`,
  parameters: z.object({
    platform: z.enum(['android', 'ios']).describe('Target local platform.'),
    driver: z.enum(['uiautomator2', 'espresso', 'xcuitest']).describe('Target Appium automation driver.'),
    mode: z
      .enum(['setup', 'troubleshoot'])
      .optional()
      .default('setup')
      .describe('Whether to prepare an environment or troubleshoot an existing failure.'),
    realDevice: z
      .boolean()
      .optional()
      .default(false)
      .describe('For ios + xcuitest only: true for a physical device, false for simulator setup.'),
    includeOptional: z
      .array(z.enum(['ffmpeg', 'bundletool']))
      .optional()
      .default([])
      .describe('Optional setup guides to include when explicitly requested.'),
  }),
  annotations: {
    readOnlyHint: true,
    openWorldHint: false,
  },
  execute: async (rawArgs: any): Promise<any> => {
    const parsed = (rawArgs ?? {}) as Partial<{
      platform: Platform;
      driver: Driver;
      mode: Mode;
      realDevice: boolean;
      includeOptional: OptionalSkill[];
    }>;
    const args = {
      platform: parsed.platform as Platform,
      driver: parsed.driver as Driver,
      mode: parsed.mode ?? 'setup',
      realDevice: parsed.realDevice ?? false,
      includeOptional: Array.isArray(parsed.includeOptional) ? parsed.includeOptional : [],
    };
    const {skillPaths, ignoredOptional} = getSkillPaths(args);

    log.info(`Loading Appium skills for ${args.platform}/${args.driver} (${args.mode}) from ${ROOT}`);

    const agentsMarkdown = await readMarkdown(AGENTS_PATH);
    const skillContents = await Promise.all(
      skillPaths.map(async (skillName) => ({
        name: skillName,
        markdown: await readMarkdown(path.join(ROOT, skillName)),
      })),
    );

    const lines = [
      `Appium skills for ${args.platform}/${args.driver}`,
      `Mode: ${args.mode}`,
      `Real device: ${args.realDevice ? 'yes' : 'no'}`,
      '',
      'Recommended skill order:',
      ...skillPaths.map((skillName, index) => `${index + 1}. ${skillName}`),
    ];

    if (ignoredOptional.length) {
      lines.push('', `Ignored optional skills: ${ignoredOptional.join(', ')}`);
    }

    lines.push('', 'Source files:', '- AGENTS.md');
    lines.push(...skillPaths.map((skillName) => `- ${skillName}`));

    lines.push('', '--- AGENTS.md ---', agentsMarkdown.trim());
    for (const skill of skillContents) {
      lines.push('', `--- ${skill.name} ---`, skill.markdown.trim());
    }

    return textResult(lines.join('\n'));
  },
};

/**
 * Get the list of skill paths to return based on the input arguments,
 * and determine which optional skills were ignored.
 * @param args
 * @returns
 */
function getSkillPaths(args: {
  platform: Platform;
  driver: Driver;
  mode: Mode;
  realDevice: boolean;
  includeOptional: OptionalSkill[];
}): {skillPaths: string[]; ignoredOptional: OptionalSkill[]} {
  const {platform, driver, mode, realDevice, includeOptional} = args;

  if (realDevice && platform !== 'ios') {
    throw new Error('realDevice=true is only supported for ios targets');
  }

  const baseSkills = SETUP_SKILLS[platform][driver];
  if (!baseSkills) {
    throw new Error(
      platform === 'android'
        ? 'xcuitest is only valid for iOS local environments'
        : 'Only xcuitest is valid for iOS local environments',
    );
  }

  const skillPaths = [...baseSkills];
  if (realDevice) {
    skillPaths.push(
      'skills/configuration/xcuitest-real-device-config/SKILL.md',
      'contexts/tools/appium/real-device/xcuitest-readiness.md',
      'contexts/tools/appium/real-device/references/real-device-procedure.md',
      'contexts/tools/appium/real-device/references/wda-runtime.md',
    );
  }
  if (mode === 'troubleshoot') {
    skillPaths.push(
      'skills/troubleshooting/appium-troubleshooting/SKILL.md',
      `contexts/tools/appium/troubleshooting/profiles/${driver}.md`,
    );
  }

  const ignoredOptional: OptionalSkill[] = [];
  for (const optional of includeOptional) {
    if (optional === 'ffmpeg') {
      skillPaths.push('contexts/tools/ffmpeg/setup.md');
      continue;
    }
    if (optional === 'bundletool' && platform === 'android') {
      skillPaths.push('contexts/platform/android/bundletool.md');
      continue;
    }
    ignoredOptional.push(optional);
  }

  return {skillPaths, ignoredOptional};
}

async function readMarkdown(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    throw new Error(
      `Failed to load ${path.relative(ROOT, filePath)}. Ensure the appium-skills submodule is initialized.`,
    );
  }
}
