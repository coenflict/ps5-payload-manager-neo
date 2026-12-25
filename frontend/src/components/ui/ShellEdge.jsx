import React from 'react'
import { cn } from '../../utils/helpers'

// The moulded edge of a white plate: it flares out at both ends like the console's own collar, and the
// status light follows it. Put it inside a positioned plate; `side` is the edge it grows out of.
// Everything is a stroke of the same edge, widest first: glow, light, dark gap, and the plate itself on top.
// Strokes keep their thickness while the shape stretches, so light and gap stay even all along the curve.
// The light runs on past both ends, so that its glow has no visible end either.
// Many faint strokes instead of a blur, which old WebKit paints slowly.
const strokes = (count, from, growth) => Array.from({ length: count }, (_, i) => from + growth * i * i).reverse()
const RIGHT = {
  box: '0 0 100 1000', glow: strokes(24, 27, 0.26),
  plate: 'M100 0 C62 22 0 62 0 190 V730 C0 870 52 968 100 1000 H0 V0 Z',
  light: 'M290 -110 L100 0 C62 22 0 62 0 190 V730 C0 870 52 968 100 1000 L257 1105',
}
const ACROSS = {
  box: '0 0 1000 100', glow: strokes(18, 26, 0.19),
  plate: 'M0 100 C30 34 80 0 190 0 H810 C920 0 970 34 1000 100 V0 H0 Z',
  light: 'M-60 232 L0 100 C30 34 80 0 190 0 H810 C920 0 970 34 1000 100 L1060 232',
}
const FILL = { right: 'url(#shell-fill)', top: '#F3F5F9', bottom: '#D6DAE4' }

const ShellEdge = ({ side = 'right', tone = 'ok', className }) => {
  const shape = side === 'right' ? RIGHT : ACROSS
  const layer = children => <svg viewBox={shape.box} preserveAspectRatio="none">{children}</svg>
  return (
    <div aria-hidden="true" data-tone={tone} className={cn('shell-edge', `shell-edge-${side}`, className)}>
      <div className="shell-edge-spill">
        <div className="shell-edge-light">
          {layer(<>
            {shape.glow.map((width, i) => <path key={width} d={shape.light} strokeOpacity={(0.12 + 0.54 * (i + 1) / shape.glow.length) / shape.glow.length} strokeWidth={width} />)}
            <path d={shape.light} strokeWidth="22" />
          </>)}
        </div>
        {layer(<path d={shape.light} className="shell-edge-gap" />)}
      </div>
      {layer(<>
        <linearGradient id="shell-fill" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1000">
          <stop offset="0" stopColor="#F3F5F9" /><stop offset="1" stopColor="#D6DAE4" />
        </linearGradient>
        <path d={shape.plate} fill={FILL[side]} />
      </>)}
    </div>
  )
}

export default ShellEdge
