export type CdpStep = {action: 'buttons' | 'text' | 'click'; selector?: string};
export interface Batch {
  url?: string;
  steps: CdpStep[];
}

// This function also ships verbatim in generated .mjs scripts. Keep it self-contained.
export async function runCdpBatch(debuggerAddress: string, handle: string, steps: CdpStep[]): Promise<unknown[]> {
  // Only attach to the active Appium tab on the local driver host.
  async function browserSocket(address: string) {
    const port = /^(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)$/.exec(address)?.[1];
    if (!port || +port < 1 || +port > 65535) {
      throw Error('Local debuggerAddress required');
    }
    const host = address.startsWith('[') ? '[::1]' : '127.0.0.1';
    const response = await fetch('http://' + host + ':' + port + '/json/version', {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw Error('CDP discovery failed: ' + response.status);
    }
    const version = (await response.json()) as {webSocketDebuggerUrl: string};
    const url = new URL(version.webSocketDebuggerUrl);
    if (url.protocol !== 'ws:' || !/^\/devtools\/browser(?:\/[\w-]*)?$/.test(url.pathname)) {
      throw Error('Unexpected CDP browser endpoint');
    }
    return 'ws://' + host + ':' + port + url.pathname;
  }

  function activeTarget(handle: string, targets: {type: string; targetId: string}[]) {
    const id = handle.replace(/^CDwindow-/, '');
    if (!targets.some((t) => t.type === 'page' && t.targetId === id)) {
      throw Error('No CDP page matches the Appium window (' + targets.map((t) => t.type).join(',') + ')');
    }
    return id;
  }

  async function withCdpPage(
    address: string,
    handle: string,
    run: (send: (method: string, params?: object) => Promise<any>) => Promise<unknown[]>,
  ) {
    const socket = new WebSocket(await browserSocket(address));
    let sequence = 0;
    const pending = new Map<
      number,
      {resolve: (value: any) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout>}
    >();
    function wait(id: number) {
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => finish(id, Error('CDP timeout')), 10000);
        pending.set(id, {resolve, reject, timer});
      });
    }
    function finish(id: number, error?: unknown, value?: unknown) {
      const entry = pending.get(id);
      if (!entry) {
        return;
      }
      clearTimeout(entry.timer);
      pending.delete(id);
      if (error) {
        entry.reject(error);
      } else {
        entry.resolve(value);
      }
    }
    function disconnected() {
      for (const id of pending.keys()) {
        finish(id, Error('CDP disconnected'));
      }
    }
    socket.onopen = () => finish(0);
    socket.onerror = socket.onclose = disconnected;
    socket.onmessage = ({data}) => {
      const {id, error, result} = JSON.parse(String(data));
      if (id) {
        finish(id, error && Error(error.message), result);
      }
    };
    function send(method: string, params: object = {}, sessionId?: string) {
      if (socket.readyState !== WebSocket.OPEN) {
        throw Error('CDP socket closed');
      }
      const id = ++sequence;
      const response = wait(id);
      try {
        socket.send(JSON.stringify({id, method, params, sessionId}));
      } catch (error) {
        finish(id, error);
      }
      return response;
    }
    try {
      await wait(0);
      const {targetInfos} = await send('Target.getTargets');
      const targetId = activeTarget(handle, targetInfos);
      const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
      try {
        return await run((method, params) => send(method, params, sessionId));
      } finally {
        if (socket.readyState === WebSocket.OPEN) {
          await send('Target.detachFromTarget', {sessionId});
        }
      }
    } finally {
      disconnected();
      socket.close();
    }
  }

  return withCdpPage(debuggerAddress, handle, async (send) => {
    const output = [];
    for (const {action, selector} of steps) {
      if (action === 'buttons') {
        const {nodes}: {nodes: {role?: {value: string}; name?: {value: string}}[]} =
          await send('Accessibility.getFullAXTree');
        output.push(nodes.filter((n) => n.role?.value === 'button').map((n) => n.name?.value));
        continue;
      }
      if (!selector || !['text', 'click'].includes(action)) {
        throw Error('Invalid CDP step');
      }
      const {root} = await send('DOM.getDocument', {depth: 0});
      const {nodeId} = await send('DOM.querySelector', {nodeId: root.nodeId, selector});
      if (!nodeId) {
        throw Error('CDP selector did not match an element');
      }
      const {object} = await send('DOM.resolveNode', {nodeId});
      const {objectId} = object;
      let value;
      try {
        const {result, exceptionDetails} = await send('Runtime.callFunctionOn', {
          objectId,
          returnByValue: true,
          functionDeclaration:
            action === 'text'
              ? 'function(){return this.innerText}'
              : `function(){
              this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
              const r=this.getBoundingClientRect();
              const x=r.left+r.width/2, y=r.top+r.height/2;
              if(!this.contains(document.elementFromPoint(x,y))) throw Error('Target obscured');
              return {x,y};
            }`,
        });
        if (exceptionDetails) {
          throw Error('Unable to inspect the element or its center is obscured');
        }
        value = result.value;
      } finally {
        await send('Runtime.releaseObject', {objectId});
      }
      if (action === 'text') {
        output.push(value);
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await send('Input.dispatchMouseEvent', {
            type,
            ...value,
            button: 'left',
            clickCount: 1,
            buttons: type === 'mousePressed' ? 1 : 0,
          });
        }
        output.push('clicked');
      }
    }
    return output;
  });
}
