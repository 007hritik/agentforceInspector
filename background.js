// background.js — Service worker: session caching and icon click handler
// Caches sessions per instance domain to support multiple Salesforce orgs.

// Map of domain → session info (supports multiple orgs)
let sessionsByDomain = {};
// The session from the tab that most recently launched the extension
let activeSession = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SESSION_INFO' || message.type === 'URL_CHANGED') {
    const data = message.data;
    if (data && data.instanceUrl) {
      const domain = extractDomain(data.instanceUrl);
      sessionsByDomain[domain] = data;
    }
    // Also set as the latest active session
    activeSession = data;
    chrome.storage.session.set({ sfSessions: sessionsByDomain, sfActiveSession: data });

    if (message.type === 'URL_CHANGED') {
      chrome.runtime.sendMessage({ type: 'SF_URL_CHANGED', data }).catch(() => {});
    }
    return false;
  }

  if (message.type === 'GET_CACHED_SESSION') {
    // If caller specifies a domain, return that domain's session
    const requestedDomain = message.domain;
    if (requestedDomain && sessionsByDomain[requestedDomain]) {
      sendResponse(sessionsByDomain[requestedDomain]);
      return false;
    }
    // Otherwise return the most recent active session
    if (activeSession) {
      sendResponse(activeSession);
      return false;
    }
    chrome.storage.session.get(['sfActiveSession', 'sfSessions'], (result) => {
      if (result.sfSessions) sessionsByDomain = result.sfSessions;
      sendResponse(result.sfActiveSession || null);
    });
    return true;
  }

  if (message.type === 'GET_SESSION_FOR_DOMAIN') {
    const domain = message.domain;
    if (domain && sessionsByDomain[domain]) {
      sendResponse(sessionsByDomain[domain]);
      return false;
    }
    chrome.storage.session.get('sfSessions', (result) => {
      if (result.sfSessions) sessionsByDomain = result.sfSessions;
      sendResponse((result.sfSessions && result.sfSessions[domain]) || null);
    });
    return true;
  }

  if (message.type === 'GET_SESSION_VIA_COOKIES') {
    const url = message.url;
    getCookieSession(url).then((session) => {
      sendResponse(session);
    });
    return true;
  }
});

function extractDomain(url) {
  try { return new URL(url).hostname; } catch (_) { return url; }
}

async function getCookieSession(url) {
  try {
    const cookie = await chrome.cookies.get({ url, name: 'sid' });
    if (cookie && cookie.value) {
      return { sessionId: cookie.value };
    }
  } catch (e) {
    // Cookie API not available
  }
  return null;
}

// On extension icon click: capture session from active tab and open new tab
chrome.action.onClicked.addListener(async (tab) => {
  let messagingSessionId = null;
  let instanceUrl = null;

  // Try to get session info from the content script on the active tab
  try {
    const info = await chrome.tabs.sendMessage(tab.id, { type: 'GET_SESSION_INFO' });
    if (info && info.sessionId) {
      // Cache by domain
      if (info.instanceUrl) {
        const domain = extractDomain(info.instanceUrl);
        sessionsByDomain[domain] = info;
        instanceUrl = info.instanceUrl;
      }
      activeSession = info;
      chrome.storage.session.set({ sfSessions: sessionsByDomain, sfActiveSession: info });
      messagingSessionId = info.messagingSessionId;
    }
  } catch (_) {
    // Content script not injected (not a Salesforce page)
  }

  // Fallback: try to extract from the URL directly
  if (!messagingSessionId && tab.url) {
    const match = tab.url.match(/\/lightning\/r\/MessagingSession\/([a-zA-Z0-9]{15,18})/);
    if (match) {
      messagingSessionId = match[1];
    }
  }

  // Open the extension page in a new tab, passing instance URL so popup targets the right org
  const extUrl = chrome.runtime.getURL('popup/popup.html');
  const params = new URLSearchParams();
  if (messagingSessionId) params.set('sessionId', messagingSessionId);
  if (instanceUrl) params.set('instanceUrl', instanceUrl);
  const qs = params.toString();
  chrome.tabs.create({ url: extUrl + (qs ? '?' + qs : '') });
});
