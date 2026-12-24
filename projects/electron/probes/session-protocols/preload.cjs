'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function probeNodeFsBlocked() {
  try {
    // Under sandbox: true, Node built-in modules such as node:fs must not be loadable.
    require('node:fs');
    return false;
  } catch {
    return true;
  }
}

const preloadSnapshot = Object.freeze({
  preloadFormat: 'cjs',
  processSandboxed: Boolean(typeof process !== 'undefined' && process.sandboxed),
  nodeFsBlocked: probeNodeFsBlocked(),
  hasContextBridge: typeof contextBridge === 'object' && contextBridge !== null,
  hasIpcRenderer: typeof ipcRenderer === 'object' && ipcRenderer !== null,
});

contextBridge.exposeInMainWorld(
  '__probeBridge',
  Object.freeze({
    getPreloadInfo() {
      return preloadSnapshot;
    },
    invoke(channel, payload) {
      const allowedChannels = new Set([
        'probe:auth-ping',
        'probe:register-frame-epoch',
        'probe:workbench-revoke-frame',
        'probe:stage-result',
      ]);
      if (!allowedChannels.has(channel)) {
        return Promise.reject(new Error(`Blocked IPC channel: ${String(channel)}`));
      }
      return ipcRenderer.invoke(channel, payload);
    },
    onMainEvent(channel, listener) {
      const allowedEvents = new Set(['probe:frame-revoked', 'probe:run-command']);
      if (!allowedEvents.has(channel) || typeof listener !== 'function') {
        throw new Error(`Blocked IPC event channel: ${String(channel)}`);
      }
      const wrapped = (_event, data) => {
        listener(data);
      };
      ipcRenderer.on(channel, wrapped);
      return () => {
        ipcRenderer.removeListener(channel, wrapped);
      };
    },
  }),
);
