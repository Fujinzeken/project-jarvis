import { z } from 'zod'

import {
  assistantActionSchema,
  type ActionProposal,
  type AssistantAction,
} from '../shared/actions'
import { normalizeHttpUrl } from './url'

export type ToolRisk = 'low' | 'medium' | 'high'

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  risk: ToolRisk
  /** High-impact tools stay out of model-driven selection until confirmation exists. */
  plannerExposed: boolean
  platforms?: NodeJS.Platform[]
  build(input: unknown): AssistantAction | null
  summarize(action: AssistantAction): string
}

function objectParameters(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  }
}

function parseAction(input: unknown): AssistantAction | null {
  const parsed = assistantActionSchema.safeParse(input)
  return parsed.success ? parsed.data : null
}

function projectTool(
  name: 'open_project' | 'open_terminal',
  description: string,
): ToolDefinition {
  return {
    name,
    description,
    parameters: objectParameters({
      project_name: {
        type: 'string',
        description: 'Name of a configured project or a project folder under an approved workspace root.',
      },
    }),
    risk: 'low',
    plannerExposed: true,
    build(input) {
      const parsed = z
        .object({ project_name: z.string().trim().min(2).max(60) })
        .strict()
        .safeParse(input)
      if (!parsed.success) return null
      return parseAction({ type: name, projectName: parsed.data.project_name })
    },
    summarize(action) {
      if (action.type !== 'open_project' && action.type !== 'open_terminal') return name
      return action.type === 'open_terminal'
        ? `Open a terminal in ${action.projectName}`
        : `Open ${action.projectName}`
    },
  }
}

