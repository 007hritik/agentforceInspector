// ai-agent-api.js — Queries the new AI Agent Session data model (ssot__AiAgent* DMOs)
// Falls back gracefully if these objects don't exist on the org.
//
// Actual Data Cloud field names (discovered via SELECT *):
//   Tables:  "ssot__AiAgentSession__dlm", "ssot__AiAgentInteraction__dlm",
//            "ssot__AiAgentInteractionStep__dlm", "ssot__AiAgentInteractionMessage__dlm",
//            "ssot__AiAgentSessionParticipant__dlm"
//   Fields:  all prefixed with ssot__ (e.g. "ssot__Id__c", "ssot__StartTimestamp__c")

const API_VERSION = 'v65.0';
const REQUEST_TIMEOUT_MS = 60000;
const LOG = '[AiAgentApi]';

export class AiAgentApi {
  constructor(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  updateCredentials(instanceUrl, sessionId) {
    this.instanceUrl = instanceUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
  }

  /**
   * Detect if an ID is a UUID (AiAgentSession ID) or a Salesforce ID (MessagingSession ID).
   */
  static isUUID(id) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  }

  /**
   * Load all session data from the new AI Agent data model.
   * Accepts either a MessagingSession ID (0Mw...) or an AiAgentSession UUID.
   * Returns null if the new model objects don't exist on the org.
   */
  async loadSessionData(inputId) {
    const sanitizedId = this._sanitizeId(inputId);
    const isUuid = AiAgentApi.isUUID(inputId.trim());

    // 1. Find the AiAgentSession
    let session;
    if (isUuid) {
      console.log(`${LOG} Querying AiAgentSession by ID (UUID): ${sanitizedId}`);
      session = await this._findSessionById(sanitizedId);
    } else {
      console.log(`${LOG} Querying AiAgentSession by MessagingSessionId: ${sanitizedId}`);
      session = await this._findSessionByMessagingId(sanitizedId);
    }

    if (!session) {
      console.warn(`${LOG} No AiAgentSession found for: ${sanitizedId}`);
      return null;
    }
    console.log(`${LOG} Found AiAgentSession: ${session.sessionId}`, session);

    // 2. Get interactions for this session
    console.log(`${LOG} Querying AiAgentInteraction for session: ${session.sessionId}`);
    const interactions = await this._getInteractions(session.sessionId);
    console.log(`${LOG} Found ${interactions.length} interactions`);
    if (interactions.length === 0) return null;

    const interactionIds = interactions.map(i => i.interactionId);

    // 3. Get steps, messages, participants in parallel
    console.log(`${LOG} Querying steps, messages, participants for ${interactionIds.length} interactions`);
    const [steps, messages, participants] = await Promise.all([
      this._getSteps(interactionIds),
      this._getMessages(interactionIds),
      this._getParticipants(session.sessionId)
    ]);
    console.log(`${LOG} Results — steps: ${steps.length}, messages: ${messages.length}, participants: ${participants.length}`);

    // 4. Enrich LLM steps with model/tokens/response from legacy tables
    //    (per Salesforce docs: join Step → GenAIGatewayRequest + GenAIGeneration + GenAiFeedback)
    const llmSteps = steps.filter(s =>
      s.generationRequestId && s.generationRequestId !== 'NOT_SET'
    );

    if (llmSteps.length > 0) {
      console.log(`${LOG} Enriching ${llmSteps.length} LLM steps via GenAIGateway/Generation/Feedback`);
      const enrichment = await this._enrichLlmSteps(llmSteps);
      for (const step of steps) {
        const e = enrichment[step.stepId];
        if (e) {
          step.model = e.model;
          step.feature = e.feature;
          step.tokens = e.tokens;
          step.llmPrompt = e.prompt;
          step.llmResponse = e.response;
          step.feedback = e.feedback;
        }
      }
      console.log(`${LOG} Enriched ${Object.keys(enrichment).length} steps`);
    }

    // 5. Build participant lookup for message sender identification
    const participantMap = {};
    for (const p of participants) {
      participantMap[p.participantId] = p;
    }
    for (const msg of messages) {
      const sender = participantMap[msg.participantId];
      if (sender) {
        msg.senderRole = sender.role;
        msg.senderName = sender.agentApName || sender.agentType || sender.role;
      }
    }

    return { session, interactions, steps, messages, participants };
  }

