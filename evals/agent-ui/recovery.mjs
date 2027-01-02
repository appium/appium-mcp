// Only these evaluation-only errors are emitted before reaching the driver.
export const recoveryErrors = {
  read: 'Temporary snapshot failure. No action was taken.',
  tap: 'Tap rejected before dispatch. No action was taken. The snapshot is stale.',
};
