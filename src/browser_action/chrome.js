export function loadLocalMetrics() {
  return new Promise((resolve, _reject) => {
    chrome.tabs.query({active: true, currentWindow: true}, tabs => {
      if (!tabs || !tabs[0]) {
        resolve({error: 'No active tab found'});
        return;
      }

      const thisTab = tabs[0];

      // Retrieve the stored latest metrics
      if (thisTab.url) {
        const key = `metrics:${thisTab.id}`;
        const loadedInBackgroundKey = thisTab.id.toString();

        chrome.storage.local.get([loadedInBackgroundKey, key], result => {
          const tabLoadedInBackground = result[loadedInBackgroundKey] || false;
          // The record must be of the page the tab shows now, not of one it showed before.
          const record = result[key] && result[key].url === thisTab.url ? result[key] : null;

          if (record && record.type === 'error') {
            resolve({error: String(record.message || 'Unknown error')});
          } else if (record && record.metrics) {
            resolve({
              metrics: record.metrics,
              background: tabLoadedInBackground
            });
          } else {
            resolve({error: 'No metrics stored for this page yet'});
          }
        });
      } else {
        resolve({error: 'Active tab has no URL'});
      }
    });
  });
}

export function getOptions() {
  return new Promise(resolve => {
    chrome.storage.sync.get({preferPhoneField: false}, resolve);
  });
}

export function getURL() {
  return new Promise((resolve, _reject) => {
    chrome.tabs.query({active: true, currentWindow: true}, tabs => {
      if (!tabs || !tabs[0] || !tabs[0].url) {
        resolve('');
        return;
      }
      resolve(tabs[0].url);
    });
  });
}
