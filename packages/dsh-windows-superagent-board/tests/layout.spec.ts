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

const teamLayoutWith = (innerWidth: number, containerWidth: number) =>
  new Function('window', `return ${pageFunctionSource('teamLayout')}`)({ innerWidth })({ clientWidth: containerWidth }) as string

const rootLabelWith = (innerWidth: number, layout: string) =>
  new Function('window', `return ${pageFunctionSource('rootLayoutLabel')}`)({ innerWidth })(layout) as string

const memberColumns = new Function(`return ${pageFunctionSource('memberColumns')}`)() as
  (members: string[], layout: string) => { split: boolean; left: string[]; right: string[] }

describe('layout v2 breakpoints', () => {
  it('wide at board width >=1180, medium 760-1180, compact below 760 or viewport <900', () => {
    expect(teamLayoutWith(1440, 1232)).toBe('wide')
    expect(teamLayoutWith(1440, 1180)).toBe('wide')
    expect(teamLayoutWith(1200, 1152)).toBe('medium')
    expect(teamLayoutWith(900, 760)).toBe('medium')
    expect(teamLayoutWith(1440, 759)).toBe('compact')
    expect(teamLayoutWith(800, 752)).toBe('compact')
    expect(teamLayoutWith(899, 1232)).toBe('compact')
  })

  it('labels the phone-width compact column as mobile on the root', () => {
    expect(rootLabelWith(390, 'compact')).toBe('mobile')
    expect(rootLabelWith(430, 'compact')).toBe('mobile')
    expect(rootLabelWith(800, 'compact')).toBe('compact')
    expect(rootLabelWith(1200, 'medium')).toBe('medium')
    expect(rootLabelWith(1440, 'wide')).toBe('wide')
    expect(source).toContain('document.documentElement.dataset.layout = rootLayoutLabel(layout)')
  })
})

describe('layout v2 member columns', () => {
  it('keeps N<=7 on one lane in every density', () => {
    for (const layout of ['wide', 'medium', 'compact']) {
      expect(memberColumns(['1', '2', '3', '4', '5', '6', '7'], layout)).toEqual({
        split: false, left: ['1', '2', '3', '4', '5', '6', '7'], right: [],
      })
    }
  })

  it('splits N>7 into left ceil(N/2) and right floor(N/2)', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, index) => String(index + 1))
    expect(memberColumns(rows(8), 'wide')).toEqual({ split: true, left: ['1', '2', '3', '4'], right: ['5', '6', '7', '8'] })
    expect(memberColumns(rows(9), 'wide')).toEqual({ split: true, left: ['1', '2', '3', '4', '5'], right: ['6', '7', '8', '9'] })
    expect(memberColumns(rows(12), 'medium')).toEqual({
      split: true, left: ['1', '2', '3', '4', '5', '6'], right: ['7', '8', '9', '10', '11', '12'],
    })
    expect(memberColumns(rows(16), 'wide')).toEqual({
      split: true, left: ['1', '2', '3', '4', '5', '6', '7', '8'], right: ['9', '10', '11', '12', '13', '14', '15', '16'],
    })
  })

  it('splits N>7 in compact and mobile layouts too; narrow only scales the cards', () => {
    const rows = Array.from({ length: 16 }, (_, index) => String(index + 1))
    expect(memberColumns(rows, 'compact')).toEqual({ split: true, left: rows.slice(0, 8), right: rows.slice(8) })
    expect(memberColumns(rows, 'mobile')).toEqual({ split: true, left: rows.slice(0, 8), right: rows.slice(8) })
  })

  it('renders the three-column split DOM and the single-lane fallback', () => {
    expect(source).toContain("lane('members-left', columns.left) + leadHtml + lane('members-right', columns.right)")
    expect(source).toContain("leadHtml + lane('members', members)")
    expect(source).toContain("container.dataset.layout = split ? 'split' : 'single'")
    expect(source).toContain('container.dataset.density = layout')
  })
})

