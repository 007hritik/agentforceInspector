// data-processor.js — Port of Apex + LWC data transformation logic

/**
 * Build conversation turns by grouping interactions by turn_id tag.
 * Also maps event logs to turns based on timestamp proximity.
 *
 * @param {Array} interactions - LLMInteraction objects from DataCloudApi
 * @param {Array} events - EventLog objects from SalesforceApi
 * @returns {Array} - ConversationTurn objects
 */
export function buildConversationTurns(interactions, events) {
  const turnMap = new Map();

  for (const interaction of interactions) {
    const turnId = cleanQuotedString(interaction.tags?.turn_id);
    if (!turnId) continue;

    if (!turnMap.has(turnId)) {
      const turn = {
        turnId,
        turnNumber: 0,
        userMessage: interaction.tags?.user_utterance
          ? cleanQuotedString(interaction.tags.user_utterance)
          : null,
        botResponse: null,
        timestamp: interaction.timestamp,
        interactions: [],
        events: [],
        hasError: false,
        interactionCount: 0
      };
      turnMap.set(turnId, turn);
    }

    const turn = turnMap.get(turnId);
    turn.interactions.push(interaction);

    // Update timestamp to earliest
    if (
      !turn.timestamp ||
      (interaction.timestamp && new Date(interaction.timestamp) < new Date(turn.timestamp))
    ) {
      turn.timestamp = interaction.timestamp;
    }

    // Set bot response from error handler or initial prompt
    if (interaction.isError) {
      turn.botResponse = interaction.response;
      turn.hasError = true;
    } else {
      const templateTag = interaction.tags?.prompt_template_dev_name || '';
      // Tag value may be quoted or contain HTML entities (possibly double-encoded)
      const cleanedTag = decodeHtmlEntities(decodeHtmlEntities(templateTag))
        .replace(/^"|"$/g, '');
      if (cleanedTag === 'AiCopilot__ReactInitialPrompt') {
        turn.botResponse = interaction.response;
      }
    }
  }

  // Sort turns by timestamp
  const turns = Array.from(turnMap.values());
  turns.sort((a, b) => {
    if (!a.timestamp && !b.timestamp) return 0;
    if (!a.timestamp) return -1;
    if (!b.timestamp) return 1;
    return new Date(a.timestamp) - new Date(b.timestamp);
  });

  // Assign turn numbers and fallback bot response
  turns.forEach((turn, index) => {
    turn.turnNumber = index + 1;
    turn.interactionCount = turn.interactions.length;

    // Fallback: if no bot response found, use the last interaction's response
    if (!turn.botResponse && turn.interactions.length > 0) {
      for (let i = turn.interactions.length - 1; i >= 0; i--) {
        if (turn.interactions[i].response) {
          turn.botResponse = turn.interactions[i].response;
          break;
        }
      }
    }
  });

  // Map event logs to turns based on timestamp windows
  if (events && events.length > 0 && turns.length > 0) {
    mapEventsToTurns(turns, events);
  }

  return turns;
}

/**
 * Map event logs to the closest turn by timestamp.
 * Events that fall between turn N start and turn N+1 start belong to turn N.
 */
function mapEventsToTurns(turns, events) {
  // Process and group events first
  const groupedEvents = processAndGroupLogs(events);

  for (const event of groupedEvents) {
    if (!event.timestamp) continue;
    const eventTime = new Date(event.timestamp).getTime();

    // Find which turn this event belongs to
    let bestTurn = turns[0];
    for (let i = 0; i < turns.length; i++) {
      const turnTime = turns[i].timestamp ? new Date(turns[i].timestamp).getTime() : 0;
      const nextTurnTime = i + 1 < turns.length && turns[i + 1].timestamp
        ? new Date(turns[i + 1].timestamp).getTime()
        : Infinity;

      if (eventTime >= turnTime && eventTime < nextTurnTime) {
        bestTurn = turns[i];
        break;
      }
    }

    bestTurn.events.push(event);
  }
}

/**
 * Calculate total tokens from all interactions.
 */
export function calculateTotalTokens(interactions) {
  let total = 0;
  for (const interaction of interactions) {
    if (interaction.tokens) {
      total += interaction.tokens;
    }
  }
  return total;
}

/**
 * Remove surrounding quotes and decode HTML entities from a string.
 * Data Cloud tag values sometimes contain &quot; and other HTML entities.
 */
