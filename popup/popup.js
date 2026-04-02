// popup.js — Main orchestrator for the extension tab page

import { SessionManager } from '../services/session-manager.js';
import { SalesforceApi } from '../services/salesforce-api.js';
import { DataCloudApi } from '../services/datacloud-api.js';
import { AiAgentApi } from '../services/ai-agent-api.js';
import {
  buildConversationTurns,
  buildFromAgentModel,
  calculateTotalTokens,
  processConversationData
} from '../utils/data-processor.js';
import { formatDateTime } from '../utils/timezone.js';
import { renderConversationView } from '../views/conversation-view.js';
import { renderTimelineView } from '../views/timeline-view.js';
import { renderTechnicalView } from '../views/technical-view.js';
import { getTimezone, setTimezone } from '../utils/timezone.js';

// --- State ---
let sessionManager;
let sfApi;
let aiAgentApi;
let dcApi;
let conversationData = null;
let currentView = 'conversation';
let isLoading = false;
let appTimezone = undefined;

// --- DOM refs ---
const connectionStatus = document.getElementById('connectionStatus');
const sessionIdInput = document.getElementById('sessionIdInput');
const loadBtn = document.getElementById('loadBtn');
const loadingState = document.getElementById('loadingState');
const errorState = document.getElementById('errorState');
const errorMessage = document.getElementById('errorMessage');
const retryBtn = document.getElementById('retryBtn');
const dataContainer = document.getElementById('dataContainer');
const metadataBar = document.getElementById('metadataBar');
const viewContainer = document.getElementById('viewContainer');
const refreshBtn = document.getElementById('refreshBtn');
const exportBtn = document.getElementById('exportBtn');
// --- Toast System ---
function showToast(msg, type = 'info', duration = 3000) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = msg;
  document.body.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('toast-visible'));

  setTimeout(() => {
    toast.classList.remove('toast-visible');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// --- Init ---
async function init() {
  sessionManager = new SessionManager();
  appTimezone = await getTimezone();

  // Check URL params — background.js passes instanceUrl to target the correct org
  const urlParams = new URLSearchParams(window.location.search);
  const targetInstanceUrl = urlParams.get('instanceUrl') || undefined;

  const session = await sessionManager.getSession(targetInstanceUrl);
  if (session && session.sessionId) {
    connectionStatus.textContent = `Connected (${new URL(session.instanceUrl).hostname})`;
    connectionStatus.classList.add('connected');

    sfApi = new SalesforceApi(session.instanceUrl, session.sessionId);
    dcApi = new DataCloudApi(session.instanceUrl, session.sessionId);
    aiAgentApi = new AiAgentApi(session.instanceUrl, session.sessionId);

    // Always sync timezone from Salesforce user record
    try {
      const tz = await sfApi.getUserTimezone();
      if (tz && tz !== appTimezone) {
        appTimezone = tz;
        await setTimezone(tz);
      }
    } catch (_) {
      // Timezone detection is best-effort
    }

    const paramSessionId = urlParams.get('sessionId');

    if (paramSessionId) {
      sessionIdInput.value = paramSessionId;
    } else if (session.messagingSessionId) {
      sessionIdInput.value = session.messagingSessionId;
    } else {
      const persisted = await getPersistedSessionId();
      if (persisted) sessionIdInput.value = persisted;
    }

    // Auto-load if we have a session ID
    if (sessionIdInput.value.trim()) {
      handleLoad();
    }
  } else {
    connectionStatus.textContent = 'No Session';
    connectionStatus.classList.add('error');
  }

  bindEvents();
}

function bindEvents() {
  loadBtn.addEventListener('click', handleLoad);
  retryBtn.addEventListener('click', handleLoad);
  refreshBtn.addEventListener('click', handleLoad);
  exportBtn.addEventListener('click', handleExport);

  // Settings button — open settings page in new tab
  const settingsBtn = document.getElementById('settingsBtn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
      window.open('settings.html', '_blank');
    });
  }

  sessionIdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleLoad();
  });

  document.querySelectorAll('.view-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const view = e.target.dataset.view;
      switchView(view);
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
      e.preventDefault();
      if (conversationData) handleLoad();
    }
    if (e.key === '1') switchView('conversation');
    if (e.key === '2') switchView('timeline');
    if (e.key === '3') switchView('technical');
  });

  // Listen for URL changes from content script (via background)
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'SF_URL_CHANGED' && message.data) {
      const newMsgId = message.data.messagingSessionId;
      if (newMsgId && newMsgId !== sessionIdInput.value.trim()) {
        sessionIdInput.value = newMsgId;
        showToast('MessagingSession detected from URL');
        handleLoad();
      }
    }
  });
}

