const extIdEl = document.getElementById('ext-id');
const outputEl = document.getElementById('output');

if (extIdEl) {
  extIdEl.textContent = `Extension ID: ${chrome.runtime.id}`;
}

function render(value) {
  if (outputEl) {
    outputEl.textContent = JSON.stringify(value, null, 2);
  }
}

async function runAction(action) {
  render({ status: 'running', action });
  const res = await chrome.runtime.sendMessage({ action });
  render(res);
  return res;
}

document.getElementById('btn-ping')?.addEventListener('click', () => {
  void runAction('ping');
});

document.getElementById('btn-concurrent')?.addEventListener('click', () => {
  void runAction('concurrent');
});

document.getElementById('btn-large')?.addEventListener('click', () => {
  void runAction('large');
});

document.getElementById('btn-not-running')?.addEventListener('click', () => {
  void runAction('app_not_running');
});

document.getElementById('btn-all')?.addEventListener('click', async () => {
  render({ status: 'running', suite: 'connected_all' });
  const ping = await chrome.runtime.sendMessage({ action: 'ping' });
  const concurrent = await chrome.runtime.sendMessage({ action: 'concurrent' });
  const large = await chrome.runtime.sendMessage({ action: 'large' });
  render({
    allPassed: Boolean(ping?.ok && concurrent?.ok && large?.ok),
    extensionId: chrome.runtime.id,
    ping,
    concurrent,
    large,
  });
});
