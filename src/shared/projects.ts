import { z } from 'zod'

export const editorSchema = z.enum(['vscode', 'cursor', 'windsurf'])
export type EditorId = z.infer<typeof editorSchema>

export const editorLabels: Record<EditorId, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
}

export const projectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(60),
  path: z.string().trim().min(3).max(500),
  editor: editorSchema,
})

export type ProjectConfig = z.infer<typeof projectSchema>
