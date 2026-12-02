import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FileResolver } from '../src/main/fileResolver'

const ROOT = join(process.cwd(), '.test-tmp-files')
const DOCS = join(ROOT, 'Documents')

describe('portable file resolution', () => {
  beforeEach(async () => {
    await mkdir(join(DOCS, 'taxes'), { recursive: true })
    await writeFile(join(DOCS, 'taxes', 'taxes-2025.pdf'), 'pdf')
    await writeFile(join(DOCS, 'budget.pdf'), 'pdf')
    await writeFile(join(DOCS, 'run.exe'), 'exe')
    await mkdir(join(ROOT, 'node_modules'), { recursive: true })
    await writeFile(join(ROOT, 'node_modules', 'taxes.pdf'), 'pdf')
  })

  afterEach(async () => {
    await rm(ROOT, { recursive: true, force: true })
  })

  it('finds files by spoken name and token matches', async () => {
    const resolver = new FileResolver(() => [ROOT])
    const matches = await resolver.search('taxes 2025 pdf')

    expect(matches[0]).toMatchObject({
      name: 'taxes-2025.pdf',
      path: join(DOCS, 'taxes', 'taxes-2025.pdf'),
    })
    expect(matches.some((match) => match.name === 'budget.pdf')).toBe(false)
  })

  it('does not index dependency folders', async () => {
    const resolver = new FileResolver(() => [ROOT])
    const matches = await resolver.search('taxes')

    expect(matches.every((match) => !match.path.includes('node_modules'))).toBe(true)
  })

  it('rejects files outside approved roots and executable files', async () => {
    const resolver = new FileResolver(() => [ROOT])
    const outside = join(process.cwd(), 'package.json')

    await expect(resolver.resolveSafePath(outside)).rejects.toThrow(/outside/)
    await expect(resolver.resolveSafePath(join(DOCS, 'run.exe'))).rejects.toThrow(/executable/)
    await expect(resolver.resolveSafePath(join(DOCS, 'budget.pdf'))).resolves.toBe(
      join(DOCS, 'budget.pdf'),
    )
  })
})
