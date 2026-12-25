import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import type {SessionInfo} from '../session-store.js';
import {readWebElementId} from '../tools/tool-response.js';

// Return elements through WebDriver's normal serialization. Never install observers,
// assign page IDs, or read form values. Only the server sees the protocol IDs.
const sampleScript = `
const rows = [];
const seen = new Set();
for (const el of document.querySelectorAll('body [id],button,a[href],input,select,textarea,[role],[aria-live],h1,h2,p')) {
  if (!el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') continue;
  if (el.closest('textarea, [contenteditable], [hidden]')) continue;
  const tag = el.localName;
  const control = el.matches('button,a,input,select,[role],[aria-live]');
  if (!control && el.childElementCount && !el.id) continue;
  if (rows.length === 32) return {rows, truncated:true};
  const id = el.id && el.id.length <= 64 ? '#' + CSS.escape(el.id) : '';
  const key = id && !seen.has(id) ? id : '@' + rows.length;
  seen.add(key);
  // A parent role or live region can include a nested editor's current text.
  const skipText = tag === 'select' || (!control && el.childElementCount) ||
    el.querySelector('input,select,textarea,[contenteditable]');
  const label = el.getAttribute('aria-label') || (skipText ? '' : el.innerText || '');
  const state = [tag, label.trim().replace(/\\s+/g, ' ').slice(0, 80)];
  if (el.matches(':disabled,[aria-disabled="true"]')) state.push('disabled');
  if (el.matches(':checked,[aria-checked="true"]')) state.push('checked');
  rows.push({key, state, element:el});
}
return {rows, truncated:false};`;

const sample = z.object({
  rows: z
    .array(
      z.object({
        key: z.string().max(512),
        state: z.array(z.string().max(80)).max(4),
        element: z.unknown().transform(readWebElementId),
      }),
    )
    .max(32),
  truncated: z.boolean(),
});
type Frame = z.infer<typeof sample> & {time: number};

function delta(before: Frame, after: Frame) {
  const previous = new Map(before.rows.map((row) => [row.key, row]));
  const changed = [];
  const replaced = [];
  for (const row of after.rows) {
    const old = previous.get(row.key);
    if (!old || JSON.stringify(old.state) !== JSON.stringify(row.state)) {
      changed.push([row.key, ...row.state]);
    }
    // Positional keys may refer to a different control after an insertion.
    if (row.key.startsWith('#') && old?.element && row.element && old.element !== row.element) {
      replaced.push(row.key);
    }
    previous.delete(row.key);
  }
  const order = after.rows.map((row) => row.key);
  return {
    afterMs: Math.round(after.time - before.time),
    changed: changed.length ? changed : undefined,
    removed: previous.size ? [...previous.keys()] : undefined,
    replaced: replaced.length ? replaced : undefined,
    order: order.some((key, i) => key !== before.rows[i]?.key) ? order : undefined,
  };
}

export class WebviewTimeline {
  private history = new WeakMap<SessionInfo, {context: string; frames: Frame[]}>();

  clear(session: SessionInfo) {
    this.history.delete(session);
  }

  async capture(session: SessionInfo, mode: 'start' | 'mark' | 'diff', isCurrent: () => boolean) {
    const commands = adapterFor(session.driver);
    const previous = this.history.get(session);
    if (mode === 'start') {
      this.clear(session);
    }
    const context = await commands.getCurrentContext();
    if (
      !context.startsWith('WEBVIEW') ||
      (mode !== 'start' && previous && previous.context !== context) ||
      !isCurrent()
    ) {
      this.clear(session);
      throw new Error('Start a new timeline in the active WebView.');
    }
    const result = sample.parse(await commands.execute(sampleScript, []));
    const frame = {...result, time: performance.now()};
    if ((await commands.getCurrentContext()) !== context || !isCurrent()) {
      this.clear(session);
      throw new Error('Session, screen or WebView changed.');
    }
    const frames = mode === 'start' ? [] : (previous?.frames ?? []);
    if (mode !== 'diff') {
      this.history.set(session, {context, frames: [...frames.slice(-1), frame]});
      return {saved: mode};
    }
    const [first, ...rest] = [...frames, frame];
    return {
      rows: first.rows.map(({key, state}) => [key, ...state]),
      changes: rest.map((next, i) => delta(frames[i], next)),
      truncated: [first, ...rest].some((f) => f.truncated) || undefined,
    };
  }
}
