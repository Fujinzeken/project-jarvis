import { randomUUID } from 'node:crypto'

import {
  assistantActionSchema,
  openUrlActionSchema,
  type ActionExecutionResult,
  type ActionPlan,
  type ActionProposal,
  type ActionStep,
  type AssistantAction,
  type AppActionType,
  type ClarificationCandidate,
  type OpenUrlAction,
  type ProjectActionType,
} from '../shared/actions'
import { editorLabels, type ProjectConfig } from '../shared/projects'
import type { FileMatch } from './fileResolver'
import { OpenAiToolPlanner } from './toolPlanner'
import { createDefaultToolRegistry, type ToolRegistry } from './toolRegistry'
import { expandSpokenUrl, normalizeHttpUrl } from './url'

export { normalizeHttpUrl } from './url'

export type ActionRisk = 'low' | 'medium' | 'high'

const COMMAND_PATTERN =
  /^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:open|go\s+to|visit|launch|navigate\s+to|take\s+me\s+to|start)\s+(.+)$/i
const ACTION_REQUEST_PATTERN =
  /^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:open|go\s+to|visit|launch|navigate\s+to|take\s+me\s+to|start|switch\s+(?:back\s+)?to|focus|bring\s+(?:up|back)|show\s+me)\b/i
const APP_FOCUS_PATTERN =
  /^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:switch\s+(?:back\s+)?to|focus|bring\s+(?:up|back)|show\s+me)\b/i
const PROJECT_LANGUAGE_PATTERN = /\b(?:terminal|project|repo|repository|folder|vs\s*code|cursor|windsurf)\b/i
const MESSAGE_INTENT_PATTERN = /^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:(?:open|launch|start)\s+telegram\s+(?:and\s+)?)?(?:send\s+(?:a\s+)?message|dm\b|message\b|text\b|tell\b)/i
const MULTI_STEP_PATTERN =
  /\b(?:and\s+then|then|after\s+that|also|and\s+(?:open|send|read|search|find|tell|show|focus|launch))\b/i

function compactProjectName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function findProjectByName(
  projectName: string,
  projects: ProjectConfig[],
): ProjectConfig | undefined {
  const target = compactProjectName(projectName)
  return projects.find((project) => compactProjectName(project.name) === target)
}

function findProjectReference(
  transcript: string,
  projects: ProjectConfig[],
): ProjectConfig | undefined {
  const compactTranscript = compactProjectName(transcript)
  return projects.find((project) => {
    const compactName = compactProjectName(project.name)
    if (compactName.length < 4) {
      const escaped = project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(transcript)
    }
    return compactTranscript.includes(compactName)
  })
}

function cleanSpokenTarget(input: string): string {
  const target = input
    .trim()
    .replace(/[.,!;]+$/, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s+(?:in|with|using)\s+(?:my|the|a|an)?\s*(?:default\s+)?(?:web\s*)?browser\s*$/i, '')
    .replace(/\s+(?:in|with|using)\s+(?:my|the)?\s*(?:chrome|edge|firefox)\s*$/i, '')
    .replace(/\s+for\s+me\s*$/i, '')
    .replace(/\s+(?:website|web\s*site|site|page)\s*$/i, '')
    .replace(/^the\s+/i, '')
    .replace(/[.,!;]+$/, '')
    .trim()

  return expandSpokenUrl(target)
}

function projectCandidate(project: ProjectConfig): ClarificationCandidate {
  return {
    id: project.id,
    name: project.name,
    detail: project.path,
  }
}

function projectClarification(
  actionType: ProjectActionType,
  candidates: ProjectConfig[],
): ActionPlan {
  return {
    kind: 'clarification',
    actionType,
    message:
      candidates.length > 1 && new Set(candidates.map((candidate) => candidate.name.toLowerCase())).size === 1
        ? `I found multiple folders named “${candidates[0].name}”. Which one did you mean?`
        : 'I could not find an exact project. Which folder did you mean?',
    candidates: candidates.map(projectCandidate),
  }
}

function cleanRecipient(value: string): string {
  return value
    .trim()
    .replace(/^(?:the\s+)?(?:contact|user|person)\s+/i, '')
    .replace(/\s+(?:on|via)\s+telegram\b.*$/i, '')
    .replace(/^[@]+/, '')
    .replace(/[.,!;:]+$/, '')
    .trim()
}

function cleanMessage(value: string): string {
  return value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
}

function cleanAgentTarget(value: string): string {
  return value
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.?!]+$/, '')
    .trim()
}

function cleanAgentPrompt(value: string): string {
  return value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
}

export interface ParsedMessageCommand {
  recipient: string
  message: string | null
  platform: 'telegram' | null
}

export function parseMessageCommand(transcript: string): ParsedMessageCommand | null {
  if (!MESSAGE_INTENT_PATTERN.test(transcript)) return null
  const platform = /\btelegram\b/i.test(transcript) ? 'telegram' : null

  const text = transcript
    .trim()
    .replace(/^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?/i, '')
    .replace(/^(?:(?:can|could|would)\s+you\s+)?(?:(?:open|launch)\s+telegram\s+(?:and\s+)?)?/i, '')
    .replace(/^(?:open|launch)\s+telegram\s+(?:and\s+)?/i, '')

  const completePatterns = [
    /^send\s+(?:a\s+)?message\s+to\s+(.+?)\s+(?:on\s+telegram\s+)?(?:saying|that)\s+(.+)$/i,
    /^send\s+(?:a\s+)?message\s+to\s+(.+?)\s*[:,]\s*(?:and\s+)?(?:tell\s+(?:him|her|them)\s+)?(.+)$/i,
    /^(?:dm|message|text)\s+(.+?)\s*[:,]\s*(?:and\s+)?(?:tell\s+(?:him|her|them)\s+)?(.+)$/i,
    /^(?:dm|message|text)\s+(.+?)\s+(?:on\s+telegram\s+)?(?:saying|that)\s+(.+)$/i,
    /^tell\s+(.+?)\s+on\s+telegram\s*[:,]?\s*(?:that\s+)?(.+)$/i,
    /^tell\s+(\S+)\s+(?:that\s+)?(.+)$/i,
  ]

  for (const pattern of completePatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const recipient = cleanRecipient(match[1])
    const message = cleanMessage(match[2])
    if (recipient && message) return { recipient, message, platform }
  }

  const recipientOnlyPatterns = [
    /^send\s+(?:a\s+)?message\s+to\s+(.+?)\s*(?:on\s+telegram)?$/i,
    /^(?:dm|message|text)\s+(.+?)\s*(?:on\s+telegram)?$/i,
    /^tell\s+(.+?)\s*(?:on\s+telegram)?$/i,
  ]
  for (const pattern of recipientOnlyPatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const recipient = cleanRecipient(match[1])
    if (recipient) return { recipient, message: null, platform }
  }

  return null
}

