import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { clipboard, shell } from 'electron'

import type { ProjectConfig } from '../shared/projects'
import type { DesktopAdapter } from './actions'

function editorCandidates(project: ProjectConfig): string[] {
  const localAppData = process.env.LOCALAPPDATA
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const roots = [localAppData ? join(localAppData, 'Programs') : null, programFiles, programFilesX86].filter(
    (root): root is string => Boolean(root),
  )

  switch (project.editor) {
    case 'vscode':
      return roots.map((root) => join(root, 'Microsoft VS Code', 'Code.exe'))
    case 'cursor':
      return roots.map((root) => join(root, 'cursor', 'Cursor.exe'))
    case 'windsurf':
      return roots.map((root) => join(root, 'Windsurf', 'Windsurf.exe'))
  }
}

function findEditor(project: ProjectConfig): string | null {
  return editorCandidates(project).find((candidate) => existsSync(candidate)) ?? null
}

function terminalExecutable(): string | null {
  const candidates = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'WindowsApps', 'wt.exe') : null,
  ].filter((candidate): candidate is string => Boolean(candidate))
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

function assertProjectDirectory(path: string): void {
  try {
    if (!statSync(path).isDirectory()) throw new Error()
  } catch {
    throw new Error(`Project folder not found: ${path}`)
  }
}

function spawnDetached(
  executable: string,
  args: string[],
  workingDirectory?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: workingDirectory,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    child.once('error', () => reject(new Error(`Windows could not start ${executable}.`)))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export class WindowsDesktopAdapter implements DesktopAdapter {
  constructor(private readonly openExternal: (url: string) => Promise<void>) {}

  openUrl(url: string): Promise<void> {
    return this.openExternal(url)
  }

  copyText(text: string): void {
    clipboard.writeText(text)
  }

  async openPath(path: string): Promise<void> {
    const error = await shell.openPath(path)
    if (error) throw new Error(`Windows could not open that path: ${error}`)
  }

  async openProject(project: ProjectConfig): Promise<void> {
    assertProjectDirectory(project.path)
    const executable = findEditor(project)
    if (!executable) {
      throw new Error(
        `${project.editor === 'vscode' ? 'VS Code' : project.editor === 'cursor' ? 'Cursor' : 'Windsurf'} was not found in a recognized install location.`,
      )
    }
    await spawnDetached(executable, ['--reuse-window', project.path], project.path)
  }

  async openTerminal(project: ProjectConfig): Promise<void> {
    assertProjectDirectory(project.path)
    const terminal = terminalExecutable()
    if (terminal) {
      await spawnDetached(terminal, ['-d', project.path], project.path)
      return
    }
    await spawnDetached('powershell.exe', ['-NoLogo', '-NoExit'], project.path)
  }
}
