import { useEffect, useEffectEvent, useRef, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { HELP_SECTIONS } from './helpContent'
import './help.css'

interface HelpDialogProps {
  readonly onClose: () => void
  /** Where focus goes on closing: the control that opened the guide may be gone (a menu item). */
  readonly returnFocusTo: string
}

/**
 * The user guide, laid over whichever surface opened it. That surface stays
 * mounted underneath, so opening and closing cannot touch the board or a deck
 * being edited. It holds no app state and is rendered into `body`, away from
 * the Creator's own button and form styles.
 */
export function HelpDialog({ onClose, returnFocusTo }: HelpDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const close = useEffectEvent(onClose)

  useEffect(() => {
    // The scrolling part, not the close button, so arrow keys and Space scroll at once.
    bodyRef.current?.focus()
    return () => document.querySelector<HTMLElement>(returnFocusTo)?.focus({ preventScroll: true })
  }, [returnFocusTo])

  useEffect(() => {
    // Capture + stopPropagation: the surface below listens on `window` (Space to
    // pan, Escape to drop its menus, Ctrl+Shift+D) and must not see these keys.
    // `keyup` is left alone so a key already held down is still released there.
    function onKeyDown(event: KeyboardEvent): void {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (!dialog) return
      const stops = [...dialog.querySelectorAll<HTMLElement>('button, a[href], [tabindex="0"]')]
      const first = stops[0]
      const last = stops[stops.length - 1]
      const active = document.activeElement
      const outside = !dialog.contains(active)
      if (event.shiftKey && (active === first || outside)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  function goTo(id: string): void {
    const target = bodyRef.current?.querySelector<HTMLElement>(`[data-help-section="${id}"]`)
    target?.scrollIntoView?.({ block: 'start' })
    target?.focus({ preventScroll: true })
  }

  return createPortal(
    <div className="help-backdrop" data-testid="help-dialog">
      <div ref={dialogRef} className="help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <header className="help-header">
          <h2 id="help-title">使い方</h2>
          <button type="button" className="help-close" onClick={onClose}>
            ✕ 閉じる
          </button>
        </header>
        <div ref={bodyRef} className="help-body" tabIndex={0} role="region" aria-label="説明書の本文">
          <nav className="help-contents" aria-label="目次" data-help-section="contents" tabIndex={-1}>
            <h3>目次</h3>
            <ol>
              {HELP_SECTIONS.map((section) => (
                <li key={section.id}>
                  <button type="button" onClick={() => goTo(section.id)}>
                    {section.title}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {HELP_SECTIONS.map((section, index) => (
            <section
              key={section.id}
              className="help-section"
              aria-labelledby={`help-${section.id}`}
              data-help-section={section.id}
              tabIndex={-1}
            >
              <h3 id={`help-${section.id}`}>
                {index + 1}. {section.title}
              </h3>
              {section.body}
              <button type="button" className="help-to-contents" onClick={() => goTo('contents')}>
                ↑ 目次へ戻る
              </button>
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}
