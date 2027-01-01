import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {createUIResource, createAppListUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {stringifyToolJson} from '../../utils/secret-masking.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export function listAppsFromDevice(driver: DriverInstance, applicationType?: 'User' | 'System') {
  return adapterFor(driver).listApps(applicationType);
}

export async function list(
  driver: DriverInstance,
  applicationType?: 'User' | 'System',
  sessionId?: string,
): Promise<ContentResult> {
  try {
    const apps = await listAppsFromDevice(driver, applicationType ?? 'User');
    const textResponse = textResult(`Installed apps: ${stringifyToolJson(apps, 2)}`);
    return addUIResourceToResponse(textResponse, () =>
      createUIResource(
        `ui://appium-mcp/app-list/${Date.now()}`,
        createAppListUI(apps, sessionId ?? driver.sessionId ?? undefined),
      ),
    );
  } catch (err: unknown) {
    return errorResult(`Failed to list apps. err: ${toolErrorMessage(err)}`);
  }
}
