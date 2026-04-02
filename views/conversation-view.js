// conversation-view.js — Chat interface with expandable interactions, events, and detail panel

import { formatDateTime, truncateText } from '../utils/data-processor.js';
import { sqlForTurn, sqlForLlmStep, sqlForEvent } from '../utils/sql-generator.js';
import { escapeHtml, escapeAttr, copyToClipboard } from '../utils/dom-utils.js';

let selectedInteraction = null;
let detailPanelOpen = false;
let listenerAbortController = null;

let _tz;
export function renderConversationView(container, conversationData, timezone) {
  _tz = timezone;
  // Abort previous event listeners to prevent duplicates on re-render
  if (listenerAbortController) {
    listenerAbortController.abort();
  }
  listenerAbortController = new AbortController();
  try {
    const turns = conversationData.turns || [];

    if (turns.length === 0) {
      container.innerHTML = '<p class="empty-msg">No conversation turns found</p>';
      return;
    }

    const html = `
      <div class="cv-layout">
        <div class="cv-chat-container">
          <div class="cv-chat-messages">
            ${turns.map((turn) => renderTurn(turn)).join('')}
          </div>
          <button class="cv-scroll-top-btn" title="Scroll to top">&#x2191;</button>
        </div>
      </div>
    `;

    container.innerHTML = html;
    bindEvents(container, conversationData, listenerAbortController.signal);
  } catch (err) {
    container.innerHTML = `<div style="color:red;padding:16px;"><b>Render error:</b> ${err.message}<br><pre>${err.stack}</pre></div>`;
  }
}

function bindEvents(container, conversationData, signal) {
  // Use a single delegated click handler on the container for all interactions
  container.addEventListener('click', (e) => {
    // 1. Check if click is on an interaction card
    const interactionCard = e.target.closest('.cv-interaction-card');
    if (interactionCard) {
      e.stopPropagation();
      e.preventDefault();
      const turnId = interactionCard.getAttribute('data-turn-id');
      const interactionId = interactionCard.getAttribute('data-interaction-id');

      const turn = conversationData.turns.find((t) => t.turnId === turnId);
      if (!turn || !turn.interactions) return;

      const interaction = turn.interactions.find((i) => i.id === interactionId);
      if (!interaction) return;

      selectedInteraction = interaction;
      detailPanelOpen = true;
      showDetailPanel(container, interaction, conversationData);
      return;
    }

    // 2. Check if click is on SQL copy button
    const sqlBtn = e.target.closest('[data-action="copy-sql"]');
    if (sqlBtn) {
      e.stopPropagation();
      e.preventDefault();
      copyToClipboard(sqlBtn.getAttribute('data-sql'), sqlBtn);
      return;
    }

    // 2b. Check if click is on close-detail or copy button (don't toggle)
    if (e.target.closest('[data-action="close-detail"]') ||
        e.target.closest('[data-action="copy"]')) {
      return;
    }

    // 3. Check if click is on a turn card (toggle expand/collapse)
    const turnEl = e.target.closest('.cv-turn');
    if (turnEl) {
      e.preventDefault();
      const expandedWrapper = turnEl.querySelector('.cv-expanded-wrapper');
      if (!expandedWrapper) return;

      const expandHint = turnEl.querySelector('.cv-expand-hint');
      const chevron = turnEl.querySelector('.cv-turn-chevron');
      const isCurrentlyHidden = expandedWrapper.style.display === 'none';

      if (isCurrentlyHidden) {
        expandedWrapper.style.display = 'block';
        if (expandHint) expandHint.style.display = 'none';
        if (chevron) chevron.innerHTML = '&#x25B2;';
        turnEl.classList.add('cv-turn-expanded');
      } else {
        expandedWrapper.style.display = 'none';
        if (expandHint) expandHint.style.display = '';
        if (chevron) chevron.innerHTML = '&#x25BC;';
        turnEl.classList.remove('cv-turn-expanded');
      }
    }
  }, { signal });

  // Set cursor style on turn cards
  container.querySelectorAll('.cv-turn').forEach((turnEl) => {
    turnEl.style.cursor = 'pointer';
  });

  // Scroll to top
  const scrollBtn = container.querySelector('.cv-scroll-top-btn');
  if (scrollBtn) {
    scrollBtn.onclick = (e) => {
      e.stopPropagation();
      const chatMessages = container.querySelector('.cv-chat-messages');
      if (chatMessages) chatMessages.scrollTo({ top: 0, behavior: 'smooth' });
    };
  }
}

