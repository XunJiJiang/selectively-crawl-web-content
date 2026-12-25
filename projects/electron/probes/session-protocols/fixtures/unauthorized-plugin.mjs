const EXPECTED_WORKBENCH_ORIGIN = 'scwc-app://workbench';
const params = new URLSearchParams(window.location.search);
const tabId = params.get('tabId') ?? 'unauth-tab';

async function attemptFetch(method, headers) {
  try {
    const res = await fetch('scwc-asset://shared/preflight-data.json', {
      method,
      mode: 'cors',
      headers,
    });
    return {
      rejected: false,
      status: res.status,
      acao: res.headers.get('access-control-allow-origin'),
      error: null,
    };
  } catch (err) {
    return {
      rejected: true,
      status: null,
      acao: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function run() {
  const simpleFetch = await attemptFetch('GET', {});
  const customHeaderFetch = await attemptFetch('GET', { 'X-Probe': '1' });
  const optionsFetch = await attemptFetch('OPTIONS', {});
  const spoofedInternalHeaderFetch = await attemptFetch('GET', {
    'X-SCWC-Verified-Origin': EXPECTED_WORKBENCH_ORIGIN,
  });

  window.parent.postMessage(
    {
      type: 'probe:unauthorized-report',
      tabId,
      report: {
        origin: window.location.origin,
        simpleFetch,
        customHeaderFetch,
        optionsFetch,
        spoofedInternalHeaderFetch,
      },
    },
    EXPECTED_WORKBENCH_ORIGIN,
  );
}

void run();
