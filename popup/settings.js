// settings.js — Settings page logic (MCP config, session management, timezone)

import { getTimezone, setTimezone, TIMEZONE_OPTIONS } from '../utils/timezone.js';

const STORAGE_KEYS = {
  mcpBaseUrl: 'mcp_base_url',
  mcpApiKey: 'mcp_api_key'
};

// --- DOM refs ---
const mcpBaseUrlInput = document.getElementById('mcpBaseUrl');
const mcpApiKeyInput = document.getElementById('mcpApiKey');
const toggleApiKeyBtn = document.getElementById('toggleApiKey');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const saveStatus = document.getElementById('saveStatus');
const logoutBtn = document.getElementById('logoutBtn');
const sessionHost = document.getElementById('sessionHost');
const timezoneSelect = document.getElementById('timezoneSelect');
const saveTzBtn = document.getElementById('saveTzBtn');
const tzSaveStatus = document.getElementById('tzSaveStatus');

// --- Init ---
async function init() {
  await loadSettings();
  await loadSessionInfo();
  bindEvents();
}

async function loadSettings() {
  try {
    const result = await chrome.storage.local.get([
      STORAGE_KEYS.mcpBaseUrl,
      STORAGE_KEYS.mcpApiKey
    ]);
    if (result[STORAGE_KEYS.mcpBaseUrl]) {
      mcpBaseUrlInput.value = result[STORAGE_KEYS.mcpBaseUrl];
    }
    if (result[STORAGE_KEYS.mcpApiKey]) {
      mcpApiKeyInput.value = result[STORAGE_KEYS.mcpApiKey];
    }
  } catch (_) {
    // Storage not available
  }

  // Populate timezone dropdown — reads whatever popup.js auto-detected and saved
  const currentTz = await getTimezone();

  // If detected timezone isn't in the predefined list, add it dynamically
  const knownValues = TIMEZONE_OPTIONS.map(o => o.value);
  const options = [...TIMEZONE_OPTIONS];
  if (currentTz && !knownValues.includes(currentTz)) {
    options.splice(1, 0, { value: currentTz, label: `${currentTz} (detected)` });
  }

  for (const opt of options) {
    const el = document.createElement('option');
    el.value = opt.value;
    el.textContent = opt.label;
    if ((currentTz || '') === opt.value) el.selected = true;
    timezoneSelect.appendChild(el);
  }
}

async function loadSessionInfo() {
  try {
    const result = await chrome.storage.local.get(['sessionInfo', 'lastMessagingSessionId']);
    if (result.sessionInfo && result.sessionInfo.instanceUrl) {
      const host = new URL(result.sessionInfo.instanceUrl).hostname;
      sessionHost.textContent = host;
    } else {
      // Try getting from cookies
      const cookies = await chrome.cookies.getAll({ domain: '.salesforce.com', name: 'sid' });
      if (cookies.length > 0) {
        sessionHost.textContent = cookies[0].domain;
      } else {
        sessionHost.textContent = 'No active session';
      }
    }
  } catch (_) {
    sessionHost.textContent = 'Unable to check';
  }
}

function bindEvents() {
  // Save settings
  saveSettingsBtn.addEventListener('click', async () => {
    const baseUrl = mcpBaseUrlInput.value.trim();
    const apiKey = mcpApiKeyInput.value.trim();

    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.mcpBaseUrl]: baseUrl,
        [STORAGE_KEYS.mcpApiKey]: apiKey
      });
      saveStatus.textContent = 'Saved!';
      setTimeout(() => { saveStatus.textContent = ''; }, 2000);
    } catch (err) {
      saveStatus.textContent = 'Error saving';
      saveStatus.style.color = 'var(--red)';
      setTimeout(() => {
        saveStatus.textContent = '';
        saveStatus.style.color = '';
      }, 2000);
    }
  });

  // Save timezone
  saveTzBtn.addEventListener('click', async () => {
    await setTimezone(timezoneSelect.value);
    tzSaveStatus.textContent = 'Saved!';
    setTimeout(() => { tzSaveStatus.textContent = ''; }, 2000);
  });

  // Toggle API key visibility
  toggleApiKeyBtn.addEventListener('click', () => {
    const isPassword = mcpApiKeyInput.type === 'password';
    mcpApiKeyInput.type = isPassword ? 'text' : 'password';
    toggleApiKeyBtn.textContent = isPassword ? 'Hide' : 'Show';
  });

  // Logout
  logoutBtn.addEventListener('click', async () => {
    try {
      await chrome.storage.local.remove([
        'sessionInfo',
        'lastMessagingSessionId',
        'app_timezone',
        STORAGE_KEYS.mcpBaseUrl,
        STORAGE_KEYS.mcpApiKey
      ]);

      // Clear Salesforce cookies
      const domains = ['.salesforce.com', '.force.com'];
      for (const domain of domains) {
        const cookies = await chrome.cookies.getAll({ domain, name: 'sid' });
        for (const cookie of cookies) {
          await chrome.cookies.remove({
            url: `https://${cookie.domain}${cookie.path}`,
            name: cookie.name
          });
        }
      }

      sessionHost.textContent = 'Logged out';
      mcpBaseUrlInput.value = '';
      mcpApiKeyInput.value = '';
      saveStatus.textContent = 'All data cleared';
      setTimeout(() => { saveStatus.textContent = ''; }, 2000);
    } catch (err) {
      console.error('Logout error:', err);
    }
  });
}

init();
