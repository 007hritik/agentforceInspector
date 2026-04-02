// technical-view.js — Tabbed data tables with sorting, filtering, metrics
// Port of conversationTechnical LWC

import { sqlForLlmStep, sqlForEvent } from '../utils/sql-generator.js';
import { escapeHtml, escapeAttr, copyToClipboard } from '../utils/dom-utils.js';

let activeTab = 'events';
let sortField = 'timestamp';
let sortDirection = 'asc';
let filterText = '';
let listenerAbortController = null;

let _tz;
export function renderTechnicalView(container, conversationData, timezone) {
  _tz = timezone;
  // Abort previous event listeners to prevent duplicates on re-render
  if (listenerAbortController) {
    listenerAbortController.abort();
  }
  listenerAbortController = new AbortController();
  const turns = conversationData.turns || [];
  const rawEvents = conversationData.eventLogs || [];

  // Build all interactions flat list
  const allInteractions = [];
  turns.forEach((turn) => {
    (turn.interactions || []).forEach((i) => {
      allInteractions.push({
        ...i,
        turnNumber: turn.turnNumber,
        turnId: turn.turnId,
        userMessage: turn.userMessage
      });
    });
  });

  // Use raw events directly (not grouped) to match the LWC behavior
  const filteredInteractions = sortAndFilter(allInteractions);
  const filteredEvents = sortAndFilter(rawEvents);

  // Compute metrics
  const metrics = computeMetrics(conversationData, allInteractions);

  container.innerHTML = `
    <div class="tv-container">
      <!-- Filter Bar -->
      <div class="tv-filter-bar">
        <input type="search" class="tv-search" placeholder="Search interactions and events..."
               value="${escapeHtml(filterText)}" data-action="filter" />
        <button class="tv-search-btn" data-action="tv-search" title="Search and filter the current tab's data">Search</button>
        <button class="tv-export-btn" data-action="tv-export" title="Export only the currently filtered/visible data as JSON">Export Data</button>
      </div>

      <!-- Tabs -->
      <div class="tv-tabs">
        <button class="tv-tab ${activeTab === 'interactions' ? 'tv-tab-active' : ''}" data-action="tab" data-tab="interactions" title="View all LLM request/response pairs with prompt and model details">
          LLM Interactions (${allInteractions.length})
        </button>
        <button class="tv-tab ${activeTab === 'events' ? 'tv-tab-active' : ''}" data-action="tab" data-tab="events" title="View planner events, context setup, and action logs">
          Event Logs (${rawEvents.length})
        </button>
        <button class="tv-tab ${activeTab === 'metrics' ? 'tv-tab-active' : ''}" data-action="tab" data-tab="metrics" title="Summary statistics: token usage, model distribution, error rates">
          Metrics
        </button>
      </div>

      <!-- Tab Content -->
      <div class="tv-tab-content">
        ${activeTab === 'interactions' ? renderInteractionsTab(filteredInteractions) : ''}
        ${activeTab === 'events' ? renderEventsTab(filteredEvents) : ''}
        ${activeTab === 'metrics' ? renderMetricsTab(metrics) : ''}
      </div>
    </div>
  `;

  bindTechnicalEvents(container, conversationData, listenerAbortController.signal);
}