function renderTurn(turn) {
  const turnId = turn.turnId || '';
  const interactionCount = turn.interactions ? turn.interactions.length : 0;
  const eventCount = turn.events ? turn.events.length : 0;
  const stepEventCount = turn.stepEvents ? turn.stepEvents.length : 0;
  const totalItems = interactionCount + eventCount + stepEventCount;

  return `
    <div class="cv-turn" data-turn-id="${turnId}">
      <!-- Turn Header -->
      <div class="cv-turn-header">
        <div class="cv-turn-header-left">
          <span class="cv-turn-number">Turn ${turn.turnNumber}</span>
          ${turn.topicApName ? `<span class="cv-badge cv-badge-topic">${escapeHtml(turn.topicApName)}</span>` : ''}
          ${turn.hasError ? '<span class="cv-badge cv-badge-error">Error</span>' : ''}
          ${interactionCount > 0 ? `<span class="cv-badge cv-badge-info">${interactionCount} LLM</span>` : ''}
          ${eventCount > 0 ? `<span class="cv-badge cv-badge-info">${eventCount} events</span>` : ''}
          ${turn.traceId ? `<span class="cv-badge cv-badge-trace">trace: ${escapeHtml(turn.traceId)}</span>` : ''}
        </div>
        <div class="cv-turn-header-right">
          ${turnId ? `<button class="sql-btn" data-action="copy-sql" data-sql="${escapeAttr(sqlForTurn(turnId))}" title="Copy SQL for this turn">SQL</button>` : ''}
          <span class="cv-turn-time">${turn.formattedTimestamp || ''}</span>
          <span class="cv-turn-chevron">&#x25BC;</span>
        </div>
      </div>

      <!-- User Message -->
      <div class="cv-msg cv-msg-user">
        <div class="cv-msg-avatar cv-avatar-user">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="white"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
        </div>
        <div class="cv-msg-content">
          <div class="cv-bubble cv-bubble-user">${escapeHtml(turn.userMessage || 'No message')}</div>
          <div class="cv-msg-meta">User</div>
        </div>
      </div>

      <!-- Bot Response -->
      <div class="cv-msg cv-msg-bot">
        <div class="cv-msg-avatar cv-avatar-bot">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="white"><path d="M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3zM7.5 11.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5S9.83 13 9 13s-1.5-.67-1.5-1.5zM16 17H8v-2h8v2zm-1-4c-.83 0-1.5-.67-1.5-1.5S14.17 10 15 10s1.5.67 1.5 1.5S15.83 13 15 13z"/></svg>
        </div>
        <div class="cv-msg-content">
          <div class="cv-bubble cv-bubble-bot ${turn.hasError ? 'cv-bubble-error' : ''}">${escapeHtml(turn.botResponse || 'No response')}</div>
          <div class="cv-msg-meta">Agent</div>
        </div>
      </div>

      <!-- Expand hint (visible when collapsed) -->
      ${totalItems > 0 ? `
        <div class="cv-expand-hint">
          Click to see ${interactionCount} LLM interaction${interactionCount !== 1 ? 's' : ''}${eventCount > 0 ? `, ${eventCount} event${eventCount !== 1 ? 's' : ''}` : ''}${stepEventCount > 0 ? `, ${stepEventCount} step${stepEventCount !== 1 ? 's' : ''}` : ''} &#x25BC;
        </div>
      ` : ''}

      <!-- Expanded Content (hidden by default, toggled via DOM) -->
      <div class="cv-expanded-wrapper" style="display:none;">
        ${totalItems > 0 ? renderExpandedContent(turn) : ''}
      </div>
    </div>
  `;
}