describe('layout v2 CSS', () => {
  it('centres the lead between two split lanes with >=190px member cards', () => {
    expect(css).toContain('#team.team-tree[data-layout="split"] {')
    expect(css).toContain('grid-template-columns: var(--member-card-w) var(--lead-card-w) var(--member-card-w);')
    expect(css).toContain('justify-content: center;')
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\] \{[\s\S]*?--member-card-w: 202px;/)
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\]\[data-density="medium"\] \{[\s\S]*?--lead-card-w: 190px;/)
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-members .card {')
  })

  it('makes the split lanes scroll internally when the viewport is short without horizontal overflow', () => {
    expect(css).toContain('max-height: calc(100vh - 460px);')
    expect(css).toContain('overflow-y: auto;')
    expect(css).toContain('overflow-x: hidden;')
    expect(css).toContain('overscroll-behavior: contain;')
    // The running halo stays inside the card box so a scrollable lane never gains 5.6px of overflow.
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-members .card.is-running::after { inset: 0; }')
  })

  it('keeps single-column cards full width (max 420) and at least 320px on phones', () => {
    expect(css).toMatch(/#team\.team-tree\[data-layout="single"\]\[data-density="compact"\] \{[\s\S]*?padding-left: 0;[\s\S]*?padding-right: 0;/)
    expect(css).toContain('#team.team-tree[data-layout="single"][data-density="compact"] .team-members {')
    expect(css).toMatch(/max-width: 420px;/)
    expect(css).toContain('min-width: min(320px, 100%);')
    expect(css).toContain('@media (max-width: 430px) {')
  })

  it('keeps N>7 split in compact/sidebar width by shrinking cards instead of stacking', () => {
    expect(css).toContain('#team.team-tree[data-layout="split"][data-density="compact"] {')
    expect(css).toContain('--lane-gap: clamp(24px, 4.8vw, 44px);')
    expect(css).toContain('--member-card-w: clamp(80px, calc((100vw - var(--lane-gap) - var(--lane-gap) - 24px) / 3), 180px);')
    expect(css).toContain('--lead-card-w: var(--member-card-w);')
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\]\[data-density="compact"\] \.team-members \{[\s\S]*?overflow-y: visible;/)
  })

  it('keeps horizontal room for right-angle lead connectors at every density', () => {
    expect(css).toContain('column-gap: clamp(40px, 5vw, 120px);')
    expect(css).toContain('column-gap: clamp(32px, 3vw, 48px);')
    expect(css).toContain('column-gap: var(--lane-gap);')
    expect(source).toContain('function horizontalEdgePath(x1, y1, x2, y2, bendX)')
    expect(source).toContain('function verticalEdgePath(x1, y1, x2, y2, bendY)')
    expect(source).toContain('const EDGE_FILLET_RADIUS = 6')
    expect(source).toContain("' Q '")
    expect(source).toContain('const radius = Math.min(EDGE_FILLET_RADIUS')
    expect(source).not.toContain("' C '")
    expect(css).toContain('stroke-linejoin: round;')
  })

  it('centres the lead in the member row and keeps temporary workers below it', () => {
    expect(css).toContain('grid-template-rows: auto auto;')
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-lead { grid-column: 2; grid-row: 1; align-self: center; justify-self: center; }')
    expect(css).toContain('#team.team-tree[data-layout="split"] .temporary-workers {')
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\] \.temporary-workers \{[\s\S]*?grid-row: 2;/)
  })

  it('matches temporary-worker type to the member-card scale', () => {
    expect(css).toContain('.temp-card-name { font-size: 14px; line-height: 18px; font-weight: 600;')
    expect(css).toContain('.temp-card-ticket {')
    expect(css).toMatch(/\.temp-card-ticket \{[^}]*font-size: 12px; line-height: 16px;/)
    expect(css).toContain('#team.team-tree[data-layout="split"][data-density="compact"] .temp-card-name { font-size: 11px; line-height: 14px; }')
  })

  it('keeps edges inside the lanes and vertical in the single column', () => {
    expect(source).toContain('function edgeCardVisible(card)')
    expect(source).toContain('const vertical = tree.dataset.layout === \'single\' && tree.dataset.density === \'compact\'')
    expect(source).toContain("document.addEventListener('scroll', event => {")
    expect(source).toContain("target.classList.contains('team-members')")
  })

  it('supports cross-column member dragging while saving one logical order', () => {
    expect(source).toContain('function saveCrossLaneOrder(card, toLane, placeholder)')
    expect(source).toContain('crossedColumns && saveCrossLaneOrder(card, lane, placeholder)')
    expect(source).toContain("saveOrder('members', ids)")
    expect(source).toContain("if (typeof ResizeObserver !== 'undefined')")
  })
})
