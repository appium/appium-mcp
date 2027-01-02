// Both transport faults must look identical to the agent.
const unknown = /^Confirmed 0\/1 actions\. Tap outcome unknown\..* Transport interrupted\. Request a full snapshot\.$/;
export const recoveryErrors = {
  lost: unknown,
  dropped: unknown,
  read: 'Temporary snapshot failure. No action was taken.',
  tap: 'Tap rejected before dispatch. No action was taken. The snapshot is stale.',
};
