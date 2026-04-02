// session-manager.js — Retrieves Salesforce session from cookies or content script
// Supports multiple Salesforce instances by matching cookies to the correct org domain.

export class SessionManager {
  constructor() {
    this._session = null;
  }

  /**
   * Get session info. Tries multiple strategies in order:
   * 1. Content script on the most recently active Salesforce tab
   * 2. Domain-specific sid cookie matching the active SF tab
   * 3. Background cache (domain-specific if available)
   *
   * @param {string} [targetInstanceUrl] - If provided, targets this specific instance
   */
  async getSession(targetInstanceUrl) {
    const tab = await this._getActiveSalesforceTab();

    // Determine the target domain — from explicit param, tab URL, or fallback
    const targetDomain = targetInstanceUrl
      ? this._extractOrgDomain(targetInstanceUrl)
      : (tab ? this._extractOrgDomain(tab.url) : null);

    // Strategy 1: Try content script on the active SF tab
    if (tab) {
      try {
        const info = await this._queryContentScript(tab.id);
        if (info && info.sessionId) {
          this._session = info;
          return this._session;
        }
      } catch (_) {
        // Content script not available
      }
    }

    // Strategy 2: Find the sid cookie that matches the target org domain
    if (targetDomain || tab) {
      try {
        const session = await this._findMatchingCookie(targetDomain, tab);
        if (session) {
          this._session = session;
          return this._session;
        }
      } catch (_) {
        // Cookie strategy failed
      }
    }

    // Strategy 3: Background cache — ask for domain-specific session
    try {
      const cached = await this._getCachedSession(targetDomain);
      if (cached && cached.sessionId) {
        this._session = cached;
        return this._session;
      }
    } catch (_) {
      // Cache failed
    }

    return null;
  }

  /**
   * Force re-fetch session (e.g. after a 401).
   */
  async refreshSession() {
    this._session = null;
    return this.getSession();
  }

  get currentSession() {
    return this._session;
  }

  /**
   * Find the most relevant active Salesforce tab.
   * Prefers: active tab in current window > most recently accessed SF tab.
   */
  async _getActiveSalesforceTab() {
    // Check if the active tab in the current window is a Salesforce tab
    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = activeTabs[0];
    if (activeTab && activeTab.url && this._isSalesforceUrl(activeTab.url)) {
      return activeTab;
    }

    // Find all SF tabs and pick the most recently accessed one
    const sfTabs = await chrome.tabs.query({
      url: ['https://*.salesforce.com/*', 'https://*.force.com/*']
    });

    if (sfTabs.length === 0) return null;
    if (sfTabs.length === 1) return sfTabs[0];

    // Sort by lastAccessed descending (most recently used first)
    sfTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    return sfTabs[0];
  }

  _isSalesforceUrl(url) {
    return url && (url.includes('.salesforce.com') || url.includes('.force.com'));
  }

  _queryContentScript(tabId) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { type: 'GET_SESSION_INFO' }, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
        } else {
          resolve(response);
        }
      });
    });
  }

  /**
   * Find the sid cookie that matches the target org.
   * With multiple orgs, there are multiple sid cookies on different subdomains.
   * Match the cookie domain to the target org domain.
   */
  async _findMatchingCookie(targetDomain, tab) {
    const allSidCookies = await chrome.cookies.getAll({ name: 'sid' });
    if (allSidCookies.length === 0) return null;

    const tabUrl = tab?.url;
    const tabOrigin = tabUrl ? new URL(tabUrl).origin : null;

    // Try to match cookie domain to target org domain
    if (targetDomain) {
      for (const c of allSidCookies) {
        if (c.value && this._cookieMatchesDomain(c.domain, targetDomain)) {
          return {
            sessionId: c.value,
            instanceUrl: this._buildInstanceUrl(targetDomain, tabOrigin),
            messagingSessionId: tabUrl ? this._extractMessagingSessionId(tabUrl) : null,
            currentUrl: tabUrl || '',
            timestamp: Date.now()
          };
        }
      }
    }

    // Fallback: match cookie to tab's hostname
    if (tabUrl) {
      const tabHost = new URL(tabUrl).hostname;
      for (const c of allSidCookies) {
        if (c.value && tabHost.endsWith(c.domain.replace(/^\./, ''))) {
          return {
            sessionId: c.value,
            instanceUrl: this._deriveInstanceUrl(tabUrl),
            messagingSessionId: this._extractMessagingSessionId(tabUrl),
            currentUrl: tabUrl,
            timestamp: Date.now()
          };
        }
      }
    }

    return null;
  }

  /**
   * Check if a cookie domain matches a target org domain.
   * Cookie domain: .orgname.my.salesforce.com or .orgname.lightning.force.com
   * Target domain: orgname.my.salesforce.com or orgname.lightning.force.com
   */
  _cookieMatchesDomain(cookieDomain, targetDomain) {
    const clean = cookieDomain.replace(/^\./, '');
    // Direct match
    if (clean === targetDomain) return true;
    // Cookie domain is a parent of the target
    if (targetDomain.endsWith('.' + clean)) return true;
    // Both share the same org prefix
    const cookieOrg = this._extractOrgName(clean);
    const targetOrg = this._extractOrgName(targetDomain);
    return cookieOrg && targetOrg && cookieOrg === targetOrg;
  }

  _extractOrgName(hostname) {
    // orgname.my.salesforce.com → orgname
    // orgname.lightning.force.com → orgname
    // orgname-dev-ed.develop.my.salesforce.com → orgname-dev-ed
    if (!hostname) return null;
    const parts = hostname.split('.');
    return parts[0] || null;
  }

  _extractOrgDomain(url) {
    try { return new URL(url).hostname; } catch (_) { return null; }
  }

  _buildInstanceUrl(hostname, tabOrigin) {
    // If it's a Lightning domain, convert to my.salesforce.com for API calls
    if (hostname.includes('.lightning.force.com')) {
      const orgName = hostname.split('.lightning.force.com')[0];
      return `https://${orgName}.my.salesforce.com`;
    }
    // If tab origin is available and it's a Lightning URL, use derived instance
    if (tabOrigin && tabOrigin.includes('.lightning.force.com')) {
      const orgName = tabOrigin.split('.lightning.force.com')[0].replace('https://', '');
      return `https://${orgName}.my.salesforce.com`;
    }
    return `https://${hostname}`;
  }

  _getCachedSession(domain) {
    return new Promise((resolve) => {
      const msgType = domain ? 'GET_SESSION_FOR_DOMAIN' : 'GET_CACHED_SESSION';
      chrome.runtime.sendMessage({ type: msgType, domain }, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
        } else {
          resolve(response);
        }
      });
    });
  }

  _deriveInstanceUrl(url) {
    try {
      const u = new URL(url);
      const origin = u.origin;
      if (origin.includes('.lightning.force.com')) {
        const orgName = origin.split('.lightning.force.com')[0].replace('https://', '');
        return `https://${orgName}.my.salesforce.com`;
      }
      return origin;
    } catch {
      return url;
    }
  }

  _extractMessagingSessionId(url) {
    if (!url) return null;
    const match = url.match(/\/lightning\/r\/MessagingSession\/([a-zA-Z0-9]{15,18})/);
    return match ? match[1] : null;
  }
}
