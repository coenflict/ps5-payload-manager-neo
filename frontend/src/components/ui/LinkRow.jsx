import React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '../../utils/helpers'

// A row of a .panel that leads somewhere else; sits between SettingRows.
const LinkRow = ({ title, description, className, ...props }) => (
  <div className={cn('p-1.5 border-t border-line first:border-t-0', className)}>
    <button type="button" className="plate w-full flex items-center justify-between px-3.5 md:px-[1.125rem] py-3.5 rounded-control text-left" {...props}>
      <span className="min-w-0">
        <span className="block font-semibold text-lg leading-snug text-fg">{title}</span>
        {description && <span className="block mt-1 text-base leading-snug text-dim max-w-[65ch]">{description}</span>}
      </span>
      <ChevronRight className="w-6 h-6 ml-5 shrink-0 text-faint" />
    </button>
  </div>
)

export default LinkRow