  // ============================================================
  // QUERY METHODS — exact field names from Data Cloud
  // ============================================================

  async _findSessionByMessagingId(messagingSessionId) {
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__StartTimestamp__c",
      "ssot__EndTimestamp__c",
      "ssot__VariableText__c",
      "ssot__SessionOwnerId__c",
      "ssot__AiAgentChannelType__c",
      "ssot__AiAgentSessionEndType__c",
      "ssot__RelatedMessagingSessionId__c"
    FROM "ssot__AiAgentSession__dlm"
    WHERE "ssot__RelatedMessagingSessionId__c" = '${messagingSessionId}'
    LIMIT 1`;

    const rows = await this._executeSQL(sql);
    if (rows.length === 0) return null;
    return this._mapSessionRow(rows[0]);
  }

  async _findSessionById(sessionId) {
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__StartTimestamp__c",
      "ssot__EndTimestamp__c",
      "ssot__VariableText__c",
      "ssot__SessionOwnerId__c",
      "ssot__AiAgentChannelType__c",
      "ssot__AiAgentSessionEndType__c",
      "ssot__RelatedMessagingSessionId__c"
    FROM "ssot__AiAgentSession__dlm"
    WHERE "ssot__Id__c" = '${sessionId}'
    LIMIT 1`;

    const rows = await this._executeSQL(sql);
    if (rows.length === 0) return null;
    return this._mapSessionRow(rows[0]);
  }

  _mapSessionRow(r) {
    console.log(`${LOG} Session row columns:`, Object.keys(r));
    return {
      sessionId: r['ssot__Id__c'],
      startTime: r['ssot__StartTimestamp__c'],
      endTime: r['ssot__EndTimestamp__c'],
      variables: this._parseJson(r['ssot__VariableText__c']),
      sessionOwnerId: r['ssot__SessionOwnerId__c'],
      channelType: r['ssot__AiAgentChannelType__c'],
      endType: r['ssot__AiAgentSessionEndType__c'],
      messagingSessionId: r['ssot__RelatedMessagingSessionId__c']
    };
  }

