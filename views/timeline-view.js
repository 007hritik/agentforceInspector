// timeline-view.js — Vertical timeline with colored markers
// Port of conversationTimeline LWC

import { truncateText } from '../utils/data-processor.js';
import { sqlForLlmStep, sqlForEvent } from '../utils/sql-generator.js';
import { escapeHtml, escapeAttr, copyToClipboard } from '../utils/dom-utils.js';

let _tz;
export function renderTimelineView(container, conversationData, timezone) {
  _tz = timezone;
  const items = buildTimelineItems(conversationData);

  if (items.length === 0) {
    container.innerHTML = '<p class="empty-msg">No timeline data available</p>';
    return;
  }

  container.innerHTML = `
    <div class="tl-container">
      <div class="tl-timeline">
        ${items.map((item, idx) => renderTimelineItem(item, idx, items.length)).join('')}
      </div>
    </div>
  `;

  // Bind SQL copy buttons
  container.addEventListener('click', (e) => {
    const sqlBtn = e.target.closest('[data-action="copy-sql"]');
    if (!sqlBtn) return;
    e.stopPropagation();
    copyToClipboard(sqlBtn.getAttribute('data-sql'), sqlBtn);
  });
}

function buildTimelineItems(data) {
  const items = [];
  if (!data) return items;

  // Add turns + interactions + responses
  if (data.turns) {
    data.turns.forEach((turn) => {
      // User message
      items.push({
        id: `turn-${turn.turnId}`,
        type: 'turn',
        timestamp: turn.timestamp,
        title: `Turn ${turn.turnNumber}`,
        subtitle: 'User Message',
        description: turn.userMessage,
        iconType: 'user',
        hasError: false
      });

      // Interactions
      if (turn.interactions) {
        turn.interactions.forEach((interaction) => {
          items.push({
            id: interaction.id,
            type: 'interaction',
            timestamp: interaction.timestamp,
            title: interaction.promptTemplate || 'LLM Interaction',
            subtitle: `${interaction.model || 'Unknown'} - ${interaction.tokens || 0} tokens`,
            description: truncateText(interaction.prompt, 100),
            iconType: interaction.isError ? 'error' : 'interaction',
            hasError: interaction.isError,
            metadata: { feature: interaction.feature, spanId: interaction.spanId, traceId: turn.traceId }
          });
        });
      }

      // Bot response
      if (turn.botResponse) {
        items.push({
          id: `response-${turn.turnId}`,
          type: 'response',
          timestamp: turn.timestamp,
          title: 'Agent Response',
          subtitle: turn.hasError ? 'Error occurred' : 'Success',
          description: truncateText(turn.botResponse, 150),
          iconType: 'bot',
          hasError: turn.hasError
        });
      }
    });
  }

  // Add ALL events (not just specific types)
  if (data.eventLogs) {
    data.eventLogs.forEach((event) => {
      items.push({
        id: event.id,
        type: 'event',
        timestamp: event.timestamp,
        title: event.eventType || 'Event',
        subtitle: event.action || event.eventLabel || '',
        description: event.eventDetails,
        iconType: 'event',
        hasError: false,
        metadata: { duration: event.duration }
      });
    });
  }

  // Sort by timestamp
  items.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  return items;
}

function renderTimelineItem(item, index, total) {
  const isLast = index === total - 1;
  const typeClass = `tl-type-${item.type}`;
  const errorClass = item.hasError ? 'tl-item-error' : '';

  return `
    <div class="tl-item ${typeClass} ${errorClass}">
      <div class="tl-marker">
        <div class="tl-icon tl-icon-${item.iconType}">
          ${getIcon(item.iconType)}
        </div>
        ${!isLast ? '<div class="tl-line"></div>' : ''}
      </div>
      <div class="tl-content">
        <div class="tl-content-header">
          <h3 class="tl-title">${escapeHtml(item.title)}</h3>
          <div class="tl-header-actions">
            ${getSqlForItem(item) ? `<button class="sql-btn" data-action="copy-sql" data-sql="${escapeAttr(getSqlForItem(item))}" title="Copy SQL">SQL</button>` : ''}
            <span class="tl-time">${formatTime(item.timestamp)}</span>
          </div>
        </div>
        ${item.subtitle ? `<div class="tl-subtitle">${escapeHtml(item.subtitle)}</div>` : ''}
        ${item.description ? `<div class="tl-description">${escapeHtml(item.description)}</div>` : ''}
        ${item.metadata ? renderMetadata(item.metadata) : ''}
      </div>
    </div>
  `;
}

function renderMetadata(metadata) {
  const items = [];
  if (metadata.feature) items.push(`<span class="tl-meta-item">&#x2699; ${escapeHtml(metadata.feature)}</span>`);
  if (metadata.duration) items.push(`<span class="tl-meta-item">&#x23F1; ${metadata.duration}ms</span>`);
  if (metadata.traceId) items.push(`<span class="tl-meta-item tl-meta-trace">trace: ${escapeHtml(metadata.traceId)}</span>`);
  if (metadata.spanId) items.push(`<span class="tl-meta-item tl-meta-trace">span: ${escapeHtml(metadata.spanId)}</span>`);
  if (items.length === 0) return '';
  return `<div class="tl-metadata">${items.join('')}</div>`;
}

function getIcon(type) {
  const icons = {
    user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="white"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>',
    bot: '<svg width="16" height="16" viewBox="0 0 24 24" fill="white"><path d="M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3z"/></svg>',
    interaction: '<svg width="14" height="14" viewBox="0 0 24 24" fill="#0070d2"><path d="M7 5h10v2H7zm0 8v-2l-4 3 4 3v-2h9c1.1 0 2-.9 2-2V9h-2v4H7z"/></svg>',
    error: '<svg width="14" height="14" viewBox="0 0 24 24" fill="#ea001e"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>',
    event: '<svg width="14" height="14" viewBox="0 0 24 24" fill="white"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 00.12-.61l-1.92-3.32a.49.49 0 00-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 00-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 00-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>'
  };
  return icons[type] || icons.event;
}

function formatTime(timestamp) {
  if (!timestamp) return '';
  const dt = new Date(timestamp);
  if (isNaN(dt.getTime())) return '';
  const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
  if (_tz) opts.timeZone = _tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

function getSqlForItem(item) {
  if (item.type === 'interaction') return sqlForLlmStep(item.id);
  if (item.type === 'event') return sqlForEvent({ id: item.id });
  return '';
}
