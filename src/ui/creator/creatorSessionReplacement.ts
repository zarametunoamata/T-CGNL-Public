import { hasUnsavedChanges, type CreatorUnsavedState } from './creatorUnsavedState'

/**
 * The single "unsaved deck" prompt shown before *any* whole-session replacement
 * — New Project, `.cgnlp` Load, and opening a deck from the Library. It is a
 * three-way choice — save first, switch without saving, or cancel — so it is an
 * in-app modal, never `window.confirm`. The wording is deliberately short and
 * avoids "破棄" / "失われます": the "save first" option makes the safe path the
 * obvious one.
 */
export const REPLACEMENT_PROMPT_TITLE = '未保存のデッキ'

export const REPLACEMENT_PROMPT_MESSAGE = '未保存のデッキがあります。\n保存しますか？'

/** Shown when navigating away from the Template editor with an un-applied draft. */
export const TEMPLATE_DRAFT_LEAVE_CONFIRM_MESSAGE =
  'テンプレートに未適用の変更があります。\nこの画面を離れると変更は失われます。続けますか？'

/**
 * "Does throwing away the current Creator project for another one need to ask
 * first?" — `true` when there is any unsaved state (a dirty session, an
 * un-confirmed name draft, an un-applied Template draft, or a deck that is not
 * in the Library at all). Pure: the caller defers creating / committing the
 * replacement candidate until the user has chosen.
 */
export function shouldPromptForReplacement(unsaved: CreatorUnsavedState): boolean {
  return hasUnsavedChanges(unsaved)
}

/** Guard for leaving `editor(template)` while its draft has un-applied changes. */
export function confirmLeaveTemplateDraft(confirm: (message: string) => boolean): boolean {
  return confirm(TEMPLATE_DRAFT_LEAVE_CONFIRM_MESSAGE)
}