  async _getInteractions(sessionId) {
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__AiAgentSessionId__c",
      "ssot__AiAgentInteractionType__c",
      "ssot__StartTimestamp__c",
      "ssot__EndTimestamp__c",
      "ssot__AttributeText__c",
      "ssot__TelemetryTraceId__c",
      "ssot__TelemetryTraceSpanId__c",
      "ssot__TopicApiName__c",
      "ssot__SessionOwnerId__c"
    FROM "ssot__AiAgentInteraction__dlm"
    WHERE "ssot__AiAgentSessionId__c" = '${this._sanitizeId(sessionId)}'
    ORDER BY "ssot__StartTimestamp__c" ASC`;

    const rows = await this._executeSQL(sql);
    if (rows.length > 0) console.log(`${LOG} Interaction row columns:`, Object.keys(rows[0]));
    return rows.map(r => ({
      interactionId: r['ssot__Id__c'],
      sessionId: r['ssot__AiAgentSessionId__c'],
      type: r['ssot__AiAgentInteractionType__c'],
      startTime: this._parseTimestamp(r['ssot__StartTimestamp__c']),
      endTime: this._parseTimestamp(r['ssot__EndTimestamp__c']),
      attribute: r['ssot__AttributeText__c'],
      traceId: r['ssot__TelemetryTraceId__c'],
      spanId: r['ssot__TelemetryTraceSpanId__c'],
      topicApName: r['ssot__TopicApiName__c'],
      sessionOwnerId: r['ssot__SessionOwnerId__c']
    }));
  }

  async _getSteps(interactionIds) {
    if (interactionIds.length === 0) return [];

    const inClause = interactionIds.map(id => `'${this._sanitizeId(id)}'`).join(',');
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__AiAgentInteractionId__c",
      "ssot__PrevStepId__c",
      "ssot__AiAgentInteractionStepType__c",
      "ssot__StartTimestamp__c",
      "ssot__EndTimestamp__c",
      "ssot__PreStepVariableText__c",
      "ssot__PostStepVariableText__c",
      "ssot__InputValueText__c",
      "ssot__OutputValueText__c",
      "ssot__ErrorMessageText__c",
      "ssot__AttributeText__c",
      "ssot__Name__c",
      "ssot__GenAiGatewayRequestId__c",
      "ssot__GenAiGatewayResponseId__c",
      "ssot__GenerationId__c",
      "ssot__TelemetryTraceSpanId__c"
    FROM "ssot__AiAgentInteractionStep__dlm"
    WHERE "ssot__AiAgentInteractionId__c" IN (${inClause})
    ORDER BY "ssot__StartTimestamp__c" ASC`;

    const rows = await this._executeSQL(sql);
    if (rows.length > 0) console.log(`${LOG} Step row columns:`, Object.keys(rows[0]));
    return rows.map(r => ({
      stepId: r['ssot__Id__c'],
      interactionId: r['ssot__AiAgentInteractionId__c'],
      parentStep: r['ssot__PrevStepId__c'],
      type: r['ssot__AiAgentInteractionStepType__c'],
      startTime: this._parseTimestamp(r['ssot__StartTimestamp__c']),
      endTime: this._parseTimestamp(r['ssot__EndTimestamp__c']),
      preStepVariable: this._parseJson(r['ssot__PreStepVariableText__c']),
      postStepVariable: this._parseJson(r['ssot__PostStepVariableText__c']),
      inputValue: r['ssot__InputValueText__c'],
      outputValue: r['ssot__OutputValueText__c'],
      error: r['ssot__ErrorMessageText__c'],
      attribute: r['ssot__AttributeText__c'],
      name: r['ssot__Name__c'],
      generationRequestId: r['ssot__GenAiGatewayRequestId__c'],
      generationResponseId: r['ssot__GenAiGatewayResponseId__c'],
      generationId: r['ssot__GenerationId__c'],
      spanId: r['ssot__TelemetryTraceSpanId__c']
    }));
  }

