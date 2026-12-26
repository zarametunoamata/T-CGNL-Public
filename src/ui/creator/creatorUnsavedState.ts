/**
 * The Creator's unsaved-state model. It deliberately separates the two very
 * different kinds of "unsaved":
 *
 * - `sessionDirty` — the persistent {@link CreatorSession} has edits that a
 *   `.cgnlp` Save has not yet captured. This is Project state.
 * - the two `*DraftDirty` flags — UI-only input that has not been committed to
 *   the Project at all (an un-applied Template draft, an un-confirmed Project
 *   name). Losing these is a data-loss event too, but they never live on
 *   `CreatorProject`.
 *
 * `hasUnsavedChanges` is the single "is it safe to leave this Project?" answer
 * that every whole-session replacement path (New Project, `.cgnlp` Load, and
 * Library Open) consults.
 */
export interface CreatorUnsavedState {
  readonly sessionDirty: boolean
  readonly projectNameDraftDirty: boolean
  readonly templateDraftDirty: boolean
  /**
   * The current Project is not stored in the Deck Library
   * (`activeLibraryId === null`). Switching away from it — New Project, `.cgnlp`
   * Load, Library Open — discards it with nowhere to get it back from, so it is
   * a data-loss event even when nothing is "dirty". "Not registered" and
   * "dirty" are separate concepts; both count.
   */
  readonly unregistered: boolean
}

/** A Project-name input differs from the confirmed name (treat as unsaved). */
export function projectNameDraftDirty(draft: string, confirmedName: string | null): boolean {
  return draft !== (confirmedName ?? '')
}

/** True when leaving the current Project would drop persistent or UI-only edits. */
export function hasUnsavedChanges(state: CreatorUnsavedState): boolean {
  return (
    state.unregistered ||
    state.sessionDirty ||
    state.projectNameDraftDirty ||
    state.templateDraftDirty
  )
}
