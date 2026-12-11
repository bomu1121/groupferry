import { useEffect, useState } from 'react'

/**
 * Canonical loading state for Wensu workbench panels (React flavour).
 *
 * Same contract as `quiet-load.tsx`: loads under 250ms paint nothing; slower
 * loads get one 2px indeterminate line plus one low-contrast status line.
 */
export function QuietLoad({ label, compact = false }: { label: string; compact?: boolean }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 250)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div
      className={`wf-quiet${compact ? ' is-compact' : ''}${visible ? ' is-visible' : ''}`}
      role="status"
      aria-busy="true"
      aria-label={label}
    >
      <span className="wf-quiet-line" aria-hidden="true" />
      <span className="wf-quiet-text">{label}</span>
    </div>
  )
}