function showDetailPanel(container, interaction, conversationData) {
  try {
  // Remove any existing panel
  hideDetailPanel(container);

  const layout = container.querySelector('.cv-layout');
  if (!layout) return;

  // Add panel class to layout for CSS split
  layout.classList.add('cv-with-panel');

  // Create and inject panel
  const panelDiv = document.createElement('div');
  panelDiv.innerHTML = renderDetailPanel(interaction);
  const panel = panelDiv.firstElementChild;
  layout.appendChild(panel);

  // Bind close button
  const closeBtn = panel.querySelector('[data-action="close-detail"]');
  if (closeBtn) {
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      detailPanelOpen = false;
      selectedInteraction = null;
      hideDetailPanel(container);
    };
  }

  // Bind copy buttons
  panel.querySelectorAll('[data-action="copy"]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const copyTarget = btn.getAttribute('data-copy-target');
      if (interaction) {
        const text = copyTarget === 'prompt' ? interaction.prompt : interaction.response;
        copyToClipboard(text || '', btn, 'Copy');
      }
    };
  });

  // Bind copy-json buttons (pre/post step variables)
  panel.querySelectorAll('[data-action="copy-json"]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const which = btn.getAttribute('data-copy-content');
      const data = which === 'pre' ? interaction.preStepVariable : interaction.postStepVariable;
      const text = typeof data === 'object' ? JSON.stringify(data, null, 2) : String(data || '');
      copyToClipboard(text, btn, 'Copy');
    };
  });

  // Bind resize handle
  const resizeHandle = panel.querySelector('[data-action="resize-panel"]');
  if (resizeHandle) {
    let startX, startWidth;
    const onMouseMove = (e) => {
      const delta = startX - e.clientX;
      const newWidth = Math.min(Math.max(startWidth + delta, 200), layout.offsetWidth * 0.5);
      panel.style.width = newWidth + 'px';
    };
    const onMouseUp = () => {
      resizeHandle.classList.remove('cv-resizing');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    resizeHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startX = e.clientX;
      startWidth = panel.offsetWidth;
      resizeHandle.classList.add('cv-resizing');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  // Highlight selected interaction card
  container.querySelectorAll('.cv-interaction-card').forEach((card) => {
    card.classList.remove('cv-interaction-selected');
  });
  const selectedCard = container.querySelector(`[data-interaction-id="${interaction.id}"]`);
  if (selectedCard) {
    selectedCard.classList.add('cv-interaction-selected');
  }
  } catch (err) {
    console.error('Detail panel error:', err);
  }
}

function hideDetailPanel(container) {
  const layout = container.querySelector('.cv-layout');
  if (!layout) return;
  layout.classList.remove('cv-with-panel');
  const existing = layout.querySelector('.cv-detail-panel');
  if (existing) existing.remove();

  // Remove highlight
  container.querySelectorAll('.cv-interaction-selected').forEach((el) => {
    el.classList.remove('cv-interaction-selected');
  });
}