export function cleanQuotedString(input) {
  if (!input) return input;
  let cleaned = input.trim();
  // Decode HTML entities (handles double-encoding like &amp;quot; → &quot; → ")
  // Run decode twice to handle double-encoded values from Data Cloud
  cleaned = decodeHtmlEntities(decodeHtmlEntities(cleaned));
  // Strip surrounding quotes
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.substring(1, cleaned.length - 1);
  }
  return cleaned;
}

/**
 * Decode HTML entities using regex (works in service workers and content scripts).
 */
function decodeHtmlEntities(str) {
  if (!str) return str;
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Enhance conversation data with UI properties.
 */
export function processConversationData(data, tz) {
  if (!data) return null;

  if (data.turns) {
    data.turns = data.turns.map((turn) => ({
      ...turn,
      formattedTimestamp: formatDateTime(turn.timestamp, tz),
      truncatedUserMessage: truncateText(turn.userMessage, 100),
      truncatedBotResponse: truncateText(turn.botResponse, 150),
      hasError:
        turn.hasError ||
        (turn.interactions && turn.interactions.some((i) => i.isError)),
      interactionCount: turn.interactions ? turn.interactions.length : 0,
      eventCount: turn.events ? turn.events.length : 0
    }));
  }

  return data;
}

/**
 * Process and group event logs for display.
 * Groups consecutive ContextSetup events and pairs PlannerActionOutput with its context vars.
 */
export function processAndGroupLogs(logs) {
  if (!logs || logs.length === 0) return [];

  const processed = [];
  let i = 0;

  while (i < logs.length) {
    const currentLog = logs[i];

    if (currentLog.eventType === 'ContextSetup') {
      const contextGroup = {
        ...currentLog,
        action: 'Context Variables Initialized',
        eventDetails: extractContextVariables(logs, i, false),
        id: currentLog.id + '_group',
        groupType: 'context-init'
      };
      processed.push(contextGroup);

      while (i < logs.length && logs[i].eventType === 'ContextSetup') {
        i++;
      }
    } else if (currentLog.eventType === 'PlannerActionOutput') {
      const contextDetails = extractContextVariables(logs, i + 1, true);
      const actionLog = {
        ...currentLog,
        eventDetails: contextDetails || currentLog.eventDetails,
        groupType: 'planner-action'
      };
      processed.push(actionLog);
      i++;

      while (i < logs.length && logs[i].eventType === 'ContextSetup') {
        i++;
      }
    } else {
      processed.push({ ...currentLog, groupType: 'event' });
      i++;
    }
  }

  return processed;
}

/**
 * Extract and format context variable details from event logs.
 */
export function extractContextVariables(logs, startIndex, cleanNames = false) {
  let details = '';
  let i = startIndex;

  while (i < logs.length && logs[i].eventType === 'ContextSetup') {
    const log = logs[i];
    const nameMatch = /Name = ([^,]+)/.exec(log.action);
    const valueMatch = /Value\s*=\s*([^,]*)/.exec(log.action);

    if (nameMatch && valueMatch) {
      let varName = nameMatch[1].trim();
      if (cleanNames) {
        const parts = varName.split('.');
        varName = parts.length > 2 ? parts.slice(2).join('.') : varName;
      }
      details += `${varName}: ${valueMatch[1].trim()}\n`;
    }
    i++;
  }

  return details.trim();
}

/**
 * Format a datetime string for display.
 */
export function formatDateTime(dateTime, tz) {
  if (!dateTime) return '';
  const dt = new Date(dateTime);
  if (isNaN(dt.getTime())) return '';
  const opts = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  if (tz) opts.timeZone = tz;
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

/**
 * Truncate text to a max length.
 */
export function truncateText(text, maxLength) {
  if (!text || text.length <= maxLength) return text;
  return text.substring(0, maxLength) + '...';
}

// ============================================================
// NEW AI AGENT DATA MODEL → TURN STRUCTURE
// ============================================================

/**
 * Build conversation turns from the new AiAgent* data model.
 * Maps the new structure to the same turn format the views expect.
 *
 * @param {Object} agentData - { session, interactions, steps, messages, participants }
 * @returns {Object} - { turns, eventLogs, metadata } matching legacy format
 */
export function buildFromAgentModel(agentData) {
  const { session, interactions, steps, messages, participants } = agentData;

  // Log data shapes for debugging
  const stepTypes = [...new Set(steps.map(s => s.type))];
  const interactionTypes = [...new Set(interactions.map(i => i.type))];
  const messageTypes = [...new Set(messages.map(m => m.messageType))];

  // Group steps and messages by interactionId
  const stepsByInteraction = groupBy(steps, 'interactionId');
  const messagesByInteraction = groupBy(messages, 'interactionId');

  // Each AiAgentInteraction of type TURN = one conversation turn
  // Match case-insensitively in case values differ
  const turnInteractions = interactions.filter(i =>
    i.type && i.type.toUpperCase() === 'TURN'
  );

  const turns = turnInteractions.map((interaction, idx) => {
    const turnSteps = stepsByInteraction[interaction.interactionId] || [];
    const turnMessages = messagesByInteraction[interaction.interactionId] || [];

    // Messages: Input = user utterance, Output = bot response
    // Match case-insensitively
    const userMsg = turnMessages.find(m =>
      m.messageType && m.messageType.toLowerCase() === 'input'
    );
    const botMsg = turnMessages.find(m =>
      m.messageType && m.messageType.toLowerCase() === 'output'
    );

    // Steps: LLM_STEP = LLM interactions shown as clickable cards
    // Non-LLM steps (TOPIC_STEP, ACTION_STEP) are kept as stepEvents
    // but NOT added to turn.events — EventLog planner events fill that role
    // (merged later in popup.js to avoid double-counting)
    const llmSteps = turnSteps.filter(s => isLlmStep(s.type));
    const nonLlmSteps = turnSteps.filter(s => !isLlmStep(s.type));

    const hasError = turnSteps.some(s => hasRealError(s.error));

    return {
      turnId: interaction.interactionId,
      turnNumber: idx + 1,
      userMessage: userMsg?.content || null,
      botResponse: botMsg?.content || null,
      timestamp: interaction.startTime,
      topicApName: interaction.topicApName,
      traceId: interaction.traceId || null,
      interactions: llmSteps.map(step => ({ ...mapStepToInteraction(step), traceId: interaction.traceId || null })),
      events: [],  // populated later by EventLog merge in popup.js
      stepEvents: nonLlmSteps.map(step => mapStepToEvent(step)),
      hasError,
      interactionCount: llmSteps.length
    };
  });

  // Build flat event logs from all non-LLM steps (for timeline/technical views)
  const allEventSteps = steps.filter(s => !isLlmStep(s.type));
  const eventLogs = allEventSteps.map(step => mapStepToEvent(step));

  // Calculate total tokens from LLM steps (use enriched gateway data first)
  const allLlmSteps = steps.filter(s => isLlmStep(s.type));
  const totalTokens = allLlmSteps.reduce((sum, s) => {
    return sum + (Number(s.tokens) || 0);
  }, 0);

  // Find agent participant (non-OWNER role, or one with agentApName)
  const agent = participants.find(p =>
    p.role && p.role !== 'OWNER' && p.agentApName
  ) || participants.find(p => p.agentApName) || participants[0];

  const metadata = {
    messagingSessionId: session.sessionId,
    messagingSessionName: session.sessionId,
    status: realValueOrNull(session.endType) || 'Active',
    createdDate: session.startTime,
    endDate: session.endTime,
    channelType: realValueOrNull(session.channelType),
    agentName: agent?.agentApName || null,
    agentType: agent?.agentType || null,
    totalTurns: turns.length,
    totalTokens,
    dataSource: 'AiAgentSession'
  };

  return { turns, eventLogs, metadata };
}

/**
 * Map an AiAgentInteractionStep (LLMExecutionStep) to the interaction
 * format expected by views.
 */
function mapStepToInteraction(step) {
  const attr = realValueOrNull(step.attribute);
  const inputJson = tryParseJson(step.inputValue);

  // Model/feature/tokens: prefer enriched gateway data, fall back to attribute JSON
  const model = step.model
    || extractJsonField(attr, 'model')
    || extractJsonField(attr, 'modelName')
    || null;
  const feature = step.feature
    || extractJsonField(attr, 'feature')
    || null;
  const tokens = step.tokens
    || Number(extractJsonField(attr, 'totalTokens'))
    || 0;

  // Prompt: prefer enriched gateway prompt, then extract from inputValue JSON messages
  const prompt = realValueOrNull(step.llmPrompt)
    || extractPromptFromInput(inputJson, step.inputValue);

  // Response: prefer enriched generation response, then outputValue
  const response = realValueOrNull(step.llmResponse)
    || realValueOrNull(step.outputValue);

  return {
    id: step.stepId,
    prompt,
    response,
    model,
    feature,
    tokens,
    timestamp: step.startTime,
    promptTemplate: step.name,
    isError: hasRealError(step.error),
    error: realValueOrNull(step.error),
    feedback: step.feedback || null,
    tags: buildTagsFromStep(step),
    preStepVariable: realValueOrNull(step.preStepVariable),
    postStepVariable: realValueOrNull(step.postStepVariable),
    rawInput: realValueOrNull(step.inputValue),
    spanId: step.spanId || null
  };
}

/**
 * Extract user-facing prompt text from the LLM step's inputValue JSON.
 * The inputValue contains a messages array with role/content objects.
 */
function extractPromptFromInput(inputJson, rawInput) {
  if (!inputJson || !inputJson.messages || !Array.isArray(inputJson.messages)) {
    return realValueOrNull(rawInput);
  }
  // Return the last user message as the prompt summary
  const userMessages = inputJson.messages.filter(m => m.role === 'user');
  if (userMessages.length > 0) {
    return userMessages[userMessages.length - 1].content || realValueOrNull(rawInput);
  }
  return realValueOrNull(rawInput);
}

/**
 * Map an AiAgentInteractionStep (non-LLM) to the event format
 * expected by views.
 */
function mapStepToEvent(step) {
  const duration = (step.startTime && step.endTime)
    ? new Date(step.endTime).getTime() - new Date(step.startTime).getTime()
    : null;

  return {
    id: step.stepId,
    eventType: step.type,
    eventLabel: step.name,
    eventDetails: realValueOrNull(step.outputValue),
    action: realValueOrNull(step.inputValue),
    timestamp: step.startTime,
    duration: duration > 0 ? duration : null,
    isSuccessful: !hasRealError(step.error),
    error: realValueOrNull(step.error),
    groupType: getStepGroupType(step.type),
    spanId: step.spanId || null
  };
}

/**
 * Build a tags object from step attributes and variables.
 */
function buildTagsFromStep(step) {
  const tags = {};
  if (step.name) tags['step_name'] = step.name;
  if (step.generationRequestId) tags['generation_request_id'] = step.generationRequestId;
  if (step.generationResponseId) tags['generation_response_id'] = step.generationResponseId;

  // Extract known fields from attribute JSON
  const attr = step.attribute;
  if (attr) {
    const parsed = typeof attr === 'object' ? attr : tryParseJson(attr);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v != null) tags[k] = String(v);
      }
    }
  }
  return tags;
}