// --- Persist Session ID ---
async function persistSessionId(id) {
  try {
    await chrome.storage.local.set({ lastMessagingSessionId: id });
  } catch (_) {
    // Storage not available
  }
}

async function getPersistedSessionId() {
  try {
    const result = await chrome.storage.local.get('lastMessagingSessionId');
    return result.lastMessagingSessionId || null;
  } catch (_) {
    return null;
  }
}

// --- Error Message Mapping ---
function getErrorMessage(err) {
  const msg = err.message || '';

  switch (msg) {
    case 'SESSION_EXPIRED':
      return 'Session expired. Refresh your Salesforce tab and try again.';
    case 'PERMISSION_DENIED':
      return 'Permission denied. Check your Salesforce profile permissions.';
    case 'RECORD_NOT_FOUND':
      return 'Messaging Session not found. Verify the ID is correct.';
    case 'DATA_CLOUD_UNAVAILABLE':
      return 'Data Cloud is not available on this org. Showing event logs only.';
    case 'REQUEST_TIMEOUT':
      return 'Request timed out. The server may be busy — try again.';
    default:
      return msg || 'An unexpected error occurred.';
  }
}

// --- Load Data ---
// UUID pattern for AiAgentSession IDs
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Salesforce 15/18 char ID
const SF_ID_PATTERN = /^[a-zA-Z0-9]{15,18}$/;

async function handleLoad() {
  const inputId = sessionIdInput.value.trim();
  if (!inputId) {
    showToast('Please enter a Session ID', 'error');
    return;
  }

  const isUuid = UUID_PATTERN.test(inputId);
  const isSfId = SF_ID_PATTERN.test(inputId);

  if (!isUuid && !isSfId) {
    showToast('Invalid ID format. Enter a Salesforce ID (0Mw...) or UUID', 'error');
    return;
  }

  if (!sfApi || !dcApi) {
    showToast('Not connected to Salesforce. Open a Salesforce tab and try again.', 'error');
    return;
  }

  if (isLoading) return;
  isLoading = true;
  showLoading();

  try {
    const data = await loadConversationData(inputId);
    conversationData = processConversationData(data, appTimezone);
    persistSessionId(inputId);
    showData();
    showToast('Conversation loaded', 'success', 2000);
  } catch (err) {
    if (err.message === 'SESSION_EXPIRED') {
      const retried = await retryWithFreshSession(inputId);
      if (retried) {
        isLoading = false;
        return;
      }
    }
    showError(getErrorMessage(err));
  } finally {
    isLoading = false;
  }
}