export function parseFileCommand(transcript: string): string | null {
  const text = transcript
    .trim()
    .replace(/^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?/i, '')
    .replace(/^(?:(?:can|could|would)\s+you\s+)?/i, '')

  const patterns = [
    /^(?:find|locate|search\s+for)\s+(?:the\s+)?(?:file|document|folder|directory)\s+(?:called\s+|named\s+)?(.+)$/i,
    /^(?:open|show)\s+(?:the\s+)?(?:file|document|folder|directory)\s+(?:called\s+|named\s+)?(.+)$/i,
    /^(?:open|show)\s+(.+\.(?:pdf|docx?|xlsx?|pptx?|txt|md|csv|png|jpe?g|gif|webp|mp3|wav|mp4|mov|zip))$/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (!match) continue
    const query = match[1]
      .replace(/[.?!]+$/, '')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .trim()
    if (query) return query
  }
  return null
}

export function parseTextHandoffCommand(transcript: string): ActionPlan | null {
  const text = transcript
    .trim()
    .replace(/^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?/i, '')
    .replace(/^(?:(?:can|could|would)\s+you\s+)?/i, '')

  const targetPattern =
    /^(?:type|write|insert|paste)\s+(?:this|the following|this text)\s+(?:into|in)\s+(?!the\s+(?:active|focused)\s+(?:app|application|window|field)\b)(.+?)\s*:\s*(.+)$/i
  const targetMatch = text.match(targetPattern)
  if (targetMatch) {
    const targetApp = cleanAgentTarget(targetMatch[1])
    const body = cleanAgentPrompt(targetMatch[2])
    if (targetApp && body) {
      return {
        kind: 'action',
        proposal: {
          action: { type: 'type_text', text: body, targetApp },
          summary: `Type text into ${targetApp}`,
        },
      }
    }
  }

  const patterns = [
    /^(?:type|write|insert|paste)\s+(?:this|the following|this text)\s*(?:into\s+(?:the\s+)?(?:active|focused)\s+(?:app|application|window|field))?\s*[:,]\s*(.+)$/i,
    /^(?:type|write|insert|paste)\s*[:,]\s*(.+)$/i,
  ]

  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (!match) continue
    const body = cleanAgentPrompt(match[1])
    if (body) {
      return {
        kind: 'action',
        proposal: {
          action: { type: 'type_text', text: body },
          summary: 'Type text into the active app',
        },
      }
    }
  }

  if (
    /^(?:type|write|insert|paste)\s+(?:this|the following|this text)(?:\s+into\s+(?:the\s+)?(?:active|focused)\s+(?:app|application|window|field))?\s*$/i.test(
      text,
    )
  ) {
    return { kind: 'unsupported', message: 'What should I type?' }
  }
  return null
}

