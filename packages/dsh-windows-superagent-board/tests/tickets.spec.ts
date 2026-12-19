import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('../src/web/app.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/web/tokens.css', import.meta.url), 'utf8')

/** One top-level page function as a standalone expression, so its rules can run in a test harness. */
function pageFunctionSource(name: string): string {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`${name} is missing from src/web/app.js`)
  let depth = 0
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return `(${source.slice(start, index + 1)})`
    }
  }
  throw new Error(`${name} has no closing brace`)
}

const groups = new Function(`${source.slice(source.indexOf('const GROUPS = ['), source.indexOf('const AVATAR_TONES'))}; return { GROUPS, bucketOf }`)() as {
  GROUPS: { key: string; label: string; states: string[] }[]
  bucketOf: (state: string) => string
}
const pageSize = Number(/const TICKET_PAGE_SIZE = (\d+)/.exec(source)?.[1])
const pageState = new Function(`const TICKET_PAGE_SIZE = ${pageSize}; return ${pageFunctionSource('ticketPageState')}`)() as
  (page: number, total: number, size?: number) => { page: number; pages: number; start: number }

describe('ticket columns and paging', () => {
  it('maps every ticket state to one of the three fixed columns', () => {
    expect(groups.GROUPS.map(group => group.label)).toEqual(['进行中', '待人工', '已结束'])
    expect(groups.GROUPS.map(group => group.key)).toEqual(['active', 'manual', 'ended'])
    for (const state of ['new', 'evaluating', 'executing']) expect(groups.bucketOf(state)).toBe('active')
    for (const state of ['review', 'blocked', 'failed']) expect(groups.bucketOf(state)).toBe('manual')
    for (const state of ['done', 'stopped']) expect(groups.bucketOf(state)).toBe('ended')
    // Unknown states stay visible in the ended column instead of disappearing.
    expect(groups.bucketOf('mystery')).toBe('ended')
    const all = ['new', 'evaluating', 'executing', 'review', 'blocked', 'failed', 'done', 'stopped']
    const seen = all.flatMap(state => groups.GROUPS.filter(group => group.states.includes(state)))
    expect(seen).toHaveLength(all.length)
  })

  it('shows five rows per page and clamps a page to the bucket pages', () => {
    expect(pageSize).toBe(5)
    expect(pageState(1, 0)).toEqual({ page: 1, pages: 1, start: 0 })
    expect(pageState(1, 6)).toEqual({ page: 1, pages: 2, start: 0 })
    expect(pageState(2, 6)).toEqual({ page: 2, pages: 2, start: 5 })
    expect(pageState(1, 416)).toEqual({ page: 1, pages: 84, start: 0 })
    expect(pageState(99, 416)).toEqual({ page: 84, pages: 84, start: 415 })
    expect(pageState(0, 14)).toEqual({ page: 1, pages: 3, start: 0 })
    expect(pageState(2, 5)).toEqual({ page: 1, pages: 1, start: 0 })
  })

  it('renders only the current page of each column with a pager and keeps selection and pages in the redraw signature', () => {
    expect(source).toContain('rows.slice(state.start, state.start + TICKET_PAGE_SIZE)')
    expect(source).toContain('data-ticket-page="${key}"')
    expect(source).toContain('data-page-delta="-1"')
    expect(source).toContain('data-page-delta="1"')
    expect(source).toContain('class="ticket-pager"')
    expect(source).toContain('第 ${state.page} / ${state.pages} 页')
    expect(source).toContain('selectedId, pages: ticketPages')
    expect(source).toContain('Object.hasOwn(ticketPages, key)')
  })

  it('keeps the detail redraw signature aware of the expanded result', () => {
    expect(source).toContain('const signature = JSON.stringify({ ticket: ticket ?? null, actions: actionChanges, resultOpen })')
  })

  it('saves the whole bucket order when a visible page is reordered', () => {
    expect(source).toContain("name.startsWith('bucket:')")
    expect(source).toContain('const { start } = ticketPageState(ticketPages[key], rows.length)')
    expect(source).toContain('ids.splice(start, visible.length, ...visible)')
    expect(source).toContain('lane.insertBefore(placeholder, pager)')
  })

  it('keeps the ticket columns fixed at three side by side and shrinks them in narrow widths', () => {
    expect(css).toMatch(/\.ticket-groups \{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);[\s\S]*?align-items: stretch;/)
    expect(css).toContain('.ticket-pager {')
    expect(css).toContain('.pager-btn:disabled {')
    expect(css).toMatch(/@media \(max-width: 899px\) \{[\s\S]*?\.ticket-groups \{ gap: 10px; \}/)
    expect(css).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.ticket-pager \{ flex-wrap: wrap; gap: 4px; \}/)
    // The last ticket-groups grid declaration wins and narrow media queries never collapse the three tracks.
    const ticketRules = [...css.matchAll(/\.ticket-groups \{[^}]*grid-template-columns: ([^;]+);/g)].map(match => match[1])
    expect(ticketRules.at(-1)).toBe('repeat(3, minmax(0, 1fr))')
    expect(ticketRules.length).toBeGreaterThan(1)
  })
})