function appTool(name: 'open_app' | 'focus_app', description: string): ToolDefinition {
  return {
    name,
    description,
    parameters: objectParameters({
      app_name: { type: 'string', description: 'Installed app name or visible window app.' },
    }),
    risk: 'low',
    plannerExposed: true,
    build(input) {
      const parsed = z
        .object({ app_name: z.string().trim().min(1).max(100) })
        .strict()
        .safeParse(input)
      if (!parsed.success) return null
      return parseAction({ type: name, appName: parsed.data.app_name })
    },
    summarize(action) {
      if (action.type !== 'open_app' && action.type !== 'focus_app') return name
      return action.type === 'focus_app' ? `Focus ${action.appName}` : `Open ${action.appName}`
    },
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>([
    [
      'open_url',
      {
        name: 'open_url',
        description:
          'Open a known HTTP(S) URL in the default browser. Do not use this to search or to look information up; use research_web for that.',
        parameters: objectParameters({
          url: { type: 'string', description: 'Absolute HTTP or HTTPS URL.' },
        }),
        risk: 'low',
        plannerExposed: true,
        build(input) {
          const parsed = z
            .object({ url: z.string().trim().min(1).max(2_048) })
            .strict()
            .safeParse(input)
          if (!parsed.success) return null
          const url = normalizeHttpUrl(parsed.data.url)
          return url ? parseAction({ type: 'open_url', url }) : null
        },
        summarize(action) {
          if (action.type !== 'open_url') return 'Open URL'
          try {
            return `Open ${new URL(action.url).hostname} in your browser`
          } catch {
            return 'Open URL'
          }
        },
      },
    ],
    [
      'open_project',
      projectTool('open_project', 'Open a project folder in its configured editor.'),
    ],
    [
      'open_terminal',
      projectTool(
        'open_terminal',
        'Open a terminal at a project directory without running a command.',
      ),
    ],
    ['open_app', appTool('open_app', 'Launch an installed application by name, such as Chrome, Edge, Notepad or VS Code. "browser" is not an app name.')],
    ['focus_app', appTool('focus_app', 'Focus an already running application window.')],
    [
      'research_web',
      {
        name: 'research_web',
        description:
          'Search the web, read the results and return a concise spoken answer. Use only for live/current information (weather, news, prices, schedules, recent events) or specific facts you are unsure about. Do not call it just to confirm stable general knowledge you already know. Prefer this over open_url when the user wants information rather than just a page opened.',
        parameters: objectParameters({
          query: { type: 'string', description: 'Search query.' },
        }),
        risk: 'low',
        plannerExposed: true,
        build(input) {
          const parsed = z
            .object({ query: z.string().trim().min(1).max(500) })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({ type: 'research_web', query: parsed.data.query })
            : null
        },
        summarize(action) {
          return action.type === 'research_web'
            ? `Search Google for “${action.query}”`
            : 'Research the web'
        },
      },
    ],
    [
      'read_agent_response',
      {
        name: 'read_agent_response',
        description: 'Read and summarize the latest response from the active OpenCode coding agent.',
        parameters: objectParameters({}),
        risk: 'low',
        plannerExposed: true,
        build(input) {
          return z.object({}).strict().safeParse(input).success
            ? parseAction({ type: 'read_agent_response', agent: 'opencode' })
            : null
        },
        summarize() {
          return 'Read the latest OpenCode response'
        },
      },
    ],
    [
      'read_agent_status',
      {
        name: 'read_agent_status',
        description: 'Read the active OpenCode project, session and working state.',
        parameters: objectParameters({}),
        risk: 'low',
        plannerExposed: true,
        build(input) {
          return z.object({}).strict().safeParse(input).success
            ? parseAction({ type: 'read_agent_status', agent: 'opencode' })
            : null
        },
        summarize() {
          return 'Read the OpenCode status'
        },
      },
    ],
    [
      'open_agent_session',
      {
        name: 'open_agent_session',
        description: 'Switch OpenCode to a named session.',
        parameters: objectParameters({
          session: { type: 'string', description: 'Visible OpenCode session title.' },
        }),
        risk: 'low',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({ session: z.string().trim().min(1).max(200) })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({
                type: 'open_agent_session',
                agent: 'opencode',
                session: parsed.data.session,
              })
            : null
        },
        summarize(action) {
          return action.type === 'open_agent_session'
            ? `Open the OpenCode session “${action.session}”`
            : 'Open an OpenCode session'
        },
      },
    ],
    [
      'open_agent_project',
      {
        name: 'open_agent_project',
        description: 'Select a project in the OpenCode Home view.',
        parameters: objectParameters({
          project: { type: 'string', description: 'Visible OpenCode project name.' },
        }),
        risk: 'low',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({ project: z.string().trim().min(1).max(200) })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({
                type: 'open_agent_project',
                agent: 'opencode',
                project: parsed.data.project,
              })
            : null
        },
        summarize(action) {
          return action.type === 'open_agent_project'
            ? `Select the OpenCode project “${action.project}”`
            : 'Open an OpenCode project'
        },
      },
    ],
    [
      'select_agent_option',
      {
        name: 'select_agent_option',
        description:
          'Choose an option from the latest OpenCode agent message and send it as the next prompt.',
        parameters: {
          type: 'object',
          properties: {
            option: { type: 'string', description: 'Option number, letter or text.' },
            clear_draft: {
              type: 'boolean',
              description: 'Replace an existing OpenCode draft instead of refusing.',
            },
          },
          required: ['option'],
          additionalProperties: false,
        },
        risk: 'high',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({
              option: z.string().trim().min(1).max(500),
              clear_draft: z.boolean().optional(),
            })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({
                type: 'select_agent_option',
                agent: 'opencode',
                option: parsed.data.option,
                clearDraft: parsed.data.clear_draft,
              })
            : null
        },
        summarize(action) {
          return action.type === 'select_agent_option'
            ? `Choose option “${action.option}” in OpenCode`
            : 'Choose an OpenCode option'
        },
      },
    ],
    [
      'type_text',
      {
        name: 'type_text',
        description:
          'Type text into the focused field of the active app. Requires an explicit user command and confirmation.',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Text to insert.' },
            target_app: { type: 'string', description: 'Optional running app to focus first.' },
          },
          required: ['text'],
          additionalProperties: false,
        },
        risk: 'medium',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({
              text: z.string().trim().min(1).max(4_000),
              target_app: z.string().trim().min(1).max(100).optional(),
            })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({
                type: 'type_text',
                text: parsed.data.text,
                targetApp: parsed.data.target_app,
              })
            : null
        },
        summarize(action) {
          return action.type === 'type_text' ? 'Type text into the active app' : 'Type text'
        },
      },
    ],
    [
      'open_path',
      {
        name: 'open_path',
        description:
          'Open a file or folder that has already been resolved and validated inside an approved workspace root.',
        parameters: objectParameters({
          path: { type: 'string', description: 'Absolute, approved file or folder path.' },
        }),
        risk: 'low',
        // Paths must come from the file-search tool so the model cannot invent one.
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({ path: z.string().trim().min(1).max(1_000) })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({ type: 'open_path', path: parsed.data.path })
            : null
        },
        summarize(action) {
          if (action.type !== 'open_path') return 'Open a file or folder'
          return `Open ${action.path.split(/[\\/]/).pop() ?? action.path}`
        },
      },
    ],
    [
      'send_message',
      {
        name: 'send_message',
        description:
          'Send a Telegram message. message must be the final recipient-facing text already rewritten to the recipient\'s perspective (use "you"/"your" for the recipient). Only available after the user names the recipient and body explicitly.',
        parameters: {
          type: 'object',
          properties: {
            platform: { type: 'string', enum: ['telegram'] },
            recipient: { type: 'string', description: 'Exact verified Telegram contact name.' },
            message: {
              type: 'string',
              description:
                'Exact text the recipient reads, rewritten to their perspective. Example: user says "tell her I love her" -> "I love you".',
            },
          },
          required: ['platform', 'recipient', 'message'],
          additionalProperties: false,
        },
        risk: 'high',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({
              platform: z.literal('telegram'),
              recipient: z.string().trim().min(1).max(100),
              message: z.string().trim().min(1).max(2_000),
            })
            .strict()
            .safeParse(input)
          return parsed.success ? parseAction({ type: 'send_message', ...parsed.data }) : null
        },
        summarize(action) {
          return action.type === 'send_message'
            ? `Send a Telegram message to ${action.recipient}`
            : 'Send a message'
        },
      },
    ],
    [
      'send_agent_prompt',
      {
        name: 'send_agent_prompt',
        description:
          'Send an explicitly dictated prompt to OpenCode. Not available for autonomous selection.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Prompt to send verbatim.' },
            clear_draft: {
              type: 'boolean',
              description: 'Replace an existing OpenCode draft instead of refusing.',
            },
          },
          required: ['prompt'],
          additionalProperties: false,
        },
        risk: 'high',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({
              prompt: z.string().trim().min(1).max(4_000),
              clear_draft: z.boolean().optional(),
            })
            .strict()
            .safeParse(input)
          return parsed.success
            ? parseAction({
                type: 'send_agent_prompt',
                agent: 'opencode',
                prompt: parsed.data.prompt,
                clearDraft: parsed.data.clear_draft,
              })
            : null
        },
        summarize() {
          return 'Send a prompt to OpenCode'
        },
      },
    ],
    [
      'copy_text',
      {
        name: 'copy_text',
        description:
          'Copy text to the clipboard. Use only when the user explicitly asks to copy something. For long text such as a research report, call get_research_report first and copy that text.',
        parameters: objectParameters({
          text: { type: 'string', description: 'Text to place on the clipboard.' },
        }),
        risk: 'low',
        plannerExposed: false,
        build(input) {
          const parsed = z
            .object({ text: z.string().trim().min(1).max(12_000) })
            .strict()
            .safeParse(input)
          return parsed.success ? parseAction({ type: 'copy_text', text: parsed.data.text }) : null
        },
        summarize() {
          return 'Copy text to the clipboard'
        },
      },
    ],
  ])

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name)
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()]
  }

  listForPlanner(platform: NodeJS.Platform = process.platform): ToolDefinition[] {
    return this.list().filter(
      (tool) =>
        tool.plannerExposed && (!tool.platforms || tool.platforms.includes(platform)),
    )
  }

  toOpenAiTools(platform: NodeJS.Platform = process.platform): Array<{
    type: 'function'
    function: { name: string; description: string; parameters: Record<string, unknown> }
  }> {
    return this.listForPlanner(platform).map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }))
  }

  /**
   * The agent runtime sees every tool. Risk is enforced by the policy and
   * confirmation layer at execution time, not by hiding capabilities from the
   * planner, so the model can reason about what it is able to do.
   */
  toAgentTools(platform: NodeJS.Platform = process.platform): Array<{
    type: 'function'
    function: { name: string; description: string; parameters: Record<string, unknown> }
  }> {
    return this.list()
      .filter((tool) => !tool.platforms || tool.platforms.includes(platform))
      .map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }))
  }

  buildAgentProposal(
    name: string,
    input: unknown,
    platform: NodeJS.Platform = process.platform,
  ): ActionProposal | null {
    const tool = this.get(name)
    if (!tool) return null
    if (tool.platforms && !tool.platforms.includes(platform)) return null
    const action = tool.build(input)
    if (!action) return null
    return { action, summary: tool.summarize(action) }
  }

  buildProposal(
    name: string,
    input: unknown,
    platform: NodeJS.Platform = process.platform,
  ): ActionProposal | null {
    const tool = this.get(name)
    if (!tool || !tool.plannerExposed) return null
    if (tool.platforms && !tool.platforms.includes(platform)) return null
    const action = tool.build(input)
    if (!action) return null
    return { action, summary: tool.summarize(action) }
  }
}

export function createDefaultToolRegistry(): ToolRegistry {
  return new ToolRegistry()
}