export function parseCodingAgentCommand(transcript: string): ActionPlan | null {
  const text = transcript
    .trim()
    .replace(/^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?/i, '')
    .replace(/^(?:(?:can|could|would)\s+you\s+)?/i, '')

  if (
    /^(?:read|check)\s+(?:the\s+)?(?:coding agent|opencode)(?:'s)?\s*(?:response|answer|reply|output)?\s*[.!?]*$/i.test(
      text,
    ) ||
    /^what\s+did\s+(?:the\s+)?(?:coding agent|opencode)\s+(?:say|respond|reply|answer)\b/i.test(text) ||
    /^what(?:'s| is)\s+(?:the\s+)?(?:coding agent|opencode)\s+(?:saying|response|answer)\b/i.test(text)
  ) {
    return {
      kind: 'action',
      proposal: {
        action: { type: 'read_agent_response', agent: 'opencode' },
        summary: 'Read the latest OpenCode response',
      },
    }
  }

  if (
    /^(?:what|which)\s+(?:is|was)?\s*(?:the\s+)?(?:coding agent|opencode)\s+(?:working\s+on|doing|session|project)\b/i.test(
      text,
    ) ||
    /^(?:read|check|show)\s+(?:the\s+)?(?:coding agent|opencode)\s+(?:status|session|project)\b/i.test(
      text,
    ) ||
    /^where\s+is\s+(?:the\s+)?(?:coding agent|opencode)\b/i.test(text)
  ) {
    return {
      kind: 'action',
      proposal: {
        action: { type: 'read_agent_status', agent: 'opencode' },
        summary: 'Read the OpenCode status',
      },
    }
  }

  const projectPatterns = [
    /^(?:open|switch(?:\s+to)?|go\s+to)\s+(?:the\s+)?(?:opencode\s+)?project\s+(?:called\s+|named\s+)?(.+?)(?:\s+in\s+opencode)?$/i,
    /^(?:open|switch(?:\s+to)?|go\s+to)\s+(?:the\s+)?(.+?)\s+project\s+in\s+opencode$/i,
    /^(?:open|switch(?:\s+to)?)\s+(?:the\s+)?opencode\s+project\s+(?:called\s+|named\s+)?(.+)$/i,
  ]
  for (const pattern of projectPatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const project = cleanAgentTarget(match[1])
    if (!project) continue
    return {
      kind: 'action',
      proposal: {
        action: { type: 'open_agent_project', agent: 'opencode', project },
        summary: `Select the OpenCode project “${project}”`,
      },
    }
  }

  const sessionPatterns = [
    /^(?:open|switch(?:\s+to)?|go\s+to)\s+(?:the\s+)?(?:opencode\s+)?session\s+(?:called\s+|named\s+)?(.+?)(?:\s+in\s+opencode)?$/i,
    /^(?:open|switch(?:\s+to)?|go\s+to)\s+(?:the\s+)?(.+?)\s+session\s+in\s+opencode$/i,
    /^(?:open|switch(?:\s+to)?)\s+(?:the\s+)?opencode\s+session\s+(?:called\s+|named\s+)?(.+)$/i,
    /^(?:switch|go)\s+opencode\s+to\s+(?:the\s+)?session\s+(?:called\s+|named\s+)?(.+)$/i,
  ]
  for (const pattern of sessionPatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const session = cleanAgentTarget(match[1])
    if (!session) continue
    return {
      kind: 'action',
      proposal: {
        action: { type: 'open_agent_session', agent: 'opencode', session },
        summary: `Open the OpenCode session “${session}”`,
      },
    }
  }

  const clearDraftPrefix =
    /^(?:clear|replace|overwrite)\s+(?:the\s+)?(?:draft|composer|prompt)\s+(?:in\s+opencode\s+)?and\s+/i
  const optionText = text.replace(clearDraftPrefix, '')
  const clearDraft = optionText !== text
  const optionPatterns = [
    /^(?:choose|select|pick|go\s+with)\s+option\s+(.+?)(?:\s+in\s+opencode)?$/i,
    /^(?:choose|select|pick)\s+the\s+(.+?)\s+option(?:\s+in\s+opencode)?$/i,
    /^(?:choose|select|pick)\s+(?:the\s+)?(first|second|third|fourth|fifth|sixth|one|two|three|four|five|six|[a-f]|\d+)(?:\s+(?:one|option))?(?:\s+in\s+opencode)?$/i,
  ]
  for (const pattern of optionPatterns) {
    const match = optionText.match(pattern)
    if (!match) continue
    const option = cleanAgentTarget(match[1])
    if (!option) continue
    return {
      kind: 'action',
      proposal: {
        action: { type: 'select_agent_option', agent: 'opencode', option, clearDraft },
        summary: `Choose option “${option}” in OpenCode`,
      },
    }
  }

  const clearDraftSendPatterns = [
    /^(?:clear|replace|overwrite)\s+(?:the\s+)?(?:draft|composer|prompt)\s+(?:in\s+opencode\s+)?and\s+(?:send|pass|give)\s+(?:this|that|the following)\s+to\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s*[:,]?\s*(.+)$/i,
    /^(?:clear|replace|overwrite)\s+(?:the\s+)?(?:draft|composer|prompt)\s+and\s+(?:tell|ask)\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s+(?:to\s+)?(.+)$/i,
    /^send\s+(?:this|that)\s+to\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s+replacing\s+(?:the\s+)?draft\s*[:,]?\s*(.+)$/i,
  ]
  for (const pattern of clearDraftSendPatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const prompt = cleanAgentPrompt(match[1])
    if (!prompt) continue
    return {
      kind: 'action',
      proposal: {
        action: { type: 'send_agent_prompt', agent: 'opencode', prompt, clearDraft: true },
        summary: 'Clear the OpenCode draft and send a prompt',
      },
    }
  }

  const patterns = [
    /^(?:send|pass|give)\s+(?:this|that|the following)\s+to\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s*[:,]?\s*(.+)$/i,
    /^send\s+to\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s*[:,]?\s*(.+)$/i,
    /^(?:tell|ask)\s+(?:my\s+|the\s+)?(?:coding agent|opencode)\s+(?:to\s+)?(.+)$/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (!match) continue
    const prompt = cleanAgentPrompt(match[1])
    if (!prompt) continue
    return {
      kind: 'action',
      proposal: {
        action: { type: 'send_agent_prompt', agent: 'opencode', prompt },
        summary: 'Send a prompt to OpenCode',
      },
    }
  }

  if (
    /^(?:send|tell|ask)\b/i.test(text) &&
    /\b(?:coding agent|opencode)\b/i.test(text)
  ) {
    return { kind: 'unsupported', message: 'What should I send to OpenCode?' }
  }
  return null
}

export function parseResearchCommand(transcript: string): ActionPlan | null {
  const text = transcript
    .trim()
    .replace(/^(?:(?:hey|okay)\s+)?(?:jarvis[, ]+)?(?:please\s+)?/i, '')
    .replace(/^(?:(?:can|could|would)\s+you\s+)?/i, '')
  const match = text.match(/^(?:search(?:\s+(?:for|up))?|look\s+up|google)\s+(.+)$/i)
  if (!match) return null

  const query = match[1]
    .replace(/\s+on\s+(?:google|the\s+web)\b.*$/i, '')
    .replace(/\s+in\s+google\b.*$/i, '')
    .replace(/\s+and\s+(?:read|tell|explain|summari[sz]e)\b.*$/i, '')
    .replace(/\s+(?:for\s+me|please)\s*$/i, '')
    .replace(/[.?!]+$/, '')
    .trim()

  if (!query) {
    return { kind: 'unsupported', message: 'What should I search for?' }
  }
  return {
    kind: 'action',
    proposal: {
      action: { type: 'research_web', query },
      summary: `Search Google for “${query}”`,
    },
  }
}

export function parseExplicitTelegramMessage(transcript: string): ActionPlan | null {
  const parsed = parseMessageCommand(transcript)
  if (!parsed) return null
  if (!parsed.message) {
    return {
      kind: 'unsupported',
      message: `What should I send to ${parsed.recipient}?`,
    }
  }
  if (parsed.platform !== 'telegram') {
    return {
      kind: 'unsupported',
      message: 'Which app should I use to send that message? Telegram is available.',
    }
  }
  return {
    kind: 'action',
    proposal: {
      action: {
        type: 'send_message',
        platform: 'telegram',
        recipient: parsed.recipient,
        message: parsed.message,
      },
      summary: `Send a Telegram message to ${parsed.recipient}`,
    },
  }
}

function appClarification(
  actionType: AppActionType,
  candidates: ClarificationCandidate[],
): ActionPlan {
  return {
    kind: 'clarification',
    actionType,
    message:
      candidates.length > 1
        ? 'I found multiple matching apps. Which one did you mean?'
        : 'I could not find an exact app. Which app did you mean?',
    candidates,
  }
}

function appAction(
  type: AppActionType,
  candidate: ClarificationCandidate,
): ActionPlan {
  return {
    kind: 'action',
    proposal: {
      action: { type, appName: candidate.name, appId: candidate.id },
      summary: type === 'focus_app' ? `Focus ${candidate.name}` : `Open ${candidate.name}`,
    },
  }
}

function projectAction(
  type: 'open_project' | 'open_terminal',
  project: ProjectConfig,
): ActionPlan {
  return {
    kind: 'action',
    proposal: {
      action: { type, projectName: project.name, projectId: project.id },
      summary:
        type === 'open_terminal'
          ? `Open a terminal in ${project.name}`
          : `Open ${project.name} in ${editorLabels[project.editor]}`,
    },
  }
}

export class RuleBasedActionPlanner {
  plan(transcript: string, projects: ProjectConfig[] = []): ActionPlan {
    if (!ACTION_REQUEST_PATTERN.test(transcript)) return { kind: 'none' }

    const commandMatch = transcript.trim().match(COMMAND_PATTERN)
    if (commandMatch) {
      const url = normalizeHttpUrl(cleanSpokenTarget(commandMatch[1]))
      if (url) {
        return {
          kind: 'action',
          proposal: {
            action: { type: 'open_url', url },
            summary: `Open ${new URL(url).hostname} in your browser`,
          },
        }
      }
    }

    const project = findProjectReference(transcript, projects)
    if (project && /\bterminal\b/i.test(transcript)) return projectAction('open_terminal', project)
    if (project) return projectAction('open_project', project)

    if (/\bterminal\b/i.test(transcript)) {
      return {
        kind: 'unsupported',
        message: 'I could not find a matching folder under your workspace roots.',
      }
    }

    return {
      kind: 'unsupported',
      message:
        'I could not resolve a project folder or safe web address. Check your workspace roots or say the full URL.',
    }
  }
}

export interface ActionDefinition {
  type: AssistantAction['type']
  label: string
  risk: ActionRisk
  /** The user's fully specified command is treated as authorization. */
  explicitIntentOnly?: boolean
  validate(input: unknown): AssistantAction | null
}

function parseActionOfType(
  input: unknown,
  type: AssistantAction['type'],
): AssistantAction | null {
  const parsed = assistantActionSchema.safeParse(input)
  return parsed.success && parsed.data.type === type ? parsed.data : null
}

export class ActionRegistry {
  private readonly definitions = new Map<string, ActionDefinition>([
    [
      'open_url',
      {
        type: 'open_url',
        label: 'Open website',
        risk: 'low',
        validate(input: unknown): OpenUrlAction | null {
          const parsed = openUrlActionSchema.safeParse(input)
          if (!parsed.success) return null
          const url = normalizeHttpUrl(parsed.data.url)
          return url ? { type: 'open_url', url } : null
        },
      },
    ],
    [
      'open_project',
      {
        type: 'open_project',
        label: 'Open project',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_project'),
      },
    ],
    [
      'open_terminal',
      {
        type: 'open_terminal',
        label: 'Open project terminal',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_terminal'),
      },
    ],
    [
      'open_app',
      {
        type: 'open_app',
        label: 'Open installed app',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_app'),
      },
    ],
    [
      'focus_app',
      {
        type: 'focus_app',
        label: 'Focus open app',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'focus_app'),
      },
    ],
    [
      'send_message',
      {
        type: 'send_message',
        label: 'Send Telegram message',
        risk: 'high',
        explicitIntentOnly: true,
        validate: (input) => parseActionOfType(input, 'send_message'),
      },
    ],
    [
      'research_web',
      {
        type: 'research_web',
        label: 'Research on the web',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'research_web'),
      },
    ],
    [
      'send_agent_prompt',
      {
        type: 'send_agent_prompt',
        label: 'Send prompt to OpenCode',
        risk: 'high',
        explicitIntentOnly: true,
        validate: (input) => parseActionOfType(input, 'send_agent_prompt'),
      },
    ],
    [
      'read_agent_response',
      {
        type: 'read_agent_response',
        label: 'Read OpenCode response',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'read_agent_response'),
      },
    ],
    [
      'read_agent_status',
      {
        type: 'read_agent_status',
        label: 'Read OpenCode status',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'read_agent_status'),
      },
    ],
    [
      'open_agent_session',
      {
        type: 'open_agent_session',
        label: 'Open OpenCode session',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_agent_session'),
      },
    ],
    [
      'open_agent_project',
      {
        type: 'open_agent_project',
        label: 'Open OpenCode project',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_agent_project'),
      },
    ],
    [
      'select_agent_option',
      {
        type: 'select_agent_option',
        label: 'Choose OpenCode option',
        risk: 'high',
        explicitIntentOnly: true,
        validate: (input) => parseActionOfType(input, 'select_agent_option'),
      },
    ],
    [
      'open_path',
      {
        type: 'open_path',
        label: 'Open file or folder',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'open_path'),
      },
    ],
    [
      'type_text',
      {
        type: 'type_text',
        label: 'Type into active app',
        risk: 'medium',
        validate: (input) => parseActionOfType(input, 'type_text'),
      },
    ],
    [
      'copy_text',
      {
        type: 'copy_text',
        label: 'Copy text to clipboard',
        risk: 'low',
        validate: (input) => parseActionOfType(input, 'copy_text'),
      },
    ],
  ])

  get(type: string): ActionDefinition | undefined {
    return this.definitions.get(type)
  }
}