function extractJsonField(jsonOrStr, field) {
  if (!jsonOrStr) return null;
  const obj = typeof jsonOrStr === 'object' ? jsonOrStr : tryParseJson(jsonOrStr);
  if (obj && typeof obj === 'object') return obj[field] ?? null;
  return null;
}

function tryParseJson(str) {
  if (!str || typeof str !== 'string') return null;
  try { return JSON.parse(str); } catch (_) { return null; }
}

function isLlmStep(type) {
  if (!type) return false;
  const t = type.toLowerCase();
  return t === 'llm_step' || t === 'llmexecutionstep' || t.includes('llm');
}

/** Returns true only if the value represents an actual error (not a placeholder). */
function hasRealError(value) {
  if (!value) return false;
  const v = String(value).trim();
  return v !== '' && v !== 'NOT_SET' && v !== 'null' && v !== 'undefined';
}

/** Returns the value if it's real data, otherwise null. */
function realValueOrNull(value) {
  if (!value) return null;
  const v = String(value).trim();
  if (v === '' || v === 'NOT_SET' || v === 'null' || v === 'undefined') return null;
  return value;
}

function getStepGroupType(type) {
  if (!type) return 'event';
  const t = type.toLowerCase();
  if (t === 'topic_step' || t.includes('topic')) return 'planner-action';
  if (t === 'action_step' || t.includes('action')) return 'planner-action';
  return 'event';
}

function groupBy(arr, key) {
  const map = {};
  for (const item of arr) {
    const k = item[key];
    if (!k) continue;
    if (!map[k]) map[k] = [];
    map[k].push(item);
  }
  return map;
}
