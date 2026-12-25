import React from 'react'
import { cn } from '../../utils/helpers'

// The moulded edge of a white plate: it flares out at both ends like the console's own collar, and the
// status light follows it. Put it inside a positioned plate; `side` is the edge it grows out of.
// Strokes keep their thickness while the shape stretches, so one path fits every height and width.
// The light runs on past both ends, so that its glow has no visible end either.
const V = {
  box: '0 0 100 1000', glow: [150, 132, 115, 99, 84, 70, 57, 45, 34, 25, 17, 11, 7],
  plate: 'M100 0 C62 22 0 62 0 190 V730 C0 870 52 968 100 1000 H0 V0 Z',
  light: 'M290 -110 L100 0 C62 22 0 62 0 190 V730 C0 870 52 968 100 1000 L257 1105',
}
const H = {
  box: '0 0 1000 100', glow: [64, 54, 45, 36, 28, 21, 15, 10, 6],
  plate: 'M0 100 C30 34 80 0 190 0 H810 C920 0 970 34 1000 100 V0 H0 Z',
  light: 'M-60 232 L0 100 C30 34 80 0 190 0 H810 C920 0 970 34 1000 100 L1060 232',
}

const ShellEdge = ({ side = 'right', tone = 'ok', className }) => {
  const shape = side === 'right' ? V : H
  return (
    <div aria-hidden="true" data-tone={tone} className={cn('shell-edge', `shell-edge-${side}`, className)}>
      <div className="shell-edge-spill">
        <svg className="shell-edge-light" viewBox={shape.box} preserveAspectRatio="none">
          {shape.glow.map((width, i) => <path key={width} d={shape.light} strokeOpacity={0.01 + 0.045 * (i + 1) / shape.glow.length} strokeWidth={width} />)}
        </svg>
        <svg viewBox={shape.box} preserveAspectRatio="none"><path d={shape.light} className="shell-edge-gap" /></svg>
      </div>
      <svg className="shell-edge-plate" viewBox={shape.box} preserveAspectRatio="none">
        {side === 'right' && (
          <linearGradient id="shell-fill" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1000">
            <stop offset="0" stopColor="#F3F5F9" /><stop offset="1" stopColor="#D6DAE4" />
          </linearGradient>
        )}
        <path d={shape.plate} fill={{ right: 'url(#shell-fill)', top: '#F3F5F9', bottom: '#D6DAE4' }[side]} />
      </svg>
      <svg className="shell-edge-light" viewBox={shape.box} preserveAspectRatio="none">
        <path d={shape.light} className="shell-edge-line" />
      </svg>
    </div>
  )
}

export default ShellEdge
