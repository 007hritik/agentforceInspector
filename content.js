// content.js — Injected into Salesforce pages to extract session info

(function () {
  'use strict';

  function getSessionId() {
    const match = document.cookie.match(/(^|;\s*)sid=([^;]+)/);
    return match ? match[2] : null;
  }

  function getInstanceUrl() {
    const origin = window.location.origin;
    if (origin.includes('.lightning.force.com')) {
      const orgName = origin.split('.lightning.force.com')[0].replace('https://', '');
      return `https://${orgName}.my.salesforce.com`;
    }
    return origin;
  }

  function getMessagingSessionIdFromUrl() {
    const match = window.location.pathname.match(
      /\/lightning\/r\/MessagingSession\/([a-zA-Z0-9]{15,18})/
    );
    return match ? match[1] : null;
  }

  function getSessionInfo() {
    return {
      sessionId: getSessionId(),
      instanceUrl: getInstanceUrl(),
      messagingSessionId: getMessagingSessionIdFromUrl(),
      currentUrl: window.location.href,
      timestamp: Date.now()
    };
  }

  // Respond to requests from popup/panel/background
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.type === 'GET_SESSION_INFO') {
      sendResponse(getSessionInfo());
    }
    return true;
  });

  // Push session info on page load
  const info = getSessionInfo();
  if (info.sessionId) {
    chrome.runtime.sendMessage({ type: 'SESSION_INFO', data: info });
  }

  // SPA navigation detection — Lightning uses pushState/replaceState
  let lastUrl = window.location.href;

  function checkUrlChange() {
    const currentUrl = window.location.href;
    if (currentUrl !== lastUrl) {
      lastUrl = currentUrl;
      const updatedInfo = getSessionInfo();
      chrome.runtime.sendMessage({ type: 'URL_CHANGED', data: updatedInfo });
    }
  }

  // Intercept history API calls (Lightning SPA navigation)
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;

  history.pushState = function () {
    origPushState.apply(this, arguments);
    checkUrlChange();
  };

  history.replaceState = function () {
    origReplaceState.apply(this, arguments);
    checkUrlChange();
  };

  window.addEventListener('popstate', checkUrlChange);

  // Fallback: poll for URL changes every 2 seconds (catches edge cases)
  setInterval(checkUrlChange, 2000);
})();
