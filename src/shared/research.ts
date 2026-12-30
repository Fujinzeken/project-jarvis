export type ResearchJobStatus =
  | 'running'
  | 'awaiting_input'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ResearchStage =
  | 'planning'
  | 'searching'
  | 'reading'
  | 'reflecting'
  | 'awaiting_input'
  | 'synthesizing'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface ResearchSource {
  title: string
  url: string
}

export interface ResearchDecision {
  question: string
  answer: string
}

export interface ResearchJobProgress {
  id: string
  topic: string
  status: ResearchJobStatus
  stage: ResearchStage
  detail: string
  queries: string[]
  queriesDone: number
  pagesRead: number
  sourcesFound: number
  startedAt: number
  updatedAt: number
  summary?: string
  report?: string
  reportPath?: string
  error?: string
  sources?: ResearchSource[]
  question?: string
  options?: string[]
  decisions?: ResearchDecision[]
}
