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
    // Temporary workers live inside the lead column in both layouts, so nothing hangs below the member row.
    expect(source).toContain("(workers === '' ? '' : `<div class=\"temporary-workers\">${workers}</div>`) + '</div>'")
    expect(source).not.toContain('tempHtml')
  })
})

describe('layout v2 CSS', () => {
  it('centres the lead between two split lanes with >=190px member cards', () => {
    expect(css).toContain('#team.team-tree[data-layout="split"] {')
    expect(css).toContain('grid-template-columns: minmax(0, var(--member-card-w)) minmax(0, var(--lead-card-w)) minmax(0, var(--member-card-w));')
    expect(css).toContain('justify-content: center;')
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\] \{[\s\S]*?--member-card-w: 202px;/)
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\]\[data-density="medium"\] \{[\s\S]*?--lead-card-w: 190px;/)
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-members .card {')
  })

  it('grows split lanes naturally instead of scrolling inside the team area', () => {
    const laneRule = /#team\.team-tree\[data-layout="split"\] \.team-members \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(laneRule).toContain('width: 100%;')
    expect(laneRule).toContain('overflow: visible;')
    expect(laneRule).not.toContain('max-height')
    expect(laneRule).not.toContain('overflow-y: auto')
    expect(laneRule).not.toContain('overflow-y: scroll')
    // No inner scrollbar rule survives anywhere in the team area.
    expect(css).not.toContain('max-height: calc(100vh - 460px);')
    expect(css).not.toContain('overflow-y: auto;')
    expect(css).not.toContain('overflow-y: scroll;')
    expect(css).not.toContain('scrollbar-width: thin;')
    expect(css).not.toContain('overscroll-behavior: contain;')
    // The running halo stays inside the card box so a lane never widens by the 5.6px glow.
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
    expect(css).toContain('--member-card-w: 180px;')
    expect(css).toContain('--lead-card-w: 180px;')
    const compactLane = /#team\.team-tree\[data-layout="split"\]\[data-density="compact"\] \.team-members \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(compactLane).toContain('width: 100%;')
    expect(compactLane).toContain('padding: 0;')
    expect(compactLane).not.toContain('overflow')
    expect(compactLane).not.toContain('max-height')
  })

  it('fits split lanes inside the team box by shrinking flexible tracks instead of overflowing', () => {
    // The compact card width must come from the container, not 100vw: main padding and the scrollbar make
    // 100vw wider than the team content box, which pushed the outer lanes outside the team at 658/500/390.
    expect(css).not.toContain('100vw - var(--lane-gap)')
    expect(css).toContain('grid-template-columns: minmax(0, var(--member-card-w)) minmax(0, var(--lead-card-w)) minmax(0, var(--member-card-w));')
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\] \.team-members \{[\s\S]*?width: 100%;/)
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-lead { flex: none; width: 100%; }')
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-lead .card {\n  width: 100%;')
    expect(css).toContain('#team.team-tree[data-layout="split"][data-density="compact"] .team-lead .card {\n  width: 100%;')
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

  it('hugs temporary workers under the lead without an inner scrollbar', () => {
    expect(css).toContain('grid-template-rows: auto;')
    expect(css).not.toContain('grid-template-rows: auto auto;')
    // The lead column fills the member row and centres lead + workers as one stack. It has no size containment,
    // so a tall worker stack grows the row instead of scrolling inside the member band.
    expect(css).toMatch(/#team\.team-tree\[data-layout="split"\] \.team-lead \{[^}]*grid-column: 2;[^}]*grid-row: 1;[^}]*align-self: stretch;[^}]*justify-content: center;[^}]*\}/)
    expect(css).not.toContain('contain: size;')
    expect(css).toContain('#team.team-tree[data-layout="split"] .team-lead .card {\n  width: 100%;\n  min-height: 96px;\n  flex: none;\n}')
    const workers = /#team\.team-tree\[data-layout="split"\] \.temporary-workers \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(workers).toContain('margin-top: 10px;')
    expect(workers).toContain('flex: none;')
    expect(workers).not.toContain('overflow-y: auto;')
    expect(workers).not.toContain('overflow-x: hidden;')
    expect(workers).not.toContain('max-height')
    expect(workers).not.toContain('grid-row: 2;')
    expect(css).toContain('#team.team-tree[data-layout="split"][data-density="compact"] .temporary-workers {\n  width: 100%;\n  gap: 8px;\n  margin-top: 8px;\n}')
  })

  it('matches temporary-worker type to the member-card scale', () => {
    expect(css).toContain('.temp-card-name { font-size: 14px; line-height: 18px; font-weight: 600;')
    expect(css).toContain('.temp-card-ticket {')
    expect(css).toMatch(/\.temp-card-ticket \{[^}]*font-size: 12px; line-height: 16px;/)
    expect(css).toContain('#team.team-tree[data-layout="split"][data-density="compact"] .temp-card-name { font-size: 11px; line-height: 14px; }')
  })

  it('keeps edges inside the lanes and vertical in the single column', () => {
    expect(source).toContain('function edgeCardVisible(card)')
    expect(source).toContain("card.closest('.team-members, .temporary-workers')")
    expect(source).toContain("querySelectorAll('.temporary-workers .temp-card')).filter(edgeCardVisible)")
    expect(source).toContain('const vertical = tree.dataset.layout === \'single\' && tree.dataset.density === \'compact\'')
    expect(source).toContain("document.addEventListener('scroll', event => {")
    expect(source).toContain("target.classList.contains('team-members')")
    expect(source).toContain("target.classList.contains('temporary-workers')")
  })

  it('supports cross-column member dragging while saving one logical order', () => {
    expect(source).toContain('function saveCrossLaneOrder(card, toLane, placeholder)')
    expect(source).toContain('crossedColumns && saveCrossLaneOrder(card, lane, placeholder)')
    expect(source).toContain("saveOrder('members', ids)")
    expect(source).toContain("if (typeof ResizeObserver !== 'undefined')")
  })
})

describe('right-angle connector geometry', () => {
  const radius = Number(/const EDGE_FILLET_RADIUS = (\d+)/.exec(source)?.[1])
  const builders = new Function('EDGE_FILLET_RADIUS', `return {
    horizontalEdgePath: ${pageFunctionSource('horizontalEdgePath')},
    verticalEdgePath: ${pageFunctionSource('verticalEdgePath')},
  }`)(radius) as {
    horizontalEdgePath: (x1: number, y1: number, x2: number, y2: number, bendX: number) => string
    verticalEdgePath: (x1: number, y1: number, x2: number, y2: number, bendY: number) => string
  }
  type Point = { x: number; y: number }
  const parse = (d: string) => {
    const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? []
    const lines: { a: Point; b: Point }[] = []
    const fillets: { a: Point; c: Point; b: Point }[] = []
    const letters = tokens.filter(token => /[A-Za-z]/.test(token))
    let index = 0
    let command = ''
    let current: Point = { x: 0, y: 0 }
    while (index < tokens.length) {
      if (/[A-Za-z]/.test(tokens[index])) command = tokens[index++]
      if (command === 'M') {
        current = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
        index += 2
      } else if (command === 'L') {
        const next = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
        lines.push({ a: current, b: next })
        current = next
        index += 2
      } else if (command === 'Q') {
        const control = { x: Number(tokens[index]), y: Number(tokens[index + 1]) }
        const next = { x: Number(tokens[index + 2]), y: Number(tokens[index + 3]) }
        fillets.push({ a: current, c: control, b: next })
        current = next
        index += 4
      } else {
        throw new Error(`unexpected path command ${command}`)
      }
    }
    return { letters, lines, fillets }
  }
  const horizontal = (a: Point, b: Point) => Math.abs(a.y - b.y) < 0.11 && Math.abs(a.x - b.x) > 0.11
  const vertical = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.11 && Math.abs(a.y - b.y) > 0.11

  it('uses only right-angle M/L/Q commands, no bezier or diagonal runs', () => {
    const paths = [
      builders.horizontalEdgePath(400, 300, 220, 120, 310),
      builders.horizontalEdgePath(200, 120, 380, 300, 290),
      builders.horizontalEdgePath(400, 200, 220, 200, 310),
      builders.verticalEdgePath(100, 80, 180, 200, 140),
      builders.verticalEdgePath(100, 80, 100, 200, 140),
    ]
    for (const d of paths) {
      expect(d).not.toMatch(/[CcSsTtAa]/)
      const { letters, lines, fillets } = parse(d)
      expect(letters.every(letter => letter === 'M' || letter === 'L' || letter === 'Q')).toBe(true)
      for (const line of lines) {
        expect(horizontal(line.a, line.b) || vertical(line.a, line.b) || (Math.abs(line.a.x - line.b.x) < 0.11 && Math.abs(line.a.y - line.b.y) < 0.11)).toBe(true)
      }
      for (const fillet of fillets) {
        const first = { x: fillet.c.x - fillet.a.x, y: fillet.c.y - fillet.a.y }
        const second = { x: fillet.b.x - fillet.c.x, y: fillet.b.y - fillet.c.y }
        // Each fillet joins one horizontal and one vertical tangent, and never exceeds the 6px radius.
        expect((Math.abs(first.y) < 0.11 && Math.abs(first.x) > 0.11 && Math.abs(second.x) < 0.11 && Math.abs(second.y) > 0.11) ||
          (Math.abs(first.x) < 0.11 && Math.abs(first.y) > 0.11 && Math.abs(second.y) < 0.11 && Math.abs(second.x) > 0.11)).toBe(true)
        expect(Math.hypot(first.x, first.y)).toBeLessThanOrEqual(radius + 0.05)
        expect(Math.hypot(second.x, second.y)).toBeLessThanOrEqual(radius + 0.05)
      }
    }
  })

  it('starts and ends on the exact anchor points and keeps the gap bend at the midpoint', () => {
    const d = builders.horizontalEdgePath(400, 300, 220, 120, 310)
    const { lines, fillets } = parse(d)
    expect(lines[0].a).toEqual({ x: 400, y: 300 })
    expect(lines[lines.length - 1].b).toEqual({ x: 220, y: 120 })
    // Lead-side run is horizontal on y1, trunk runs vertically on bendX, card-side run is horizontal on y2.
    expect(lines[0].b.y).toBe(300)
    expect(lines.some(line => line.a.x === 310 && line.b.x === 310)).toBe(true)
    expect(fillets.length).toBe(2)
  })
})
