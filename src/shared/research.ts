export type ResearchJobStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export type ResearchStage =
  | 'planning'
  | 'searching'
  | 'reading'
  | 'reflecting'
  | 'synthesizing'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface ResearchSource {
  title: string
  url: string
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
  reportPath?: string
  error?: string
  sources?: ResearchSource[]
}
