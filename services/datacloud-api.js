// datacloud-api.js — Data Cloud SQL query API client

const API_VERSION = 'v65.0';
const REQUEST_TIMEOUT_MS = 60000; // Data Cloud queries can be slower

export class DataCloudApi {
  constructor(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  /** Update credentials (e.g. after session refresh). */
  updateCredentials(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  /**
   * Check if Data Cloud query API is available on this org.
   * @returns {Promise<boolean>}
   */
  async isAvailable() {
    try {
      // Lightweight query to test availability
      await this.executeSQL('SELECT 1');
      return true;
    } catch (_) {
      return false;
    }
  }

  async executeSQL(sql) {
    const url = `${this.instanceUrl}/services/data/${API_VERSION}/ssot/queryv2`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.sessionId}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ sql }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorBody = await response.text();
        if (response.status === 401) {
          throw new Error('SESSION_EXPIRED');
        }
        if (response.status === 404 || response.status === 400) {
          throw new Error('DATA_CLOUD_UNAVAILABLE');
        }
        throw new Error(`Data Cloud query error ${response.status}: ${errorBody}`);
      }

      const output = await response.json();
      let results = this._parseResults(output);

      let nextBatchId = output.done ? null : output.nextBatchId;
      const metadata = output.metadata;

      while (nextBatchId) {
        const batch = await this._getNextBatch(nextBatchId);
        results = results.concat(this._parseResultsWithMetadata(batch, metadata));
        nextBatchId = batch.done ? null : batch.nextBatchId;
      }

      return results;
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error('REQUEST_TIMEOUT');
      }
      throw err;
    }
  }

  async queryInteractions(messagingSessionId) {
    const sanitizedId = this._sanitizeId(messagingSessionId);

    const sql = `SELECT
      r.gatewayRequestId__c,
      r.prompt__c,
      r.feature__c,
      r.model__c,
      r.totalTokens__c,
      r.timestamp__c,
      gen.responseText__c,
      t.tag__c,
      t.tagValue__c
    FROM GenAIGatewayRequest__dlm r
    LEFT JOIN GenAIGatewayResponse__dlm resp
      ON r.gatewayRequestId__c = resp.generationRequestId__c
    LEFT JOIN GenAIGeneration__dlm gen
      ON resp.generationResponseId__c = gen.generationResponseId__c
    LEFT JOIN GenAIGatewayRequestTag__dlm t
      ON r.gatewayRequestId__c = t.parent__c
    WHERE r.gatewayRequestId__c IN (
      SELECT DISTINCT req.gatewayRequestId__c
      FROM GenAIGatewayRequest__dlm req
      INNER JOIN GenAIGatewayRequestTag__dlm tag
        ON req.gatewayRequestId__c = tag.parent__c
      WHERE tag.tag__c = 'entities'
        AND tag.tagValue__c LIKE '%${sanitizedId}%')
    ORDER BY r.timestamp__c ASC, t.tag__c ASC`;

    const rows = await this.executeSQL(sql);
    return this._buildInteractions(rows);
  }

  _parseResults(output) {
    if (!output || !output.data || output.data.length === 0) {
      return [];
    }
    const columnNames = this._getColumnNames(output.metadata);
    return output.data.map((row) => {
      const rowData = row.rowData || row;
      const obj = {};
      for (let i = 0; i < columnNames.length && i < rowData.length; i++) {
        obj[columnNames[i]] = rowData[i];
      }
      return obj;
    });
  }

  _parseResultsWithMetadata(output, metadata) {
    if (!output || !output.data || output.data.length === 0) {
      return [];
    }
    const columnNames = this._getColumnNames(metadata);
    return output.data.map((row) => {
      const rowData = row.rowData || row;
      const obj = {};
      for (let i = 0; i < columnNames.length && i < rowData.length; i++) {
        obj[columnNames[i]] = rowData[i];
      }
      return obj;
    });
  }

  _getColumnNames(metadata) {
    if (!metadata) return [];
    const entries = Object.entries(metadata)
      .filter(([, v]) => v && typeof v.placeInOrder === 'number')
      .sort(([, a], [, b]) => a.placeInOrder - b.placeInOrder);
    return entries.map(([key]) => key);
  }

  async _getNextBatch(nextBatchId) {
    const url = `${this.instanceUrl}/services/data/${API_VERSION}/ssot/queryv2/${encodeURIComponent(nextBatchId)}`;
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
        throw new Error(`Data Cloud pagination error ${response.status}: ${errorBody}`);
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

  _buildInteractions(rows) {
    const interactionMap = new Map();

    for (const row of rows) {
      const requestId = row['gatewayRequestId__c'];
      if (!requestId) continue;

      let interaction;
      if (interactionMap.has(requestId)) {
        interaction = interactionMap.get(requestId);
      } else {
        interaction = {
          id: requestId,
          prompt: row['prompt__c'] || null,
          feature: row['feature__c'] || null,
          model: row['model__c'] || null,
          response: row['responseText__c'] || null,
          promptTemplate: null,
          tokens: row['totalTokens__c'] ? Number(row['totalTokens__c']) : 0,
          timestamp: this._parseTimestamp(row['timestamp__c']),
          tags: {},
          isError: false
        };
        interactionMap.set(requestId, interaction);
      }

      const tagName = row['tag__c'];
      const tagValue = row['tagValue__c'];
      if (tagName && tagValue) {
        // Decode HTML entities in tag values (Data Cloud may double-encode)
        const decodedValue = this._decodeEntities(tagValue);
        interaction.tags[tagName] = decodedValue;
        if (tagName === 'prompt_template_dev_name') {
          interaction.promptTemplate = decodedValue;
          interaction.isError = decodedValue.includes('ErrorHandling');
        }
      }
    }

    const interactions = Array.from(interactionMap.values());
    interactions.sort((a, b) => {
      if (!a.timestamp && !b.timestamp) return 0;
      if (!a.timestamp) return -1;
      if (!b.timestamp) return 1;
      return new Date(a.timestamp) - new Date(b.timestamp);
    });

    return interactions;
  }

  _parseTimestamp(value) {
    if (!value) return null;
    if (typeof value === 'number') {
      return new Date(value).toISOString();
    }
    if (typeof value === 'string') {
      const num = Number(value);
      if (!isNaN(num) && value.length > 8) {
        return new Date(num).toISOString();
      }
      return value;
    }
    return null;
  }

  _sanitizeId(id) {
    if (!id) return '';
    return id.replace(/[^a-zA-Z0-9]/g, '');
  }

  _decodeEntities(str) {
    if (!str || typeof str !== 'string') return str;
    // Decode twice to handle double-encoded values (e.g. &amp;quot; → &quot; → ")
    let decoded = str;
    for (let i = 0; i < 2; i++) {
      decoded = decoded
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'");
    }
    return decoded;
  }
}