function renderExpandedContent(turn) {
  const events = turn.events || [];        // from ConversationDefinitionEventLog
  const interactions = turn.interactions || [];  // LLM_STEP from STDM
  const stepEvents = turn.stepEvents || [];      // TOPIC_STEP, ACTION_STEP from STDM

  if (events.length === 0 && interactions.length === 0 && stepEvents.length === 0) {
    return '<div class="cv-expanded-empty">No detailed data for this turn</div>';
  }

  const items = [];

  for (const event of events) {
    items.push({
      type: 'event',
      data: event,
      timestamp: event.timestamp ? new Date(event.timestamp).getTime() : 0
    });
  }

  for (const step of stepEvents) {
    items.push({
      type: 'event',
      data: step,
      timestamp: step.timestamp ? new Date(step.timestamp).getTime() : 0
    });
  }

  for (const interaction of interactions) {
    items.push({
      type: 'interaction',
      data: interaction,
      timestamp: interaction.timestamp ? new Date(interaction.timestamp).getTime() : 0
    });
  }

  items.sort((a, b) => a.timestamp - b.timestamp);

  const summaryParts = [];
  if (interactions.length > 0) summaryParts.push(`${interactions.length} LLM call${interactions.length !== 1 ? 's' : ''}`);
  if (events.length > 0) summaryParts.push(`${events.length} planner event${events.length !== 1 ? 's' : ''}`);
  if (stepEvents.length > 0) summaryParts.push(`${stepEvents.length} agent step${stepEvents.length !== 1 ? 's' : ''}`);

  return `
    <div class="cv-expanded">
      <div class="cv-expanded-header">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M11.99 18.54l-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z"/></svg>
        <span>Turn Details (${summaryParts.join(', ')})</span>
      </div>
      <div class="cv-expanded-timeline">
        ${items.map((item, idx) => {
          if (item.type === 'event') {
            return renderEventCard(item.data, idx === items.length - 1);
          }
          return renderInteractionCard(item.data, turn.turnId || '', idx === items.length - 1);
        }).join('')}
      </div>
    </div>
  `;
}

function renderEventCard(event, isLast) {
  const isPlanner = event.groupType === 'planner-action' || event.eventType === 'PlannerActionOutput';
  const isContext = event.groupType === 'context-init' || event.eventType === 'ContextSetup';
  let icon, colorClass, label;
  if (isPlanner) {
    icon = '&#x1F9E0;';
    colorClass = 'cv-event-planner';
    label = 'Planner Action';
  } else if (isContext) {
    icon = '&#x2699;';
    colorClass = 'cv-event-context';
    label = 'Context Setup';
  } else {
    icon = '&#x26A1;';
    colorClass = 'cv-event-generic';
    label = event.eventType || 'Event';
  }

  const details = event.eventDetails || '';
  const actionText = event.action || event.eventLabel || '';

  return `
    <div class="cv-timeline-item cv-timeline-event ${colorClass}">
      <div class="cv-timeline-marker ${isLast ? '' : 'cv-timeline-has-line'}">
        <span class="cv-timeline-icon">${icon}</span>
      </div>
      <div class="cv-event-card">
        <div class="cv-event-card-header">
          <span class="cv-event-label">${escapeHtml(label)}</span>
          ${event.isSuccessful === true ? '<span class="cv-badge cv-badge-success">Success</span>' : ''}
          ${event.isSuccessful === false && event.error ? '<span class="cv-badge cv-badge-error">Failed</span>' : ''}
          ${event.duration ? `<span class="cv-event-duration">${event.duration}ms</span>` : ''}
          <button class="sql-btn" data-action="copy-sql" data-sql="${escapeAttr(sqlForEvent(event))}" title="Copy SQL for this event">SQL</button>
          <span class="cv-event-time">${formatTime(event.timestamp)}</span>
        </div>
        ${actionText ? `<div class="cv-event-action">${escapeHtml(actionText)}</div>` : ''}
        ${details ? `<div class="cv-event-details"><pre>${escapeHtml(details)}</pre></div>` : ''}
        ${event.error ? `<div class="cv-event-error">${escapeHtml(event.error)}</div>` : ''}
      </div>
    </div>
  `;
}

