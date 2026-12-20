// A local selection is consumed by one embedded session creation.
let selectedLocalDevice: SelectedLocalDevice | null = null;

export class SelectedLocalDevice {
  constructor(
    readonly udid: string,
    readonly platform: 'android' | 'ios',
    readonly type: 'simulator' | 'real' | null,
    readonly info: {name: string; platform?: string},
  ) {}
}

export function getSelectedLocalDevice(): SelectedLocalDevice | null {
  return selectedLocalDevice;
}

export function clearSelectedDevice(): void {
  selectedLocalDevice = null;
}

export function selectLocalDevice(device: SelectedLocalDevice): SelectedLocalDevice {
  selectedLocalDevice = device;
  return device;
}