  async _getMessages(interactionIds) {
    if (interactionIds.length === 0) return [];

    const inClause = interactionIds.map(id => `'${this._sanitizeId(id)}'`).join(',');
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__AiAgentInteractionId__c",
      "ssot__AiAgentInteractionMessageType__c",
      "ssot__AiAgentInteractionMsgContentType__c",
      "ssot__ContentText__c",
      "ssot__MessageSentTimestamp__c",
      "ssot__AiAgentSessionParticipantId__c",
      "ssot__ParentMessageId__c"
    FROM "ssot__AiAgentInteractionMessage__dlm"
    WHERE "ssot__AiAgentInteractionId__c" IN (${inClause})
    ORDER BY "ssot__MessageSentTimestamp__c" ASC`;

    const rows = await this._executeSQL(sql);
    if (rows.length > 0) console.log(`${LOG} Message row columns:`, Object.keys(rows[0]));
    return rows.map(r => ({
      messageId: r['ssot__Id__c'],
      interactionId: r['ssot__AiAgentInteractionId__c'],
      messageType: r['ssot__AiAgentInteractionMessageType__c'],
      contentType: r['ssot__AiAgentInteractionMsgContentType__c'],
      content: r['ssot__ContentText__c'],
      timestamp: this._parseTimestamp(r['ssot__MessageSentTimestamp__c']),
      participantId: r['ssot__AiAgentSessionParticipantId__c'],
      parentMessageId: r['ssot__ParentMessageId__c']
    }));
  }

  /**
   * Enrich LLM steps by joining with GenAIGatewayRequest, GenAIGeneration, and GenAiFeedback.
   * This follows the official Salesforce docs pattern for getting prompt/response/feedback data.
   * Returns a map of stepId → { model, feature, tokens, prompt, response, feedback }.
   */
  async _enrichLlmSteps(llmSteps) {
    const stepIds = llmSteps.map(s => `'${this._sanitizeId(s.stepId)}'`).join(',');

    const sql = `SELECT
      step."ssot__Id__c" AS stepId,
      req.model__c AS model,
      req.feature__c AS feature,
      req.totalTokens__c AS tokens,
      req.prompt__c AS prompt,
      gen.responseText__c AS response
    FROM "ssot__AiAgentInteractionStep__dlm" step
    LEFT JOIN GenAIGatewayRequest__dlm req
      ON step."ssot__GenAiGatewayRequestId__c" = req.gatewayRequestId__c
    LEFT JOIN GenAIGatewayResponse__dlm resp
      ON req.gatewayRequestId__c = resp.generationRequestId__c
    LEFT JOIN GenAIGeneration__dlm gen
      ON resp.generationResponseId__c = gen.generationResponseId__c
    WHERE step."ssot__Id__c" IN (${stepIds})`;

    const map = {};
    try {
      const rows = await this._executeSQL(sql);
      for (const r of rows) {
        const id = r['stepId'] || r['ssot__Id__c'];
        if (id && !map[id]) {
          map[id] = {
            model: r['model'] || r['model__c'] || null,
            feature: r['feature'] || r['feature__c'] || null,
            tokens: Number(r['tokens'] || r['totalTokens__c'] || 0),
            prompt: r['prompt'] || r['prompt__c'] || null,
            response: r['response'] || r['responseText__c'] || null,
            feedback: null
          };
        }
      }
    } catch (err) {
      console.warn(`${LOG} Step enrichment JOIN failed, trying simple gateway query:`, err.message);
      // Fallback: simple query without JOINs
      return this._enrichLlmStepsFallback(llmSteps);
    }

    // Try to get feedback data (non-critical)
    try {
      const genIds = llmSteps
        .filter(s => s.generationId && s.generationId !== 'NOT_SET')
        .map(s => ({ stepId: s.stepId, genId: s.generationId }));

      if (genIds.length > 0) {
        const genInClause = genIds.map(g => `'${this._sanitizeId(g.genId)}'`).join(',');
        const fbSql = `SELECT
          generationId__c,
          feedback__c
        FROM GenAiFeedback__dlm
        WHERE generationId__c IN (${genInClause})`;

        const fbRows = await this._executeSQL(fbSql);
        const fbMap = {};
        for (const r of fbRows) {
          fbMap[r['generationId__c']] = r['feedback__c'];
        }
        // Merge feedback into step map
        for (const { stepId, genId } of genIds) {
          if (map[stepId] && fbMap[genId]) {
            map[stepId].feedback = fbMap[genId];
          }
        }
      }
    } catch (err) {
      console.warn(`${LOG} Feedback query failed (non-critical):`, err.message);
    }

    return map;
  }

  async _enrichLlmStepsFallback(llmSteps) {
    const ids = [...new Set(llmSteps.map(s => s.generationRequestId).filter(Boolean))];
    const inClause = ids.map(id => `'${this._sanitizeId(id)}'`).join(',');
    const sql = `SELECT
      gatewayRequestId__c, model__c, feature__c, totalTokens__c
    FROM GenAIGatewayRequest__dlm
    WHERE gatewayRequestId__c IN (${inClause})`;

    const map = {};
    try {
      const rows = await this._executeSQL(sql);
      const gwMap = {};
      for (const r of rows) {
        gwMap[r['gatewayRequestId__c']] = r;
      }
      for (const step of llmSteps) {
        const gw = gwMap[step.generationRequestId];
        if (gw) {
          map[step.stepId] = {
            model: gw['model__c'] || null,
            feature: gw['feature__c'] || null,
            tokens: Number(gw['totalTokens__c'] || 0),
            prompt: null,
            response: null,
            feedback: null
          };
        }
      }
    } catch (err) {
      console.warn(`${LOG} Fallback enrichment also failed:`, err.message);
    }
    return map;
  }

  async _getParticipants(sessionId) {
    const sql = `SELECT
      "ssot__Id__c",
      "ssot__AiAgentSessionId__c",
      "ssot__AiAgentSessionParticipantRole__c",
      "ssot__AiAgentApiName__c",
      "ssot__AiAgentVersionApiName__c",
      "ssot__AiAgentType__c",
      "ssot__AiAgentTemplateApiName__c",
      "ssot__ParticipantId__c",
      "ssot__ParticipantObject__c",
      "ssot__ParticipantAttributeText__c"
    FROM "ssot__AiAgentSessionParticipant__dlm"
    WHERE "ssot__AiAgentSessionId__c" = '${this._sanitizeId(sessionId)}'`;

    try {
      const rows = await this._executeSQL(sql);
      if (rows.length > 0) console.log(`${LOG} Participant row columns:`, Object.keys(rows[0]));
      return rows.map(r => ({
        participantId: r['ssot__Id__c'],
        role: r['ssot__AiAgentSessionParticipantRole__c'],
        agentApName: r['ssot__AiAgentApiName__c'],
        agentVersionApName: r['ssot__AiAgentVersionApiName__c'],
        agentType: r['ssot__AiAgentType__c'],
        agentTemplateApName: r['ssot__AiAgentTemplateApiName__c'],
        participantEntityId: r['ssot__ParticipantId__c'],
        participantObject: r['ssot__ParticipantObject__c'],
        attributes: this._parseJson(r['ssot__ParticipantAttributeText__c'])
      }));
    } catch (err) {
      console.warn(`${LOG} Participant query failed (non-critical):`, err.message);
      return [];
    }
  }

  // ============================================================
  // DATA CLOUD SQL EXECUTION
  // ============================================================

  async _executeSQL(sql) {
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
        console.error(`${LOG} SQL query failed (${response.status}):`, errorBody);
        console.error(`${LOG} Failed SQL:`, sql.replace(/\s+/g, ' ').trim());
        if (response.status === 401) throw new Error('SESSION_EXPIRED');
        if (response.status === 404 || response.status === 400) {
          throw new Error('NEW_MODEL_UNAVAILABLE');
        }
        throw new Error(`AI Agent query error ${response.status}: ${errorBody}`);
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
      if (err.name === 'AbortError') throw new Error('REQUEST_TIMEOUT');
      throw err;
    }
  }

  async _getNextBatch(nextBatchId) {
    const url = `${this.instanceUrl}/services/data/${API_VERSION}/ssot/queryv2/${encodeURIComponent(nextBatchId)}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.sessionId}`,
        'Content-Type': 'application/json'
      }
    });
    if (!response.ok) throw new Error(`Pagination error ${response.status}`);
    return response.json();
  }

  _parseResults(output) {
    if (!output || !output.data || output.data.length === 0) return [];
    const cols = this._getColumnNames(output.metadata);
    return output.data.map(row => {
      const d = row.rowData || row;
      const obj = {};
      for (let i = 0; i < cols.length && i < d.length; i++) obj[cols[i]] = d[i];
      return obj;
    });
  }

  _parseResultsWithMetadata(output, metadata) {
    if (!output || !output.data || output.data.length === 0) return [];
    const cols = this._getColumnNames(metadata);
    return output.data.map(row => {
      const d = row.rowData || row;
      const obj = {};
      for (let i = 0; i < cols.length && i < d.length; i++) obj[cols[i]] = d[i];
      return obj;
    });
  }

  _getColumnNames(metadata) {
    if (!metadata) return [];
    return Object.entries(metadata)
      .filter(([, v]) => v && typeof v.placeInOrder === 'number')
      .sort(([, a], [, b]) => a.placeInOrder - b.placeInOrder)
      .map(([key]) => key);
  }

  _parseTimestamp(value) {
    if (!value) return null;
    if (typeof value === 'number') return new Date(value).toISOString();
    if (typeof value === 'string') {
      const num = Number(value);
      if (!isNaN(num) && value.length > 8) return new Date(num).toISOString();
      return value;
    }
    return null;
  }

  _parseJson(value) {
    if (!value) return null;
    try { return JSON.parse(value); } catch (_) { return value; }
  }

  _sanitizeId(id) {
    if (!id) return '';
    // Allow hyphens for UUID format (new model uses UUIDs, not Salesforce 18-char IDs)
    return id.replace(/[^a-zA-Z0-9\-]/g, '');
  }
}
