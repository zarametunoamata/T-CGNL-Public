import { useEffect } from 'react'

/**
 * Arms the browser's native "leave site?" confirmation while `active` is true.
 *
 * This is the counterpart to the in-app 3-way replacement dialog: switching
 * decks *inside* the app is handled there, but leaving the document itself —
 * closing the tab or window, reloading, or navigating to another URL — can only
 * be intercepted through `beforeunload`, and the browser owns that dialog.
 *
 * The listener is attached only while `active` is true and removed the moment it
 * turns false or the owning component unmounts, so there is never a leaked or
 * duplicated listener. The handler does nothing but mark the event cancelled
 * (`preventDefault()` + legacy `returnValue`): no save, no async work, and no
 * custom message — modern browsers ignore any string it would set.
 */
export function useBeforeUnloadGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return

    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      // Legacy shape still required by some browsers to trigger the prompt.
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [active])
}
