import {AsyncLocalStorage} from 'node:async_hooks';

import type {DriverAdapter, DriverInstance} from './types.js';

// Key by the individual MCP call, never by a process-wide "current" session.
type Scope = {driver: DriverInstance; adapter: DriverAdapter};
const requested = new WeakMap<object, Scope>();
const active = new AsyncLocalStorage<Scope>();

export function useToolAdapter(call: object, driver: DriverInstance, adapter: DriverAdapter) {
  requested.set(call, {driver, adapter});
}

export function runWithToolAdapter<T>(call: object, execute: () => T): T {
  const scope = requested.get(call);
  if (!scope) {
    return execute();
  }
  requested.delete(call);
  return active.run(scope, execute);
}

export function toolAdapter(driver: DriverInstance) {
  const scope = active.getStore();
  return scope?.driver === driver ? scope.adapter : undefined;
}
