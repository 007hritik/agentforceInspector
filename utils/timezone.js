// timezone.js — Centralized timezone handling
// Reads the configured timezone from chrome.storage and provides formatting helpers.

const STORAGE_KEY = 'app_timezone';

/**
 * Get the configured timezone. Returns IANA timezone string (e.g. 'America/Los_Angeles')
 * or undefined for browser default. Always reads fresh from storage.
 */
export async function getTimezone() {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    return result[STORAGE_KEY] || undefined;
  } catch (_) {
    return undefined;
  }
}

/**
 * Set the timezone. Pass empty string or null to use browser default.
 */
export async function setTimezone(tz) {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: tz || '' });
  } catch (_) {
    // Storage not available
  }
}

/**
 * Format a timestamp as short time (HH:MM:SS) in the configured timezone.
 */
export function formatTime(timestamp, tz) {
  if (!timestamp) return '';
  const dt = new Date(timestamp);
  if (isNaN(dt.getTime())) return '';
  const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
  if (tz) opts.timeZone = tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

/**
 * Format a timestamp as date+time (e.g. "Mar 18, 02:30 PM") in the configured timezone.
 */
export function formatDateTime(timestamp, tz) {
  if (!timestamp) return '';
  const dt = new Date(timestamp);
  if (isNaN(dt.getTime())) return '';
  const opts = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  if (tz) opts.timeZone = tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

/**
 * Convert a Date to components in a specific timezone.
 * Returns { year, month, day, hour, minute, second }.
 */
export function datePartsInTz(date, tz) {
  const opts = {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  };
  if (tz) opts.timeZone = tz;
  const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date);
  const get = (type) => {
    const p = parts.find(p => p.type === type);
    return p ? p.value : '00';
  };
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') === '24' ? '00' : get('hour'),
    minute: get('minute'),
    second: get('second')
  };
}

/**
 * Common IANA timezones for the settings dropdown.
 */
export const TIMEZONE_OPTIONS = [
  { value: '', label: 'Browser Default' },
  { value: 'UTC', label: 'UTC' },
  { value: 'America/Los_Angeles', label: 'US Pacific (PT)' },
  { value: 'America/Denver', label: 'US Mountain (MT)' },
  { value: 'America/Chicago', label: 'US Central (CT)' },
  { value: 'America/New_York', label: 'US Eastern (ET)' },
  { value: 'Europe/London', label: 'London (GMT/BST)' },
  { value: 'Europe/Paris', label: 'Central Europe (CET)' },
  { value: 'Asia/Kolkata', label: 'India (IST)' },
  { value: 'Asia/Tokyo', label: 'Japan (JST)' },
  { value: 'Australia/Sydney', label: 'Sydney (AEST)' },
  { value: 'Pacific/Auckland', label: 'New Zealand (NZST)' }
];
