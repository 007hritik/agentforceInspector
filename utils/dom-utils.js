// dom-utils.js — Shared DOM utilities for all views

/**
 * Decode HTML entities (handles double-encoding from Data Cloud).
 */
export function decodeEntities(str) {
  if (!str) return str;
  let decoded = String(str);
  for (let i = 0; i < 2; i++) {
    decoded = decoded
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#39;/g, "'")
      .replace(/&#x27;/g, "'");
  }
  return decoded;
}

/**
 * Escape HTML to prevent XSS. Decodes entities first to avoid double-encoding.
 */
export function escapeHtml(text) {
  if (!text) return '';
  const str = decodeEntities(String(text));
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Escape for use inside HTML attributes (quotes escaped).
 */
export function escapeAttr(text) {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

/**
 * Copy text to clipboard with visual feedback on a button element.
 */
export function copyToClipboard(text, btn, originalText) {
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    if (btn) {
      const orig = originalText || btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }
  }).catch((err) => {
    console.warn('Clipboard write failed:', err.message);
  });
}
