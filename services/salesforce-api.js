// salesforce-api.js — Standard Salesforce REST API client (SOQL queries)

const API_VERSION = 'v65.0';
const REQUEST_TIMEOUT_MS = 30000;

export class SalesforceApi {
  constructor(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  /** Update credentials (e.g. after session refresh). */
  updateCredentials(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  async query(soql) {
    const url = `${this.instanceUrl}/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`;
    return this._fetch(url);
  }

  async queryMore(nextRecordsUrl) {
    const url = `${this.instanceUrl}${nextRecordsUrl}`;
    return this._fetch(url);
  }

  /**
   * Query all records with automatic pagination.
   */
  async queryAll(soql) {
    let result = await this.query(soql);
    const allRecords = [...(result.records || [])];

    while (!result.done && result.nextRecordsUrl) {
      result = await this.queryMore(result.nextRecordsUrl);
      allRecords.push(...(result.records || []));
    }

    return { totalSize: allRecords.length, done: true, records: allRecords };
  }

  async getSessionMetadata(messagingSessionId) {
    const soql = `SELECT Id, Name, Status, CreatedDate FROM MessagingSession WHERE Id = '${this._sanitizeId(messagingSessionId)}' LIMIT 1`;
    const result = await this.query(soql);

    if (!result.records || result.records.length === 0) {
      throw new Error('RECORD_NOT_FOUND');
    }

    const session = result.records[0];
    return {
      messagingSessionId: session.Id,
      messagingSessionName: session.Name,
      status: session.Status,
      createdDate: session.CreatedDate
    };
  }

  async findConversationSession(messagingSessionId) {
    const sessionId15 = messagingSessionId.substring(0, 15);

    // Strategy 1: Match the Apex approach — fetch all EngagedSession events
    // and filter in JS. EventLabel is not reliably filterable via REST LIKE.
    try {
      const soql = `SELECT ParentId, EventLabel FROM ConversationDefinitionEventLog WHERE LogType = 'EngagedSession' LIMIT 1000`;
      const result = await this.queryAll(soql);

      if (result.records) {
        for (const log of result.records) {
          if (log.EventLabel && log.EventLabel.includes(sessionId15)) {
            const match = log.EventLabel.match(/'([^']+)'/);
            return {
              parentId: log.ParentId,
              sessionId: match ? match[1] : null
            };
          }
        }
      }
    } catch (e) {
      console.warn('[Agentforce Inspector] EngagedSession query failed:', e.message);
    }

    // Strategy 2: Gateway tags fallback (returns parentId: null)
    return this._findSessionViaGatewayTags(messagingSessionId);
  }

  async _findSessionViaGatewayTags(messagingSessionId) {
    try {
      const soql = `SELECT parent__c FROM GenAIGatewayRequestTag__dlm WHERE tag__c = 'entities' AND tagValue__c LIKE '%${this._sanitizeId(messagingSessionId)}%' ORDER BY timestamp__c DESC LIMIT 1`;
      const tagResult = await this.query(soql);

      if (!tagResult.records || tagResult.records.length === 0) {
        return null;
      }

      const parentId = tagResult.records[0].parent__c;
      const reqSoql = `SELECT sessionId__c FROM GenAIGatewayRequest__dlm WHERE gatewayRequestId__c = '${this._sanitizeId(parentId)}' LIMIT 1`;
      const reqResult = await this.query(reqSoql);

      if (reqResult.records && reqResult.records.length > 0) {
        return {
          parentId: null,
          sessionId: reqResult.records[0].sessionId__c
        };
      }
    } catch (_) {
      // Gateway tag fallback not available
    }
    return null;
  }

  async getEventLogs(parentId) {
    if (!parentId) return [];

    const soql = `SELECT Id, EventTimestamp, EventLabel, EventDetails, LogType, Action, Duration, IsSuccessful FROM ConversationDefinitionEventLog WHERE ParentId = '${this._sanitizeId(parentId)}' ORDER BY EventTimestamp ASC LIMIT 1000`;

    const result = await this.queryAll(soql);
    if (!result.records) return [];

    return result.records.map((log) => ({
      id: log.Id,
      eventType: log.LogType,
      eventLabel: log.EventLabel,
      eventDetails: log.EventDetails,
      action: log.Action,
      duration: log.Duration,
      isSuccessful: log.IsSuccessful,
      timestamp: this._parseEventTimestamp(log.EventTimestamp)
    }));
  }

  /**
   * Fetch the current user's timezone (IANA format) from their Salesforce User record.
   * Uses /services/oauth2/userinfo to get userId, then queries User.TimeZoneSidKey.
   * Returns null if unavailable.
   */
  async getUserTimezone() {
    try {
      // Get current user ID via userinfo endpoint
      const userInfo = await this._fetch(`${this.instanceUrl}/services/oauth2/userinfo`);
      const userId = userInfo.user_id;
      if (!userId) return null;

      const result = await this.query(`SELECT TimeZoneSidKey FROM User WHERE Id = '${this._sanitizeId(userId)}' LIMIT 1`);
      if (result.records && result.records.length > 0) {
        const tz = result.records[0].TimeZoneSidKey || null;
        return tz;
      }
    } catch (_) {
      // Non-critical — timezone detection is best-effort
    }
    return null;
  }

  _parseEventTimestamp(value) {
    if (!value) return null;
    // Try as epoch milliseconds first (number or numeric string)
    const num = Number(value);
    if (!isNaN(num) && num > 1e12) {
      return new Date(num).toISOString();
    }
    // Try as ISO date string
    const dt = new Date(value);
    if (!isNaN(dt.getTime())) {
      return dt.toISOString();
    }
    return null;
  }

  _sanitizeId(id) {
    if (!id) return '';
    return id.replace(/[^a-zA-Z0-9]/g, '');
  }

  async _fetch(url) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.sessionId}`,
          'Content-Type': 'application/json'
        },
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorBody = await response.text();
        if (response.status === 401) {
          throw new Error('SESSION_EXPIRED');
        }
        if (response.status === 403) {
          throw new Error('PERMISSION_DENIED');
        }
        if (response.status === 404) {
          throw new Error('RECORD_NOT_FOUND');
        }
        throw new Error(`Salesforce API error ${response.status}: ${errorBody}`);
      }

      return response.json();
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error('REQUEST_TIMEOUT');
      }
      throw err;
    }
  }
}