async function loadConversationData(inputId) {
  const isUuid = UUID_PATTERN.test(inputId);
  const messagingSessionId = isUuid ? null : inputId;

  // Try the new AiAgent* data model first
  if (aiAgentApi) {
    try {
      const agentData = await aiAgentApi.loadSessionData(inputId);
      if (agentData && agentData.interactions.length > 0) {
        showToast('Using combined STDM + GenAI data', 'info', 2000);

        const result = buildFromAgentModel(agentData);

        // Fetch supplementary data if we have a MessagingSession ID
        // (UUID-only sessions like Builder/Core don't have a MessagingSession)
        const linkedMsgId = messagingSessionId || agentData.session.messagingSessionId;
        const hasMessagingSession = linkedMsgId && linkedMsgId !== 'NOT_SET';

        if (hasMessagingSession) {
          const [sessionMeta, eventLogs] = await Promise.all([
            sfApi.getSessionMetadata(linkedMsgId).catch(() => null),
            sfApi.findConversationSession(linkedMsgId).then(async (info) => {
              if (info?.parentId) {
                return sfApi.getEventLogs(info.parentId).catch(() => []);
              }
              return [];
            }).catch(() => [])
          ]);

          if (sessionMeta) {
            result.metadata.messagingSessionName = sessionMeta.messagingSessionName || result.metadata.messagingSessionName;
            result.metadata.status = sessionMeta.status || result.metadata.status;
            if (!result.metadata.createdDate) {
              result.metadata.createdDate = sessionMeta.createdDate;
            }
          }

          if (eventLogs.length > 0) {
            mergeEventLogsIntoResult(result, eventLogs);
          }
        }

        return result;
      }
    } catch (err) {
      if (err.message === 'SESSION_EXPIRED') throw err;
      // Fall through to legacy model
    }
  }

  // Fallback: legacy GenAIGateway + ConversationDefinitionEventLog
  // Only works for Salesforce MessagingSession IDs, not UUIDs
  if (isUuid) {
    throw new Error('No data found for this AiAgentSession ID. The session may have no interactions.');
  }
  return loadLegacyConversationData(inputId);
}

async function loadLegacyConversationData(messagingSessionId) {
  const data = { turns: [], eventLogs: [], metadata: {} };

  data.metadata = await sfApi.getSessionMetadata(messagingSessionId);
  const sessionInfo = await sfApi.findConversationSession(messagingSessionId);

  const [interactions, eventLogs] = await Promise.all([
    dcApi.queryInteractions(messagingSessionId).catch((err) => {
      if (err.message === 'DATA_CLOUD_UNAVAILABLE') {
        showToast('Data Cloud unavailable — showing event logs only', 'info', 4000);
      } else if (err.message === 'SESSION_EXPIRED') {
        throw err;
      }
      return [];
    }),
    sessionInfo?.parentId
      ? sfApi.getEventLogs(sessionInfo.parentId).catch(() => {
          showToast('Could not load event logs', 'info', 3000);
          return [];
        })
      : Promise.resolve([])
  ]);

  data.eventLogs = eventLogs;
  data.turns = buildConversationTurns(interactions, eventLogs);
  data.metadata.totalTurns = data.turns.length;
  data.metadata.totalTokens = calculateTotalTokens(interactions);

  return data;
}

/**
 * Merge ConversationDefinitionEventLog events into the STDM-based result.
 * Events are added to both the flat eventLogs list and mapped to turns by timestamp.
 */
function mergeEventLogsIntoResult(result, eventLogs) {
  // Add to flat list, avoiding duplicates by ID
  const existingIds = new Set(result.eventLogs.map(e => e.id));
  for (const event of eventLogs) {
    if (!existingIds.has(event.id)) {
      result.eventLogs.push(event);
      existingIds.add(event.id);
    }
  }

  // Sort all events by timestamp
  result.eventLogs.sort((a, b) => {
    const tA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
    return tA - tB;
  });

  // Map EventLog events to turns by timestamp proximity
  if (result.turns.length > 0) {
    for (const event of eventLogs) {
      if (!event.timestamp || existingIds.has('mapped_' + event.id)) continue;
      const eventTime = new Date(event.timestamp).getTime();

      let bestTurn = result.turns[0];
      for (let i = 0; i < result.turns.length; i++) {
        const turnTime = result.turns[i].timestamp ? new Date(result.turns[i].timestamp).getTime() : 0;
        const nextTurnTime = i + 1 < result.turns.length && result.turns[i + 1].timestamp
          ? new Date(result.turns[i + 1].timestamp).getTime()
          : Infinity;

        if (eventTime >= turnTime && eventTime < nextTurnTime) {
          bestTurn = result.turns[i];
          break;
        }
      }

      // Add to turn's events if not already present
      if (!bestTurn.events) bestTurn.events = [];
      const turnEventIds = new Set(bestTurn.events.map(e => e.id));
      if (!turnEventIds.has(event.id)) {
        bestTurn.events.push(event);
      }
    }

    // Sort events within each turn by timestamp
    for (const turn of result.turns) {
      if (turn.events) {
        turn.events.sort((a, b) => {
          const tA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
          const tB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
          return tA - tB;
        });
      }
    }
  }
}