function renderInteractionCard(interaction, turnId, isLast) {
  const icon = interaction.isError ? '&#x26A0;' : '&#x2728;';
  const templateName = cleanTemplateName(interaction.promptTemplate);
  const rawTurnId = interaction.tags?.turn_id || turnId || '';
  const actualTurnId = rawTurnId.replace(/^"|"$/g, '');

  return `
    <div class="cv-timeline-item cv-timeline-interaction">
      <div class="cv-timeline-marker ${isLast ? '' : 'cv-timeline-has-line'}">
        <span class="cv-timeline-icon">${icon}</span>
      </div>
      <div class="cv-interaction-card ${interaction.isError ? 'cv-interaction-error' : ''}"
           data-action="select-interaction"
           data-interaction-id="${interaction.id || ''}"
           data-turn-id="${actualTurnId}">
        <div class="cv-interaction-header">
          <span class="cv-interaction-template">${escapeHtml(templateName)}</span>
          <span class="cv-model-badge">${escapeHtml(interaction.model || '')}</span>
        </div>
        <div class="cv-interaction-preview">
          <div class="cv-preview-row">
            <span class="cv-preview-label">Prompt:</span>
            <span class="cv-preview-text">${escapeHtml(truncateText(interaction.prompt, 120) || 'N/A')}</span>
          </div>
          <div class="cv-preview-row">
            <span class="cv-preview-label">Response:</span>
            <span class="cv-preview-text">${escapeHtml(truncateText(interaction.response, 120) || 'N/A')}</span>
          </div>
        </div>
        <div class="cv-interaction-footer">
          <span class="cv-token-count">${interaction.tokens || 0} tokens</span>
          <button class="sql-btn" data-action="copy-sql" data-sql="${escapeAttr(sqlForLlmStep(interaction.id))}" title="Copy SQL for this LLM step">SQL</button>
          <span class="cv-interaction-time">${formatTime(interaction.timestamp)}</span>
        </div>
      </div>
    </div>
  `;
}

function cleanTemplateName(template) {
  if (!template) return 'Unknown Template';
  // Strip quotes and HTML entities
  let name = template
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/^"|"$/g, '');
  name = name.replace(/^AiCopilot__React/, '');
  name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
  return name || template;
}