export interface PolicyDecision {
  allowed: boolean
  requiresConfirmation: boolean
  reason?: string
}

export class PolicyEngine {
  evaluate(definition: ActionDefinition): PolicyDecision {
    if (definition.risk === 'low' || definition.explicitIntentOnly) {
      return { allowed: true, requiresConfirmation: false }
    }
    return {
      allowed: false,
      requiresConfirmation: true,
      reason: 'This action requires confirmation.',
    }
  }
}

export interface DesktopAdapter {
  openUrl(url: string): Promise<void>
  openPath(path: string): Promise<void>
  openProject(project: ProjectConfig): Promise<void>
  openTerminal(project: ProjectConfig): Promise<void>
  copyText?(text: string): void
}

export interface LocalFileResolver {
  search(query: string): Promise<FileMatch[]>
  resolveSafePath(path: string): Promise<string>
}

export interface ProjectResolver {
  findMatches(transcript: string): Promise<ProjectConfig[]>
  findSimilar(transcript: string): Promise<ProjectConfig[]>
  resolveByName(name: string): Promise<ProjectConfig | null>
  resolveById(id: string): Promise<ProjectConfig | null>
}

export interface AppLauncher {
  findMatches(
    transcript: string,
    mode: 'open' | 'focus',
  ): Promise<{ exact: ClarificationCandidate[]; similar: ClarificationCandidate[] }>
  open(appId: string | undefined, appName: string): Promise<void>
  focus(appId: string | undefined, appName: string): Promise<void>
}

