// sql-generator.js — Generates Data Cloud SQL queries for UI components

/**
 * SQL for a full turn (interaction + steps + messages).
 */
export function sqlForTurn(interactionId) {
  if (!interactionId) return '';
  return `SELECT i.*, step.*, msg.*
FROM "ssot__AiAgentInteraction__dlm" i
LEFT JOIN "ssot__AiAgentInteractionStep__dlm" step
  ON i."ssot__Id__c" = step."ssot__AiAgentInteractionId__c"
LEFT JOIN "ssot__AiAgentInteractionMessage__dlm" msg
  ON i."ssot__Id__c" = msg."ssot__AiAgentInteractionId__c"
WHERE i."ssot__Id__c" = '${sanitize(interactionId)}'
ORDER BY step."ssot__StartTimestamp__c" ASC`;
}

/**
 * SQL for an LLM step with GenAI enrichment (model, tokens, prompt, response).
 */
export function sqlForLlmStep(stepId) {
  if (!stepId) return '';
  return `SELECT step.*, req.model__c, req.totalTokens__c, req.prompt__c, gen.responseText__c
FROM "ssot__AiAgentInteractionStep__dlm" step
LEFT JOIN GenAIGatewayRequest__dlm req
  ON step."ssot__GenAiGatewayRequestId__c" = req.gatewayRequestId__c
LEFT JOIN GenAIGatewayResponse__dlm resp
  ON req.gatewayRequestId__c = resp.generationRequestId__c
LEFT JOIN GenAIGeneration__dlm gen
  ON resp.generationResponseId__c = gen.generationResponseId__c
WHERE step."ssot__Id__c" = '${sanitize(stepId)}'`;
}

/**
 * SQL for an event — detects source by ID format.
 * UUID → AiAgentInteractionStep (STDM), Salesforce ID → ConversationDefinitionEventLog.
 */
export function sqlForEvent(event) {
  if (!event || !event.id) return '';
  const id = sanitize(event.id);

  if (isUUID(event.id)) {
    return `SELECT * FROM "ssot__AiAgentInteractionStep__dlm"
WHERE "ssot__Id__c" = '${id}'`;
  }

  return `SELECT Id, EventTimestamp, EventLabel, EventDetails, LogType, Action, Duration, IsSuccessful
FROM ConversationDefinitionEventLog
WHERE Id = '${id}'`;
}

/**
 * SQL for all messages in an interaction.
 */
export function sqlForMessages(interactionId) {
  if (!interactionId) return '';
  return `SELECT * FROM "ssot__AiAgentInteractionMessage__dlm"
WHERE "ssot__AiAgentInteractionId__c" = '${sanitize(interactionId)}'
ORDER BY "ssot__SequenceNumber__c" ASC`;
}

/**
 * SQL for a full session overview.
 */
export function sqlForSession(sessionId) {
  if (!sessionId) return '';
  return `SELECT s.*, i.*, step.*
FROM "ssot__AiAgentSession__dlm" s
LEFT JOIN "ssot__AiAgentInteraction__dlm" i
  ON s."ssot__Id__c" = i."ssot__AiAgentSessionId__c"
LEFT JOIN "ssot__AiAgentInteractionStep__dlm" step
  ON i."ssot__Id__c" = step."ssot__AiAgentInteractionId__c"
WHERE s."ssot__Id__c" = '${sanitize(sessionId)}'
ORDER BY i."ssot__StartTimestamp__c" ASC, step."ssot__StartTimestamp__c" ASC`;
}

// --- Helpers ---

function sanitize(id) {
  if (!id) return '';
  return String(id).replace(/[^a-zA-Z0-9\-]/g, '');
}

function isUUID(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}