async function retryWithFreshSession(messagingSessionId) {
  try {
    const newSession = await sessionManager.refreshSession();
    if (!newSession || !newSession.sessionId) return false;

    sfApi.updateCredentials(newSession.instanceUrl, newSession.sessionId);
    dcApi.updateCredentials(newSession.instanceUrl, newSession.sessionId);
    if (aiAgentApi) aiAgentApi.updateCredentials(newSession.instanceUrl, newSession.sessionId);

    connectionStatus.textContent = `Connected (${new URL(newSession.instanceUrl).hostname})`;

    const data = await loadConversationData(messagingSessionId);
    conversationData = processConversationData(data, appTimezone);
    persistSessionId(messagingSessionId);
    showData();
    showToast('Session refreshed and data loaded', 'success');
    return true;
  } catch (_) {
    return false;
  }
}

// --- UI State Helpers ---
function showLoading() {
  loadingState.classList.remove('hidden');
  errorState.classList.add('hidden');
  dataContainer.classList.add('hidden');
}

function showError(msg) {
  loadingState.classList.add('hidden');
  errorState.classList.remove('hidden');
  dataContainer.classList.add('hidden');
  errorMessage.textContent = msg;
}

function showData() {
  loadingState.classList.add('hidden');
  errorState.classList.add('hidden');
  dataContainer.classList.remove('hidden');
  renderMetadata();
  renderView();
}

// --- Metadata ---
function renderMetadata() {
  if (!conversationData || !conversationData.metadata) {
    metadataBar.innerHTML = '';
    return;
  }

  const meta = conversationData.metadata;
  const items = [
    { label: 'Session', value: meta.messagingSessionName || 'N/A' },
    { label: 'Status', value: meta.status || 'N/A' },
    { label: 'Turns', value: meta.totalTurns || 0 },
    { label: 'Tokens', value: meta.totalTokens || 0 },
    {
      label: 'Created',
      value: meta.createdDate ? formatDateTime(meta.createdDate, appTimezone) : 'N/A'
    }
  ];

  // New model enrichment
  if (meta.agentName) items.push({ label: 'Agent', value: meta.agentName });
  if (meta.agentType) items.push({ label: 'Type', value: meta.agentType });
  if (meta.channelType) items.push({ label: 'Channel', value: meta.channelType });
  if (meta.dataSource === 'AiAgentSession') items.push({ label: 'Source', value: 'AiAgent Model' });

  metadataBar.innerHTML = items
    .map(
      (item) => `
    <div class="metadata-item">
      <span class="metadata-item-label">${item.label}:</span>
      <span class="metadata-item-value">${item.value}</span>
    </div>
  `
    )
    .join('');
}

// --- View Switching ---
function switchView(view) {
  currentView = view;
  document.querySelectorAll('.view-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  renderView();
}

function renderView() {
  if (!conversationData) {
    viewContainer.innerHTML =
      '<p style="text-align:center;color:var(--color-text-label);">No data loaded</p>';
    return;
  }

  switch (currentView) {
    case 'conversation':
      renderConversationView(viewContainer, conversationData, appTimezone);
      break;
    case 'timeline':
      renderTimelineView(viewContainer, conversationData, appTimezone);
      break;
    case 'technical':
      renderTechnicalView(viewContainer, conversationData, appTimezone);
      break;
  }
}

// --- Export ---
function handleExport() {
  if (!conversationData) return;

  const exportData = {
    metadata: conversationData.metadata,
    turns: conversationData.turns,
    eventLogs: conversationData.eventLogs,
    exportDate: new Date().toISOString()
  };

  const blob = new Blob([JSON.stringify(exportData, null, 2)], {
    type: 'application/json'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `conversation_${sessionIdInput.value.trim()}_${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Exported to JSON', 'success', 2000);
}

// --- Start ---
init();
