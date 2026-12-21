import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/web/tokens.css', import.meta.url), 'utf8')

const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`${escaped} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''
}

const whaleTransform = (key: string): { rotate: number; pivot: [number, number]; translate: [number, number]; scale: number } => {
  const match = new RegExp(`data-whale="${key}"[^>]*transform="rotate\\((-?[\\d.]+) (16) (16)\\) translate\\(([\\d.]+) ([\\d.]+)\\) scale\\(([\\d.]+)\\)"`).exec(html)
  if (match === null) throw new Error(`whale ${key} transform is missing or off the shared centre pivot`)
  return {
    rotate: Number(match[1]),
    pivot: [Number(match[2]), Number(match[3])],
    translate: [Number(match[4]), Number(match[5])],
    scale: Number(match[6]),
  }
}

describe('refresh button: transparent shell', () => {
  it('renders the whales with no border, no background and no badge shadow', () => {
    const base = rule('#refresh')
    expect(base).toContain('border: 0;')
    expect(base).toContain('background: transparent;')
    expect(base).toContain('box-shadow: none;')
    expect(base).not.toContain('border-color')
    expect(base).not.toContain('radial-gradient')
    expect(base).not.toMatch(/background:\s*#/)
    expect(css).not.toContain('radial-gradient(circle at 32% 28%')
  })

  it('keeps hover, busy and reduced-motion states free of border and background', () => {
    const hover = rule('#refresh:hover:not(:disabled)')
    expect(hover).toContain('--whale-spin: 2.8s;')
    expect(hover).not.toContain('border')
    expect(hover).not.toContain('background')
    expect(hover).not.toContain('box-shadow')
    const busy = rule('#refresh.is-busy')
    expect(busy).toContain('--whale-spin: .9s;')
    expect(busy).not.toContain('border')
    expect(busy).not.toContain('background')
    expect(busy).not.toContain('box-shadow')
    expect(css).toContain('@keyframes whaleSpin { to { transform: rotate(360deg); } }')
    expect(css).toContain('#refresh .refresh-whales { animation: none; }')
  })
})

describe('refresh button: two whales form a circle', () => {
  it('places the two whales 180° apart on a shared orbit around the SVG centre', () => {
    const a = whaleTransform('a')
    const b = whaleTransform('b')
    expect(a.pivot).toEqual([16, 16])
    expect(b.pivot).toEqual([16, 16])
    expect(b.rotate - a.rotate).toBe(180)
    expect(a.translate).toEqual(b.translate)
    expect(a.scale).toBe(b.scale)
  })

  it('staggers the pair diagonally instead of stacking them on a straight vertical/horizontal line', () => {
    const a = whaleTransform('a')
    const b = whaleTransform('b')
    // Neither whale sits on the vertical/horizontal diameter: the pair is rotated off-axis as a circle.
    expect(Math.abs(a.rotate % 90)).toBeGreaterThan(0)
    expect(Math.abs(b.rotate % 90)).toBeGreaterThan(0)
    expect(a.rotate % 45).toBe(0)
    expect(Math.abs(a.rotate - 45)).toBeLessThanOrEqual(15)
  })
})
