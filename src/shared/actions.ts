import { z } from 'zod'

export const openUrlActionSchema = z
  .object({
    type: z.literal('open_url'),
    url: z.string().trim().min(1).max(2_048),
  })
  .strict()

export const projectActionSchema = z
  .object({
    type: z.enum(['open_project', 'open_terminal']),
    projectName: z.string().trim().min(2).max(60),
    projectId: z.string().uuid().optional(),
  })
  .strict()

export const assistantActionSchema = z.discriminatedUnion('type', [
  openUrlActionSchema,
  z
    .object({
      type: z.literal('open_project'),
      projectName: z.string().trim().min(2).max(60),
      projectId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('open_terminal'),
      projectName: z.string().trim().min(2).max(60),
      projectId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('open_app'),
      appName: z.string().trim().min(1).max(100),
      appId: z.string().max(300).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('focus_app'),
      appName: z.string().trim().min(1).max(100),
      appId: z.string().max(300).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('send_message'),
      platform: z.literal('telegram'),
      recipient: z.string().trim().min(1).max(100),
      alias: z.string().trim().min(1).max(100).optional(),
      message: z.string().trim().min(1).max(2_000),
    })
    .strict(),
  z
    .object({
      type: z.literal('research_web'),
      query: z.string().trim().min(1).max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal('send_agent_prompt'),
      agent: z.literal('opencode'),
      prompt: z.string().trim().min(1).max(4_000),
      clearDraft: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('read_agent_response'),
      agent: z.literal('opencode'),
    })
    .strict(),
  z
    .object({
      type: z.literal('read_agent_status'),
      agent: z.literal('opencode'),
    })
    .strict(),
  z
    .object({
      type: z.literal('open_agent_session'),
      agent: z.literal('opencode'),
      session: z.string().trim().min(1).max(200),
    })
    .strict(),
  z
    .object({
      type: z.literal('open_agent_project'),
      agent: z.literal('opencode'),
      project: z.string().trim().min(1).max(200),
    })
    .strict(),
  z
    .object({
      type: z.literal('select_agent_option'),
      agent: z.literal('opencode'),
      option: z.string().trim().min(1).max(500),
      clearDraft: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('open_path'),
      path: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  z
    .object({
      type: z.literal('type_text'),
      text: z.string().trim().min(1).max(4_000),
      targetApp: z.string().trim().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('copy_text'),
      text: z.string().trim().min(1).max(12_000),
    })
    .strict(),
])

export type AssistantAction = z.infer<typeof assistantActionSchema>
export type OpenUrlAction = z.infer<typeof openUrlActionSchema>
export type ProjectAction = z.infer<typeof projectActionSchema>

export interface ActionProposal {
  action: AssistantAction
  summary: string
}

export interface ConfirmationTarget {
  title: string
  processName: string
}

export interface ClarificationCandidate {
  id: string
  name: string
  detail: string
}

export type ProjectActionType = 'open_project' | 'open_terminal'
export type AppActionType = 'open_app' | 'focus_app'
export type ClarificationActionType =
  | ProjectActionType
  | AppActionType
  | 'send_message'
  | 'open_path'

export interface SendMessageClarificationContext {
  platform: 'telegram'
  alias: string
  message: string
}

export type ActionPlan =
  | { kind: 'action'; proposal: ActionProposal }
  | { kind: 'none' }
  | { kind: 'unsupported'; message: string }
  | {
      kind: 'confirmation'
      confirmationId: string
      proposal: ActionProposal
      message: string
      expiresAt: number
      target?: ConfirmationTarget
    }
  | {
      kind: 'clarification'
      message: string
      actionType: ClarificationActionType
      candidates: ClarificationCandidate[]
      sendContext?: SendMessageClarificationContext
    }

export type ActionExecutionResult =
  | { ok: true; message: string }
  | { ok: false; message: string }

export interface ActionStep {
  action: AssistantAction
  result: ActionExecutionResult
}

/**
 * Result of one agent turn. The runtime either answered, executed tools and
 * answered, or produced a confirmation/clarification that the UI must show.
 * Actions that need confirmation are never executed until the user approves.
 */
export type AgentTurnResult =
  | {
      kind: 'text'
      response: string
      steps: ActionStep[]
    }
  | {
      kind: 'confirmation'
      response: string
      confirmationId: string
      proposal: ActionProposal
      expiresAt: number
      target?: ConfirmationTarget
      steps: ActionStep[]
    }
  | {
      kind: 'clarification'
      response: string
      actionType: ClarificationActionType
      candidates: ClarificationCandidate[]
      sendContext?: SendMessageClarificationContext
      steps: ActionStep[]
    }
  | {
      kind: 'error'
      response: string
      message: string
      steps: ActionStep[]
    }