export interface MessageSender {
  send(recipient: string, message: string): Promise<{ recipient: string }>
  findContacts?(
    alias: string,
  ): Promise<{ candidates: ClarificationCandidate[]; message?: string }>
}

export interface MessageContext {
  findContact(
    alias: string,
  ): Promise<{ platform: 'telegram'; displayName: string } | null>
  remember(alias: string, platform: 'telegram', displayName: string): Promise<void>
}

export interface WebResearcher {
  research(query: string): Promise<string>
}

export interface CodingAgentStatus {
  project: string
  session: string
  draft: string
  working: boolean
}

export interface CodingAgentTarget {
  project: string
  session: string
  alreadyOpen?: boolean
}

export interface CodingAgentBridge {
  sendPrompt(prompt: string, options?: { clearDraft?: boolean }): Promise<void>
  readLatestResponse(): Promise<string>
  getStatus?(): Promise<CodingAgentStatus>
  openSession?(session: string): Promise<CodingAgentTarget>
  openProject?(project: string): Promise<{ project: string; alreadyOpen?: boolean }>
  selectOption?(option: string, options?: { clearDraft?: boolean }): Promise<string>
}

export interface TextHandoffTarget {
  handle: string
  processId: number
  processName: string
  title: string
}

export interface TextHandoffService {
  rememberForeground(): Promise<void>
  captureForeground(): Promise<TextHandoffTarget | null>
  insert(text: string, target: TextHandoffTarget): Promise<{ title: string }>
}

interface PendingConfirmation {
  id: string
  proposal: ActionProposal
  action: AssistantAction
  createdAt: number
  expiresAt: number
  target?: TextHandoffTarget
}

export class ActionService {
  private readonly planner = new RuleBasedActionPlanner()
  private readonly registry = new ActionRegistry()
  private readonly policy = new PolicyEngine()
  private readonly pendingConfirmations = new Map<string, PendingConfirmation>()

  constructor(
    private readonly desktop: DesktopAdapter,
    private readonly getApiKey: () => string | null = () => null,
    private readonly getProjects: () => ProjectConfig[] = () => [],
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly projectResolver?: ProjectResolver,
    private readonly appLauncher?: AppLauncher,
    private readonly messageSender?: MessageSender,
    private readonly messageContext?: MessageContext,
    private readonly webResearcher?: WebResearcher,
    private readonly codingAgent?: CodingAgentBridge,
    private readonly fileResolver?: LocalFileResolver,
    private readonly toolRegistry: ToolRegistry = createDefaultToolRegistry(),
    private readonly textHandoff?: TextHandoffService,
    private readonly onExecuted?: (action: AssistantAction, result: ActionExecutionResult) => void,
  ) {}

  private async planMessageCommand(transcript: string): Promise<ActionPlan | null> {
    const parsed = parseMessageCommand(transcript)
    if (!parsed) return null
    return this.resolveMessageRequest({
      recipient: parsed.recipient,
      message: parsed.message,
      platform: parsed.platform,
    })
  }

  /**
   * Turns a structured message request into an executable plan. Contact lookup is
   * grounded in the real Telegram contact list; an ambiguous or unknown name is a
   * clarification, never a guess.
   */
  async resolveMessageRequest(input: {
    recipient: string
    message: string | null
    platform: 'telegram' | null
  }): Promise<ActionPlan> {
    const alias = input.recipient.trim()
    if (!alias) {
      return { kind: 'unsupported', message: 'Who should I send the message to?' }
    }
    if (!input.message) {
      return { kind: 'unsupported', message: `What should I send to ${alias}?` }
    }

    const remembered = this.messageContext
      ? await this.messageContext.findContact(alias)
      : null
    const platform = input.platform ?? remembered?.platform ?? null
    if (!platform) {
      return {
        kind: 'unsupported',
        message: `Which app should I use to message ${alias}? Telegram is available.`,
      }
    }

    let recipient = remembered?.displayName ?? alias
    if (!remembered && this.messageSender?.findContacts) {
      const search = await this.messageSender.findContacts(alias)
      if (search.candidates.length === 0) {
        return {
          kind: 'unsupported',
          message: search.message ?? `I could not find a Telegram contact matching ${alias}.`,
        }
      }

      const exact = search.candidates.filter(
        (candidate) => compactProjectName(candidate.name) === compactProjectName(alias),
      )
      if (exact.length === 1) {
        recipient = exact[0].name
      } else {
        return {
          kind: 'clarification',
          actionType: 'send_message',
          message:
            exact.length > 1
              ? `I found multiple Telegram contacts named ${alias}. Which one?`
              : `I could not find an exact Telegram contact. Which one did you mean?`,
          candidates: search.candidates,
          sendContext: {
            platform: 'telegram',
            alias,
            message: input.message,
          },
        }
      }
    }

    return {
      kind: 'action',
      proposal: {
        action: {
          type: 'send_message',
          platform,
          recipient,
          alias,
          message: input.message,
        },
        summary: `Send a Telegram message to ${recipient}`,
      },
    }
  }

  private async planFileCommand(transcript: string): Promise<ActionPlan | null> {
    const query = parseFileCommand(transcript)
    if (!query) return null
    if (!this.fileResolver) {
      return { kind: 'unsupported', message: 'Local file search is unavailable.' }
    }

    const matches = await this.fileResolver.search(query)
    if (matches.length === 0) {
      return {
        kind: 'unsupported',
        message: `I could not find a file or folder matching “${query}” in your workspace roots.`,
      }
    }
    if (matches.length === 1 && matches[0].score >= 0.8) {
      return {
        kind: 'action',
        proposal: {
          action: { type: 'open_path', path: matches[0].path },
          summary: `Open ${matches[0].name}`,
        },
      }
    }
    return {
      kind: 'clarification',
      actionType: 'open_path',
      message: `I found multiple paths matching “${query}”. Which one?`,
      candidates: matches.map((match) => ({
        id: match.path,
        name: match.name,
        detail: match.detail,
      })),
    }
  }

