import type { ReactElement } from 'react'

/** Phase 4-B — how much of a phone screen the editors' pinned preview takes. */
export type PreviewDockSize = 'small' | 'large' | 'hidden'

export interface PreviewDock {
  readonly size: PreviewDockSize
  readonly onResize: (size: PreviewDockSize) => void
}

/**
 * The size buttons of the pinned preview. Rendered on touch layouts only; the
 * preview itself stays mounted while hidden, so nothing is decoded again.
 */
export function PreviewDockControls({ size, onResize }: PreviewDock): ReactElement {
  if (size === 'hidden') {
    return (
      <div className="creator-dock-controls">
        <button type="button" className="link" onClick={() => onResize('small')}>
          プレビューを表示
        </button>
      </div>
    )
  }
  return (
    <div className="creator-dock-controls">
      <button
        type="button"
        className="link"
        aria-label={size === 'large' ? 'プレビューを縮小' : 'プレビューを拡大'}
        onClick={() => onResize(size === 'large' ? 'small' : 'large')}
      >
        {size === 'large' ? '縮小' : '拡大'}
      </button>
      <button
        type="button"
        className="link"
        aria-label="プレビューを隠す"
        onClick={() => onResize('hidden')}
      >
        隠す
      </button>
    </div>
  )
}

export default PreviewDockControls
