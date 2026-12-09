import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { JsonlTrace, MemoryTrace } from '../src/main/agentTrace'

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'jarvis-trace-')), 'agent-trace.jsonl')
}

describe('agent trace', () => {
  it('keeps an ordered in-memory trace', () => {
    const trace = new MemoryTrace()
    trace.record({ type: 'turn', turnId: 't1', at: 1, transcript: 'hello' })
    trace.record({ type: 'turn-end', turnId: 't1', at: 2, kind: 'text', response: 'hi', durationMs: 1 })

    expect(trace.entries.map((entry) => entry.type)).toEqual(['turn', 'turn-end'])
  })

  it('writes one JSON object per line and truncates long text', () => {
    const path = tempPath()
    const trace = new JsonlTrace(path)

    trace.record({ type: 'turn', turnId: 't1', at: 1, transcript: 'x'.repeat(2_000) })
    trace.record({ type: 'turn-end', turnId: 't1', at: 2, kind: 'text', response: 'done', durationMs: 1 })

    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    const first = JSON.parse(lines[0])
    expect(first.type).toBe('turn')
    expect(first.transcript.length).toBeLessThanOrEqual(1_001)
    expect(JSON.parse(lines[1])).toMatchObject({ type: 'turn-end', kind: 'text' })
  })

  it('rotates the file instead of growing without bound', () => {
    const path = tempPath()
    writeFileSync(path, 'x'.repeat(200), 'utf8')
    const trace = new JsonlTrace(path, 100)

    trace.record({ type: 'turn', turnId: 't1', at: 1, transcript: 'hello' })

    expect(existsSync(`${path}.1`)).toBe(true)
    expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})