  async validateProposal(
    proposal: ActionProposal,
    projects: ProjectConfig[] = this.getProjects(),
  ): Promise<ActionPlan> {
    const action = proposal.action

    if (action.type === 'open_url') {
      const url = normalizeHttpUrl(action.url)
      if (!url) {
        return {
          kind: 'unsupported',
          message: 'I could not turn that into a safe web address. Try saying the full URL.',
        }
      }
      return {
        kind: 'action',
        proposal: {
          action: { type: 'open_url', url },
          summary: `Open ${new URL(url).hostname} in your browser`,
        },
      }
    }

    if (action.type === 'open_project' || action.type === 'open_terminal') {
      const project =
        findProjectByName(action.projectName, projects) ??
        (this.projectResolver ? await this.projectResolver.resolveByName(action.projectName) : null)
      if (!project) {
        return {
          kind: 'unsupported',
          message: 'That project is not configured or discoverable. Add it in Settings first.',
        }
      }
      return projectAction(action.type, project)
    }

    if (action.type === 'open_app' || action.type === 'focus_app') {
      if (!this.appLauncher) {
        return { kind: 'unsupported', message: 'App actions are not available.' }
      }
      const mode = action.type === 'focus_app' ? 'focus' : 'open'
      const matches = await this.appLauncher.findMatches(action.appName, mode)
      if (matches.exact.length === 1) return appAction(action.type, matches.exact[0])
      if (matches.exact.length > 1) return appClarification(action.type, matches.exact)
      return {
        kind: 'unsupported',
        message: `I could not find an installed app matching ${action.appName}.`,
      }
    }

    if (action.type === 'open_path') {
      if (!this.fileResolver) return { kind: 'unsupported', message: 'Local file opening is unavailable.' }
      try {
        const safePath = await this.fileResolver.resolveSafePath(action.path)
        return {
          kind: 'action',
          proposal: {
            action: { type: 'open_path', path: safePath },
            summary: `Open ${safePath.split(/[\\/]/).pop() ?? safePath}`,
          },
        }
      } catch (error) {
        return {
          kind: 'unsupported',
          message:
            error instanceof Error && error.message
              ? error.message
              : 'That file or folder is not inside an approved workspace root.',
        }
      }
    }

    return { kind: 'action', proposal }
  }

  /**
   * @deprecated Kept for the legacy planner tests. AgentRuntime owns follow-up
   * steps now, with observed tool results rather than a text-only replay.
   */
  async followUp(transcript: string, steps: ActionStep[]): Promise<ActionProposal | null> {
    if (
      steps.length === 0 ||
      steps.length >= 3 ||
      !MULTI_STEP_PATTERN.test(transcript)
    ) {
      return null
    }

    const apiKey = this.getApiKey()
    if (!apiKey) return null

    const projects = this.getProjects()
    try {
      const proposal = await new OpenAiToolPlanner(
        apiKey,
        this.toolRegistry,
        this.fetchImpl,
      ).planFollowUp(transcript, steps, projects)
      if (!proposal) return null
      if (steps.some((step) => JSON.stringify(step.action) === JSON.stringify(proposal.action))) {
        return null
      }

      const validated = await this.validateProposal(proposal, projects)
      return validated.kind === 'action' ? validated.proposal : null
    } catch {
      return null
    }
  }

  private pruneConfirmations(): void {
    const now = Date.now()
    for (const [id, pending] of this.pendingConfirmations) {
      if (pending.expiresAt <= now) this.pendingConfirmations.delete(id)
    }
  }

  private confirmationMessage(pending: PendingConfirmation): string {
    if (pending.action.type === 'type_text') {
      const preview =
        pending.action.text.length > 160
          ? `${pending.action.text.slice(0, 157)}…`
          : pending.action.text
      const target = pending.target?.title ?? 'the active app'
      return `I’ll type “${preview}” into ${target}. Say approve or cancel.`
    }
    return `I need confirmation to ${pending.proposal.summary}. Say approve or cancel.`
  }

  private requestConfirmation(
    proposal: ActionProposal,
    target?: TextHandoffTarget,
  ): PendingConfirmation {
    this.pruneConfirmations()
    const now = Date.now()
    const pending: PendingConfirmation = {
      id: randomUUID(),
      proposal,
      action: proposal.action,
      createdAt: now,
      expiresAt: now + 60_000,
      target,
    }
    this.pendingConfirmations.set(pending.id, pending)
    return pending
  }

  private async finalizePlan(plan: ActionPlan): Promise<ActionPlan> {
    if (plan.kind !== 'action') return plan
    const definition = this.registry.get(plan.proposal.action.type)
    if (!definition) return plan

    const decision = this.policy.evaluate(definition)
    if (decision.allowed) return plan
    if (!decision.requiresConfirmation) {
      return { kind: 'unsupported', message: decision.reason ?? 'That action is blocked.' }
    }

    let target: TextHandoffTarget | undefined
    if (plan.proposal.action.type === 'type_text') {
      if (!this.textHandoff) {
        return { kind: 'unsupported', message: 'Generic text insertion is unavailable.' }
      }

      if (plan.proposal.action.targetApp) {
        if (!this.appLauncher) {
          return { kind: 'unsupported', message: 'App focusing is unavailable.' }
        }
        const matches = await this.appLauncher.findMatches(
          plan.proposal.action.targetApp,
          'focus',
        )
        if (matches.exact.length !== 1) {
          return {
            kind: 'unsupported',
            message: `I could not find ${plan.proposal.action.targetApp} running.`,
          }
        }
        try {
          await this.appLauncher.focus(matches.exact[0].id, matches.exact[0].name)
          await new Promise((resolve) => setTimeout(resolve, 350))
        } catch {
          return {
            kind: 'unsupported',
            message: `I could not focus ${plan.proposal.action.targetApp}.`,
          }
        }
      }

      const captured = await this.textHandoff.captureForeground()
      if (!captured) {
        return {
          kind: 'unsupported',
          message: 'Focus the app you want me to type into, then ask again.',
        }
      }

      if (plan.proposal.action.targetApp) {
        const appKey = compactProjectName(plan.proposal.action.targetApp)
        const targetKey = compactProjectName(`${captured.title} ${captured.processName}`)
        if (!targetKey.includes(appKey)) {
          return {
            kind: 'unsupported',
            message: `I could not bring ${plan.proposal.action.targetApp} to the front.`,
          }
        }
      }

      target = captured
    }

    const pending = this.requestConfirmation(plan.proposal, target)
    return {
      kind: 'confirmation',
      confirmationId: pending.id,
      proposal: pending.proposal,
      message: this.confirmationMessage(pending),
      expiresAt: pending.expiresAt,
      target: target
        ? { title: target.title, processName: target.processName }
        : undefined,
    }
  }