function renderInteractionsTab(interactions) {
  if (interactions.length === 0) {
    return '<div class="tv-empty"><p>No interactions found</p></div>';
  }

  return `
    <div class="tv-table-wrapper">
      <table class="tv-table">
        <thead>
          <tr>
            <th class="tv-sortable" data-action="sort" data-field="turnNumber">#${sortIcon('turnNumber')}</th>
            <th class="tv-sortable" data-action="sort" data-field="promptTemplate">Template${sortIcon('promptTemplate')}</th>
            <th class="tv-sortable" data-action="sort" data-field="model">Model${sortIcon('model')}</th>
            <th class="tv-sortable" data-action="sort" data-field="tokens">Tokens${sortIcon('tokens')}</th>
            <th class="tv-sortable" data-action="sort" data-field="timestamp">Time${sortIcon('timestamp')}</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${interactions.map((i, idx) => `
            <tr class="${i.isError ? 'tv-row-error' : ''}">
              <td>${i.turnNumber}</td>
              <td class="tv-cell-wrap" title="${escapeAttr(i.promptTemplate || '')}">${escapeHtml(i.promptTemplate || 'N/A')}</td>
              <td><span class="tv-model-badge">${escapeHtml(i.model || 'N/A')}</span></td>
              <td>${i.tokens || 0}</td>
              <td>${formatTime(i.timestamp)}</td>
              <td>
                <button class="tv-action-btn" data-action="copy-prompt" data-idx="${idx}" title="Copy Prompt">P</button>
                <button class="tv-action-btn" data-action="copy-response" data-idx="${idx}" title="Copy Response">R</button>
                <button class="tv-action-btn" data-action="copy-sql" data-idx="${idx}" title="Copy SQL Query" style="color:var(--cyan)">S</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderEventsTab(events) {
  if (events.length === 0) {
    return '<div class="tv-empty"><p>No event logs found</p></div>';
  }

  return `
    <div class="tv-table-wrapper">
      <table class="tv-table">
        <thead>
          <tr>
            <th>#</th>
            <th class="tv-sortable" data-action="sort" data-field="eventType">Type${sortIcon('eventType')}</th>
            <th class="tv-sortable" data-action="sort" data-field="eventLabel">Event Label${sortIcon('eventLabel')}</th>
            <th class="tv-sortable" data-action="sort" data-field="isSuccessful">Success${sortIcon('isSuccessful')}</th>
            <th class="tv-sortable" data-action="sort" data-field="timestamp">Timestamp${sortIcon('timestamp')}</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${events.map((e, idx) => `
            <tr>
              <td>${idx + 1}</td>
              <td><span class="tv-type-badge">${escapeHtml(e.eventType || '')}</span></td>
              <td class="tv-cell-wrap tv-cell-details">${escapeHtml(e.eventLabel || e.action || '')}</td>
              <td>${e.isSuccessful === false && e.error ? '<span class="tv-fail">&#x274C;</span>' : e.isSuccessful === true ? '<span class="tv-success">&#x2705;</span>' : ''}</td>
              <td>${formatTime(e.timestamp)}</td>
              <td><button class="tv-action-btn" data-action="copy-event-sql" data-idx="${idx}" title="Copy SQL Query" style="color:var(--cyan)">S</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderMetricsTab(metrics) {
  return `
    <div class="tv-metrics">
      <!-- Summary Cards -->
      <div class="tv-metrics-grid">
        ${metrics.summary.map((m) => `
          <div class="tv-metric-card">
            <div class="tv-metric-value">${m.value}</div>
            <div class="tv-metric-label">${m.label}</div>
          </div>
        `).join('')}
      </div>

      <!-- Averages -->
      <div class="tv-metrics-section">
        <h4 class="tv-section-title">Averages</h4>
        <div class="tv-metrics-list">
          ${metrics.averages.map((m) => `
            <div class="tv-metric-row">
              <span class="tv-metric-row-label">${m.label}</span>
              <span class="tv-metric-row-value">${m.value}</span>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- Model Usage -->
      ${metrics.modelUsage.length > 0 ? `
        <div class="tv-metrics-section">
          <h4 class="tv-section-title">Model Usage</h4>
          ${metrics.modelUsage.map((m) => `
            <div class="tv-usage-bar">
              <div class="tv-usage-label">${escapeHtml(m.label)} (${m.value})</div>
              <div class="tv-usage-track">
                <div class="tv-usage-fill tv-usage-model" style="width: ${m.percentage}%"></div>
              </div>
              <div class="tv-usage-pct">${m.percentage}%</div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <!-- Template Usage -->
      ${metrics.templateUsage.length > 0 ? `
        <div class="tv-metrics-section">
          <h4 class="tv-section-title">Template Usage (Top 5)</h4>
          ${metrics.templateUsage.map((m) => `
            <div class="tv-usage-bar">
              <div class="tv-usage-label">${escapeHtml(m.label)} (${m.value})</div>
              <div class="tv-usage-track">
                <div class="tv-usage-fill tv-usage-template" style="width: ${m.percentage}%"></div>
              </div>
              <div class="tv-usage-pct">${m.percentage}%</div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </div>
  `;
}

function computeMetrics(data, interactions) {
  const meta = data.metadata || {};
  const turns = data.turns || [];
  const totalTokens = meta.totalTokens || 0;
  const avgTokensPerTurn = turns.length > 0 ? Math.round(totalTokens / turns.length) : 0;
  const avgTokensPerInteraction = interactions.length > 0 ? Math.round(totalTokens / interactions.length) : 0;

  const modelUsage = {};
  interactions.forEach((i) => { modelUsage[i.model || 'Unknown'] = (modelUsage[i.model || 'Unknown'] || 0) + 1; });

  const errorCount = interactions.filter((i) => i.isError).length;
  const errorRate = interactions.length > 0 ? ((errorCount / interactions.length) * 100).toFixed(1) : '0.0';

  const templateUsage = {};
  interactions.forEach((i) => {
    const t = i.promptTemplate || 'Unknown';
    templateUsage[t] = (templateUsage[t] || 0) + 1;
  });

  return {
    summary: [
      { label: 'Total Turns', value: turns.length },
      { label: 'Total Tokens', value: totalTokens },
      { label: 'Total Interactions', value: interactions.length },
      { label: 'Error Rate', value: `${errorRate}%` }
    ],
    averages: [
      { label: 'Avg Tokens/Turn', value: avgTokensPerTurn },
      { label: 'Avg Tokens/Interaction', value: avgTokensPerInteraction },
      { label: 'Avg Interactions/Turn', value: turns.length > 0 ? (interactions.length / turns.length).toFixed(1) : 0 }
    ],
    modelUsage: Object.entries(modelUsage).map(([model, count]) => ({
      label: model, value: count,
      percentage: ((count / interactions.length) * 100).toFixed(1)
    })),
    templateUsage: Object.entries(templateUsage).slice(0, 5).map(([template, count]) => ({
      label: template, value: count,
      percentage: ((count / interactions.length) * 100).toFixed(1)
    }))
  };
}

// --- Sorting / Filtering ---
function sortAndFilter(data) {
  let result = [...data];

  if (filterText) {
    result = result.filter((item) => JSON.stringify(item).toLowerCase().includes(filterText));
  }

  result.sort((a, b) => {
    let aVal = a[sortField];
    let bVal = b[sortField];
    if (typeof aVal === 'string') { aVal = aVal.toLowerCase(); bVal = bVal ? bVal.toLowerCase() : ''; }
    if (aVal == null) aVal = '';
    if (bVal == null) bVal = '';
    return sortDirection === 'asc' ? (aVal > bVal ? 1 : -1) : (aVal < bVal ? 1 : -1);
  });

  return result;
}

function sortIcon(field) {
  if (sortField !== field) return '';
  return sortDirection === 'asc' ? ' &#x25B2;' : ' &#x25BC;';
}

// --- Event Binding ---
function bindTechnicalEvents(container, conversationData, signal) {
  // Store interactions for copy actions
  const allInteractions = [];
  (conversationData.turns || []).forEach((turn) => {
    (turn.interactions || []).forEach((i) => {
      allInteractions.push({ ...i, turnNumber: turn.turnNumber });
    });
  });
  const filteredInteractions = sortAndFilter(allInteractions);

  container.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'tv-search') {
      const input = container.querySelector('[data-action="filter"]');
      filterText = input ? input.value.toLowerCase() : '';
      renderTechnicalView(container, conversationData);
    }

    if (action === 'tab') {
      activeTab = target.dataset.tab;
      sortField = 'timestamp';
      sortDirection = 'asc';
      renderTechnicalView(container, conversationData);
    }

    if (action === 'sort') {
      const field = target.dataset.field;
      if (sortField === field) {
        sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        sortField = field;
        sortDirection = 'asc';
      }
      renderTechnicalView(container, conversationData);
    }

    if (action === 'copy-prompt') {
      const idx = parseInt(target.dataset.idx, 10);
      const interaction = filteredInteractions[idx];
      if (interaction) copyToClipboard(interaction.prompt || '', target, 'P');
    }

    if (action === 'copy-response') {
      const idx = parseInt(target.dataset.idx, 10);
      const interaction = filteredInteractions[idx];
      if (interaction) copyToClipboard(interaction.response || '', target, 'R');
    }

    if (action === 'copy-sql') {
      const idx = parseInt(target.dataset.idx, 10);
      const interaction = filteredInteractions[idx];
      if (interaction) copyToClipboard(sqlForLlmStep(interaction.id), target, 'S');
    }

    if (action === 'copy-event-sql') {
      const idx = parseInt(target.dataset.idx, 10);
      const filteredEvts = sortAndFilter(conversationData.eventLogs || []);
      const event = filteredEvts[idx];
      if (event) copyToClipboard(sqlForEvent(event), target, 'S');
    }

    if (action === 'tv-export') {
      const filteredEvts = sortAndFilter(conversationData.eventLogs || []);
      const exportData = {
        interactions: filteredInteractions,
        events: filteredEvts,
        metrics: computeMetrics(conversationData, allInteractions),
        exportDate: new Date().toISOString()
      };
      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `technical_data_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }, { signal });

  // Filter input — search on button click or Enter key
  const searchInput = container.querySelector('[data-action="filter"]');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        filterText = searchInput.value.toLowerCase();
        renderTechnicalView(container, conversationData);
      }
    }, { signal });
  }
}

function formatTime(timestamp) {
  if (!timestamp) return '';
  const dt = new Date(timestamp);
  if (isNaN(dt.getTime())) return '';
  const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
  if (_tz) opts.timeZone = _tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

