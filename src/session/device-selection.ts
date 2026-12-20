// Store selected local device globally
let selectedLocalDevice: SelectedLocalDevice | null = null;

export class SelectedLocalDevice {
  /**
   * Represents a selected local device for session creation.
   * This is used to store the user's device selection from the select_device tool.
   */
  private _udid: string | null;
  private _platform: 'android' | 'ios' | null;
  private _type: 'simulator' | 'real' | null;
  private _info: any;

  constructor(udid: string | null, platform: 'android' | 'ios' | null, type: 'simulator' | 'real' | null, info: any) {
    this._udid = udid;
    this._platform = platform;
    this._type = type;
    this._info = info;
  }

  get udid(): string | null {
    return this._udid;
  }

  get platform(): 'android' | 'ios' | null {
    return this._platform;
  }

  get type(): 'simulator' | 'real' | null {
    return this._type;
  }

  get info(): any {
    return this._info;
  }
}

/**
 * @returns The currently selected local device, or null if no device is selected.
 */
export function getSelectedLocalDevice(): SelectedLocalDevice | null {
  return selectedLocalDevice;
}

/**
 * @returns
 */
export function clearSelectedDevice(): void {
  selectedLocalDevice = null;
}

export function selectLocalDevice(device: SelectedLocalDevice): SelectedLocalDevice {
  selectedLocalDevice = device;
  return device;
}