  async confirm(confirmationId: string): Promise<ActionExecutionResult> {
    this.pruneConfirmations()
    const pending = this.pendingConfirmations.get(confirmationId)
    if (!pending) {
      return { ok: false, message: 'That confirmation expired or was canceled.' }
    }
    this.pendingConfirmations.delete(confirmationId)
    return this.executeValidated(pending.action, pending.target)
  }

  cancelConfirmation(confirmationId: string): boolean {
    this.pruneConfirmations()
    return this.pendingConfirmations.delete(confirmationId)
  }

  /**
   * @deprecated Legacy deterministic planner. The app routes every request
   * through `AgentRuntime`; this remains only for existing tests until the
   * remaining parser coverage is ported.
   */
  async plan(transcript: string): Promise<ActionPlan> {
    return this.finalizePlan(await this.planInternal(transcript))
  }

  /**
   * Applies policy and confirmation requirements to an already validated
   * proposal. Used by the agent runtime before executing a tool call.
   */
  async finalizeProposal(proposal: ActionProposal): Promise<ActionPlan> {
    return this.finalizePlan({ kind: 'action', proposal })
  }

  private async planInternal(transcript: string): Promise<ActionPlan> {
    const messagePlan = await this.planMessageCommand(transcript)
    if (messagePlan) return messagePlan
    const textHandoffPlan = parseTextHandoffCommand(transcript)
    if (textHandoffPlan) return textHandoffPlan
    const researchPlan = parseResearchCommand(transcript)
    if (researchPlan) return researchPlan
    const codingAgentPlan = parseCodingAgentCommand(transcript)
    if (codingAgentPlan) return codingAgentPlan
    const filePlan = await this.planFileCommand(transcript)
    if (filePlan) return filePlan

    const configuredProjects = this.getProjects()
    const configuredPlan = this.planner.plan(transcript, configuredProjects)
    if (configuredPlan.kind === 'action') return configuredPlan
    if (!ACTION_REQUEST_PATTERN.test(transcript)) return configuredPlan

    const actionType: ProjectActionType = /\bterminal\b/i.test(transcript)
      ? 'open_terminal'
      : 'open_project'
    let projects = configuredProjects
    let resolverMatches: ProjectConfig[] = []
    const appMode: 'open' | 'focus' = APP_FOCUS_PATTERN.test(transcript) ? 'focus' : 'open'
    let appMatches: { exact: ClarificationCandidate[]; similar: ClarificationCandidate[] } | null = null

    if (this.projectResolver) {
      resolverMatches = await this.projectResolver.findMatches(transcript)
      if (resolverMatches.length > 1) return projectClarification(actionType, resolverMatches)
      if (resolverMatches.length === 1 && !findProjectByName(resolverMatches[0].name, configuredProjects)) {
        projects = [...configuredProjects, resolverMatches[0]]
        const discoveredPlan = this.planner.plan(transcript, projects)
        if (discoveredPlan.kind === 'action') return discoveredPlan
      }
    }

    if (this.appLauncher) {
      appMatches = await this.appLauncher.findMatches(transcript, appMode)
      if (appMatches.exact.length === 1) return appAction(appMode === 'focus' ? 'focus_app' : 'open_app', appMatches.exact[0])
      if (appMatches.exact.length > 1) {
        return appClarification(appMode === 'focus' ? 'focus_app' : 'open_app', appMatches.exact)
      }
    }

    let llmPlan: ActionPlan | null = null
    const apiKey = this.getApiKey()
    if (apiKey) {
      try {
        const proposal = await new OpenAiToolPlanner(
          apiKey,
          this.toolRegistry,
          this.fetchImpl,
        ).plan(transcript, projects)
        if (proposal) {
          llmPlan = await this.validateProposal(proposal, projects)
          if (llmPlan.kind === 'action') return llmPlan
        }
      } catch {
        llmPlan = null
      }
    }

    const preferProject = PROJECT_LANGUAGE_PATTERN.test(transcript)
    if (preferProject && this.projectResolver && resolverMatches.length === 0) {
      const similar = await this.projectResolver.findSimilar(transcript)
      if (similar.length > 0) return projectClarification(actionType, similar)
    }
    if (this.appLauncher && appMatches && appMatches.similar.length > 0) {
      return appClarification(appMode === 'focus' ? 'focus_app' : 'open_app', appMatches.similar)
    }
    if (!preferProject && this.projectResolver && resolverMatches.length === 0) {
      const similar = await this.projectResolver.findSimilar(transcript)
      if (similar.length > 0) return projectClarification(actionType, similar)
    }

    return llmPlan ?? configuredPlan
  }

  async execute(input: unknown): Promise<ActionExecutionResult> {
    const parsed = assistantActionSchema.safeParse(input)
    if (!parsed.success) return { ok: false, message: 'That action is not supported.' }

    const definition = this.registry.get(parsed.data.type)
    if (!definition) return { ok: false, message: 'That action is not registered.' }

    const action = definition.validate(parsed.data)
    if (!action) return { ok: false, message: 'That action is invalid or unsafe.' }

    const decision = this.policy.evaluate(definition)
    if (!decision.allowed) {
      return { ok: false, message: decision.reason ?? 'The action was blocked by policy.' }
    }

    return this.executeValidated(action)
  }

  private async executeValidated(
    action: AssistantAction,
    target?: TextHandoffTarget,
  ): Promise<ActionExecutionResult> {
    const result = await this.runValidated(action, target)
    this.onExecuted?.(action, result)
    return result
  }

