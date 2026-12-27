/* CineGrade MV3 Service Worker (stateless — persists everything in chrome.storage). */
importScripts('../shared/config.js');

const { STORAGE_KEY, DEFAULT_STATE } = globalThis.CINEGRADE_CONFIG;

async function getState() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return data[STORAGE_KEY] || null;
}

function extractHost(url) {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

function isEnabledForHost(state, host) {
  if (!state) return false;
  if (host && state.profilesByHost && state.profilesByHost[host]) {
    return Boolean(state.profilesByHost[host].enabled);
  }
  return Boolean(state.enabled);
}

async function setBadgeForTab(state, tab) {
  if (!state) return;
  const host = extractHost(tab?.url || '');
  const on = isEnabledForHost(state, host);
  const text = on ? 'ON' : '';
  const color = on ? '#d97706' : '#475569';
  const opts = tab?.id ? { text, tabId: tab.id } : { text };
  try {
    await chrome.action.setBadgeText(opts);
    await chrome.action.setBadgeBackgroundColor(tab?.id ? { color, tabId: tab.id } : { color });
  } catch {
    // Tab may have closed before badge update
  }
}

async function refreshActiveTabBadge(state) {
  const s = state || (await getState());
  if (!s) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await setBadgeForTab(s, tab);
    else await setBadgeForTab(s, null);
  } catch {
    await setBadgeForTab(s, null);
  }
}

async function sendToast(tabId, text) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'CINEGRADE_TOAST', text });
  } catch {
    // Content script not present on chrome:// pages
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await getState();
  if (!existing && details.reason === 'install') {
    const initial = structuredClone(DEFAULT_STATE);
    await chrome.storage.local.set({ [STORAGE_KEY]: initial });
    await refreshActiveTabBadge(initial);
  } else if (existing) {
    await refreshActiveTabBadge(existing);
  }
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
  await refreshActiveTabBadge(changes[STORAGE_KEY].newValue);
});

chrome.tabs.onActivated.addListener(async () => {
  await refreshActiveTabBadge();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' && !changeInfo.url) return;
  const s = await getState();
  if (s) await setBadgeForTab(s, tab);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'CINEGRADE_GET_TAB_HOST') {
    let host = '';
    try {
      const rawUrl = sender?.tab?.url || '';
      host = rawUrl ? new URL(rawUrl).hostname.replace(/^www\./, '') : '';
    } catch {
      host = '';
    }
    sendResponse({ host });
    return false;
  }
  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  if (command === 'open-side-panel') {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch (err) {
      console.error('CineGrade sidePanel.open failed:', err);
    }
    return;
  }

  const state = await getState();
  if (!state) return;

  let host = '';
  try {
    host = tab.url ? new URL(tab.url).hostname.replace(/^www\./, '') : '';
  } catch {
    host = '';
  }

  if (command === 'toggle-grade') {
    if (host && state.profilesByHost && state.profilesByHost[host]) {
      const next = !state.profilesByHost[host].enabled;
      state.profilesByHost[host].enabled = next;
      await chrome.storage.local.set({ [STORAGE_KEY]: state });
      await sendToast(tab.id, next ? `CineGrade ON (${host})` : `CineGrade OFF (${host})`);
    } else {
      state.enabled = !state.enabled;
      await chrome.storage.local.set({ [STORAGE_KEY]: state });
      await sendToast(tab.id, state.enabled ? 'CineGrade ON' : 'CineGrade OFF');
    }
  } else if (command === 'toggle-compare') {
    const targetParams =
      host && state.profilesByHost && state.profilesByHost[host]
        ? state.profilesByHost[host].params
        : state.params;
    targetParams.compareEnabled = !targetParams.compareEnabled;
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
    await sendToast(tab.id, targetParams.compareEnabled ? 'A/B Compare ON' : 'A/B Compare OFF');
  }
});
