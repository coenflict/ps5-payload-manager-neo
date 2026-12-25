import React from 'react'
import { cn } from '../../utils/helpers'

const Badge = ({ count, label }) => count > 0 && (
  <span aria-label={label} title={label} className="min-w-[1.5rem] h-6 px-1.5 rounded-md bg-[#FFB020] text-ink text-sm font-bold leading-6 text-center shrink-0">{count}</span>
)

// `rail` sits on the shell-coloured side plate, otherwise on the phone's bottom bar.
const NavButton = ({ active, onClick, icon: _Icon, label, rail, expanded, badge = 0, badgeLabel }) => rail ? (
  <button
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    aria-label={expanded ? undefined : label}
    title={expanded ? undefined : label}
    className={cn(
      'relative flex items-center w-full h-14 rounded-control font-display font-bold text-xl text-left',
      expanded ? 'px-4 space-x-4' : 'justify-center',
      active ? 'bg-ink text-[#F4F6FB]' : 'text-ink hover:bg-white'
    )}
  >
    <_Icon className="w-6 h-6 shrink-0" strokeWidth={active ? 2.25 : 1.9} />
    {expanded && <span className="flex-1 min-w-0 truncate">{label}</span>}
    {expanded ? <Badge count={badge} label={badgeLabel} />
      : badge > 0 && <span className="absolute top-2.5 right-3.5 w-3 h-3 rounded-full bg-[#FFB020] border-2 border-shell" />}
  </button>
) : (
  <button
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    className={cn('relative flex-1 min-w-0 h-14 mx-0.5 flex flex-col items-center justify-center rounded-control text-ink', active && 'bg-ink text-[#F4F6FB]')}
  >
    <_Icon className="w-6 h-6 shrink-0" strokeWidth={1.9} />
    <span className="max-w-full px-1 truncate text-xs font-semibold mt-0.5">{label}</span>
    {badge > 0 && <span aria-label={badgeLabel} className="absolute top-1.5 left-1/2 ml-2.5 w-3 h-3 rounded-full bg-[#FFB020] border-2 border-shell" />}
  </button>
)

export default NavButton
