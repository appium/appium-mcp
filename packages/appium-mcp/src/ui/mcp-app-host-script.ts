/** Embedded in each MCP App so every frame owns its pending requests. */
export const MCP_APP_HOST_SCRIPT = String.raw`
function connectToHost(onToolResult) {
  let nextRequestId = 1;
  const pendingRequests = new Map();

  function sendRequest(method, params) {
    const id = nextRequestId++;
    window.parent.postMessage({jsonrpc: '2.0', id, method, params}, '*');
    return new Promise((resolve, reject) => pendingRequests.set(id, {resolve, reject}));
  }

  function sendNotification(method, params) {
    window.parent.postMessage({jsonrpc: '2.0', method, params}, '*');
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;

    const pending = pendingRequests.get(message.id);
    if (pending) {
      pendingRequests.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || 'MCP App request failed'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method === 'ui/notifications/tool-result') {
      onToolResult(message.params);
    }
  });

  return {sendRequest, sendNotification};
}
`;