function renderDetailPanel(interaction) {
  const tags = interaction.tags
    ? Object.entries(interaction.tags)
        .filter(([k]) => k !== 'user_utterance')
        .map(([k, v]) => `<span class="cv-tag ${getTagColorClass(k)}">${escapeHtml(k)}: ${escapeHtml(truncateText(String(v || ''), 80))}</span>`)
        .join('')
    : '';

  const templateName = cleanTemplateName(interaction.promptTemplate);

  // Parse the raw input JSON for message chain display
  const rawInputJson = interaction.rawInput ? tryParseJson(interaction.rawInput) : null;
  const messageChain = rawInputJson?.messages || [];
  const tools = rawInputJson?.tools || [];
  const hasVariables = interaction.preStepVariable || interaction.postStepVariable;
  const variableDiff = hasVariables ? buildVariableDiff(interaction.preStepVariable, interaction.postStepVariable) : null;

  return `
    <div class="cv-detail-panel">
      <div class="cv-resize-handle" data-action="resize-panel"></div>
      <div class="cv-detail-header">
        <h3>${escapeHtml(templateName)}</h3>
        <button class="sql-btn" data-action="copy-sql" data-sql="${escapeAttr(sqlForLlmStep(interaction.id))}" title="Copy SQL for this LLM step">SQL</button>
        <button class="cv-detail-close" data-action="close-detail" title="Close detail panel">&times;</button>
      </div>
      <div class="cv-detail-body">
        <!-- Info bar -->
        <div class="cv-detail-section">
          <div class="cv-detail-info-grid">
            <div class="cv-info-chip">
              <span class="cv-info-label">Model</span>
              <span class="cv-info-value">${escapeHtml(interaction.model || 'N/A')}</span>
            </div>
            <div class="cv-info-chip">
              <span class="cv-info-label">Tokens</span>
              <span class="cv-info-value">${interaction.tokens || 0}</span>
            </div>
            <div class="cv-info-chip">
              <span class="cv-info-label">Template</span>
              <span class="cv-info-value">${escapeHtml(templateName)}</span>
            </div>
            ${interaction.feature ? `
              <div class="cv-info-chip">
                <span class="cv-info-label">Feature</span>
                <span class="cv-info-value">${escapeHtml(interaction.feature)}</span>
              </div>
            ` : ''}
            <div class="cv-info-chip">
              <span class="cv-info-label">Time</span>
              <span class="cv-info-value">${formatDateTime(interaction.timestamp, _tz) || 'N/A'}</span>
            </div>
            ${interaction.spanId ? `
              <div class="cv-info-chip">
                <span class="cv-info-label">Span ID</span>
                <span class="cv-info-value">${escapeHtml(interaction.spanId)}</span>
              </div>
            ` : ''}
            ${interaction.traceId ? `
              <div class="cv-info-chip">
                <span class="cv-info-label">Trace ID</span>
                <span class="cv-info-value">${escapeHtml(interaction.traceId)}</span>
              </div>
            ` : ''}
          </div>
        </div>

        ${interaction.error ? `
          <div class="cv-detail-section">
            <div class="cv-error-banner">&#x26A0; ${escapeHtml(interaction.error)}</div>
          </div>
        ` : ''}

        ${interaction.feedback ? `
          <div class="cv-detail-section">
            <div class="cv-feedback-banner">&#x2605; Feedback: ${escapeHtml(typeof interaction.feedback === 'object' ? JSON.stringify(interaction.feedback) : interaction.feedback)}</div>
          </div>
        ` : ''}

        <!-- Message Chain (parsed from inputValue JSON) -->
        ${messageChain.length > 0 ? `
          <div class="cv-detail-section">
            <h4 class="cv-detail-title">LLM Message Chain (${messageChain.length} messages)</h4>
            <div class="cv-message-chain">
              ${messageChain.map(msg => `
                <div class="cv-chain-msg cv-chain-${msg.role || 'unknown'}">
                  <span class="cv-chain-role">${escapeHtml(msg.role || 'unknown')}</span>
                  <div class="cv-chain-content">${escapeHtml(truncateText(msg.content || (msg.tool_invocations ? '[tool call]' : ''), 500))}</div>
                  ${msg.tool_invocations ? msg.tool_invocations.map(t => `
                    <div class="cv-chain-tool">&#x2699; ${escapeHtml(t.function?.name || 'tool')}(${escapeHtml(truncateText(t.function?.arguments || '', 100))})</div>
                  `).join('') : ''}
                  ${msg.tool_call_name ? `<div class="cv-chain-tool">&#x2190; ${escapeHtml(msg.tool_call_name)}</div>` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- Tools available -->
        ${tools.length > 0 ? `
          <div class="cv-detail-section">
            <h4 class="cv-detail-title">Available Tools (${tools.length})</h4>
            <div class="cv-tools-list">
              ${tools.map(t => `
                <div class="cv-tool-item">
                  <span class="cv-tool-name">${escapeHtml(t.function?.name || 'unnamed')}</span>
                  <span class="cv-tool-desc">${escapeHtml(truncateText(t.function?.description || '', 120))}</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- Prompt (raw or extracted) -->
        <div class="cv-detail-section">
          <div class="cv-detail-section-header">
            <h4 class="cv-detail-title">Prompt</h4>
            <button class="cv-copy-btn" data-action="copy" data-copy-target="prompt" title="Copy prompt text to clipboard">Copy</button>
          </div>
          <div class="cv-code-block">${escapeHtml(interaction.prompt || 'N/A')}</div>
        </div>

        <!-- Response -->
        <div class="cv-detail-section">
          <div class="cv-detail-section-header">
            <h4 class="cv-detail-title">Response</h4>
            <button class="cv-copy-btn" data-action="copy" data-copy-target="response" title="Copy response text to clipboard">Copy</button>
          </div>
          <div class="cv-code-block">${escapeHtml(interaction.response || 'N/A')}</div>
        </div>

        <!-- Variable Diff -->
        ${variableDiff ? `
          <div class="cv-detail-section">
            <h4 class="cv-detail-title">Variable Changes</h4>
            <div class="cv-var-diff">
              ${variableDiff.map(v => `
                <div class="cv-var-row cv-var-${v.status}">
                  <span class="cv-var-key">${escapeHtml(v.key)}</span>
                  ${v.status === 'changed' ? `
                    <span class="cv-var-old">${escapeHtml(truncateText(String(v.before), 60))}</span>
                    <span class="cv-var-arrow">&#x2192;</span>
                    <span class="cv-var-new">${escapeHtml(truncateText(String(v.after), 60))}</span>
                  ` : v.status === 'added' ? `
                    <span class="cv-var-new">+ ${escapeHtml(truncateText(String(v.after), 80))}</span>
                  ` : `
                    <span class="cv-var-old">- ${escapeHtml(truncateText(String(v.before), 80))}</span>
                  `}
                </div>
              `).join('')}
              ${variableDiff.length === 0 ? '<div class="cv-var-unchanged">No changes</div>' : ''}
            </div>
          </div>
        ` : ''}

        <!-- Raw pre/post for full inspection -->
        ${interaction.preStepVariable ? `
          <div class="cv-detail-section">
            <div class="cv-detail-section-header">
              <h4 class="cv-detail-title">Pre-Step Variables (raw)</h4>
              <button class="cv-copy-btn" data-action="copy-json" data-copy-content="pre" title="Copy pre-step variables as JSON">Copy</button>
            </div>
            <div class="cv-code-block cv-vars-block">${escapeHtml(formatJsonForDisplay(interaction.preStepVariable))}</div>
          </div>
        ` : ''}

        ${interaction.postStepVariable ? `
          <div class="cv-detail-section">
            <div class="cv-detail-section-header">
              <h4 class="cv-detail-title">Post-Step Variables (raw)</h4>
              <button class="cv-copy-btn" data-action="copy-json" data-copy-content="post" title="Copy post-step variables as JSON">Copy</button>
            </div>
            <div class="cv-code-block cv-vars-block">${escapeHtml(formatJsonForDisplay(interaction.postStepVariable))}</div>
          </div>
        ` : ''}

        ${tags ? `
          <div class="cv-detail-section">
            <h4 class="cv-detail-title">Tags</h4>
            <div class="cv-tags-container">${tags}</div>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function getTagColorClass(tagName) {
  if (tagName === 'turn_id' || tagName === 'entities') return 'cv-tag-purple';
  if (tagName === 'prompt_template_dev_name') return 'cv-tag-blue';
  if (tagName === 'model' || tagName === 'feature') return 'cv-tag-teal';
  if (tagName.includes('error') || tagName.includes('Error')) return 'cv-tag-red';
  if (tagName.includes('action') || tagName.includes('topic')) return 'cv-tag-orange';
  return 'cv-tag-default';
}

function formatTime(timestamp) {
  if (!timestamp) return '';
  const dt = new Date(timestamp);
  if (isNaN(dt.getTime())) return '';
  const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
  if (_tz) opts.timeZone = _tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

function formatJsonForDisplay(data) {
  if (!data) return '';
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { return data; }
  }
  return JSON.stringify(data, null, 2);
}

function tryParseJson(str) {
  if (!str || typeof str !== 'string') return null;
  try { return JSON.parse(str); } catch (_) { return null; }
}

/**
 * Build a diff between pre and post step variables.
 * Returns array of { key, status: 'added'|'removed'|'changed'|'unchanged', before, after }
 */
function buildVariableDiff(pre, post) {
  const preObj = typeof pre === 'object' ? pre : tryParseJson(pre);
  const postObj = typeof post === 'object' ? post : tryParseJson(post);
  if (!preObj && !postObj) return null;

  const result = [];
  const allKeys = new Set([
    ...Object.keys(preObj || {}),
    ...Object.keys(postObj || {})
  ]);

  for (const key of allKeys) {
    const before = preObj?.[key];
    const after = postObj?.[key];
    const bStr = JSON.stringify(before);
    const aStr = JSON.stringify(after);

    if (before === undefined) {
      result.push({ key, status: 'added', before: null, after: aStr });
    } else if (after === undefined) {
      result.push({ key, status: 'removed', before: bStr, after: null });
    } else if (bStr !== aStr) {
      result.push({ key, status: 'changed', before: bStr, after: aStr });
    }
    // Skip unchanged
  }

  return result;
}