  private async runValidated(
    action: AssistantAction,
    target?: TextHandoffTarget,
  ): Promise<ActionExecutionResult> {
    if (action.type === 'copy_text') {
      if (!this.desktop.copyText) {
        return { ok: false, message: 'Clipboard access is unavailable.' }
      }
      try {
        this.desktop.copyText(action.text)
        return { ok: true, message: 'Copied the text to the clipboard.' }
      } catch {
        return { ok: false, message: 'The text could not be copied to the clipboard.' }
      }
    }

    if (action.type === 'open_url') {
      try {
        await this.desktop.openUrl(action.url)
        return { ok: true, message: `Opened ${new URL(action.url).hostname} in your browser.` }
      } catch {
        return { ok: false, message: 'Windows could not open that address in your browser.' }
      }
    }

    if (action.type === 'open_path') {
      if (!this.fileResolver) return { ok: false, message: 'Local file opening is unavailable.' }
      try {
        const safePath = await this.fileResolver.resolveSafePath(action.path)
        await this.desktop.openPath(safePath)
        return { ok: true, message: `Opened ${safePath.split(/[\\/]/).pop() ?? safePath}.` }
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Windows could not open that file or folder.',
        }
      }
    }

    if (action.type === 'type_text') {
      if (!this.textHandoff) {
        return { ok: false, message: 'Generic text insertion is unavailable.' }
      }
      if (!target) {
        return { ok: false, message: 'I could not determine which window to type into.' }
      }
      try {
        const result = await this.textHandoff.insert(action.text, target)
        return { ok: true, message: `Typed the text into ${result.title}.` }
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'The text could not be inserted.',
        }
      }
    }

    if (
      action.type === 'send_agent_prompt' ||
      action.type === 'read_agent_response' ||
      action.type === 'read_agent_status' ||
      action.type === 'open_agent_session' ||
      action.type === 'open_agent_project' ||
      action.type === 'select_agent_option'
    ) {
      if (!this.codingAgent) return { ok: false, message: 'The OpenCode bridge is unavailable.' }
      try {
        if (action.type === 'send_agent_prompt') {
          if (action.clearDraft) {
            await this.codingAgent.sendPrompt(action.prompt, { clearDraft: true })
          } else {
            await this.codingAgent.sendPrompt(action.prompt)
          }
          return {
            ok: true,
            message: action.clearDraft
              ? 'Cleared the OpenCode draft and sent the prompt.'
              : 'Prompt sent to OpenCode.',
          }
        }

        if (action.type === 'read_agent_response') {
          return { ok: true, message: await this.codingAgent.readLatestResponse() }
        }

        if (action.type === 'read_agent_status') {
          if (!this.codingAgent.getStatus) {
            return { ok: false, message: 'OpenCode status reading is unavailable.' }
          }
          const status = await this.codingAgent.getStatus()
          const project = status.project ? `the ${status.project} project` : 'an OpenCode project'
          const draft = status.draft ? ' There is an unsent draft.' : ''
          return {
            ok: true,
            message: `OpenCode is ${status.working ? 'working' : 'idle'} on ${project} in the “${status.session}” session.${draft}`,
          }
        }

        if (action.type === 'open_agent_session') {
          if (!this.codingAgent.openSession) {
            return { ok: false, message: 'OpenCode session switching is unavailable.' }
          }
          const target = await this.codingAgent.openSession(action.session)
          const project = target.project ? ` in the ${target.project} project` : ''
          return {
            ok: true,
            message: target.alreadyOpen
              ? `The “${target.session}” session is already open${project}.`
              : `Switched OpenCode to the “${target.session}” session${project}.`,
          }
        }

        if (action.type === 'open_agent_project') {
          if (!this.codingAgent.openProject) {
            return { ok: false, message: 'OpenCode project switching is unavailable.' }
          }
          const target = await this.codingAgent.openProject(action.project)
          return {
            ok: true,
            message: target.alreadyOpen
              ? `The ${target.project} project is already active in OpenCode.`
              : `Opened the ${target.project} project in OpenCode.`,
          }
        }

        if (!this.codingAgent.selectOption) {
          return { ok: false, message: 'OpenCode option selection is unavailable.' }
        }
        return {
          ok: true,
          message: action.clearDraft
            ? await this.codingAgent.selectOption(action.option, { clearDraft: true })
            : await this.codingAgent.selectOption(action.option),
        }
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'The OpenCode request could not be completed.',
        }
      }
    }

    if (action.type === 'research_web') {
      if (!this.webResearcher) return { ok: false, message: 'Web research is unavailable.' }
      try {
        return { ok: true, message: await this.webResearcher.research(action.query) }
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'The web research task could not be completed.',
        }
      }
    }

    if (action.type === 'send_message') {
      if (!this.messageSender) return { ok: false, message: 'Message sending is unavailable.' }
      try {
        const receipt = await this.messageSender.send(action.recipient, action.message)
        await this.messageContext?.remember(
          action.alias ?? action.recipient,
          'telegram',
          receipt.recipient,
        )
        return { ok: true, message: `Message sent to ${receipt.recipient} on Telegram.` }
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Telegram did not confirm that the message was sent.',
        }
      }
    }

    if (action.type === 'open_app' || action.type === 'focus_app') {
      if (!this.appLauncher) return { ok: false, message: 'App actions are not available.' }
      try {
        if (action.type === 'open_app') {
          await this.appLauncher.open(action.appId, action.appName)
          return { ok: true, message: `Opened ${action.appName}.` }
        }
        await this.appLauncher.focus(action.appId, action.appName)
        return { ok: true, message: `Focused ${action.appName}.` }
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error && error.message ? error.message : 'Windows could not complete that app action.',
        }
      }
    }

    let project = action.projectId
      ? this.getProjects().find((candidate) => candidate.id === action.projectId) ?? null
      : findProjectByName(action.projectName, this.getProjects()) ?? null
    if (!project && this.projectResolver) {
      project = action.projectId
        ? await this.projectResolver.resolveById(action.projectId)
        : await this.projectResolver.resolveByName(action.projectName)
    }
    if (!project) {
      return { ok: false, message: 'That project is not configured and could not be found in a workspace root.' }
    }

    try {
      if (action.type === 'open_project') {
        await this.desktop.openProject(project)
        return { ok: true, message: `Opened ${project.name} in ${editorLabels[project.editor]}.` }
      }

      await this.desktop.openTerminal(project)
      return { ok: true, message: `Opened a terminal in ${project.name}.` }
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error && error.message
            ? error.message
            : 'Windows could not complete that action.',
      }
    }
  }
}
