import React, { useState, useEffect, useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../utils/helpers'
import { isTroubleLine, splitLogLine } from '../../utils/logTone'
import Button from '../ui/Button'

const LogLine = React.memo(({ line }) => {
  const [sender, message] = splitLogLine(line), trouble = isTroubleLine(line)
  return (
    <div data-log-tone={trouble ? 'fault' : undefined}
      className={cn('border-l-4 pl-4 py-0.5 whitespace-pre-wrap break-words', trouble ? 'border-fault text-fault font-semibold' : 'border-transparent text-fg')}>
      {sender && <span className={trouble ? undefined : 'text-faint'}>{sender} </span>}{message}
    </div>
  )
})

const LogViewer = ({ logs }) => {
  const { t } = useTranslation()
  const scrollRef = useRef(null)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const [readLogs, setReadLogs] = useState(logs)
  const hasNewLogs = logs !== readLogs

  const handleScroll = () => {
    if (!scrollRef.current) return
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current
    const atBottom = scrollHeight - scrollTop - clientHeight < 100
    if (atBottom || isAtBottom) setReadLogs(logs)
    setIsAtBottom(atBottom)
  }

  // Jumps, never glides: a scroll event halfway an animation looks like a reader scrolling up and stops the follow.
  const jumpToBottom = () => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight }
  useEffect(() => { if (isAtBottom) jumpToBottom() }, [logs, isAtBottom])

  const scrollToBottom = () => {
    jumpToBottom()
    setIsAtBottom(true)
    setReadLogs(logs)
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col relative h-full bg-core">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        tabIndex={0}
        role="log"
        aria-live="off"
        className="flex-1 overflow-y-auto overscroll-contain px-2 pt-4 pb-24 md:px-5 md:pt-6 font-mono text-sm md:text-base leading-relaxed"
      >
        {logs.map((log, i) => <LogLine key={i} line={log} />)}
        {logs.length === 0 && <p className="pl-4 font-sans text-lg text-dim">{t("logs.empty", "No log lines yet. New ones appear here by themselves.")}</p>}
      </div>

      {!isAtBottom && hasNewLogs && (
        <div className="absolute bottom-6 left-0 right-0 flex justify-center pointer-events-none">
          <Button look="primary" icon={ChevronDown} onClick={scrollToBottom} className="pointer-events-auto">
            {t("logs.new_activity_btn", "New lines below")}
          </Button>
        </div>
      )}
    </div>
  )
}

export default LogViewer
