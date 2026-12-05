// The Svg markup the Desktop, VS Code and phone trees draw: bars, the phase
// stepper, sparklines and phase icons. Colours are mid-tone hex that read on
// a light and a dark ground: no theme key reaches inside an Svg.
import type { Phase } from '../types'
import { clamp, finite } from './common'
import type { Tone } from './common'

export const HEX: Record<Tone | 'track' | 'accent', string> = {
  run: '#4f7ff0',
  done: '#2e9e7f',
  wait: '#d4922a',
  fail: '#d65745',
  idle: '#8c8f96',
  track: '#8c8f96',
  accent: '#d97757',
}

/** Past this many phases the stepper's dots would crowd: the text alone says where. */
export const STEPPER_MAX = 15

const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`
const n1 = (v: number) => v.toFixed(1)

/** A rounded two-colour bar, `frac` of it filled. */
export function barSvg(frac: number, w: number, h: number, fill = HEX.accent): string {
  const f = clamp(finite(frac), 0, 1)
  const r = h / 2
  return svg(
    w,
    h,
    `<rect width="${w}" height="${h}" rx="${r}" fill="${HEX.track}" fill-opacity="0.3"/>` +
      (f > 0 ? `<rect width="${n1(Math.max(h, f * w))}" height="${h}" rx="${r}" fill="${fill}"/>` : ''),
  )
}

/**
 * The phases as dots joined by lines: done filled green, active blue,
 * pending hollow. A line is drawn only where the dots leave room for one.
 */
export function stepperSvg(phases: Phase[], w = 280): string {
  const n = phases.length
  const h = 14
  const r = 5
  if (n === 0) return svg(w, h, '')
  const step = n > 1 ? (w - 2 * (r + 1)) / (n - 1) : 0
  const x = (i: number) => (n > 1 ? r + 1 + i * step : w / 2)
  let body = ''
  if (step > 2 * r + 6) {
    for (let i = 0; i < n - 1; i++) {
      const done = phases[i]?.state === 'done'
      body += `<line x1="${n1(x(i) + r + 2)}" y1="7" x2="${n1(x(i + 1) - r - 2)}" y2="7" stroke="${done ? HEX.done : HEX.track}" stroke-opacity="${done ? 1 : 0.45}" stroke-width="2" stroke-linecap="round"/>`
    }
  }
  phases.forEach((p, i) => {
    const c = p.state === 'done' ? HEX.done : p.state === 'active' ? HEX.run : HEX.track
    const fill = p.state === 'pending' ? 'none' : c
    body += `<circle cx="${n1(x(i))}" cy="7" r="${r}" fill="${fill}" stroke="${c}" stroke-width="2"/>`
  })
  return svg(w, h, body)
}

// The sparkline's levels back from its glyphs (0 to 7).
const BARS = '▁▂▃▄▅▆▇█'
const levels = (spark: string) => [...spark].map((ch) => Math.max(0, BARS.indexOf(ch)))

/** A token sparkline (the glyphs `sparkline` made) as a polyline. */
export function sparkSvg(spark: string, color: string, w = 120, h = 24): string {
  const v = levels(spark)
  if (v.length < 2) return svg(w, h, '')
  const max = Math.max(1, ...v)
  const points = v.map((y, i) => `${n1((i * w) / (v.length - 1))},${n1(h - 2 - (y / max) * (h - 4))}`)
  return svg(w, h, `<polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>`)
}

/** A phase's state icon: a check, a part-drawn ring, a dashed ring. */
export function phaseIconSvg(state: Phase['state']): string {
  if (state === 'done') {
    return svg(16, 16, `<circle cx="8" cy="8" r="7" fill="${HEX.done}"/><path d="M4.8 8.2l2.1 2.1 4.3-4.5" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`)
  }
  if (state === 'active') {
    return svg(16, 16, `<circle cx="8" cy="8" r="6.5" fill="none" stroke="${HEX.track}" stroke-opacity="0.5" stroke-width="2"/><path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" fill="none" stroke="${HEX.run}" stroke-width="2.2" stroke-linecap="round"/>`)
  }
  return svg(16, 16, `<circle cx="8" cy="8" r="6.5" fill="none" stroke="${HEX.track}" stroke-width="1.5" stroke-dasharray="3 2.5"/>`)
}
