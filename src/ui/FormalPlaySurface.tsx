import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react'
import { flushSync } from 'react-dom'
import type {
  CardRotation,
  CoreOperation,
  DeckPlacement,
  InstanceId,
  Point,
  TableState,
} from '../core'
import type { CgnldRuntimeAsset } from '../import'
import { previewTableAfterOperations, shuffleInstanceIds, type DemoSessionState } from './demoSession'
import { RuntimeAssetImage } from './RuntimeAssetImage'
import { retainPreloadedAsset, type PreloadHandle } from './runtimeAssetCache'
import { ImportWarningConfirm, type ImportConfirmState } from './ImportWarningConfirm'
import { FormalSettingsModal } from './FormalSettingsModal'
import { HelpDialog } from './help/HelpDialog'
import { CardDetailModal } from './CardDetailModal'
import { FormalTouchMenu } from './FormalTouchMenu'
import { useTouchLayout } from './useTouchLayout'
import { CARD_BORDER_COLORS, type FormalSettings } from './formalSettings'
import {
  anchoredZoom,
  clampViewCamera,
  DEFAULT_ZOOM,
  formatZoomPercent,
  MAX_MANUAL_ZOOM,
  MIN_MANUAL_ZOOM,
  screenToBoard,
  viewTransformCss,
  viewportCenterPixel,
  wheelZoomCandidate,
  ZOOM_BUTTON_STEP,
  type BoardPoint,
  type FormalView,
} from './formalView'
import {
  boxForCenterAndSize,
  cardSizeFromWidth,
  centerFromTopLeft,
  clampCardWidth,
  clampRotatedVisualTopLeft,
  clampTopLeft,
  DEFAULT_CARD_WIDTH_RATIO,
  deriveCardPixelSize,
  MIN_RESIZE_CARD_WIDTH_PX,
  type FormalDeckView,
  type NormalizedPoint,
  type PixelRect,
  type PixelSize,
} from './formalDeckView'

/**
 * Stage 8G B-3 fix — Formal's OWN Draw/Browse-take-out no longer computes a
 * Developer-space guess from `boardCards.length` at all (that was B-3's
 * root cause: a Draw-time COUNT and a Card's own STABLE `slot` silently
 * assumed to be the same number, an assumption only true before any card
 * has ever left the board). `drawCard`/`takeOutBrowseCard`/
 * `predictedDrawPosition` (further below) instead assign each new Card's
 * Core position from its OWN predicted stable slot's cascade center — see
 * `cascadeCenterForSlot`/`isCardAtInitialDrawPosition`, which are keyed on
 * that SAME slot on both the write and the read side, so they can never
 * drift apart regardless of holes. Developer Mode's OWN "Draw" button keeps
 * its own separate, unrelated `nextDrawPosition` (in `DeveloperPlaySurface.
 * tsx`, untouched) — the two surfaces' Draw buttons were never required to
 * agree on a formula, only for whichever surface's `moveBoardCard` ran last
 * to be what BOTH show next (§56).
 */

/** True when the keyboard event's target is a text field the user is editing — mirrors App.tsx's own check for its Ctrl+Shift+D guard. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null
}

/**
 * Stage 8M RC Blocking fix (B-1) — Space on a focused native `<button>`
 * (Confirm/Cancel/Close/Fit/Zoom/context-menu items, all real `<button>`s
 * throughout this file) is itself a native keyboard-activation gesture:
 * Chromium fires the button's `click` from the Space `keyup`, but only when
 * the Space `keydown` was never `preventDefault()`-ed. The global Space-Pan
 * handler below (`onKeyDown`) used to call `event.preventDefault()`
 * unconditionally once `isEditableTarget` cleared it, which silently ate
 * every native button's own Space activation while Formal Play was
 * mounted — Remove/Return-All/Cancel/Close/Fit/Zoom all stopped responding
 * to Space specifically (mouse click and Enter both still worked, which is
 * why this stayed invisible until an explicit native-activation check).
 * `closest()` (not a tag-name check on `target` alone) so a Space fired
 * from an icon/label span nested INSIDE a button — as our Close/Confirm
 * buttons often have — still resolves to the button, not `false`.
 * Deliberately does NOT match a bare `[tabindex]`: this file's own Pan
 * surface is one `pointerdown` target, never a keyboard one, so keying off
 * a generic `tabindex` would risk swallowing Space Pan the day any such
 * surface node ever grows one for an unrelated reason.
 */
function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (isEditableTarget(target)) return true
  return target.closest('button, a[href], [role="button"]') !== null
}

const nextRotation: Readonly<Record<CardRotation, CardRotation>> = {
  0: 90,
  90: 180,
  180: 270,
  270: 0,
}

/**
 * Hands-on Follow-up 5 §26-§29 — the Draw spawn's micro-cascade, in
 * board-logical px (same space as `deckRect`/`cardSize`/`board` below, so it
 * pans/zooms with the rest of the world for free, through the exact same
 * `.formal-view-transform` every other Board Card position already goes
 * through). Follow-up 4 nudged a fresh Draw a flat 12px below the Deck (a
 * pure Y offset, identical for every Card) because a perfect overlap with
 * the Deck was hard to visually distinguish; Hands-on then found THAT flat
 * offset itself made several unmoved Draws indistinguishable from EACH OTHER
 * (perfectly restacked). This adds a small LEFT+DOWN step per Draw instead:
 * the first Draw offsets by the base amount, each subsequent one (by its own
 * spawn-cascade index — see `boardCardRenderRect` below) steps a little
 * further left+down, capped at `MAX_DRAW_SPAWN_STEP` so an unbounded run of
 * Draws never cascades off toward a corner — every Draw past the cap simply
 * lands on the same, final capped offset. `§29` calls this "5枚目以降は最大
 * offset位置へ重なる" — a deliberate, permitted overlap, not a bug. Hands-on
 * Follow-up 6 §30-§51 replaced WHAT that index counts (the Active Spawn
 * Stack's own recompacted member count, not the legacy stable-per-identity
 * slot) without touching this formula at all.
 */
const DRAW_SPAWN_BASE_OFFSET_X = -4
const DRAW_SPAWN_BASE_OFFSET_Y = 12
const DRAW_SPAWN_STEP_X = -4
const DRAW_SPAWN_STEP_Y = 4
const MAX_DRAW_SPAWN_STEP = 4

/** How many of the next Cards have their front image ready ahead of a face-up Draw. */
const UPCOMING_DRAW_PRELOAD_COUNT = 2
/** The longest a face-up drawn Card may stay hidden while its image is being decoded. */
const FRONT_IMAGE_REVEAL_TIMEOUT_MS = 1000
/**
 * One face-up draw waiting for its image. Compared by identity: the same Card
 * can be returned and drawn again, and whatever is left of the earlier draw (a
 * late decode, say) must not end the wait of the later one.
 */
interface FrontImageWait {
  readonly timer: number
}

/**
 * Stage 8G Hands-on Follow-up 2 §18-§21, offset added by Follow-up 4 §3-§10,
 * turned into a micro-cascade by Follow-up 5 §26-§35, cascade-index source
 * replaced by Follow-up 6 §30-§51 — a Board Card's own deterministic "never
 * yet moved" render position, still consulted only as the explicit fallback
 * `isCardAtInitialDrawPosition` (further below) gates: Core's own
 * `card.position` is the single authoritative source once a Card has
 * genuinely moved away from its own Draw-assigned value (from EITHER
 * surface) — this is used only while it hasn't.
 *
 * §51 — the cascade step (`spawnIndex`, capped at `MAX_DRAW_SPAWN_STEP`) is
 * either a fresh Draw/take-out's own predicted position in the Active Spawn
 * Stack (`nextSpawnIndex()` — the lowest step no CURRENTLY active member is
 * still frozen at, a gap search, not a plain member count; see its own doc
 * comment for why a count alone re-collides) or, for a Card already on the
 * board, whichever step `initialDrawStepFor` matched its own real stored
 * position against (the Follow-up 6 Limited Blocking Fix, B-1 — never the
 * Card's OWN current bookkeeping `indexOf`, which is mutable and would
 * misclassify an unmoved Card the instant an unrelated hole shifts it,
 * see that function's own doc comment) — replacing Follow-up 5's
 * stable-per-identity slot (which counted every Draw ever made, holes
 * included — §30's own root complaint). Clamping
 * AFTER adding the offset (never the other way around, for BOTH axes) is
 * what makes "stay fully on the Board" always win over "shift by exactly
 * this amount" (§36 of the earlier request) — near an edge, `clampTopLeft`
 * simply pulls the result back as far as it needs to, the same way it
 * already does for the Deck's own position.
 */
function boardCardRenderRect(
  spawnIndex: number,
  deckRect: PixelRect,
  cardSize: PixelSize,
  board: PixelSize,
  rotation: CardRotation,
): PixelRect {
  const step = Math.min(spawnIndex, MAX_DRAW_SPAWN_STEP)
  const offsetX = DRAW_SPAWN_BASE_OFFSET_X + step * DRAW_SPAWN_STEP_X
  const offsetY = DRAW_SPAWN_BASE_OFFSET_Y + step * DRAW_SPAWN_STEP_Y
  const clamped = clampTopLeft(deckRect.left + offsetX, deckRect.top + offsetY, cardSize, board)
  const rotationSafe = clampRotatedVisualTopLeft(rotation, clamped.left, clamped.top, cardSize, board)
  return { left: rotationSafe.left, top: rotationSafe.top, width: cardSize.width, height: cardSize.height }
}

/**
 * Hands-on fix — reconciles the App-owned `instanceId -> slot` map against
 * the CURRENT set of Board Cards, purely as a pure function (called during
 * render, see the call site): every existing id keeps its existing slot
 * number unchanged (this is the whole point — Flip/Rotate/any MRU bump must
 * never move a card), a newly-drawn id (not yet in the map) gets the next
 * never-before-used slot number, and an id that left the board (Returned,
 * Return-All, or removed by Developer Mode while sharing the same session)
 * is simply absent from the result — dropped, not reused, so a later
 * re-Draw of a different instance never inherits a stale slot. Returns the
 * SAME `slots` reference when nothing needs to change, so the render-time
 * caller below can cheaply tell whether an update is needed.
 */
function resolveBoardCardSlots(
  boardCardIds: readonly string[],
  slots: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  const isUnchanged =
    boardCardIds.length === Object.keys(slots).length && boardCardIds.every((id) => id in slots)
  if (isUnchanged) return slots
  let nextSlot = 1 + Math.max(-1, ...Object.values(slots))
  const resolved: Record<string, number> = {}
  for (const id of boardCardIds) {
    resolved[id] = id in slots ? slots[id] : nextSlot++
  }
  return resolved
}

/**
 * Hands-on Follow-up 6 §41/§42, rewritten by the Follow-up 6 Limited
 * Blocking Fix (B-1) — the Active Spawn Stack's own reconciliation,
 * mirroring `resolveBoardCardSlots`'s own pure, called-during-render shape
 * immediately above, but with a DELIBERATELY different rule: an id NOT
 * already a member is simply left out (never auto-appended the way a stable
 * slot is auto-assigned — only `drawCard`/`takeOutBrowseCard` ever ADD a
 * member, at the END of the list). This function only ever REMOVES one, for
 * an id that left `table.boardCards` entirely (Return/Return-All/any future
 * removal path, §41, and session replacement, §42 — a fresh Import swap
 * drops every OLD instanceId from `table.boardCards` at once).
 *
 * B-1 fix — `members` is a plain LIST of ids, not an `id -> index` map: a
 * removed id is simply gone from it, via `Array.filter`. Neither this list's
 * ORDER nor its LENGTH is itself the source of a step number any more (an
 * earlier version of this fix tried "list length" for `nextSpawnIndex()` and
 * "list position" for an existing Card's own render step — both silently
 * re-collide the instant an EARLY member leaves, since removing a hole
 * changes a count/position without moving the frozen Cards it's being
 * compared against). This list now answers exactly two questions: "is this
 * id still active" (`includes`, at Move-commit/removal time) and "which ids
 * should `nextSpawnIndex()`'s own gap search check the real positions of"
 * (see that function's doc comment for the actual step-assignment logic). A
 * Card ALREADY on the board never reads this list at all for its own render
 * position (`currentCardRect` uses `initialDrawStepFor`'s own position match
 * instead, precisely so closing a hole here can never visually reposition
 * it). Existing members' RELATIVE ORDER is preserved regardless (this
 * reconciliation only ever drops entries, never reorders the survivors) —
 * order is simply no longer load-bearing for either question. Returns the
 * SAME `members` reference when nothing needs to change, so the render-time
 * caller can cheaply tell whether an update is needed.
 */
function resolveSpawnStack(
  boardCardIds: readonly string[],
  members: readonly InstanceId[],
): readonly InstanceId[] {
  const ids = new Set(boardCardIds)
  const isUnchanged = members.every((id) => ids.has(id))
  if (isUnchanged) return members
  return members.filter((id) => ids.has(id))
}

/**
 * Stage 8G B-1 fix — a Board Card's own render rect, derived from a
 * normalized center via the same `boxForCenterAndSize` + rotation-aware
 * clamp pipeline `boardCardRenderRect` already uses. The ONLY caller that
 * still matters after the B-1 fix is `currentCardRect` (below), which always
 * feeds it `developerPositionToFormalCenter(card.position)` — Core's own
 * position, projected — never a second, Formal-only persisted position.
 */
function boardCardRectFromCenter(
  center: NormalizedPoint,
  cardSize: PixelSize,
  board: PixelSize,
  rotation: CardRotation,
): PixelRect {
  const box = boxForCenterAndSize(center, cardSize, board)
  const clamped = clampTopLeft(box.left, box.top, cardSize, board)
  const rotationSafe = clampRotatedVisualTopLeft(rotation, clamped.left, clamped.top, cardSize, board)
  return { left: rotationSafe.left, top: rotationSafe.top, width: cardSize.width, height: cardSize.height }
}

/**
 * Stage 8G B-1 fix — Core's `card.position` is the ONE authoritative,
 * persistent Board Card position; Formal keeps no persistent position state
 * of its own (the earlier `boardCardPositions` App state has been removed
 * entirely — see the QA Blocking Fix report). `DEVELOPER_BOARD_SIZE` is
 * Developer Mode's own real, existing CSS contract (`.board` in App.css:
 * `width: 1120px; height: 650px`) — confirmed before choosing it, not an
 * arbitrary guess — so this conversion and its inverse below are exact
 * (mod `Math.round`'s sub-pixel rounding) round trips through the SAME
 * fixed canvas, in both directions, always through the SAME single Core
 * value. Formal and Developer render `card.position` through their own,
 * different, per-surface projections (this file's normalized-board-fraction
 * space for Formal; Developer's own raw pixels), but neither surface ever
 * stores a second, independent position anywhere — whichever surface last
 * dispatched `moveBoardCard` is what BOTH surfaces show next render.
 */
const DEVELOPER_BOARD_SIZE: PixelSize = { width: 1120, height: 650 }
function formalCenterToDeveloperPosition(center: NormalizedPoint): Point {
  return {
    x: Math.round(center.x * DEVELOPER_BOARD_SIZE.width),
    y: Math.round(center.y * DEVELOPER_BOARD_SIZE.height),
  }
}
/** Stage 8G B-1 — the explicit inverse of `formalCenterToDeveloperPosition`, the ONLY place Formal ever turns Core's own `card.position` back into its own normalized rendering space. */
function developerPositionToFormalCenter(position: Point): NormalizedPoint {
  return {
    x: position.x / DEVELOPER_BOARD_SIZE.width,
    y: position.y / DEVELOPER_BOARD_SIZE.height,
  }
}

/**
 * Stage 8G B-3 fix, formula updated by Hands-on Follow-up 2 §18-§21 — the
 * Formal "never yet moved" CENTER (normalized) a Board Card renders at,
 * always evaluated at rotation 0 (a fresh Draw's own rotation — see
 * `isCardAtInitialDrawPosition`'s own doc comment for why a later Rotate
 * must never affect this). Now simply the Deck's OWN current center — see
 * `boardCardRenderRect`'s own doc comment for why — read LIVE from `deckRect`
 * every time this is called, so it always reflects wherever the Deck
 * currently sits, not a value frozen at some earlier moment. Shared by
 * `drawCard`/`takeOutBrowseCard`'s own Core position assignment and
 * `isCardAtInitialDrawPosition`'s fallback check below, so the two can NEVER
 * drift apart. `spawnIndex` (Hands-on Follow-up 6 §30-§51 — the Active Spawn
 * Stack's own recompacted member count, no longer the legacy stable
 * per-identity slot) is kept in the signature purely as a pass-through to
 * `boardCardRenderRect`.
 */
function cascadeCenterForSlot(
  spawnIndex: number,
  deckRect: PixelRect,
  cardPixelSize: PixelSize,
  board: PixelSize,
): NormalizedPoint {
  const rect = boardCardRenderRect(spawnIndex, deckRect, cardPixelSize, board, 0)
  return centerFromTopLeft(rect.left, rect.top, cardPixelSize, board)
}

/**
 * Stage 8G B-3 fix, reshaped by the Follow-up 6 Limited Blocking Fix (B-1) —
 * the ONE explicit, stateless "has this Card ever been moved away from its
 * own Draw-assigned position" condition (QA Blocking Fix report §6).
 * `drawCard`/`takeOutBrowseCard` dispatch
 * `formalCenterToDeveloperPosition(cascadeCenterForSlot(nextSpawnIndex(), ...))`
 * — a position this function is GUARANTEED to still recognize, so the two
 * can never drift apart. Compared in DEVELOPER PIXEL space — both sides
 * rounded the same way by `formalCenterToDeveloperPosition` — so integer
 * equality is exact, no epsilon needed. Evaluated at a FIXED rotation of 0
 * (a fresh Draw's own rotation) regardless of the Card's CURRENT rotation,
 * so a later Rotate (which never touches `position`) can never flip a
 * never-moved Card into the Core-derived render path merely because the
 * rotation-aware edge clamp differs at 90°/270° — position and rotation are
 * independent questions.
 *
 * B-1 fix — searches EVERY valid cascade step (0..`MAX_DRAW_SPAWN_STEP`)
 * rather than trusting the Card's OWN CURRENT Active Spawn Stack position:
 * that index is now mutable (§ elsewhere — a hole ahead of a Card shifts its
 * `indexOf` down the instant another member is removed), so a Card's own
 * REAL stored position (baked in at ITS draw time, against WHATEVER step it
 * held then) can legitimately no longer match its own CURRENT step's
 * formula even though it never actually moved — comparing against a single,
 * possibly-stale index would misclassify it as "moved" and reroute it
 * through the rounded `boardCardRectFromCenter` path, producing a spurious
 * sub-pixel drift (QA-caught, B3-1/B3-2/B3-4). Searching every step instead
 * finds whichever ONE it actually matches (its own, regardless of what the
 * bookkeeping currently calls it) and hands that back — so a Card already
 * on the board keeps rendering through the SAME precise, never-rounded
 * formula for as long as it truly hasn't moved, independent of unrelated
 * holes opening and closing elsewhere in the stack. No separate persistent
 * "has moved" flag anywhere: a pure comparison against a pure function
 * recomputed fresh every render, so a Developer-side move (or a Formal move)
 * is picked up the instant it actually changes `card.position` away from
 * every one of these values — whichever surface moved it last always wins
 * on the very next render, in BOTH directions (§4/§5/§11/§12 of the
 * original report). Hands-on Follow-up 2 §18-§22 — since `cascadeCenterForSlot`
 * reads the Deck's LIVE current center, a genuine Deck move (with the Card
 * never touched) still correctly makes a never-moved Card look "moved"
 * relative to the Deck's NEW spot — none of the current steps' formulas
 * match its old absolute position any more — so it simply stays exactly
 * where it was drawn, and Return→redraw / "Deck moved, then Draw" (§22/§23)
 * both still always spawn fresh at the Deck's CURRENT position: every
 * dispatch of `drawCard`/`takeOutBrowseCard` re-reads `deckRect` at THAT
 * moment, never a value captured earlier.
 */
function initialDrawStepFor(
  position: Point,
  deckRect: PixelRect,
  cardPixelSize: PixelSize,
  board: PixelSize,
): number | null {
  for (let step = 0; step <= MAX_DRAW_SPAWN_STEP; step += 1) {
    const expected = formalCenterToDeveloperPosition(cascadeCenterForSlot(step, deckRect, cardPixelSize, board))
    if (position.x === expected.x && position.y === expected.y) return step
  }
  return null
}

/**
 * Stage 8G — `moveBoardCard` treats an unchanged position as `NO_STATE_CHANGE`
 * (no MRU bump, §46/§47 require one on every SUCCESSFUL Formal move commit).
 * `formalCenterToDeveloperPosition`'s rounding to a small fixed canvas can
 * collapse two genuinely different Formal drags onto the same Developer
 * pixel — this nudges by 1px, deterministically, only in that exact
 * collision, so a Formal drag that legitimately crossed the click/drag
 * threshold always registers as a real Core change.
 */
function nextDeveloperPositionAvoidingNoOp(current: Point, candidate: Point): Point {
  if (candidate.x === current.x && candidate.y === current.y) {
    return { x: candidate.x + 1, y: candidate.y }
  }
  return candidate
}

/** Stage 8G §28 — the angle (degrees) from `center` to `point`, in board-logical space. */
function angleDegrees(center: BoardPoint, point: BoardPoint): number {
  return (Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI
}

/** Stage 8G §26/§31 — snaps an unbounded preview angle to the nearest of 0/90/180/270. */
function nearestCardRotation(angleDeg: number): CardRotation {
  const normalized = ((angleDeg % 360) + 360) % 360
  const snapped = (Math.round(normalized / 90) * 90) % 360
  return snapped as CardRotation
}

/** Hands-on Follow-up §14/§15 — 0 at/outside `AUTO_PAN_EDGE_PX` from the viewport edge, ramping linearly up to `AUTO_PAN_MAX_SPEED` exactly at the edge itself. */
function edgePanSpeed(distanceFromEdge: number, scale: number): number {
  const edge = AUTO_PAN_EDGE_PX * scale
  const maxSpeed = AUTO_PAN_MAX_SPEED * scale
  if (distanceFromEdge >= edge) return 0
  if (distanceFromEdge <= 0) return maxSpeed
  return maxSpeed * (1 - distanceFromEdge / edge)
}

/**
 * Phase 4-A — on a phone-sized board the fixed 64px trigger zone would cover
 * most of the play area, so an ordinary Card move would keep dragging the View
 * along. In the touch layout the zone is at most 10% of the board's shorter
 * side, with the speed reduced to match. Always 1 (unchanged) elsewhere.
 */
function autoPanScale(board: PixelSize, touchLayout: boolean): number {
  if (!touchLayout) return 1
  const shorterSide = Math.min(board.width, board.height)
  return shorterSide > 0 ? Math.min(1, (shorterSide * 0.1) / AUTO_PAN_EDGE_PX) : 1
}

/**
 * Hands-on Follow-up §12-§19 — one animation-frame step of Card-drag
 * auto-pan: `screenPoint` is layer-relative (untransformed) screen px, the
 * same space Pan's own gestures already use. Returns the SAME `view`
 * reference when no edge is in range (so the RAF loop can cheaply skip
 * updating state that frame). Camera hard bounds (`clampViewCamera`) are
 * applied last, same as every other View-camera-producing path in this
 * file — Card drag itself is never blocked by reaching them (§19/§20);
 * only the camera stops moving.
 */
function autoPanStep(view: FormalView, board: PixelSize, screenPoint: BoardPoint, scale: number): FormalView {
  const leftSpeed = edgePanSpeed(screenPoint.x, scale)
  const rightSpeed = edgePanSpeed(board.width - screenPoint.x, scale)
  const topSpeed = edgePanSpeed(screenPoint.y, scale)
  const bottomSpeed = edgePanSpeed(board.height - screenPoint.y, scale)
  const dxScreen = rightSpeed - leftSpeed
  const dyScreen = bottomSpeed - topSpeed
  if (dxScreen === 0 && dyScreen === 0) return view
  const cameraPixel = { x: view.camera.x * board.width, y: view.camera.y * board.height }
  const nextCameraPixel = {
    x: cameraPixel.x + dxScreen / view.zoom,
    y: cameraPixel.y + dyScreen / view.zoom,
  }
  const camera =
    board.width > 0 && board.height > 0
      ? clampViewCamera({ x: nextCameraPixel.x / board.width, y: nextCameraPixel.y / board.height })
      : view.camera
  if (camera.x === view.camera.x && camera.y === view.camera.y) return view
  return { zoom: view.zoom, camera }
}

/**
 * Stage 8C — Card / Deck right-click menus and the Return-All confirmation.
 * Pure UI transient state: never Core, and it never needs to survive an
 * unmount (a Developer-Mode round trip closes it for free).
 *
 * Main Stage 8J — `removeConfirm` added: the Remove confirmation is a
 * further variant of this SAME union (never a separate state slot), so it
 * inherits the existing single-outer-menu contract for free — the generic
 * Escape handler (`setContextMenu(null)`, unconditional), the `viewLocked`
 * gate (see its own definition below), and the stale-target reconciliation
 * (below) all already operate on `contextMenu` as a whole, needing no new
 * code path of their own for this variant.
 */
type FormalContextMenu =
  | { readonly kind: 'card'; readonly cardId: InstanceId; readonly x: number; readonly y: number }
  | { readonly kind: 'deck'; readonly x: number; readonly y: number }
  | { readonly kind: 'returnAllConfirm'; readonly count: number }
  | { readonly kind: 'browseConfirm' }
  | { readonly kind: 'removeConfirm'; readonly cardId: InstanceId }

/**
 * Stage 8D — Deck Browse: "look at the Deck" as a read-mostly UI overlay.
 * Deliberately UI-transient (never Core, exactly like `FormalContextMenu`) —
 * it always reads `table.deck.instanceIds` directly (§8: no separate
 * snapshot/copy of Deck content ever exists) and only ever changes Core via
 * the single "取り出す" (take out) action. `null` means Browse is closed;
 * once open, `selectedCardId`/`enlargedCardId`/`contextMenu` are further
 * sub-state that a "取り出す" or Escape can retract WITHOUT closing Browse
 * itself — see the Escape-priority effect and `takeOutBrowseCard` below.
 */
interface DeckBrowserContextMenu {
  readonly cardId: InstanceId
  readonly x: number
  readonly y: number
}
interface DeckBrowserUI {
  readonly selectedCardId: InstanceId | null
  readonly enlargedCardId: InstanceId | null
  readonly contextMenu: DeckBrowserContextMenu | null
}

/**
 * Main Stage 8K — Modal Hardening. Every full-board modal and confirmation
 * below (Deck Browse, Settings, Card Detail, the three `contextMenu`
 * confirms) gets the SAME two behaviors added: focus moves into it on open
 * and returns to wherever it was on close, and — for the two DESTRUCTIVE
 * confirmations only (`returnAllConfirm`/`removeConfirm`) — Tab/Shift+Tab
 * stay inside it and a lone Enter can't activate the destructive button.
 * This is deliberately three small, reusable pieces rather than a modal
 * framework: no generic `<Modal>`/`<ConfirmDialog>` component, no portal
 * changes, no dependency on any one modal's own markup beyond "it has some
 * focusable elements." Backdrop-click-close is untouched (still never
 * implemented anywhere, per every existing modal's own established
 * contract) and Escape is untouched (each modal already has its own
 * `window` keydown effect from earlier Stages).
 */
const MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

/**
 * Elements a real Tab press would actually stop on inside `container`, in
 * DOM order — the `hidden` attribute or `aria-hidden` excludes an element.
 * Deliberately NOT an `offsetParent`/layout-based visibility check: jsdom
 * never computes real layout, so `offsetParent` reads `null` for every
 * element regardless of actual visibility — a check this file's own test
 * suite would need to run under would silently defeat itself. Neither
 * dialog this guards ever hides a button via CSS alone (`display:none`)
 * without also using the `hidden` attribute, so this loses nothing in
 * practice.
 */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute('aria-hidden') !== 'true' && !el.hidden,
  )
}

/** `element.focus()` only if it's still actually in the document — the safe fallback §6/§21 of the request both ask for: a restore target that vanished (e.g. the Card it belonged to was Removed while its Detail was open) is silently skipped, never forced onto `document.body` or anywhere else. */
function focusIfConnected(element: HTMLElement | null): void {
  if (element && element.isConnected) element.focus()
}

/**
 * Shared open/close focus lifecycle for every modal below — called
 * unconditionally (same as any Hook) once per modal, each with its OWN
 * `isOpen` boolean and its own way of finding the element to focus. On the
 * rising edge (closed→open) this captures whatever currently has focus
 * (so `focusIfConnected` above has something to restore later, regardless
 * of which of a modal's many close paths — Cancel, Confirm, Close button,
 * Escape, a stale-target auto-close, or a session replacement — ends up
 * firing) and moves focus to `getInitialFocusTarget()`'s result. On the
 * falling edge (open→closed) it restores focus to that saved element. This
 * is keyed on `isOpen` alone, never on which function caused the
 * transition, so every close path is covered automatically with no
 * per-call-site restore code needed anywhere else in this file.
 *
 * Main Stage 8K Blocking B-2 — `getRestoreOriginOverride`, optional and
 * `undefined` for every pre-existing caller (Settings/Card Detail/Import
 * Warning), which keeps their behavior byte-for-byte identical to before:
 * still `document.activeElement` at the rising edge. `removeConfirm`/
 * `returnAllConfirm` are the only two callers that pass one (returning
 * `lastFocusedElementRef.current`), because BOTH are opened from a
 * right-click on a non-focusable element (a Board Card / the Deck) — see
 * B-1's own `lastFocusedElementRef` doc comment above for why a genuine,
 * trusted mousedown on such an element blurs whatever was focused before
 * React's own `onContextMenu` (and therefore this hook's own capture) ever
 * runs, making `document.activeElement` already wrong (`<body>`) by the
 * time this effect's rising edge fires. When the override itself resolves
 * to `null` (nothing has ever been focused this session), this falls back
 * to `document.activeElement` exactly as before — the override only ever
 * REPLACES the capture, it never forces a worse answer than the default.
 */
function useModalFocusLifecycle(
  isOpen: boolean,
  getInitialFocusTarget: () => HTMLElement | null,
  getRestoreOriginOverride?: () => HTMLElement | null,
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (isOpen) {
      const overrideOrigin = getRestoreOriginOverride?.() ?? null
      previousFocusRef.current =
        overrideOrigin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      getInitialFocusTarget()?.focus()
    } else {
      focusIfConnected(previousFocusRef.current)
      previousFocusRef.current = null
    }
    // `getInitialFocusTarget`/`getRestoreOriginOverride` are fresh closures
    // every render by design (they typically read a ref's CURRENT element)
    // — re-running this effect for that alone would fire on every render,
    // not just the open/close edge `isOpen` actually represents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])
}

/**
 * §5/§24/§25 of the request — the destructive-confirmation-only keydown
 * handler (`returnAllConfirm`/`removeConfirm`; deliberately NOT applied to
 * `browseConfirm`, Deck Browse, Settings, or Card Detail, none of which are
 * destructive). Tab from the last focusable element wraps to the first;
 * Shift+Tab from the first wraps to the last — both computed fresh from
 * `getFocusableElements` rather than hardcoded to "2 buttons," so this stays
 * correct if a dialog's own content ever changes. A lone Enter is only ever
 * suppressed while the DESTRUCTIVE button itself has focus (never Cancel,
 * never anywhere else) — Space and a real click/tap on either button keep
 * their ordinary native `<button>` semantics untouched either way.
 */
function handleDestructiveConfirmKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  dialogRef: RefObject<HTMLDivElement | null>,
  destructiveButtonRef: RefObject<HTMLButtonElement | null>,
): void {
  if (event.key === 'Tab') {
    const container = dialogRef.current
    if (!container) return
    const focusable = getFocusableElements(container)
    if (focusable.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
    return
  }
  if (event.key === 'Enter' && document.activeElement === destructiveButtonRef.current) {
    event.preventDefault()
  }
}

/**
 * B-2 — a pointer down inside `.formal-deck-loaded` is "blank" (deselects)
 * unless it targets one of these — checked via `closest()` so it stays
 * correct regardless of DOM nesting, and so a future interactive Board Card
 * only needs its own class added here, never a CSS `pointer-events` hack.
 */
const FORMAL_DECK_LAYER_INTERACTIVE_SELECTOR = '.formal-deck-object, .formal-board-card'
/** Phase 4-A (M-02) — everything on this surface that acts on a click or double-click. */
const PRESSABLE_SELECTOR = `button, input, ${FORMAL_DECK_LAYER_INTERACTIVE_SELECTOR}`
/** How long after a finger lifts its click (or a slider's trailing input) may still arrive; browsers delay one by about 300ms at most. */
const LATE_CLICK_WINDOW_MS = 500
/** Finished presses kept: enough for several fingers' late clicks and both taps of a double-tap. */
const MAX_REMEMBERED_PRESSES = 16

/** Phase 4-A (M-02) — one pointer press on a control, remembered until its own click has been judged. */
interface ControlPress {
  readonly control: Element
  readonly pointerId: number
  /** It landed or lifted during another pointer's gesture. */
  blocked: boolean
  /** `null` while still held. */
  liftedAt: number | null
  clicked: boolean
}

/** The finger whose long press opened a menu. Lifting it must not also press whatever the menu put underneath. */
interface LongPressFinger {
  readonly pointerId: number
  /** `null` while still held. */
  liftedAt: number | null
  /** Another finger has completed a press since, so a click without a `pointerId` is that one's. */
  superseded: boolean
}

/**
 * Stage 8C — approximate footprint of each menu, used only to clamp its
 * pointer-anchored position fully on-board (§21). Rough by design: these
 * menus need no heavy layout measurement, just "don't escape the board."
 */
const CARD_MENU_APPROX_SIZE: PixelSize = { width: 190, height: 236 }
// Stage 8D added a third item ("山札を見る") to the Deck menu.
const DECK_MENU_APPROX_SIZE: PixelSize = { width: 250, height: 130 }
/** Stage 8D — the Browse Card menu has exactly one item ("取り出す"). */
const BROWSE_CARD_MENU_APPROX_SIZE: PixelSize = { width: 160, height: 56 }

/**
 * B-1/B-2 fix-cycle finding: `TableState`'s own `freezeTableState` (Core)
 * unconditionally rebuilds every nested object — including
 * `registeredDeckBaseline` — into a brand-new frozen wrapper on EVERY
 * successful operation, not only on `registerDeck`. Comparing that wrapper
 * BY REFERENCE (as an earlier version of this file did) therefore looked
 * "changed" after every single Draw/Flip/Rotate/Return/Shuffle, not just a
 * fresh Import — silently closing an open menu on unrelated state changes.
 * Comparing the actual initial-order CONTENT instead is reference-agnostic
 * and only changes when a `registerDeck` truly seats a different deck.
 */
function registeredDeckBaselineKey(table: TableState): string {
  return table.registeredDeckBaseline?.initialInstanceIds.join(' ') ?? ''
}

export interface FormalPlaySurfaceProps {
  /** The App-owned live session — read only; the same object the Developer surface reads. */
  readonly session: DemoSessionState
  /** Dispatch a Core operation on the live session (via `reduceDemoSession`) — the only path Stage 8C's Draw / Flip / Rotate / Return / Shuffle use to change Core state. */
  readonly run: (operation: CoreOperation) => void
  /**
   * Whether a real `.cgnld` Deck has been seated this run. Until then the
   * surface shows the "デッキを読み込む" entry — the demo deck in the initial
   * session is a Developer-Mode fixture and does not count.
   */
  readonly deckLoaded: boolean
  /**
   * Stage 8B — the Deck's App-owned visual position/size/selection. Pure view
   * state: it never touches Core's `TableState` (which still owns its own,
   * immutable-after-registration `deck.position` / `deck.cardSize`), so it
   * never affects Developer Mode, and it survives a Formal ⇄ Developer round
   * trip simply by living in App, not by being read there.
   */
  readonly deckView: FormalDeckView
  readonly onDeckViewChange: (next: FormalDeckView) => void
  /**
   * Hands-on fix — each Board Card's STABLE render slot (`instanceId ->
   * slot number`, fed to `boardCardRenderRect`), App-owned for the same
   * reason `deckView` is: it must survive a Formal ⇄ Developer round trip
   * (Developer never reads it) and reset to empty whenever a *new* Deck is
   * seated, same as `formalDeckView`. Reconciled during render (see
   * `resolveBoardCardSlots`) — Flip/Rotate/any MRU bump must never move a
   * Board Card, only Draw (a new slot) or it leaving the board (its slot
   * dropped) may change this map.
   */
  /**
   * Hands-on fix — each Board Card's STABLE render slot (`instanceId ->
   * slot number`), still App-owned and reconciled exactly as before. Stage
   * 8G's B-1 fix (QA Blocking Fix report) stopped consulting this for
   * per-render PLACEMENT — every Card now renders from Core's own
   * `card.position` (the single authoritative source, so a Developer-side
   * move is always reflected in Formal) — but the prop/reconciliation
   * contract itself is left exactly as it was, to avoid touching every
   * existing test that already constructs `FormalPlaySurfaceProps` for
   * unrelated reasons.
   */
  readonly boardCardSlots: Readonly<Record<string, number>>
  readonly onBoardCardSlotsChange: (next: Readonly<Record<string, number>>) => void
  /**
   * Hands-on Follow-up 6 §30-§51, reshaped by the Follow-up 6 Limited
   * Blocking Fix (B-1) — the Draw Micro-Cascade's Active Spawn Stack,
   * App-owned for the SAME reason `boardCardSlots` is: a first implementation
   * kept this as purely local `useState` and it was found (Developer
   * round-trip regression) to reset to empty across a Formal ⇄ Developer
   * round trip — since `FormalPlaySurface` itself unmounts on that
   * transition, ANY local state here is lost, silently reshuffling every
   * still-at-initial-Draw-position Card's fallback render offset back to the
   * first cascade step. Lifted here, mirroring `boardCardSlots`'s own
   * prop/reconciliation contract exactly (see `resolveSpawnStack` in
   * `FormalPlaySurface.tsx`), it survives the round trip unchanged, same as
   * `boardCardSlots`/`deckView`/`settings` — still never Core/Import-Export
   * state (§50), purely a second App-owned UI-presentation slot.
   *
   * B-1 fix — an ORDERED list of member instance ids, not a fixed
   * `instanceId -> index` map: the original map shape assigned each member a
   * PERMANENT index at Draw time, while the next Draw's own step was
   * separately computed from the CURRENT active member COUNT — two different
   * numbers that silently collide the instant a hole opens (e.g. index 1
   * removed from a 2-member stack leaves one member still carrying its own
   * old index 1, while the next Draw's "count" step also computes to 1).
   * An ordered list has no such second number to drift out of sync: a
   * member's cascade step is simply its CURRENT position in this array
   * (`indexOf`), which is automatically, correctly recomputed the instant a
   * hole is removed via a plain `Array.filter` — no separate reindexing pass,
   * no stored index that can go stale.
   */
  readonly drawSpawnStack: readonly InstanceId[]
  readonly onDrawSpawnStackChange: (next: readonly InstanceId[]) => void
  /**
   * Stage 8D — App must know whether Deck Browse is open so its OWN
   * Ctrl+Shift+D (Developer Mode toggle) listener can ignore the chord while
   * Browse is open (§28) — that global listener lives in App, outside this
   * component's tree, so it cannot see local `deckBrowser` state any other
   * way. Everything else about Browse (selection, enlarge, its own menu)
   * stays local here; App only ever learns this one boolean.
   */
  readonly onDeckBrowserOpenChange: (open: boolean) => void
  /**
   * Stage 8E — Formal Play Settings values. App-owned (§8), like `deckView` /
   * `boardCardSlots`: it must survive a Formal ⇄ Developer round trip and a
   * fresh `.cgnld` Import unchanged (§29), which a value living only in this
   * component could not do across the round trip's unmount.
   */
  readonly settings: FormalSettings
  /** B-1 fix — a `useState`-setter-shaped updater; see `FormalSettingsModal`'s own doc comment for why. */
  readonly onSettingsChange: Dispatch<SetStateAction<FormalSettings>>
  /**
   * Whether the Settings modal is open — mirrors `onDeckBrowserOpenChange`
   * exactly: App's own Ctrl+Shift+D listener lives outside this component and
   * needs this one boolean to also lock the Developer-Mode toggle while
   * Settings is open (§31). Everything else about Settings stays local here.
   */
  readonly onSettingsOpenChange: (open: boolean) => void
  /**
   * Stage 8F — Formal Play's Zoom/Pan/Fit camera. App-owned (§28/§32/§33),
   * like `deckView`/`settings`: it must survive a Formal ⇄ Developer round
   * trip and a fresh `.cgnld` Import unchanged. The transient Pan gesture
   * itself stays local here, exactly like Deck drag/resize.
   */
  readonly view: FormalView
  /**
   * Hands-on fix — `Dispatch<SetStateAction<...>>`-shaped, exactly like
   * `onSettingsChange` (Stage 8E's own B-1 fix) and for the identical
   * reason: two zoom changes fired within the same synchronous tick (e.g. a
   * fast trackpad wheel burst, or two rapid button clicks) would otherwise
   * both read the SAME pre-update `view` prop closure and compute from the
   * same stale zoom, silently losing one of the two changes. Every call site
   * that derives a new View FROM the current one uses the functional form;
   * targets that don't depend on "current" (Fit's fixed reset, a Pan
   * rollback to its own captured `startView`) may still pass a plain value.
   */
  readonly onViewChange: Dispatch<SetStateAction<FormalView>>
  /** Open the Deck Creator surface. */
  readonly onOpenCreator: () => void
  // Stage 7 `.cgnld` file-picker import — owned by App, shared with the Developer surface.
  readonly importPending: boolean
  readonly importFeedback: string | null
  readonly importFileName: string | null
  readonly importConfirm: ImportConfirmState | null
  readonly onImportFile: (file: File) => void
  readonly onImportContinue: () => void
  readonly onImportCancel: () => void
}

interface DeckDragState {
  readonly pointerId: number
  /** The pointer's offset from the deck box's top-left at drag start (px) — held fixed for the drag, so the deck never snaps to pointer-centered. */
  readonly grabOffset: { readonly x: number; readonly y: number }
  readonly startView: FormalDeckView
  /** Phase 4-A — `false` until the press actually moves the Deck: past `TOUCH_DRAG_THRESHOLD_PX` for touch, on the first move for a mouse. */
  readonly moving: boolean
  readonly longPress: boolean
  readonly startClientX: number
  readonly startClientY: number
}

interface DeckResizeState {
  readonly pointerId: number
  readonly startClientX: number
  readonly startWidth: number
  readonly startView: FormalDeckView
  /** The bottom-left corner (px, board-local) at drag start — held fixed for the whole gesture, since the handle is top-right. */
  readonly anchorLeft: number
  readonly anchorBottom: number
}

/**
 * Stage 8F — an active Space+left-drag View Pan gesture. Local/UI-transient,
 * exactly like `DeckDragState`: it never needs to survive an unmount (a
 * Developer round trip cancels it for free), and `onViewChange` is called
 * directly on every pointermove (mirroring how Deck drag calls
 * `onDeckViewChange` continuously) — there is no separate "preview vs.
 * committed" value; `startView` exists purely so pointercancel/focus-loss/
 * resize can roll back to it (§24/§29).
 */
/**
 * Mouse-only Pan input correction — two independent ways to start the SAME
 * Pan gesture: the original Space+left-drag, and a mouse-only blank-board
 * left-drag (REPLACES an earlier middle-button implementation, removed:
 * State/Event v0.2 already reserves Card + middle-button-drag for a future
 * flip-preview gesture, so Stage 8F must never consume middle input at all).
 * `kind` distinguishes them for exactly one reason: releasing Space
 * mid-gesture (§22 of the original Pan spec) must end a `'space-left'` Pan
 * but must NOT affect a `'blank-left'` one — everything else about the
 * gesture (camera math, outside pause/resume, pointercancel/blur/resize
 * rollback, pointerup commit) is identical regardless of `kind`.
 */
type PanInputKind = 'space-left' | 'blank-left'

interface PanState {
  readonly pointerId: number
  readonly kind: PanInputKind
  /** Layer-relative screen point (via `pointOnLayer`) at gesture start. */
  readonly startPointerScreen: BoardPoint
  readonly startView: FormalView
  /** §23 — true while the pointer is currently outside the board layer; camera updates pause, tracking is kept. */
  readonly outside: boolean
}

/**
 * Mouse-only Pan input correction — a blank-board left-drag is a Pan
 * CANDIDATE from the moment of pointerdown, but must not steal an ordinary
 * click (Deck deselection, menu dismissal — the existing, unchanged
 * `onBackgroundPointerDown` contract): it only actually becomes a Pan once
 * the pointer has moved at least this many screen pixels from where it went
 * down. No existing click/drag-threshold constant exists elsewhere in this
 * project (checked before adding this) — isolated, hands-on-tunable, exactly
 * like `ZOOM_BUTTON_STEP`/`ZOOM_WHEEL_FACTOR` in `formalView.ts`.
 */
const BLANK_PAN_DRAG_THRESHOLD_PX = 4

interface PendingBlankPanState {
  readonly pointerId: number
  readonly startClientX: number
  readonly startClientY: number
}

/**
 * Stage 8G — Board Card direct interaction. No existing common click/drag
 * threshold constant applies here (Stage 8F's `BLANK_PAN_DRAG_THRESHOLD_PX`
 * is its own, unrelated gesture) — isolated, hands-on-tunable (§8).
 */
const CARD_CLICK_DRAG_THRESHOLD_PX = 6
/** Phase 4-A — a fingertip wobbles more than a mouse, so a touch press has to travel further than the mouse thresholds before a tap counts as a drag. */
const TOUCH_DRAG_THRESHOLD_PX = 10
function dragThresholdFor(event: ReactPointerEvent, mouseThreshold: number): number {
  return event.pointerType === 'touch' ? TOUCH_DRAG_THRESHOLD_PX : mouseThreshold
}
/** How long a still finger must rest on a Card or the Deck to open its menu — the usual long-press time on phones. */
const LONG_PRESS_MS = 500
/** A long-press timer later than this may be overdue because the page stalled; it then waits once more, this briefly, for input held up meanwhile. */
const LONG_PRESS_LATE_MS = 20
const LONG_PRESS_CATCH_UP_MS = 50
/** Long presses are for fingers on the touch layout only; `multiTouchRef` rules out several at once. */
function canLongPress(event: ReactPointerEvent, touchLayout: boolean): boolean {
  return touchLayout && event.pointerType === 'touch'
}
/**
 * Main Stage 8H §4 — how long after a genuine Card Move commit a `dblclick`
 * on that SAME Card is still treated as possibly-drag-tainted rather than a
 * fresh, deliberate double-click (see `openCardDetail`'s own doc comment for
 * why a Move's own release can count toward a browser-perceived
 * double-click at all). Chosen to sit comfortably within typical OS/browser
 * double-click timing windows (commonly ~300-500ms) — long enough to catch
 * the drag-release-then-one-more-click case this guards against, short
 * enough that a genuinely separate, deliberate double-click attempted
 * shortly after moving the same Card is never blocked in practice.
 */
const DETAIL_SUPPRESS_AFTER_MOVE_MS = 500
/**
 * Hands-on Follow-up — §4 of the request: how close (board-logical px,
 * unscaled by zoom — matches every other board-logical distance in this
 * file) the pointer must be to a SELECTED Card's own outer edge for its
 * rotation handle to appear; being anywhere ON the Card itself always
 * counts too (distance 0). Implementation constant, hands-on tunable — the
 * CSS handle/stem geometry (`.formal-card-rotate-zone` etc. in App.css) is
 * sized to comfortably sit within this margin so the handle itself is
 * always reachable once visible.
 */
const ROTATION_HANDLE_PROXIMITY_PX = 26
/** §14 — how close (screen px) the pointer must be to the Board viewport's own edge, during an active Card Move only, for View auto-pan to engage. Implementation constant, hands-on tunable. */
const AUTO_PAN_EDGE_PX = 64
/** §15 — the fastest auto-pan speed (board-logical px per animation frame at zoom 1), reached exactly at the viewport edge; scales down to 0 at the edge of the trigger zone. */
const AUTO_PAN_MAX_SPEED = 14

/**
 * §8/§12 — a Card pointerdown that MIGHT become a Move, pending the click/
 * drag threshold. Selection itself is applied immediately at pointerdown
 * (mirroring `beginDeckDrag`'s own immediate `selected: true` — see
 * `onCardPointerDown`), so this only ever tracks whether the SAME gesture
 * additionally promotes into a `CardDragState`.
 */
interface PendingCardClickState {
  readonly pointerId: number
  readonly instanceId: InstanceId
  readonly longPress: boolean
  readonly startClientX: number
  readonly startClientY: number
}

/**
 * §10-§20 — an active Card Move drag, promoted from a `PendingCardClickState`
 * once the pointer crosses the click/drag threshold. `grabOffset` (board-
 * logical px, captured once at promotion) is the pointer's offset from the
 * Card's rendered top-left at that moment — held fixed for the whole drag so
 * the Card never snaps to pointer-centered (§10). `previewCenter` is the
 * transient UI-only position (§12/§13); Core's `card.position` is untouched
 * until `moveBoardCard` commits at pointerup (§14).
 */
interface CardDragState {
  readonly pointerId: number
  readonly instanceId: InstanceId
  readonly rotation: CardRotation
  readonly grabOffset: { readonly x: number; readonly y: number }
  readonly startCenter: NormalizedPoint
  readonly previewCenter: NormalizedPoint
}

/**
 * §21-§34 — an active rotation-handle drag. `centerBoard`/`startPointerAngleDeg`
 * are captured once at gesture start (the Card's own position never changes
 * mid-rotation, so the pivot stays fixed for the whole gesture — a window
 * resize cancels the gesture entirely, §33/§34, rather than needing this to
 * track a moving pivot). `previewAngleDeg` is unbounded (it can wind past
 * 360/below 0 as the pointer circles the handle) — only snapped into
 * `0|90|180|270` at commit (§26/§31).
 */
interface CardRotateState {
  readonly pointerId: number
  readonly instanceId: InstanceId
  readonly centerBoard: BoardPoint
  readonly startRotation: CardRotation
  readonly startPointerAngleDeg: number
  readonly previewAngleDeg: number
}

/**
 * α ver.1 Formal Play UI — the default screen. The Play Area (a white, finite
 * 16:9 board) fills as much of the current window as it can while holding its
 * ratio; there is no dedicated app header, so the board itself is the screen's
 * main content, top-aligned. A left-top overlay menu button sits on the board
 * (a minimal shell — Stage 8B+ decides its real contents). With no deck loaded
 * the board centres a "デッキが読み込まれていません" empty state that reuses the
 * Stage 7 prepare / warning-confirmation / commit pipeline unchanged, plus a
 * secondary entry into the Deck Creator; after a successful import it shows the
 * loaded deck (provisional — the formal deck appearance, moving and resizing
 * are Stage 8B). No Developer-Mode controls are exposed here.
 */
export function FormalPlaySurface({
  session,
  run,
  deckLoaded,
  deckView,
  onDeckViewChange,
  boardCardSlots,
  onBoardCardSlotsChange,
  drawSpawnStack,
  onDrawSpawnStackChange,
  onDeckBrowserOpenChange,
  settings,
  onSettingsChange,
  onSettingsOpenChange,
  view,
  onViewChange,
  onOpenCreator,
  importPending,
  importFeedback,
  importFileName,
  importConfirm,
  onImportFile,
  onImportContinue,
  onImportCancel,
}: FormalPlaySurfaceProps) {
  const { table, runtimeAssets } = session
  const touchLayout = useTouchLayout()
  /** Phase 4-A — touch layout only: the zoom/lock/fit panel stays folded away until asked for, so it never covers the board during play. */
  const [viewPanelOpen, setViewPanelOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const deckCount = table.deck?.instanceIds.length ?? 0
  // MRU sort still drives DOM order (and so, via normal stacking, z-order —
  // the front-most card is the highest MRU) — it is never used for PLACEMENT
  // any more. See `resolveBoardCardSlots` for why placement was split out.
  const boardCards = Object.values(table.boardCards).sort((left, right) => left.mru - right.mru)

  /**
   * Runtime Asset Preload Lifecycle Blocking Fix (B-1) — this effect owns an
   * explicit set of `PreloadHandle`s, one per asset it currently considers
   * "needed" (every on-board Card's front image, plus the shared Card Back
   * image), keyed by asset identity in a ref so it survives across renders
   * without itself being reactive state. Each run diffs the freshly computed
   * `required` set against the handles already held: anything no longer
   * required is released (and, if nothing else — no other Card sharing that
   * asset, no live `RuntimeAssetImage` still displaying it — the underlying
   * Object URL is revoked right then, in `releaseObjectUrl`); anything newly
   * required is retained. A `Set` naturally dedupes by identity, so several
   * Cards sharing the same Card Back asset only ever cost ONE retained
   * handle, never one per Card (previously this called a fire-and-forget
   * `preloadRuntimeAsset` with no release path at all, so a Settings Card
   * Back change, a Card's removal, or a fresh Import/session replacement
   * could never revoke what had already been preloaded — see
   * `runtimeAssetCache.ts`'s own doc comment for the full retain/release
   * contract). The unmount-only effect below is the final backstop: it
   * releases every still-held handle when this whole surface goes away
   * (e.g. a session replacement that unmounts `FormalPlaySurface` itself),
   * so nothing from an old session is retained for the rest of the page's
   * life.
   */
  const preloadHandlesRef = useRef(new Map<CgnldRuntimeAsset, PreloadHandle>())
  // Cards about to be drawn face up need their image BEFORE they reach the
  // board. Only the next few: preloading the whole Deck would cost far too much
  // memory on a phone. `awaitingFrontImage` covers draws that outrun this.
  const drawsShowImage = settings.drawFace === 'front' && settings.frontDisplayMode === 'IMAGE'
  const deckOrder = table.deck?.instanceIds
  useEffect(() => {
    const required = new Set<CgnldRuntimeAsset>()
    const upcoming = drawsShowImage ? (deckOrder ?? []).slice(0, UPCOMING_DRAW_PRELOAD_COUNT) : []
    for (const instanceId of [...Object.values(table.boardCards).map((card) => card.instanceId), ...upcoming]) {
      const instance = table.cardInstances[instanceId]
      const content = instance ? table.cardContents[instance.contentId] : undefined
      const frontAsset =
        content?.imageAssetId && Object.hasOwn(runtimeAssets, content.imageAssetId)
          ? runtimeAssets[content.imageAssetId]
          : undefined
      if (frontAsset) required.add(frontAsset)
    }
    if (settings.cardBackImage) required.add(settings.cardBackImage)

    const handles = preloadHandlesRef.current
    for (const [asset, handle] of handles) {
      if (!required.has(asset)) {
        handle.release()
        handles.delete(asset)
      }
    }
    for (const asset of required) {
      if (!handles.has(asset)) {
        const handle = retainPreloadedAsset(asset)
        if (handle) handles.set(asset, handle)
      }
    }
  }, [
    table.boardCards,
    table.cardInstances,
    table.cardContents,
    deckOrder,
    drawsShowImage,
    runtimeAssets,
    settings.cardBackImage,
  ])

  /**
   * Cards just drawn face up whose image cannot be painted yet. Such a Card
   * stays invisible until it can: its blank surface would otherwise show for a
   * moment first (seen as a white flash on iOS Safari). Presentation only — the
   * Card is on the board in Core and reacts to input from the start.
   */
  const [awaitingFrontImage, setAwaitingFrontImage] = useState<ReadonlyMap<InstanceId, FrontImageWait>>(new Map())
  const revealTimersRef = useRef(new Set<number>())
  const endFrontImageWait = useCallback((instanceId: InstanceId, wait: FrontImageWait): void => {
    window.clearTimeout(wait.timer)
    revealTimersRef.current.delete(wait.timer)
    setAwaitingFrontImage((current) => {
      if (current.get(instanceId) !== wait) return current
      const next = new Map(current)
      next.delete(instanceId)
      return next
    })
  }, [])
  function awaitFrontImage(instanceId: InstanceId): void {
    // Never leave a Card invisible if the browser does not report the decode.
    const wait: FrontImageWait = {
      timer: window.setTimeout(() => endFrontImageWait(instanceId, wait), FRONT_IMAGE_REVEAL_TIMEOUT_MS),
    }
    revealTimersRef.current.add(wait.timer)
    setAwaitingFrontImage((current) => new Map(current).set(instanceId, wait))
  }
  // A wait is over for good once its Card has left the board (returned, removed,
  // another deck loaded) or shows something else than its front image (flipped,
  // name display): flipping it back must not hide it again. Settled here, before
  // the paint, for every way of getting there; it only ever removes entries.
  useLayoutEffect(() => {
    for (const [instanceId, wait] of awaitingFrontImage) {
      if (table.boardCards[instanceId]?.face !== 'front' || settings.frontDisplayMode !== 'IMAGE') {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        endFrontImageWait(instanceId, wait)
      }
    }
  }, [awaitingFrontImage, table.boardCards, settings.frontDisplayMode, endFrontImageWait])
  useEffect(() => {
    const timers = revealTimersRef.current
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
      timers.clear()
    }
  }, [])

  // Blocking-fix backstop — releases every remaining preload handle if this
  // surface itself unmounts (e.g. a fresh Import/session replacement that
  // tears down `FormalPlaySurface`), so no asset from an old session is
  // retained for the rest of the page's life. Intentionally a SEPARATE
  // effect with an empty dependency array (mount/unmount only) — the effect
  // above already handles per-render retain/release and must not also tear
  // everything down on every dependency change.
  useEffect(() => {
    const handles = preloadHandlesRef.current
    return () => {
      for (const handle of handles.values()) handle.release()
      handles.clear()
    }
  }, [])

  // Hands-on fix — each Board Card's render position must stay put across a
  // Flip/Rotate/any other MRU-bumping operation. `resolvedBoardCardSlots` is
  // computed fresh every render (a cheap pure function) and used IMMEDIATELY
  // for THIS render's placement below — so a just-drawn card is correctly
  // placed on its very first paint, with no one-frame flash. Persisting it
  // back up to App (so it survives a Developer round trip) happens in the
  // effect further down: `boardCardSlots` is App-owned state, and React
  // does not allow setting a DIFFERENT component's state directly in a
  // render body (only your own, e.g. the `contextMenu` adjustments below) —
  // doing so here logged "Cannot update a component while rendering a
  // different component" during hands-on verification.
  const resolvedBoardCardSlots = resolveBoardCardSlots(Object.keys(table.boardCards), boardCardSlots)
  useEffect(() => {
    if (resolvedBoardCardSlots !== boardCardSlots) {
      onBoardCardSlotsChange(resolvedBoardCardSlots)
    }
  }, [resolvedBoardCardSlots, boardCardSlots, onBoardCardSlotsChange])

  // Hands-on Follow-up 6 §30-§51/§41/§42, reshaped by the Follow-up 6 Limited
  // Blocking Fix (B-1) — the Draw spawn micro-cascade's ACTIVE membership,
  // replacing Follow-up 5's stable-per-identity-slot-based cascade (§30:
  // that design accumulated across EVERY Draw ever made, holes included,
  // rather than tracking what's actually still sitting in the pile). An
  // ORDERED LIST of member instance ids (B-1 — never an `id -> index` map:
  // that shape let a member's own PERMANENT index silently collide with the
  // next Draw's separately-computed "active count" step the instant a hole
  // opened; an ordered list has only ONE number per member — its own current
  // `indexOf` position — which a plain `Array.filter` keeps correct for
  // free). `drawSpawnStack` is the App-owned persisted value (see its own
  // doc comment on `FormalPlaySurfaceProps` for why this must round-trip
  // through App, not live only here); this reconciliation mirrors
  // `resolveBoardCardSlots`/`resolvedBoardCardSlots` immediately above
  // exactly: any instanceId no longer present in `table.boardCards` is
  // dropped — covering Return/Return-All/any future removal path (§41) AND
  // session replacement (§42, since a fresh Import swap drops every OLD
  // instanceId from `table.boardCards` at once) — with no separate code path
  // for either. Existing members' own RELATIVE ORDER is preserved exactly
  // (§37/§48 — this reconciliation only ever drops entries, never reorders
  // or renumbers the survivors).
  const resolvedSpawnStack = resolveSpawnStack(Object.keys(table.boardCards), drawSpawnStack)
  useEffect(() => {
    if (resolvedSpawnStack !== drawSpawnStack) {
      onDrawSpawnStackChange(resolvedSpawnStack)
    }
  }, [resolvedSpawnStack, drawSpawnStack, onDrawSpawnStackChange])

  // Stage 8C — Card / Deck right-click menus and the Return-All confirmation.
  // Local state only: it never needs to survive a Formal unmount (Developer
  // round trip, or the empty-state branch below), which closes it for free.
  const [contextMenu, setContextMenu] = useState<FormalContextMenu | null>(null)

  // Stage 8D — Deck Browse. Also local/UI-transient (never Core, never lifted
  // to App) — see the `DeckBrowserUI` doc comment. `null` = closed.
  const [deckBrowser, setDeckBrowser] = useState<DeckBrowserUI | null>(null)

  // Stage 8E — Settings modal open/closed. Local/UI-transient exactly like
  // `deckBrowser` (only the boolean is surfaced to App, for the same
  // Ctrl+Shift+D reason) — the actual Settings VALUES are the `settings` prop,
  // owned by App so they survive this component unmounting.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // The user guide: `null` while closed, otherwise the control that focus returns to.
  const [helpOpener, setHelpOpener] = useState<string | null>(null)

  // Main Stage 8H — Card Detail. Holds only the target Card's instanceId, the
  // SAME "just an identity, resolve everything else from Core each render"
  // shape `contextMenu`'s own `cardId` already uses (§7 — no Detail-only copy
  // of Card data). Local/UI-transient exactly like `settingsOpen`/
  // `deckBrowser` — Formal never needs this to survive a Developer round trip
  // (§17: closing it on remount is fine, since it is pure view-local UI, not
  // a Core/selection authority).
  const [cardDetail, setCardDetail] = useState<InstanceId | null>(null)

  // Main Stage 8K — Modal Hardening: one ref per modal for the element
  // `useModalFocusLifecycle` below moves focus to on open (never the
  // destructive button of a confirmation — see each hook call's own
  // `getInitialFocusTarget`). `returnAllConfirmDialogRef`/
  // `removeConfirmDialogRef` additionally anchor their own Tab trap
  // (`handleDestructiveConfirmKeyDown`), and the two `*ConfirmButtonRef`s
  // are what that same handler checks before suppressing a lone Enter.
  // Settings/Card Detail have no refs of their own here — their Close
  // buttons live inside separate components (`FormalSettingsModal`/
  // `CardDetailModal`), reached by the SAME `data-testid` every existing
  // test in this codebase already queries them by, rather than threading a
  // new ref prop through either component.
  const deckBrowserCloseButtonRef = useRef<HTMLButtonElement | null>(null)
  /** Main Stage 8K Blocking B-1 fix — the ONE focus-restore origin for the whole `browseConfirm` → `deckBrowser` chain; see the two effects below that own it for the full reasoning. */
  const deckBrowseChainOriginRef = useRef<HTMLElement | null>(null)
  /**
   * Main Stage 8K Blocking B-1/B-2 — a genuine (trusted) mousedown on a
   * non-focusable target (the Deck object / a Board Card, neither has a
   * `tabIndex`) makes the browser blur whatever was focused beforehand as
   * part of that mousedown's own native default action, *before* React's
   * `onContextMenu` — and therefore every one of Stage 8K's own effects —
   * ever runs. `document.activeElement` is already `<body>` by the time
   * `browseConfirm`/`removeConfirm`/`returnAllConfirm` open, so capturing
   * straight from `document.activeElement` there captures the wrong thing —
   * not because a handoff or a hook is broken, but because the ORIGIN was
   * already gone before either one's own capture point. (jsdom's
   * `fireEvent.contextMenu` doesn't exhibit this — it never runs a real,
   * trusted mousedown — which is why this only ever surfaced in real
   * Chromium, never in the test suite, for either Blocking issue.)
   *
   * This ref tracks "whatever was most recently, explicitly focused",
   * updated on every `focusin` below. A native implicit blur-to-body is
   * never itself accompanied by a `focusin` for `<body>`, so this value
   * survives exactly the moment `document.activeElement` does not.
   * `browseConfirm`'s own chain-origin capture (right below) and
   * `removeConfirm`/`returnAllConfirm`'s `useModalFocusLifecycle` calls
   * (via `getRestoreOriginOverride`, B-2) both read this ref instead of
   * `document.activeElement` directly for exactly this reason. Settings,
   * Card Detail, Import Warning, and Deck Browse's own internal-focus
   * effect never pass an override and are untouched by either fix — none
   * of them are opened by right-clicking a non-focusable target the same
   * way.
   */
  const lastFocusedElementRef = useRef<HTMLElement | null>(null)
  /**
   * Main Stage 8K Blocking B-3 — even with `lastFocusedElementRef` (B-2)
   * surviving the native right-click blur, a real mouse click on a context
   * menu ITEM (a real `<button>`/`<li>`, focusable) gives that item its own
   * genuine `focusin` — overwriting `lastFocusedElementRef` with the menu
   * item itself, right before the menu closes and removes that item from
   * the document. By the time `browseConfirm`/`removeConfirm`/
   * `returnAllConfirm` opens and asks "what was focused", the honest answer
   * is "a button that no longer exists" — `focusIfConnected` correctly
   * no-ops on it, but that's the WRONG origin, not a safe fallback for the
   * true one (the Draw button, or whatever was focused before the whole
   * right-click gesture began).
   *
   * The fix: capture the origin at the EARLIEST possible moment — the
   * instant `openCardContextMenu`/`openDeckContextMenu` itself opens the
   * menu, reading `lastFocusedElementRef.current` (B-2's own safe value,
   * still correct at that exact instant since no menu item has been
   * focused yet). Every one of this Stage's three confirm flows then
   * prefers THIS ref over `lastFocusedElementRef` when both are
   * consulted — see `openCardContextMenu`/`openDeckContextMenu` for the
   * capture, and each confirm's own rising edge below for the read-once,
   * clear-once consumption. Cleared as soon as it's consumed by any of the
   * three, and also whenever a context menu closes without ever reaching a
   * confirm (the effect right below) — so a stale origin from one context
   * interaction can never leak into an unrelated later one (§16 of the
   * request).
   */
  const contextInteractionOriginRef = useRef<HTMLElement | null>(null)
  const returnAllConfirmDialogRef = useRef<HTMLDivElement | null>(null)
  const returnAllConfirmCancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const returnAllConfirmConfirmButtonRef = useRef<HTMLButtonElement | null>(null)
  const browseConfirmCancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const removeConfirmDialogRef = useRef<HTMLDivElement | null>(null)
  const removeConfirmCancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const removeConfirmConfirmButtonRef = useRef<HTMLButtonElement | null>(null)

  useModalFocusLifecycle(
    contextMenu?.kind === 'returnAllConfirm',
    () => returnAllConfirmCancelButtonRef.current,
    () => {
      // Main Stage 8K Blocking B-3 — prefer the origin captured when the
      // Deck's context menu opened over `lastFocusedElementRef`, which the
      // "盤面上のカードをすべて戻してシャッフル" menu item's own click would
      // otherwise have overwritten. Read-once, clear-once: consumed here
      // exactly once per context interaction.
      const origin = contextInteractionOriginRef.current ?? lastFocusedElementRef.current
      contextInteractionOriginRef.current = null
      return origin
    },
  )
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) {
        lastFocusedElementRef.current = event.target
      }
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])
  const isContextMenuClosed = contextMenu === null
  useEffect(() => {
    // Main Stage 8K Blocking B-3 — a context menu ('card'/'deck') dismissed
    // without ever choosing an item (Escape, a click elsewhere) never
    // reaches any confirm's own consume-and-clear below, so it would
    // otherwise sit here forever. This is a no-op whenever a confirm DID
    // consume it first (already `null` by then), and is what stops a stale
    // origin from one context interaction ever leaking into a later,
    // unrelated one.
    if (isContextMenuClosed) {
      contextInteractionOriginRef.current = null
    }
  }, [isContextMenuClosed])
  /**
   * Main Stage 8K Blocking B-1 fix — `browseConfirm` and `deckBrowser`
   * together form ONE focus-restore chain, not two independent
   * `useModalFocusLifecycle` modals (the ORIGINAL bug): `confirmOpenDeckBrowser`
   * closes `browseConfirm` and opens `deckBrowser` in the very same commit,
   * so by the time EITHER modal's own "what was focused before I opened"
   * capture could run, `deckBrowser` (and therefore `modalLocked`) is
   * ALREADY in effect — a control the true origin often is (the Draw
   * button, disabled while `modalLocked`) can't be focused at that instant,
   * so `browseConfirm`'s own independent restore attempt silently failed,
   * and `deckBrowser`'s own independent capture then recorded whatever THAT
   * failed attempt left focus on (`document.body`) as ITS restore target —
   * losing the real origin for the rest of the chain.
   *
   * The fix: one ref (`deckBrowseChainOriginRef`) owns the ONE origin for
   * the whole chain, captured exactly once — when `browseConfirm` opens —
   * and consumed exactly once — whenever the chain actually ends without
   * transitioning onward. Two separate effects, not `useModalFocusLifecycle`
   * for either modal:
   * - `browseConfirm`'s own effect: rising edge captures the origin and
   *   focuses `browseConfirm`'s own Cancel button — unchanged from before.
   *   Falling edge restores to the origin and clears it, but ONLY if
   *   `deckBrowser` is NOT open right now — i.e. this was a genuine
   *   Cancel/Escape, not a Confirm handing off to Deck Browse. When it WAS a
   *   Confirm, this deliberately does nothing: the origin stays in the ref,
   *   still valid, for `deckBrowser`'s own close to consume later.
   * - `deckBrowser`'s own effect: rising edge ONLY moves focus to its own
   *   Close button — it never touches `deckBrowseChainOriginRef` at all, so
   *   it can never re-capture (and thereby overwrite) whatever the chain
   *   already holds. Falling edge restores to the chain's origin and clears
   *   it — by the time Deck Browse actually closes, `modalLocked` is false
   *   again, so a control like the Draw button is enabled and CAN receive
   *   focus this time.
   *
   * `focusIfConnected` (unchanged) still guards a disconnected origin (e.g.
   * removed by a session replacement while Browse was open) with a safe
   * no-op — this fix only changes WHOSE ref is consulted and WHEN, never
   * that safety check itself.
   */
  useEffect(() => {
    const isBrowseConfirmOpen = contextMenu?.kind === 'browseConfirm'
    if (isBrowseConfirmOpen) {
      // Main Stage 8K Blocking B-3 — prefer the origin captured when the
      // Deck's context menu itself opened (before "山札を見る" could ever
      // receive its own native focus) over `lastFocusedElementRef`, which
      // that menu item's click would otherwise have overwritten by now.
      deckBrowseChainOriginRef.current = contextInteractionOriginRef.current ?? lastFocusedElementRef.current
      contextInteractionOriginRef.current = null
      browseConfirmCancelButtonRef.current?.focus()
    } else if (deckBrowser === null) {
      focusIfConnected(deckBrowseChainOriginRef.current)
      deckBrowseChainOriginRef.current = null
    }
    // If `deckBrowser !== null` here, this IS the Confirm hand-off — the
    // chain continues, so the origin is deliberately left alone for Deck
    // Browse's own effect below to consume when it actually closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextMenu?.kind === 'browseConfirm'])
  const isDeckBrowserOpenForFocus = deckBrowser !== null
  useEffect(() => {
    if (isDeckBrowserOpenForFocus) {
      deckBrowserCloseButtonRef.current?.focus()
    } else {
      focusIfConnected(deckBrowseChainOriginRef.current)
      deckBrowseChainOriginRef.current = null
    }
  }, [isDeckBrowserOpenForFocus])
  useModalFocusLifecycle(
    contextMenu?.kind === 'removeConfirm',
    () => removeConfirmCancelButtonRef.current,
    () => {
      // Main Stage 8K Blocking B-3 — prefer the origin captured when the
      // Card's context menu opened over `lastFocusedElementRef`, which the
      // "取り除く" menu item's own click would otherwise have overwritten.
      // Read-once, clear-once: consumed here exactly once per context
      // interaction.
      const origin = contextInteractionOriginRef.current ?? lastFocusedElementRef.current
      contextInteractionOriginRef.current = null
      return origin
    },
  )
  useModalFocusLifecycle(settingsOpen, () =>
    document.querySelector<HTMLButtonElement>('[data-testid="formal-settings-close"]'),
  )
  useModalFocusLifecycle(cardDetail !== null, () =>
    document.querySelector<HTMLButtonElement>('[data-testid="formal-card-detail-close"]'),
  )
  // Main Stage 8K §7 — Import Warning Confirm is included in focus restore
  // scope too; its own initial-focus target lives inside
  // `ImportWarningConfirm`, reached the same `data-testid`-query way as
  // Settings/Card Detail above.
  useModalFocusLifecycle(importConfirm !== null, () =>
    document.querySelector<HTMLButtonElement>('[data-testid="import-warning-cancel"]'),
  )

  // §7/§30, extended by Main Stage 8H — the single combined Play-input lock:
  // every guard below that used to check `deckBrowser` alone now also blocks
  // while Settings or Card Detail is open. Settings' own entry point
  // separately refuses to open while Browse is open (see `openSettings`), and
  // Card Detail's own backdrop is a further full-board `position: fixed`
  // overlay exactly like Settings/Browse's own (see `CardDetailModal`'s doc
  // comment) — so none of the three can ever be open together in practice.
  const modalLocked =
    deckBrowser !== null || settingsOpen || cardDetail !== null || helpOpener !== null

  /**
   * Stage 8G Hands-on Follow-up 2 §3-§8 — View Lock: a user-facing toggle
   * (distinct from `viewLocked` below, which exists for entirely different,
   * modal/import reasons) that freezes View — blank/Space Pan and every Zoom
   * input — while leaving every Card/Deck interaction untouched. Deliberately
   * Formal-local `useState`, never lifted to Core, App, or Import/Export
   * (§6/§7): it is a per-session convenience, independent of Developer Mode,
   * and resets to its documented default (OFF, §7 — never changes existing
   * behavior for a user who never touches it) on every remount, exactly like
   * `menuOpen`/`contextMenu`. Fit is deliberately NOT gated by this (§8): it
   * is an explicit reset the user asked for, not an accidental Pan, so every
   * check below combines this with `viewLocked` for Pan/Zoom but leaves
   * `fitView`'s own guard as `viewLocked` alone.
   */
  const [viewLockOn, setViewLockOn] = useState(false)
  // §30 — View (Ctrl+wheel, +/-, Space Pan, Fit) is ALSO blocked during the
  // Return-All / Browse confirmation dialogs, unlike `modalLocked` above:
  // those dialogs are a full-board `position: absolute` overlay that already
  // structurally blocks Draw/Deck-drag/click by DOM stacking alone, so
  // `modalLocked` never needed to know about them — but a wheel/keyboard
  // event still bubbles straight through that overlay to this layer's own
  // listeners regardless of what's stacked on top, so View needs its own,
  // slightly broader check.
  // B-1 fix — a Stage 7 Import warning confirmation or an in-flight Import is
  // also a full-board lock exactly like the ones above (the confirmation is a
  // full-board overlay by DOM stacking, but wheel/keyboard events still reach
  // this layer's own listeners regardless of what's stacked on top; a pending
  // Import has no visible overlay of its own here at all, so without this
  // check View had no reason to know it should be blocked).
  const viewLocked =
    modalLocked ||
    contextMenu?.kind === 'returnAllConfirm' ||
    contextMenu?.kind === 'browseConfirm' ||
    // Main Stage 8J — same reasoning as the two confirms just above: a full-
    // board `position: fixed` overlay by DOM stacking, but every Play-input
    // handler this stage touches guards explicitly too. This is the SAME
    // mechanism `returnAllConfirm`/`browseConfirm` already use — Remove
    // confirmation is deliberately not added to `modalLocked` (which the
    // OTHER two confirms above don't join either), only to this broader
    // View+Card gate, matching the existing minimal contract exactly.
    contextMenu?.kind === 'removeConfirm' ||
    importConfirm !== null ||
    importPending

  // A fresh `.cgnld` Import (or a Creator "play in Main") replaces the whole
  // session via `registerDeck`, seating a new initial deck order — every
  // OTHER Core operation leaves that CONTENT unchanged (only `registerDeck`
  // ever produces a different `initialInstanceIds`), so a value comparison
  // reliably means "a new Deck just arrived" without adding an App-level
  // reset token. This must compare by VALUE, not by the wrapper object's
  // reference: Core's `freezeTableState` rebuilds every nested object fresh
  // on every successful operation (see `registeredDeckBaselineKey` above),
  // so a reference check looked "changed" after any Draw/Flip/Rotate, not
  // just an Import. Adjusted directly during render (React's sanctioned
  // pattern for resetting state when a prop changes) rather than in an
  // effect, so it takes effect in the same commit instead of one render late.
  // Import is locked out entirely while Browse is open (§27), so `deckBrowser`
  // clearing here is defensive symmetry, never an observed path.
  const [lastRegisteredDeckBaselineKey, setLastRegisteredDeckBaselineKey] = useState(() =>
    registeredDeckBaselineKey(table),
  )
  const currentRegisteredDeckBaselineKey = registeredDeckBaselineKey(table)
  if (lastRegisteredDeckBaselineKey !== currentRegisteredDeckBaselineKey) {
    setLastRegisteredDeckBaselineKey(currentRegisteredDeckBaselineKey)
    setContextMenu(null)
    setDeckBrowser(null)
    // Main Stage 8K — `settingsOpen` was the one full-board modal this reset
    // never covered: `cardDetail` is already closed by its own always-on
    // stale-target check further below (its target instanceId can't survive
    // a fresh Import's wholesale `boardCards` replacement), but Settings
    // holds no card-identity state, so nothing else was ever closing it here
    // — the `openSettings` guard above now stops it from opening mid-Import,
    // but a session replacement that completes while it was ALREADY open
    // (opened before the Import started) still needs this explicit reset.
    setSettingsOpen(false)
  }

  // Stale-target safety (§20): if a Card menu's target ever stops being a
  // Board Card by the time this renders, drop the menu rather than operate
  // on (or keep showing a menu for) a card that no longer exists. Also
  // adjusted directly during render, not in an effect — the condition is
  // self-clearing (it reads its own `contextMenu`), so it never loops.
  //
  // Main Stage 8J — `removeConfirm` widens this SAME check rather than
  // getting a cleanup effect of its own: its target is a Board Card
  // instanceId exactly like `'card'`'s own, so "stopped being a Board Card"
  // means the same thing for both — e.g. a Developer-side removal, or any
  // other path, while the confirmation happens to be open.
  if (
    (contextMenu?.kind === 'card' || contextMenu?.kind === 'removeConfirm') &&
    !Object.hasOwn(table.boardCards, contextMenu.cardId)
  ) {
    setContextMenu(null)
  }

  // Main Stage 8H §16 — same pattern for Card Detail: if the Card it targets
  // leaves `table.boardCards` (Return/Remove, a fresh session/import
  // replacement, or any future removal path — this is the exact same generic
  // check the Active Spawn Stack's own reconciliation relies on), close
  // Detail rather than keep referencing an instance that no longer exists.
  if (cardDetail !== null && !Object.hasOwn(table.boardCards, cardDetail)) {
    setCardDetail(null)
  }

  // Stage 8D stale-target safety, same pattern: if Browse's own
  // selection/enlarge/menu ever points at an instance that stopped being a
  // Deck member (the only observed path is a successful "取り出す" itself,
  // which already clears all three explicitly — this is defensive symmetry
  // for any other future path), drop just that stale reference rather than
  // the whole Browse.
  if (deckBrowser) {
    const deckIds = table.deck?.instanceIds ?? []
    const stillInDeck = (id: InstanceId | null): boolean => id !== null && deckIds.includes(id)
    const needsCleanup =
      (deckBrowser.selectedCardId !== null && !stillInDeck(deckBrowser.selectedCardId)) ||
      (deckBrowser.enlargedCardId !== null && !stillInDeck(deckBrowser.enlargedCardId)) ||
      (deckBrowser.contextMenu !== null && !stillInDeck(deckBrowser.contextMenu.cardId))
    if (needsCleanup) {
      setDeckBrowser({
        selectedCardId: stillInDeck(deckBrowser.selectedCardId) ? deckBrowser.selectedCardId : null,
        enlargedCardId: stillInDeck(deckBrowser.enlargedCardId) ? deckBrowser.enlargedCardId : null,
        contextMenu:
          deckBrowser.contextMenu !== null && stillInDeck(deckBrowser.contextMenu.cardId)
            ? deckBrowser.contextMenu
            : null,
      })
    }
  }

  // Esc closes whichever OUTER menu/confirmation is open; harmless (a no-op
  // re-render) when nothing is. Browse has its OWN Escape handling (below,
  // with its own 3-step priority) since the two are never open together in
  // practice (opening Browse always clears the outer `contextMenu` first).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') setContextMenu(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  /**
   * §30 — Escape priority while Browse is open, exactly one step per press:
   * 1) an open Browse Card menu closes first, 2) else an open enlarge closes,
   * 3) else Browse itself closes. The functional `setDeckBrowser` form reads
   * the LATEST state at Escape time without needing `deckBrowser` in the
   * effect's dependencies, so this only needs to be registered once.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      setDeckBrowser((current) => {
        if (!current) return current
        if (current.contextMenu) return { ...current, contextMenu: null }
        if (current.enlargedCardId) return { ...current, enlargedCardId: null }
        return null
      })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // §28 — App's OWN Ctrl+Shift+D listener lives outside this component and
  // cannot see local state, so it needs this one boolean surfaced to it.
  const isDeckBrowserOpen = deckBrowser !== null
  useEffect(() => {
    onDeckBrowserOpenChange(isDeckBrowserOpen)
  }, [isDeckBrowserOpen, onDeckBrowserOpenChange])

  // §31 — same reason, for Settings.
  useEffect(() => {
    onSettingsOpenChange(settingsOpen || helpOpener !== null)
  }, [settingsOpen, helpOpener, onSettingsOpenChange])

  /**
   * §41 — Esc closes Settings. No priority chain is needed (unlike Browse's):
   * Settings has no nested menu/enlarge/confirmation of its own, and the two
   * modals are never open at the same time (§30), so this can never compete
   * with the Browse Escape effect above.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') setSettingsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  /**
   * Main Stage 8H §12 — Esc closes Card Detail, same no-priority-chain shape
   * as Settings' own effect immediately above: Detail has no nested
   * menu/enlarge of its own, and the three full-board modals (Browse,
   * Settings, Detail) are never open together (§13/§16 — `modalLocked`
   * covers all three, and Detail's own open path below refuses while either
   * of the other two is already open).
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') setCardDetail(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  /**
   * §4/§30 — opens Settings from the Formal menu; refuses while Browse is
   * open. Main Stage 8K — also refuses while an Import is in flight or
   * awaiting its own warning confirmation: neither `importPending` nor
   * `importConfirm` was checked here before, so Settings could be opened
   * mid-Import and stay open across the `replaceSession` that follows (the
   * exact gap the baseline-key reconciliation below now also closes — see
   * that effect's own doc comment). Reusing these two conditions directly,
   * rather than the broader `viewLocked`, matches this function's existing
   * `deckBrowser` check in shape: a plain, explicit refusal list rather than
   * a new dependency on the Board/View-side gate.
   */
  function openSettings(): void {
    if (deckBrowser || importPending || importConfirm !== null) return
    setMenuOpen(false)
    setSettingsOpen(true)
  }

  /** Refused in the same situations as Settings: an Import may be about to replace the session. */
  function openHelp(opener: string): void {
    if (deckBrowser || importPending || importConfirm !== null) return
    setMenuOpen(false)
    setHelpOpener(opener)
  }

  function closeSettings(): void {
    setSettingsOpen(false)
  }

  // Stage 8B — Deck selection / move / resize. Pointer capture is taken on the
  // element the gesture started on (the deck box or its resize handle), but
  // the move/up/cancel handlers live on the deck LAYER (this surface's
  // board-local coordinate space) — capture redirects which element an event
  // targets, it does not stop it bubbling, so this mirrors the Developer
  // surface's own drag pattern.
  const deckLayerRef = useRef<HTMLDivElement>(null)
  // Hands-on follow-up 2 — the whole Play board section, including the black
  // margin the global wheel listener needs to distinguish FROM: unlike
  // `deckLayerRef`, this exists even before a deck is loaded.
  const boardSectionRef = useRef<HTMLElement>(null)
  const [boardBox, setBoardBox] = useState<PixelSize>({ width: 0, height: 0 })
  const [deckDrag, setDeckDrag] = useState<DeckDragState | null>(null)
  const [deckResize, setDeckResize] = useState<DeckResizeState | null>(null)
  const [pan, setPan] = useState<PanState | null>(null)
  // Mouse-only Pan input correction — a blank-board left pointerdown that
  // MIGHT become a Pan, pending the drag threshold; `null` once it resolves
  // either way (promoted into `pan`, or released/cancelled under threshold).
  const [pendingBlankPan, setPendingBlankPan] = useState<PendingBlankPanState | null>(null)

  // Stage 8G — Board Card direct interaction. `selectedBoardCardId` is the
  // whole SSOT for §7 (Formal UI-local, never Core, never double-managed
  // against `contextMenu`'s own separate `cardId` target). The four gesture
  // states below are mutually exclusive by construction (§52): only one
  // pointerdown handler ever sets any of them, and each only ever reacts to
  // its OWN `pointerId`.
  const [selectedBoardCardId, setSelectedBoardCardId] = useState<InstanceId | null>(null)
  const [pendingCardClick, setPendingCardClick] = useState<PendingCardClickState | null>(null)
  const [cardDrag, setCardDrag] = useState<CardDragState | null>(null)
  const [cardRotate, setCardRotate] = useState<CardRotateState | null>(null)
  // §22/§23 — which selected Card's rotation-hover-zone currently has the
  // pointer inside it (proximity-based handle visibility). Kept visible for
  // the active rotate gesture's own card regardless of hover, so straying
  // outside the zone mid-drag never hides the handle being dragged.
  const [rotationHoverId, setRotationHoverId] = useState<InstanceId | null>(null)

  // Stage 8G B-2 fix — the same stale-target pattern the `contextMenu`/
  // `deckBrowser` reconciliation above already uses, for Board Card
  // selection: `selectedBoardCardId` is only ever valid while that
  // instanceId is CURRENTLY on the board. Checked fresh every render against
  // Board MEMBERSHIP (not a per-handler `setSelectedBoardCardId(null)`
  // sprinkled into every place an instanceId can leave the board — Return
  // top/bottom, Remove, Return-All-and-shuffle, a fresh `.cgnld` Import, a
  // whole-session replacement — so no current or future removal path can be
  // missed), and self-clearing (it reads its own state), so it never loops.
  // A later redraw of the SAME instanceId (Return then re-Draw) is checked
  // fresh on its own current-membership merits — nothing here "remembers"
  // that this id used to be selected before it left the board, so a
  // redrawn card is never auto-reselected (§12).
  if (selectedBoardCardId !== null && !Object.hasOwn(table.boardCards, selectedBoardCardId)) {
    setSelectedBoardCardId(null)
  }

  // Stage 8F refs — mirrors of state/props effects registered ONCE need to
  // read the CURRENT value of, without stale closures (same pattern as
  // `deckViewRef`/`onDeckViewChangeRef` just below).
  const spaceHeldRef = useRef(false)
  const viewRef = useRef(view)
  const onViewChangeRef = useRef(onViewChange)
  const panRef = useRef(pan)
  const pendingBlankPanRef = useRef(pendingBlankPan)
  const viewLockedRef = useRef(viewLocked)
  const viewLockOnRef = useRef(viewLockOn)
  const touchLayoutRef = useRef(touchLayout)
  // Stage 8G — same ref-mirroring pattern, for the resize/blur cancel effects below.
  const pendingCardClickRef = useRef(pendingCardClick)
  const cardDragRef = useRef(cardDrag)
  const cardRotateRef = useRef(cardRotate)
  const deckDragRef = useRef(deckDrag)
  const deckResizeRef = useRef(deckResize)
  /** Phase 4-A (M-01) — the element last given explicit pointer capture, so a hand-over of capture between our own elements is not mistaken for losing it. */
  const captureOwnerRef = useRef<{ readonly pointerId: number; readonly element: Element } | null>(null)
  /** Phase 4-A (M-02) — recent presses, oldest first. One entry per press, so a new press never overwrites what is known about an earlier one. */
  const controlPressesRef = useRef<ControlPress[]>([])
  const longPressTimerRef = useRef<number | undefined>(undefined)
  const longPressFingerRef = useRef<LongPressFinger | null>(null)
  /** More than one finger has been down since the last time none was: no long press then, the browser's own included. */
  const multiTouchRef = useRef(false)
  /**
   * Hands-on Follow-up 6 §7-§13 — Middle Click Face Flip. A middle
   * `pointerdown` on a Card arms this (never React state — nothing about a
   * pending click needs its own re-render, unlike a Move's live preview);
   * `onDeckLayerPointerUp` reads the NET displacement from `startClientX/Y`
   * to `event.clientX/Y` at release to decide click-vs-drag (§8: a "click" is
   * a property of the whole down-to-up displacement, not something that
   * needs detecting mid-drag the way Move's live preview does — there is no
   * middle-drag gesture left at all, see §29). Cleared (never committing a
   * Flip) by pointercancel/blur/resize, matching every other gesture ref's
   * own stuck-state backstop in this file.
   */
  const pendingMiddleClickRef = useRef<{
    readonly pointerId: number
    readonly instanceId: InstanceId
    readonly startClientX: number
    readonly startClientY: number
  } | null>(null)
  /**
   * Hands-on Follow-up 6 §14-§27 — Right Click / Right Drag separation. A
   * right `pointerdown` arms this as a plain Context-menu candidate
   * (`mode: 'pending'`); `onDeckLayerPointerMove` promotes it to a real
   * Rotate the instant the click/drag threshold is crossed — at which point
   * ownership moves ENTIRELY to `cardRotate` (via the SAME
   * `beginRotationGesture` the Handle itself uses, §19/§20) and this ref is
   * cleared, so a promoted gesture is indistinguishable from a Handle-driven
   * one from that point on. If the threshold is never crossed before
   * release, nothing here ever fires `preventDefault()` (§17/§23) — the
   * browser's own native `contextmenu` proceeds completely normally, which
   * is what makes plain right-clicking still just work.
   */
  const rightGestureRef = useRef<{
    readonly pointerId: number
    readonly instanceId: InstanceId
    readonly startClientX: number
    readonly startClientY: number
    readonly cycleId: number
  } | null>(null)
  /**
   * Hands-on Follow-up 6 §22/§24 — Right Drag Rotate's OWN context
   * suppression, cycle-scoped exactly like the (now-removed) Chord Flip's
   * own suppression was — see `rightCycleIdRef`'s doc comment for why a
   * monotonic counter, not a scattered clear, is what keeps a promoted
   * gesture's suppression from ever leaking into a LATER, unrelated
   * right-click on the same Card (RR-13/RR-14).
   */
  const rightSuppressContextMenuRef = useRef<{ readonly instanceId: InstanceId; readonly cycleId: number } | null>(
    null,
  )
  /**
   * Bumped once per REAL right-button press cycle (every qualifying right
   * `pointerdown`), giving each cycle a stable identity that OUTLIVES the
   * cycle itself — `rightGestureRef` is cleared the instant the gesture
   * promotes or the cycle ends, but `rightSuppressContextMenuRef` (set only
   * on promotion) must still be checked against THIS counter at the moment
   * a `contextmenu` event actually arrives, which can happen strictly after
   * `rightGestureRef`/`cardRotate` have already been cleared by the commit.
   * A brand-new right-button press cycle on ANY Card bumps the counter
   * before ITS OWN `contextmenu` can ever fire, so an older cycle's
   * suppression (a chord's real-world lesson: never consumed the normal way
   * whenever `preventDefault()` was called earlier in that same cycle) can
   * never match again — no reliance on a scattered clear call a future
   * refactor could just as easily drop.
   */
  const rightCycleIdRef = useRef(0)
  /**
   * Main Stage 8H §4, corrected by the Blocking B-1 fix — armed with the
   * dragged Card's own instanceId at the exact moment its Card Drag gesture
   * ENDS (`onDeckLayerPointerUp`, below), regardless of whether that drag
   * ultimately displaced the Card or returned to its exact starting point.
   * Read (and consumed) once by `openCardDetail`'s own `dblclick` handler —
   * see that function's doc comment for the pointer-capture/compatibility-
   * mouse-event reasoning this guards against.
   *
   * B-1 fix — the ORIGINAL version only armed this inside the `moved`
   * branch (i.e. only once Core actually persisted a new position), on the
   * reasoning that a no-op drag "didn't really do anything." That conflated
   * two separate questions: `setPointerCapture`/the browser's own
   * compatibility click retargeting is a property of the DRAG GESTURE
   * itself (threshold-crossed, pointer captured) — it happens whether or
   * not the Card ends up somewhere new. A drag that crosses the threshold
   * and is dragged back to its exact starting point before release is JUST
   * as capable of producing a stray retargeted click as one that isn't, so
   * a threshold-crossed-but-returned-to-origin drag was the exact
   * unguarded gap QA reported. Core's own Move-commit contract (`moved`,
   * no-op guard, MRU) is completely unaffected by this — this ref answers
   * "was this a click-family gesture," never "did Core change."
   *
   * Disarmed automatically after `DETAIL_SUPPRESS_AFTER_MOVE_MS` by its own
   * `setTimeout` (armed alongside it, at the same release site) rather than
   * a stored timestamp compared against a later wall-clock read — a plain
   * reference check is all `openCardDetail` ever needs, and this keeps every
   * time-bounded decision inside a genuine event callback (the release
   * handler and the timeout's own callback), never computed inline during
   * render. A plain ref either way: nothing here drives its own re-render.
   *
   * Blocking B-2 fix — re-arming this ref (a second Card Drag on the SAME
   * Card within `DETAIL_SUPPRESS_AFTER_MOVE_MS` of the first) used to leave
   * the FIRST drag's own `setTimeout` still scheduled: since that old
   * callback only ever checked "is the guard still pointing at this same
   * instanceId" (true — the second drag re-armed it with the identical
   * instanceId), the old timer would clear the guard at its own, EARLIER
   * deadline, cutting the second drag's suppression window short. See
   * `detailSuppressTimerRef` immediately below — every re-arm now cancels
   * whatever timer the previous arm scheduled first, so only the LATEST
   * drag's own timer can ever clear this ref.
   */
  const justMovedForDetailRef = useRef<InstanceId | null>(null)
  /**
   * Blocking B-2 fix — owns the single pending `setTimeout` id that will
   * next clear `justMovedForDetailRef`, so a re-arm (another Card Drag
   * ending, on the same OR a different Card, before the previous arm's
   * window elapsed) can cancel that previous timer before scheduling its
   * own. Without this, two overlapping arms raced: the OLDER one's timeout
   * still fired at the OLDER deadline and could clear a guard the NEWER arm
   * had just set up. Cleared on unmount (below) so a pending callback never
   * fires after this component is gone.
   */
  const detailSuppressTimerRef = useRef<number | null>(null)
  /**
   * Blocking B-2 fix — unmount cleanup for `detailSuppressTimerRef`: if
   * `FormalPlaySurface` unmounts (e.g. switching to Developer Mode) while a
   * suppression timer is still pending, this cancels it so its callback
   * never runs against refs owned by an already-torn-down instance. `[]`
   * deps — registered once, same shape as this file's other unmount-only
   * cleanup effects (e.g. the Ctrl+wheel listener above).
   */
  useEffect(() => {
    return () => {
      if (detailSuppressTimerRef.current !== null) window.clearTimeout(detailSuppressTimerRef.current)
    }
  }, [])
  // Hands-on Follow-up — auto-pan (§12-§21): the LATEST pointer position
  // (layer-relative screen px, via `pointOnLayer` — same space Pan's own
  // `startPointerScreen` lives in) during an active Card drag, read by the
  // RAF loop below every animation frame — independent of whether a new
  // `pointermove` actually fired that frame, so holding the pointer
  // stationary at the viewport edge keeps panning (§17/AP-7).
  const cardDragPointerScreenRef = useRef<BoardPoint | null>(null)
  // Hands-on follow-up 2 — the global wheel listener (registered once, see
  // below) needs this to know whether View Zoom even applies right now
  // (a deck must be loaded); `deckSurfaceActive` itself is computed later in
  // this function (right before the JSX it also gates), so it's duplicated
  // here rather than reordered.
  const deckSurfaceActiveRef = useRef(deckLoaded && Boolean(table.deck))
  useLayoutEffect(() => {
    viewRef.current = view
    onViewChangeRef.current = onViewChange
    panRef.current = pan
    pendingBlankPanRef.current = pendingBlankPan
    viewLockedRef.current = viewLocked
    viewLockOnRef.current = viewLockOn
    touchLayoutRef.current = touchLayout
    deckSurfaceActiveRef.current = deckLoaded && Boolean(table.deck)
    pendingCardClickRef.current = pendingCardClick
    cardDragRef.current = cardDrag
    cardRotateRef.current = cardRotate
    deckDragRef.current = deckDrag
    deckResizeRef.current = deckResize
  })

  // Refs so the resize listener below (registered once per `deckLoaded`
  // mount) always reads the CURRENT view/setter, not the one closed over
  // when it was registered.
  const deckViewRef = useRef(deckView)
  const onDeckViewChangeRef = useRef(onDeckViewChange)
  useLayoutEffect(() => {
    deckViewRef.current = deckView
    onDeckViewChangeRef.current = onDeckViewChange
  })

  useLayoutEffect(() => {
    if (!deckLoaded) return
    let measured: PixelSize = { width: 0, height: 0 }
    function measure(): void {
      const board = liveBoardBox()
      measured = board
      setBoardBox(board)
      // The Deck's size is a board-relative ratio (`cardWidthRatio`), so it
      // scales with the board automatically — a window resize never touches
      // that number. Position may still need a re-clamp: the rendered box
      // (at whatever size the new board now derives) must stay fully on it.
      // Phase 4-A (M-01) — an interrupted Deck move/resize is rolled back
      // first, so it is the restored Deck that gets re-clamped.
      const currentDeckView = cancelActiveGestures() ?? deckViewRef.current
      const size = deriveCardPixelSize(currentDeckView.cardWidthRatio, board)
      const box = boxForCenterAndSize(currentDeckView.center, size, board)
      const clamped = clampTopLeft(box.left, box.top, size, board)
      if (Math.abs(clamped.left - box.left) > 0.01 || Math.abs(clamped.top - box.top) > 0.01) {
        const center = centerFromTopLeft(clamped.left, clamped.top, size, board)
        onDeckViewChangeRef.current({ ...currentDeckView, center })
      }
    }
    measure()
    window.addEventListener('resize', measure)
    // Phase 4-A — some mobile browsers fire `resize` before the rotated layout
    // has settled, which would leave Cards placed against the old board size.
    // This only acts when the board's real size differs from the last measure.
    const layer = deckLayerRef.current
    const observer =
      layer && typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            const board = liveBoardBox()
            if (board.width !== measured.width || board.height !== measured.height) measure()
          })
        : null
    if (layer) observer?.observe(layer)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [deckLoaded])

  /** Phase 4-A — the pointer that owns the gesture in progress, or `null`. Reads refs, so listeners registered once can use it. */
  function activeGesturePointerId(): number | null {
    const gesture =
      cardDragRef.current ??
      cardRotateRef.current ??
      deckResizeRef.current ??
      deckDragRef.current ??
      panRef.current ??
      pendingCardClickRef.current ??
      pendingBlankPanRef.current
    return gesture?.pointerId ?? null
  }

  /**
   * The one way an interruption (resize/rotation, focus loss, lost capture)
   * ends whatever gesture is in progress: every preview rolls back and nothing
   * is committed (§24/§29/§33/§57); selection of a Card is left alone. Phase
   * 4-A (M-01) — Deck move and resize are included; they used to survive an
   * interruption and keep following the pointer. Returns the Deck view it
   * restored, if any, since the prop itself only updates on the next render.
   */
  function cancelActiveGestures(): FormalDeckView | null {
    const activePan = panRef.current
    if (activePan) {
      onViewChangeRef.current(activePan.startView)
      setPan(null)
    }
    // A Deck press that never moved it has nothing to roll back.
    const movedDeck = deckDragRef.current?.moving ? deckDragRef.current : deckResizeRef.current
    const restoredDeckView = movedDeck?.startView ?? null
    if (restoredDeckView) onDeckViewChangeRef.current(restoredDeckView)
    if (deckDragRef.current) setDeckDrag(null)
    if (deckResizeRef.current) setDeckResize(null)
    if (pendingBlankPanRef.current) setPendingBlankPan(null)
    if (pendingCardClickRef.current) setPendingCardClick(null)
    if (cardDragRef.current) setCardDrag(null)
    if (cardRotateRef.current) setCardRotate(null)
    pendingMiddleClickRef.current = null
    rightGestureRef.current = null
    rightSuppressContextMenuRef.current = null
    return restoredDeckView
  }

  /**
   * Phase 4-A (M-02) — while one pointer is dragging, rotating, resizing or
   * panning, another finger must not operate anything else (draw, open a menu,
   * zoom, ...). A press is judged when it lands and when it lifts, so it stays
   * inert even if its click arrives after the gesture has ended.
   */
  function onSurfacePointerDownCapture(event: ReactPointerEvent<HTMLElement>): void {
    const control = controlFor(event.target)
    if (!control) return
    const finished = controlPressesRef.current.filter((press) => press.liftedAt !== null)
    const dropped = new Set(finished.slice(0, -MAX_REMEMBERED_PRESSES))
    controlPressesRef.current = [
      ...controlPressesRef.current.filter((press) => !dropped.has(press)),
      {
        control,
        pointerId: event.pointerId,
        blocked: conflictsWithGesture(event.pointerId),
        liftedAt: null,
        clicked: false,
      },
    ]
  }

  /** On `document`: a finger can lift after the control it pressed is gone. */
  useEffect(() => {
    function onPointerStart(event: PointerEvent): void {
      multiTouchRef.current = event.pointerType === 'touch' && !event.isPrimary
      if (longPressFingerRef.current?.pointerId === event.pointerId) longPressFingerRef.current = null
    }
    function onPointerEnd(event: PointerEvent): void {
      const finger = longPressFingerRef.current
      if (finger?.pointerId === event.pointerId) finger.liftedAt ??= performance.now()
      else if (finger && finger.liftedAt !== null) finger.superseded = true
      const gesturePointerId = activeGesturePointerId()
      const conflicts = gesturePointerId !== null && gesturePointerId !== event.pointerId
      for (const press of controlPressesRef.current) {
        if (press.pointerId !== event.pointerId || press.liftedAt !== null) continue
        press.liftedAt = performance.now()
        press.blocked ||= conflicts
      }
    }
    document.addEventListener('pointerdown', onPointerStart, true)
    document.addEventListener('pointerup', onPointerEnd, true)
    document.addEventListener('pointercancel', onPointerEnd, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerStart, true)
      document.removeEventListener('pointerup', onPointerEnd, true)
      document.removeEventListener('pointercancel', onPointerEnd, true)
    }
  }, [])

  /** Swallows the click of a press that was ruled out. `detail` is 0 for a keyboard activation, which has no press. */
  function onSurfaceClickCapture(event: ReactMouseEvent<HTMLElement>): void {
    if (event.detail === 0) return
    const { pointerId } = event.nativeEvent as Partial<PointerEvent>
    if (isLongPressRelease(pointerId)) {
      swallow(event)
      return
    }
    const press = pressOfClick(controlFor(event.target), pointerId)
    if (!press) return
    press.clicked = true
    if (press.blocked || conflictsWithGesture(press.pointerId)) swallow(event)
  }

  /** A double-click names no pointer, but it is always made of the last two presses: both must have been allowed. */
  function onSurfaceDoubleClickCapture(event: ReactMouseEvent<HTMLElement>): void {
    if (isLongPressRelease(undefined)) {
      swallow(event)
      return
    }
    const control = controlFor(event.target)
    const presses = controlPressesRef.current.filter((press) => press.control === control).slice(-2)
    if (presses.some((press) => press.blocked || conflictsWithGesture(press.pointerId))) swallow(event)
  }

  /** Whether a click comes from the finger that opened a menu by long press. Without a `pointerId` (see `pressOfClick`), timing decides. */
  function isLongPressRelease(pointerId: number | undefined): boolean {
    const finger = longPressFingerRef.current
    if (!finger) return false
    if (pointerId !== undefined) return finger.pointerId === pointerId
    if (finger.superseded) return false
    return finger.liftedAt === null || performance.now() - finger.liftedAt < LATE_CLICK_WINDOW_MS
  }

  function swallow(event: ReactMouseEvent<HTMLElement>): void {
    event.preventDefault()
    event.stopPropagation()
  }

  /**
   * The press a click belongs to. Current browsers put the `pointerId` on the
   * click, which settles it. Older ones (Safari before 18.2, Firefox before
   * 129) do not: there a press still held cannot have clicked yet, and among
   * those just lifted a blocked one goes first — at worst one tap is lost,
   * never an unwanted action run.
   */
  function pressOfClick(control: Element | null, pointerId: number | undefined): ControlPress | undefined {
    const presses = controlPressesRef.current.filter((press) => press.control === control)
    const waiting = presses.filter((press) => !press.clicked)
    const lifted = waiting.filter(isJustLifted)
    return (
      waiting.findLast((press) => press.pointerId === pointerId) ??
      lifted.find((press) => press.blocked) ??
      lifted[0] ??
      waiting.find((press) => press.liftedAt === null) ??
      presses.at(-1)
    )
  }

  function isJustLifted(press: ControlPress): boolean {
    return press.liftedAt !== null && performance.now() - press.liftedAt < LATE_CLICK_WINDOW_MS
  }

  /**
   * A slider moves without a click, so M-02 is checked on its changes too: a
   * finger that pressed it during a gesture stays ruled out until it lifts,
   * and so does the input a browser sends for that tap just afterwards.
   */
  function isSliderBlocked(slider: Element): boolean {
    const presses = controlPressesRef.current.filter((press) => press.control === slider)
    return presses.some(
      (press, index) =>
        (press.blocked || conflictsWithGesture(press.pointerId)) &&
        (press.liftedAt === null || (index === presses.length - 1 && !press.clicked && isJustLifted(press))),
    )
  }

  function conflictsWithGesture(pointerId: number): boolean {
    const gesturePointerId = activeGesturePointerId()
    return gesturePointerId !== null && gesturePointerId !== pointerId
  }

  function controlFor(target: EventTarget): Element | null {
    return target instanceof Element ? target.closest(PRESSABLE_SELECTOR) : null
  }

  function liveBoardBox(): PixelSize {
    const rect = deckLayerRef.current?.getBoundingClientRect()
    return { width: rect?.width ?? 0, height: rect?.height ?? 0 }
  }

  function pointOnLayer(clientX: number, clientY: number): { x: number; y: number } {
    const rect = deckLayerRef.current?.getBoundingClientRect()
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) }
  }

  /**
   * §18/§22 — Space held tracks View Pan eligibility. Held in a REF, not
   * state: nothing here needs to re-render on press/release, only read the
   * CURRENT value synchronously at the moment a gesture starts or ends.
   * Ignored only while editing text (a future Settings text field, e.g.) —
   * NOT while View is locked (§30): a locked Space press still needs to arm
   * `spaceHeldRef` so `onDeckLayerPointerDownCapture` can recognize the
   * FOLLOWING pointerdown as a locked Pan candidate and consume it (B-2
   * fix). Gating the arm itself on `viewLockedRef` here (the pre-B-2
   * behavior) left that capture-phase check unreachable whenever Space was
   * pressed while ALREADY locked, since it never got the chance to see
   * `spaceHeldRef.current === true` in the first place — the event fell
   * through to `beginDeckDrag` untouched. Consuming an already-locked Pan
   * candidate is the capture handler's job; this effect only ever tracks
   * the raw physical key state.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.code !== 'Space') return
      // Stage 8M B-1 — a focused native button/link owns this Space itself
      // (its own click-on-Space activation); see `isInteractiveKeyboardTarget`'s
      // own doc comment (just below `isEditableTarget`, above) for why.
      if (isInteractiveKeyboardTarget(event.target)) return
      event.preventDefault() // never scroll the page on Space
      spaceHeldRef.current = true
    }
    function onKeyUp(event: KeyboardEvent): void {
      if (event.code !== 'Space') return
      spaceHeldRef.current = false
      // §22 — releasing Space mid-Pan commits (View is already up to date —
      // every pointermove already called `onViewChange` directly, see
      // `onDeckLayerPointerMove` below) and ends the gesture; it does not
      // roll back. Only a `'space-left'` Pan ends this way; a `'blank-left'`
      // Pan (mouse-only Pan input correction) is entirely independent of
      // Space and must keep tracking the still-held left button regardless.
      setPan((current) => (current && current.kind === 'space-left' ? null : current))
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [])

  /** §24 — focus loss (Alt+Tab or equivalent) cancels an active Pan: rollback, never a silent commit. */
  useEffect(() => {
    function onBlur(): void {
      cancelActiveGestures()
      spaceHeldRef.current = false
    }
    // Phase 4-A (M-01) — switching apps on a phone hides the page, not always with a `blur`.
    function onVisibilityChange(): void {
      if (document.visibilityState === 'hidden') onBlur()
    }
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  /**
   * Phase 4-A (M-01) — capture taken away mid-gesture (the captured element
   * was removed, or the browser reassigned the pointer) means the matching
   * `pointerup` may never arrive, so the gesture is rolled back here. After an
   * ordinary release the gesture has already ended and this finds nothing.
   * On `document`, because that is where the event goes when the captured
   * element is no longer in the page.
   */
  useEffect(() => {
    function onLostPointerCapture(event: PointerEvent): void {
      const owner = captureOwnerRef.current
      if (owner?.pointerId === event.pointerId) {
        if (owner.element.hasPointerCapture?.(event.pointerId)) return // handed over, not lost
        captureOwnerRef.current = null
      }
      if (activeGesturePointerId() === event.pointerId) cancelActiveGestures()
    }
    document.addEventListener('lostpointercapture', onLostPointerCapture)
    return () => document.removeEventListener('lostpointercapture', onLostPointerCapture)
  }, [])

  /**
   * Hands-on Follow-up §12-§21 — Card-drag auto-pan. Runs only while a Card
   * drag is active (§13: Card Move only — never rotation/flip/Deck drag/
   * Deck resize/blank Pan/Space Pan; none of those touch this effect).
   * `requestAnimationFrame`, not `pointermove`, drives it — holding the
   * pointer stationary at the viewport edge must keep panning (§17/AP-7),
   * which a pointermove-only design could never do. Reads everything live
   * through refs (`viewRef`/`deckViewRef`/`cardDragPointerScreenRef`/
   * `cardDragRef`) so this effect never needs re-registering mid-drag — it
   * only (re)starts on the false->true transition of `cardDrag !== null`.
   * Its own cleanup cancels the pending frame the INSTANT `cardDrag`
   * becomes null, which every existing cancel path (commit, pointercancel,
   * blur, resize) already triggers — no separate cancel wiring needed here
   * (§21): an orphan `requestAnimationFrame` is structurally impossible,
   * since the loop only ever re-schedules itself from inside `tick`, never
   * from outside, and the effect cleanup unconditionally cancels whatever
   * frame is currently pending.
   */
  useEffect(() => {
    if (!cardDrag) return
    let frameId = 0
    function tick(): void {
      const activeDrag = cardDragRef.current
      const pointer = cardDragPointerScreenRef.current
      // Hands-on Follow-up 2 §41-§43/VL-15/VL-16 — View Lock's whole point is
      // that View never moves without the user explicitly asking (Fit): a
      // Card reaching the viewport edge auto-panning the camera anyway would
      // silently break that promise. The Card drag ITSELF stays completely
      // unaffected (its own `pointermove` handler keeps tracking the pointer
      // regardless) — only THIS effect's camera nudge is skipped, and the
      // loop keeps re-scheduling itself so it resumes instantly if Lock is
      // toggled off mid-drag, with no need to re-arm anything.
      if (activeDrag && pointer && !viewLockedRef.current && !viewLockOnRef.current) {
        const board = liveBoardBox()
        const currentView = viewRef.current
        const nextView = autoPanStep(currentView, board, pointer, autoPanScale(board, touchLayoutRef.current))
        if (nextView !== currentView) {
          onViewChangeRef.current(nextView)
          // §18 — grab continuity: recompute the Card's preview from the
          // pointer's SAME screen position against the NEW camera, so the
          // Card never drifts out from under the pointer as the camera
          // moves. `cardPixelSize` is recomputed fresh (not the render
          // closure's own copy) purely to match this file's established
          // no-stale-closure discipline for anything read inside a
          // registered-once callback — Deck size/ratio cannot actually
          // change mid-drag (gesture exclusivity), so this is defensive,
          // not a fix for an observed staleness bug.
          const freshCardPixelSize = deriveCardPixelSize(deckViewRef.current.cardWidthRatio, board)
          const pointerBoard = screenToBoard(pointer, nextView, board)
          const candidateLeft = pointerBoard.x - activeDrag.grabOffset.x
          const candidateTop = pointerBoard.y - activeDrag.grabOffset.y
          const clamped = clampTopLeft(candidateLeft, candidateTop, freshCardPixelSize, board)
          const rotationSafe = clampRotatedVisualTopLeft(
            activeDrag.rotation,
            clamped.left,
            clamped.top,
            freshCardPixelSize,
            board,
          )
          const previewCenter = centerFromTopLeft(rotationSafe.left, rotationSafe.top, freshCardPixelSize, board)
          setCardDrag({ ...activeDrag, previewCenter })
        }
      }
      frameId = requestAnimationFrame(tick)
    }
    frameId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frameId)
    // `cardDrag`'s own field CHANGES (grabOffset/previewCenter/etc.) must
    // never re-trigger this effect — only the null <-> non-null transition
    // matters, since `tick` reads the LATEST `cardDrag` via `cardDragRef`
    // on every frame regardless.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardDrag !== null])

  /**
   * Hands-on follow-up 2 (§13-17) — Ctrl+wheel browser-zoom suppression is
   * now GLOBAL (`document`, not the Deck layer): hands-on testing found
   * that clicking the black page area outside the board once, then
   * Ctrl+wheel, still triggered Chrome's own page zoom — a wheel event whose
   * target lies outside `.formal-deck-loaded` never reached the OLD
   * per-element listener at all. While `FormalPlaySurface` is mounted, ANY
   * Ctrl+wheel anywhere on the page has its default prevented; View Zoom
   * ITSELF still only runs when the pointer is additionally over the board
   * and View is unlocked — a single listener (not two) so Zoom is never
   * double-applied. A native listener (not React's `onWheel`) is required:
   * React attaches `wheel` as a PASSIVE DOM listener by default, so
   * `preventDefault()` inside a React handler is silently ignored. `[]` deps
   * — registered once for this component's whole lifetime (removed on
   * unmount, e.g. switching to Developer Mode — §17), reading everything
   * live via refs so it never needs to be re-registered.
   */
  useEffect(() => {
    function onWheel(event: WheelEvent): void {
      if (!event.ctrlKey) return // never consumed — leave it for the browser / a future gesture.
      event.preventDefault() // suppress the browser's own page zoom everywhere on the page while Formal Play is mounted.
      if (!deckSurfaceActiveRef.current) return
      const rect = boardSectionRef.current?.getBoundingClientRect()
      if (!rect) return
      const insideBoard =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      if (!insideBoard) return
      if (viewLockedRef.current || viewLockOnRef.current) return
      const board = liveBoardBox()
      const pointer = pointOnLayer(event.clientX, event.clientY)
      const deltaY = event.deltaY
      // Hands-on fix — functional update: a rapid wheel burst (trackpads
      // especially) can dispatch several `wheel` events within the SAME
      // synchronous tick, before React flushes the FIRST one's re-render.
      // Reading `viewRef.current` here (a plain value call) would let every
      // event in that burst compute its candidate from the SAME stale zoom,
      // losing all but the last. The functional form's `current` is
      // guaranteed correctly sequenced — each queued update sees the
      // PREVIOUS one's result — even across same-tick calls.
      onViewChangeRef.current((current) => anchoredZoom(current, board, pointer, wheelZoomCandidate(current.zoom, deltaY)))
    }
    document.addEventListener('wheel', onWheel, { passive: false })
    return () => document.removeEventListener('wheel', onWheel)
  }, [])

  /**
   * B-2 — a blank click inside the Deck layer clears selection. "Blank" means
   * the pointer's target isn't the Deck, its resize handle, or an actual
   * Board Card — checked structurally via `closest()`, not by comparing
   * `event.target` to `event.currentTarget` (a real click can land on
   * `.formal-board-cards`, the absolutely-positioned wrapper that covers the
   * whole layer, even where there is no card — that wrapper itself is never
   * "interactive").
   */
  function onBackgroundPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    // §7 modal lock — Deck Browse/Settings fully cover the board visually,
    // but that alone doesn't stop a bubbled event in a test/automation
    // context, so every Play-input handler this stage touches also guards
    // explicitly.
    if (modalLocked) return
    if (event.target instanceof Element && event.target.closest(FORMAL_DECK_LAYER_INTERACTIVE_SELECTOR)) {
      return
    }
    // Hands-on fix — a blank LEFT pointerdown must suppress the browser's
    // own default "may start a native text/image selection or drag" action
    // immediately, exactly like every other Play-input handler in this file
    // (`beginDeckDrag`, the Pan capture handler, etc.) already does on ITS
    // OWN pointerdown. Blank-board Pan below deliberately never calls this
    // on the initial pointerdown for its own click-vs-drag threshold logic —
    // but the browser's native drag-select still needs to be stopped HERE,
    // at the pointerdown, or it silently begins regardless of what this
    // component's own state does afterward (confirmed hands-on: the
    // background image showed a native blue selection/drag highlight during
    // a blank-board drag, since nothing had ever prevented it from
    // starting). Harmless either way: the deselect/dismiss below and the
    // click-vs-drag threshold logic in `onDeckLayerPointerMove` are both
    // driven entirely by this component's own state, never by native
    // browser events, so this has no effect on either.
    if (event.button === 0) event.preventDefault()
    if (deckView.selected) onDeckViewChange({ ...deckView, selected: false })
    // Stage 8G §6 — a blank click also deselects the Board Card selection,
    // matching the existing Deck-deselect contract immediately above.
    if (selectedBoardCardId !== null) setSelectedBoardCardId(null)
    // §18 — a blank click also closes any open Card/Deck menu or the
    // Return-All confirmation. The menu/dialog elements themselves stop this
    // event from bubbling this far, so reaching here always means "blank".
    setContextMenu(null)
    // Mouse-only Pan input correction (§2-6) — a genuinely blank left
    // pointerdown is ALSO a Pan candidate, mouse-only, no Space required.
    // Armed here, not consumed: no `preventDefault`/`stopPropagation`, so
    // the deselect/dismiss above (an ordinary click) is completely
    // unaffected either way — this only ever turns into an actual Pan if
    // the pointer moves past a small threshold (checked in the move
    // handler), so a simple click is never swallowed into a Pan. `viewLocked`
    // (broader than this function's own `modalLocked` guard above — e.g.
    // Import confirm/pending, Return-All/Browse confirm) blocks arming
    // entirely, matching every other View entry point (§11). Hands-on
    // Follow-up 2 §4/§9 — the user-facing View Lock toggle (`viewLockOn`)
    // blocks it the same way.
    if (event.button === 0 && !viewLocked && !viewLockOn && !pan && !pendingBlankPan) {
      setPendingBlankPan({
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
      })
    }
  }

  /**
   * `setPointerCapture` can throw (`NotFoundError`) if the browser has no
   * active pointer with this id — e.g. it was already released between the
   * gesture starting and this call. Best-effort only: the move/up handlers
   * below work fine without capture, just without the "still tracks outside
   * the element's own bounds" guarantee it gives real pointer input.
   */
  function tryCapturePointer(target: Element, pointerId: number): void {
    try {
      target.setPointerCapture?.(pointerId)
      captureOwnerRef.current = { pointerId, element: target }
    } catch {
      // best-effort — see above.
    }
  }

  /**
   * §18/§34/§35 — View Pan takes priority over Deck/Card drag whenever Space
   * is held, REGARDLESS of what the pointer landed on (Deck, a Board Card,
   * or blank board). This is a CAPTURE-phase handler on the same layer
   * `beginDeckDrag`/Board-Card handlers are attached to (bubble-phase): a
   * capture-phase `stopPropagation()` here stops the event before it ever
   * reaches those descendant bubble handlers, so a gesture that starts as
   * Pan can never also start a Deck drag on the same pointerdown — and,
   * conversely, once EITHER gesture has already started, a later Space
   * press/release cannot retroactively change which one is active, since
   * this only ever runs at a genuinely NEW `pointerdown`.
   */
  function onDeckLayerPointerDownCapture(event: ReactPointerEvent<HTMLDivElement>): void {
    // Mouse-only Pan input correction — middle-button removed as a Pan
    // candidate here (State/Event v0.2 reserves Card + middle-drag for a
    // future flip-preview gesture; Stage 8F must never consume middle input
    // at all, on the Deck, a Card, or blank board — see the new blank-board
    // left-drag path in `onBackgroundPointerDown`/`onDeckLayerPointerMove`
    // instead, which is where mouse-only Pan now lives). Space+left is
    // unchanged: still an immediate Pan candidate, still wins over Deck/
    // Card/context/Draw regardless of what it lands on.
    // Phase 4-A — a second finger landing while the first one is mid-gesture
    // must not replace that gesture (it would drop the first Card's move or
    // start a Pan under it). Mouse and pen pointers are always primary.
    if (
      event.pointerType === 'touch' &&
      !event.isPrimary &&
      (pendingCardClick || cardDrag || cardRotate || pan || pendingBlankPan || deckDrag || deckResize)
    ) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (!spaceHeldRef.current) return
    if (event.button !== 0) return
    // B-2 fix — this input is a Pan CANDIDATE regardless of whether View is
    // currently locked. Locked previously just returned here without
    // consuming the event, so it kept bubbling to `beginDeckDrag`/a Board
    // Card's own handlers — a Pan candidate silently turning into a
    // Deck/Card gesture instead. A locked Pan candidate must be a no-op,
    // never a fallback to a different gesture: consume it here (same
    // capture-phase stopPropagation Pan itself uses) and drop it without
    // starting Pan either. Hands-on Follow-up 2 §4/§9/§42 — `viewLockOn`
    // (the user-facing toggle) gets the exact same treatment: Space+left
    // must be consumed and dropped, never fall through to a Card/Deck
    // gesture underneath it.
    if (viewLocked || viewLockOn) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (pan) return
    event.preventDefault()
    event.stopPropagation()
    tryCapturePointer(event.currentTarget, event.pointerId)
    setPan({
      pointerId: event.pointerId,
      kind: 'space-left',
      startPointerScreen: pointOnLayer(event.clientX, event.clientY),
      startView: view,
      outside: false,
    })
  }

  function beginDeckDrag(event: ReactPointerEvent<HTMLDivElement>): void {
    if (modalLocked) return
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const board = liveBoardBox()
    // Stage 8F — the Deck's own position/size math (`rect`, `deckView.center`)
    // is all in BOARD-LOGICAL pixels, but `pointOnLayer` reports raw screen
    // pixels relative to the untransformed layer. Under zoom/pan those differ
    // (the Deck renders through `.formal-view-transform`), so the pointer must
    // go through `screenToBoard` before it's compared against `rect` — the
    // same reason Pan divides its screen delta by zoom (§21).
    const pointer = screenToBoard(pointOnLayer(event.clientX, event.clientY), view, board)
    // Grab offset is measured against the RENDERED box — what the user
    // actually sees and clicked.
    const size = deriveCardPixelSize(deckView.cardWidthRatio, board)
    const rect = boxForCenterAndSize(deckView.center, size, board)
    tryCapturePointer(event.currentTarget, event.pointerId)
    setDeckDrag({
      pointerId: event.pointerId,
      grabOffset: { x: pointer.x - rect.left, y: pointer.y - rect.top },
      startView: deckView,
      moving: false,
      longPress: canLongPress(event, touchLayout),
      startClientX: event.clientX,
      startClientY: event.clientY,
    })
    if (!deckView.selected) onDeckViewChange({ ...deckView, selected: true })
  }

  /**
   * The resize handle sits top-right, so the gesture anchors the OPPOSITE
   * corner (bottom-left): that corner never moves, while dragging right
   * grows the box outward to the right and upward (height follows width at
   * the fixed 63:88 ratio) — never a center-anchored resize, which would
   * move a corner the user isn't holding.
   */
  function beginDeckResize(event: ReactPointerEvent<HTMLButtonElement>): void {
    if (modalLocked) return
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const board = liveBoardBox()
    const size = deriveCardPixelSize(deckView.cardWidthRatio, board)
    const rect = boxForCenterAndSize(deckView.center, size, board)
    tryCapturePointer(event.currentTarget, event.pointerId)
    setDeckResize({
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startWidth: rect.width,
      startView: deckView,
      anchorLeft: rect.left,
      anchorBottom: rect.top + rect.height,
    })
  }

  /**
   * §20/§21 — "grab and move": dragging the board right must move it right
   * on screen, which means the CAMERA (the board point centered under the
   * viewport) moves the opposite way (left) by the same LOGICAL amount —
   * screen delta divided by zoom, never the raw pixel delta, so a 2x-zoomed
   * board pans at half the on-screen drag speed. Shared by the active-Pan
   * move branch and the pending-blank-Pan promotion (mouse-only Pan input
   * correction) so the math is never duplicated.
   */
  function panCameraForDelta(startView: FormalView, startPointerScreen: BoardPoint, currentPointerScreen: BoardPoint, board: PixelSize): NormalizedPoint {
    const deltaLogicalX = (currentPointerScreen.x - startPointerScreen.x) / view.zoom
    const deltaLogicalY = (currentPointerScreen.y - startPointerScreen.y) / view.zoom
    const startCameraPixel = {
      x: startView.camera.x * board.width,
      y: startView.camera.y * board.height,
    }
    const nextCameraPixel = {
      x: startCameraPixel.x - deltaLogicalX,
      y: startCameraPixel.y - deltaLogicalY,
    }
    // Hands-on follow-up 2 — the camera hard bound is a View-wide invariant,
    // not a Pan-only clamp, but Pan still applies it HERE (its own camera-
    // producing step) same as every other operation applies it at its own —
    // so a Pan that starts from a camera a since-removed contract left out
    // of `[0,1]` snaps back into range on this very first move, instead of
    // drifting further out or producing an unreachable "stuck" gesture.
    return board.width > 0 && board.height > 0
      ? clampViewCamera({ x: nextCameraPixel.x / board.width, y: nextCameraPixel.y / board.height })
      : startView.camera
  }

  /**
   * Stage 8G B-1 fix, reshaped by the Follow-up 6 Limited Blocking Fix (B-1)
   * — the render rect a given Board Card has RIGHT NOW, before any active
   * gesture's own preview is applied: Core's own `card.position` is the
   * single authoritative source, projected via `developerPositionToFormalCenter`
   * once the Card has moved away from its own Draw-assigned value (from
   * EITHER surface); otherwise the existing deterministic cascade, unchanged
   * (`initialDrawStepFor` above is the ONE explicit fallback condition — see
   * the QA Blocking Fix report §6). No longer takes the Card's own CURRENT
   * Active Spawn Stack index as a parameter at all — `initialDrawStepFor`
   * self-determines which step (if any) the Card's OWN real position still
   * matches, which is what keeps an unmoved Card rendering through the same
   * precise formula regardless of unrelated holes reshuffling its bookkeeping
   * index elsewhere. Shared by drag-promotion and rotate-start, both of
   * which need "where is this Card actually rendered at this instant."
   */
  function currentCardRect(position: Point, rotation: CardRotation, board: PixelSize): PixelRect {
    const initialStep = initialDrawStepFor(position, deckRect, cardPixelSize, board)
    if (initialStep !== null) {
      return boardCardRenderRect(initialStep, deckRect, cardPixelSize, board, rotation)
    }
    return boardCardRectFromCenter(developerPositionToFormalCenter(position), cardPixelSize, board, rotation)
  }

  /**
   * Hands-on Follow-up 5 §16-§18, still shared by the Rotation Handle's own
   * pointerdown (`beginCardRotate` below) and Follow-up 6's Right Drag
   * promotion (`onDeckLayerPointerMove`'s `rightGestureRef` branch):
   * captures the Card's current center, starting pointer angle, and
   * starting rotation into `cardRotate` — literally the SAME state a
   * handle-drag already drives, not a parallel-but-equivalent copy (§18/§20
   * of the earlier requests: "同じ意味なのに別ロジックを2本持たない" taken as
   * literally as possible). Middle click no longer calls this at all
   * (Hands-on Follow-up 6 §29 — Middle is Click-Flip only now); Right Drag
   * calls it exactly once, at the moment its own click/drag threshold is
   * crossed, passing the CURRENT (already-past-threshold) pointer position
   * rather than the original pointerdown point — unlike a Move's grab-offset
   * anchoring, a freshly-promoted rotation's preview should start at
   * IDENTITY exactly where the drag activates, not silently "spend" the
   * threshold-crossing pixels as pre-baked rotation the user never asked
   * for.
   */
  function beginRotationGesture(instanceId: InstanceId, pointerId: number, clientX: number, clientY: number): void {
    const card = table.boardCards[instanceId]
    if (!card) return
    const board = liveBoardBox()
    const rect = currentCardRect(card.position, card.rotation, board)
    const centerBoard: BoardPoint = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    const pointer = screenToBoard(pointOnLayer(clientX, clientY), view, board)
    setCardRotate({
      pointerId,
      instanceId,
      centerBoard,
      startRotation: card.rotation,
      startPointerAngleDeg: angleDegrees(centerBoard, pointer),
      previewAngleDeg: card.rotation,
    })
  }

  /**
   * §10-§13/§45, retargeted by Hands-on Follow-up 6 §3-§29 — Board Card
   * pointerdown: selection is applied immediately (mirroring
   * `beginDeckDrag`'s own immediate `selected: true`), then the SAME
   * gesture is armed as a click/drag candidate (§8 of the earlier request).
   * Branches on button:
   *
   * - left arms a Move candidate, exactly as always.
   * - middle (§7-§13) arms a Click-Flip candidate — a discrete click, never
   *   a drag gesture of its own any more (§29 removed the old middle-drag
   *   Rotate entirely); the commit decision happens once, at release, in
   *   `onDeckLayerPointerUp`.
   * - right (§14-§27) arms a Context-menu candidate (`rightGestureRef`,
   *   `mode` implicit — its mere presence means "pending"): deliberately NO
   *   `preventDefault`/`stopPropagation` here, so a lone right-click's
   *   native `onContextMenu` fires completely normally if the gesture never
   *   promotes. `onDeckLayerPointerMove` promotes it to a real Rotate the
   *   instant the click/drag threshold is crossed.
   *
   * Left+Right Chord Flip no longer exists (Hands-on Follow-up 6 §4-§6 —
   * removed outright: real second-mouse-button handling was fighting the
   * browser's own context-menu contract for more cost than the gesture was
   * worth). Face Flip lives on middle click now; Rotate lives on right drag
   * (and the Handle, unchanged).
   */
  function onCardPointerDown(event: ReactPointerEvent<HTMLDivElement>, instanceId: InstanceId): void {
    if (viewLocked) return
    const card = table.boardCards[instanceId]
    if (!card) return
    if (event.button === 0) {
      event.preventDefault()
      event.stopPropagation()
      setContextMenu(null)
      if (selectedBoardCardId !== instanceId) setSelectedBoardCardId(instanceId)
      // Hands-on Follow-up 2 §10-§16/§44 — MRU now bumps at the SAME moment
      // selection does: pointerdown, covering a plain click and a drag-start
      // identically (§15 — one consistent contract for both paths, not two).
      // Dispatched unconditionally; Core's own `bringBoardCardToFront` is a
      // NO_STATE_CHANGE no-op when this Card is already frontmost (§44), so
      // an already-front Card's repeated clicks never touch session state.
      // Never dispatched again at drop (§12/§16/MRU-6) — `moveBoardCard`'s
      // OWN pre-existing MRU bump on a genuine position commit is untouched
      // and unrelated to this call.
      run({ type: 'bringBoardCardToFront', instanceId })
      tryCapturePointer(event.currentTarget, event.pointerId)
      setPendingCardClick({
        pointerId: event.pointerId,
        instanceId,
        longPress: canLongPress(event, touchLayout),
        startClientX: event.clientX,
        startClientY: event.clientY,
      })
      return
    }
    if (event.button === 1) {
      // Hands-on Follow-up 6 §7-§13 — Middle Click Face Flip: a discrete
      // click, so this only ARMS the candidate; the commit (or not) happens
      // once, at release. §11 — MRU follows the same down-time contract
      // left-click uses, same as every other Card-interacting button.
      event.preventDefault()
      event.stopPropagation()
      setContextMenu(null)
      if (selectedBoardCardId !== instanceId) setSelectedBoardCardId(instanceId)
      run({ type: 'bringBoardCardToFront', instanceId })
      tryCapturePointer(event.currentTarget, event.pointerId)
      pendingMiddleClickRef.current = {
        pointerId: event.pointerId,
        instanceId,
        startClientX: event.clientX,
        startClientY: event.clientY,
      }
      return
    }
    if (event.button === 2) {
      // Hands-on Follow-up 6 §14-§27 — right arms a Context-menu candidate;
      // deliberately no `preventDefault`/`stopPropagation` here (§17/§23) —
      // a lone right-click's native `onContextMenu` must fire completely
      // normally if this never promotes to a Rotate. §62 — right never
      // touches selection/MRU at all, matching the Rotation Handle's own
      // pointerdown (it only ever works on an already-selected Card).
      tryCapturePointer(event.currentTarget, event.pointerId)
      rightCycleIdRef.current += 1
      rightGestureRef.current = {
        pointerId: event.pointerId,
        instanceId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        cycleId: rightCycleIdRef.current,
      }
    }
  }

  /**
   * Main Stage 8H §5 — Card Detail's own open trigger, wired to the browser's
   * NATIVE `dblclick` (via React's `onDoubleClick`) on the same outer
   * `.formal-board-card` element `onPointerDown`/`onContextMenu` already
   * live on — the same reuse the Deck Browse card list's own
   * `onDoubleClick={() => enlargeBrowseCard(instanceId)}` already established
   * elsewhere in this file, rather than a new timer-based double-click
   * detector (§5 of the request explicitly asks for native `dblclick` first,
   * and forbids unnecessary complexity). Native `dblclick` only ever fires
   * for the PRIMARY (left) button in every real browser, but `event.button`
   * is still checked explicitly (defensive, matching this file's own
   * established style of guarding every handler regardless of what the
   * browser is expected to do) — §4: middle/right are never Detail triggers.
   *
   * §4's OWN drag guard, corrected by the Blocking B-1 fix — `justMovedForDetailRef`
   * (armed at the exact moment a Card Drag gesture ENDS, below in
   * `onDeckLayerPointerUp`, regardless of whether it displaced the Card —
   * see that ref's own doc comment for why a no-op-position drag is JUST as
   * much at risk here — and disarmed by its own `setTimeout` after
   * `DETAIL_SUPPRESS_AFTER_MOVE_MS` — a plain reference check here, never a
   * wall-clock read, since a scheduled self-clearing ref reads exactly as
   * "am I still within the window" with no timestamp math needed): a Card
   * that calls `setPointerCapture` on its own `pointerdown` has its later
   * compatibility `mouseup`/`click` RETARGETED to itself by the Pointer
   * Events spec even if the drag released far away (or right back where it
   * started) — so a real drag's own release can still count as the
   * FIRST of a browser-perceived double-click pair with a following, wholly
   * unrelated click. This is the ONLY additional state this feature needs
   * beyond the native event itself; it is a short suppression window, not a
   * replacement double-click detector.
   */
  function openCardDetail(event: ReactMouseEvent<HTMLDivElement>, instanceId: InstanceId): void {
    if (event.button !== 0) return
    if (viewLocked) return
    if (justMovedForDetailRef.current === instanceId) {
      justMovedForDetailRef.current = null
      return
    }
    if (!Object.hasOwn(table.boardCards, instanceId)) return
    setCardDetail(instanceId)
  }

  /**
   * §12 — the explicit close-button path; Escape's own effect above already
   * handles the other required close trigger. §14 — selection is
   * deliberately left untouched, matching `closeBrowseEnlarge`'s own
   * contract elsewhere in this file.
   */
  function closeCardDetail(): void {
    setCardDetail(null)
  }

  /**
   * §21-§28 — the rotation-handle pointerdown. Only reacts to the left
   * button; any other button is left alone (no `preventDefault`/
   * `stopPropagation`) so it bubbles to `onCardPointerDown` on the outer
   * `.formal-board-card` untouched — a middle-button press landing on the
   * handle still starts an ordinary Click-Flip candidate, and a right-button
   * press still starts an ordinary Context-menu candidate, exactly as if
   * either had landed on the Card body (§43 concern of the earlier request:
   * the handle sits ON the Card, so this must not create a dead zone).
   */
  function beginCardRotate(event: ReactPointerEvent<HTMLButtonElement>, instanceId: InstanceId): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    if (viewLocked) return
    const card = table.boardCards[instanceId]
    if (!card) return
    setContextMenu(null)
    tryCapturePointer(event.currentTarget, event.pointerId)
    beginRotationGesture(instanceId, event.pointerId, event.clientX, event.clientY)
  }

  function onDeckLayerPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (cardDrag && event.pointerId === cardDrag.pointerId) {
      const board = liveBoardBox()
      // §17/§20 — no "outside" pause unlike Pan: the clamp pipeline below
      // already keeps the Card's VISUAL on-board regardless of how far past
      // the edge the pointer itself strays, and capture keeps tracking it.
      const screenPoint = pointOnLayer(event.clientX, event.clientY)
      cardDragPointerScreenRef.current = screenPoint // Hands-on Follow-up — auto-pan reads this every frame.
      const pointer = screenToBoard(screenPoint, view, board)
      const candidateLeft = pointer.x - cardDrag.grabOffset.x
      const candidateTop = pointer.y - cardDrag.grabOffset.y
      const clamped = clampTopLeft(candidateLeft, candidateTop, cardPixelSize, board)
      const rotationSafe = clampRotatedVisualTopLeft(cardDrag.rotation, clamped.left, clamped.top, cardPixelSize, board)
      const previewCenter = centerFromTopLeft(rotationSafe.left, rotationSafe.top, cardPixelSize, board)
      setCardDrag({ ...cardDrag, previewCenter })
      return
    }
    if (cardRotate && event.pointerId === cardRotate.pointerId) {
      const board = liveBoardBox()
      const pointer = screenToBoard(pointOnLayer(event.clientX, event.clientY), view, board)
      const currentAngleDeg = angleDegrees(cardRotate.centerBoard, pointer)
      const previewAngleDeg = cardRotate.startRotation + (currentAngleDeg - cardRotate.startPointerAngleDeg)
      setCardRotate({ ...cardRotate, previewAngleDeg })
      return
    }
    // Hands-on Follow-up 6 §14-§20 — Right Drag promotion: checked BEFORE
    // `pendingCardClick` (order doesn't actually matter between these two —
    // they key off different refs entirely — but this keeps every Card
    // gesture's pending→promoted pairing visually adjacent). A pending
    // right-button candidate promotes to a Rotate the instant the SAME
    // click/drag threshold every other gesture in this file already shares
    // is crossed (§16 — "既存drag threshold helperが使えるなら共用").
    if (rightGestureRef.current && event.pointerId === rightGestureRef.current.pointerId) {
      const pending = rightGestureRef.current
      const dx = event.clientX - pending.startClientX
      const dy = event.clientY - pending.startClientY
      if (Math.hypot(dx, dy) < CARD_CLICK_DRAG_THRESHOLD_PX) return
      // §22/§24 — promoted: this press cycle's native `contextmenu` (which
      // still fires after `pointerup` on most platforms even though the
      // gesture became a drag) must never open a menu. Recorded against
      // THIS candidate's own `cycleId` — never a scattered clear — so a
      // LATER, unrelated right-click on the same Card can't inherit it
      // (RR-13/RR-14, mirroring the Same-Card Context Suppression fix).
      rightSuppressContextMenuRef.current = { instanceId: pending.instanceId, cycleId: pending.cycleId }
      rightGestureRef.current = null
      // §20 — anchored to the CURRENT (post-threshold) pointer position, not
      // the original pointerdown point: the preview always starts at
      // identity (`previewAngleDeg = card.rotation`), so anchoring here
      // means the rotation begins exactly at zero-delta right where the
      // gesture activates, rather than silently pre-baking the
      // threshold-crossing pixels as rotation the user never asked for.
      beginRotationGesture(pending.instanceId, pending.pointerId, event.clientX, event.clientY)
      return
    }
    if (pendingCardClick && event.pointerId === pendingCardClick.pointerId) {
      const dx = event.clientX - pendingCardClick.startClientX
      const dy = event.clientY - pendingCardClick.startClientY
      if (Math.hypot(dx, dy) < dragThresholdFor(event, CARD_CLICK_DRAG_THRESHOLD_PX)) return
      cancelLongPress()
      // §8/§10 — threshold exceeded: promote to a real drag. The grab offset
      // must be anchored to the ORIGINAL pointerdown point (`pendingCardClick.
      // startClientX/Y`), never this move event's already-moved point — using
      // the current point here would make `pointer - (pointer - rect.left)`
      // collapse back to `rect.left` by construction, silently discarding
      // every drag's very first frame of movement. This move's own delta is
      // then applied against that correctly-anchored offset (no dead frame),
      // same pattern the blank-Pan promotion below already uses.
      const card = table.boardCards[pendingCardClick.instanceId]
      if (!card) {
        setPendingCardClick(null)
        return
      }
      const board = liveBoardBox()
      const startRect = currentCardRect(card.position, card.rotation, board)
      const startPointer = screenToBoard(
        pointOnLayer(pendingCardClick.startClientX, pendingCardClick.startClientY),
        view,
        board,
      )
      const grabOffset = { x: startPointer.x - startRect.left, y: startPointer.y - startRect.top }
      const startCenter = centerFromTopLeft(startRect.left, startRect.top, cardPixelSize, board)
      setPendingCardClick(null)
      const currentScreenPoint = pointOnLayer(event.clientX, event.clientY)
      cardDragPointerScreenRef.current = currentScreenPoint // Hands-on Follow-up — seed auto-pan's ref at promotion.
      const currentPointer = screenToBoard(currentScreenPoint, view, board)
      const candidateLeft = currentPointer.x - grabOffset.x
      const candidateTop = currentPointer.y - grabOffset.y
      const clamped = clampTopLeft(candidateLeft, candidateTop, cardPixelSize, board)
      const rotationSafe = clampRotatedVisualTopLeft(card.rotation, clamped.left, clamped.top, cardPixelSize, board)
      const previewCenter = centerFromTopLeft(rotationSafe.left, rotationSafe.top, cardPixelSize, board)
      setCardDrag({
        pointerId: pendingCardClick.pointerId,
        instanceId: pendingCardClick.instanceId,
        rotation: card.rotation,
        grabOffset,
        startCenter,
        previewCenter,
      })
      return
    }
    if (pan && event.pointerId === pan.pointerId) {
      const board = liveBoardBox()
      const pointer = pointOnLayer(event.clientX, event.clientY)
      // §23 — outside the board layer: pause camera updates but keep
      // tracking the gesture (same pointerId, same capture) so returning
      // inside resumes it rather than needing a new pointer down.
      const withinLayer = pointer.x >= 0 && pointer.x <= board.width && pointer.y >= 0 && pointer.y <= board.height
      if (!withinLayer) {
        if (!pan.outside) setPan({ ...pan, outside: true })
        return
      }
      if (pan.outside) setPan({ ...pan, outside: false })
      const camera = panCameraForDelta(pan.startView, pan.startPointerScreen, pointer, board)
      onViewChange((current) => ({ ...current, camera }))
      return
    }
    if (pendingBlankPan && event.pointerId === pendingBlankPan.pointerId) {
      // Mouse-only Pan input correction (§4/§6/§7) — still just a potential
      // click until the pointer has moved far enough; a plain blank click
      // (deselect, already applied on pointerdown) must never be swallowed
      // into an accidental Pan.
      const dx = event.clientX - pendingBlankPan.startClientX
      const dy = event.clientY - pendingBlankPan.startClientY
      if (Math.hypot(dx, dy) < dragThresholdFor(event, BLANK_PAN_DRAG_THRESHOLD_PX)) return
      // Threshold exceeded — promote to a real Pan, gesture kind fixed at
      // 'blank-left' from here on (never transforms into anything else),
      // and apply THIS move's own delta immediately so there's no dead
      // frame between crossing the threshold and the camera responding.
      const board = liveBoardBox()
      const startPointerScreen = pointOnLayer(pendingBlankPan.startClientX, pendingBlankPan.startClientY)
      const startView = view
      setPendingBlankPan(null)
      tryCapturePointer(event.currentTarget, event.pointerId)
      setPan({
        pointerId: pendingBlankPan.pointerId,
        kind: 'blank-left',
        startPointerScreen,
        startView,
        outside: false,
      })
      const pointer = pointOnLayer(event.clientX, event.clientY)
      const camera = panCameraForDelta(startView, startPointerScreen, pointer, board)
      onViewChange((current) => ({ ...current, camera }))
      return
    }
    if (deckDrag && event.pointerId === deckDrag.pointerId) {
      if (!deckDrag.moving) {
        const distance = Math.hypot(event.clientX - deckDrag.startClientX, event.clientY - deckDrag.startClientY)
        if (distance < dragThresholdFor(event, 0)) return
        cancelLongPress()
        setDeckDrag({ ...deckDrag, moving: true })
      }
      const board = liveBoardBox()
      const size = deriveCardPixelSize(deckView.cardWidthRatio, board)
      // Stage 8F — same board-logical conversion as `beginDeckDrag`: the
      // grab offset was captured in board-logical space, so the live pointer
      // must be converted the same way for the two to stay comparable.
      const pointer = screenToBoard(pointOnLayer(event.clientX, event.clientY), view, board)
      const candidateLeft = pointer.x - deckDrag.grabOffset.x
      const candidateTop = pointer.y - deckDrag.grabOffset.y
      const clamped = clampTopLeft(candidateLeft, candidateTop, size, board)
      const center = centerFromTopLeft(clamped.left, clamped.top, size, board)
      onDeckViewChange({ ...deckView, center, selected: true })
      return
    }
    if (deckResize && event.pointerId === deckResize.pointerId) {
      const board = liveBoardBox()
      // Stage 8F — `startWidth`/`anchorLeft`/`anchorBottom` are board-logical
      // pixels, but the raw client-pixel drag delta only equals a logical
      // delta at zoom 1. Dividing by zoom converts it, exactly like Pan's own
      // screen-delta/zoom conversion (§21) — a plain division suffices here
      // (no translation term to cancel) since only the delta is needed, not
      // an absolute point.
      const desiredWidth = deckResize.startWidth + (event.clientX - deckResize.startClientX) / view.zoom
      // Phase 4-A — a phone's Deck is normally narrower than the 63px gesture
      // minimum, so merely touching the handle would snap it larger with no
      // way back. There the default size is the minimum instead.
      const minWidth = touchLayout
        ? Math.min(MIN_RESIZE_CARD_WIDTH_PX, board.width * DEFAULT_CARD_WIDTH_RATIO)
        : MIN_RESIZE_CARD_WIDTH_PX
      const width = clampCardWidth(desiredWidth, board, minWidth)
      const size = cardSizeFromWidth(width)
      // Bottom-left anchor: left and bottom never move; width/height grow or
      // shrink from there, so top rises/falls with height (matches the
      // top-right handle the user is actually holding).
      const left = deckResize.anchorLeft
      const top = deckResize.anchorBottom - size.height
      const clampedTopLeft = clampTopLeft(left, top, size, board)
      const center = centerFromTopLeft(clampedTopLeft.left, clampedTopLeft.top, size, board)
      const cardWidthRatio = board.width > 0 ? size.width / board.width : deckView.cardWidthRatio
      onDeckViewChange({ ...deckView, cardWidthRatio, center, selected: true })
      return
    }
    // Hands-on Follow-up — rotation-handle proximity (§3/§4 of the request):
    // reached only when NO gesture matched above (every earlier branch
    // returns). If a Card is selected, show its handle whenever the pointer
    // is anywhere on the Card itself OR within
    // `ROTATION_HANDLE_PROXIMITY_PX` of its outer edge — the whole Card is
    // the trigger now, not just the area above it (the earlier "hover the
    // zone above the Card" design is gone; this is a plain distance check
    // recomputed on every plain hover-move).
    if (selectedBoardCardId !== null) {
      const card = table.boardCards[selectedBoardCardId]
      if (card) {
        const board = liveBoardBox()
        const rect = currentCardRect(card.position, card.rotation, board)
        const pointer = screenToBoard(pointOnLayer(event.clientX, event.clientY), view, board)
        const near =
          pointer.x >= rect.left - ROTATION_HANDLE_PROXIMITY_PX &&
          pointer.x <= rect.left + rect.width + ROTATION_HANDLE_PROXIMITY_PX &&
          pointer.y >= rect.top - ROTATION_HANDLE_PROXIMITY_PX &&
          pointer.y <= rect.top + rect.height + ROTATION_HANDLE_PROXIMITY_PX
        setRotationHoverId(near ? selectedBoardCardId : null)
        return
      }
    }
    if (rotationHoverId !== null) setRotationHoverId(null)
  }

  function onDeckLayerPointerUp(event: ReactPointerEvent<HTMLDivElement>): void {
    // §19 — pointer up commits: nothing further to persist here, since every
    // pointermove already called `onViewChange` directly with the live
    // preview camera; ending the gesture IS the commit.
    if (pan && event.pointerId === pan.pointerId) setPan(null)
    // Mouse-only Pan input correction — released before crossing the drag
    // threshold: this was just a click, already fully handled by
    // `onBackgroundPointerDown` on the way down. Nothing to commit here.
    if (pendingBlankPan && event.pointerId === pendingBlankPan.pointerId) setPendingBlankPan(null)
    if (deckDrag && event.pointerId === deckDrag.pointerId) {
      setDeckDrag(null)
      // Hands-on Follow-up 6 §43-§45 — a GENUINE Deck Move commit (the deck
      // actually ended up somewhere else, not just a click that never
      // crossed any threshold) clears the whole active spawn stack: treating
      // cards left behind at the OLD deck location as still "in the pile"
      // after a big relocation would look wrong, and the very next Draw's
      // own base position is always the CURRENT deck position regardless
      // (§43), so there is nothing this reset would orphan.
      if (deckView.center.x !== deckDrag.startView.center.x || deckView.center.y !== deckDrag.startView.center.y) {
        onDrawSpawnStackChange([])
      }
    }
    if (deckResize && event.pointerId === deckResize.pointerId) setDeckResize(null)
    // Hands-on Follow-up 6 §7-§13 — Middle Click Face Flip commit: a
    // discrete click decided ENTIRELY by net displacement at release (§8 —
    // there is no live drag preview to promote mid-gesture the way Move
    // has), so this is the ONLY place a Flip is ever dispatched. Never
    // touches rotation or position (§10).
    if (pendingMiddleClickRef.current && event.pointerId === pendingMiddleClickRef.current.pointerId) {
      const pending = pendingMiddleClickRef.current
      pendingMiddleClickRef.current = null
      const dx = event.clientX - pending.startClientX
      const dy = event.clientY - pending.startClientY
      if (Math.hypot(dx, dy) < CARD_CLICK_DRAG_THRESHOLD_PX) {
        flipCard(pending.instanceId)
      }
    }
    // §15 — released before crossing the click/drag threshold: already fully
    // handled as a selection at pointerdown (§12); no Core change, no MRU.
    if (pendingCardClick && event.pointerId === pendingCardClick.pointerId) setPendingCardClick(null)
    // §14/§15/§46/§47 — Card Move commit. `moved` distinguishes a genuine
    // drag-and-drop from a drag that crossed the threshold but returned to
    // its exact starting point: only a REAL displacement commits to Core
    // (via the existing `moveBoardCard`) and bumps MRU, matching every other
    // gesture's own no-op contract in this file.
    if (cardDrag && event.pointerId === cardDrag.pointerId) {
      setCardDrag(null)
      // Main Stage 8H Blocking B-1 fix — armed whenever a Card Drag gesture
      // EXISTED at release AT ALL, regardless of whether it ends up
      // displaced: what puts the browser's own compatibility click/dblclick
      // synthesis at risk of retargeting to this Card (see this ref's own
      // doc comment for the `setPointerCapture` reasoning) is the drag
      // itself — threshold-crossed, pointer-captured — not whether Core
      // ultimately persisted a new position. A drag that happens to return
      // to its exact starting point is JUST as susceptible to that
      // retargeting as one that doesn't, so "was this Card gesture promoted
      // to a Drag" (this `cardDrag` branch existing at all) and "did Core
      // persist a new position" (`moved`, just below) are deliberately two
      // separate questions now — the guard answers the first, the Move
      // commit below answers the second, and neither changes the other's
      // own contract.
      const movedInstanceId = cardDrag.instanceId
      // Blocking B-2 fix — cancel whatever timer a PREVIOUS arm (this same
      // Card re-dragged within the suppression window, or a different Card
      // whose own window hasn't elapsed yet) already scheduled, before
      // scheduling this arm's own. Only the timer scheduled here — the
      // LATEST arm — can ever clear the guard now.
      if (detailSuppressTimerRef.current !== null) {
        window.clearTimeout(detailSuppressTimerRef.current)
      }
      justMovedForDetailRef.current = movedInstanceId
      detailSuppressTimerRef.current = window.setTimeout(() => {
        justMovedForDetailRef.current = null
        detailSuppressTimerRef.current = null
      }, DETAIL_SUPPRESS_AFTER_MOVE_MS)
      const moved =
        cardDrag.previewCenter.x !== cardDrag.startCenter.x ||
        cardDrag.previewCenter.y !== cardDrag.startCenter.y
      if (moved) {
        const card = table.boardCards[cardDrag.instanceId]
        if (card) {
          // B-1 fix — `moveBoardCard` and its committed `card.position` are
          // the ONLY place this drag's result is ever persisted; the next
          // render derives the Card's rect straight back from it via
          // `currentCardRect`. No second, Formal-only position is written
          // anywhere.
          const candidate = formalCenterToDeveloperPosition(cardDrag.previewCenter)
          const nextPosition = nextDeveloperPositionAvoidingNoOp(card.position, candidate)
          run({ type: 'moveBoardCard', instanceId: cardDrag.instanceId, position: nextPosition })
          // Hands-on Follow-up 6 §37/§38 — a CONFIRMED Move (this branch only,
          // never a cancelled/no-op drag) retires this Card's spawn-stack
          // membership: it's no longer "still sitting in the pile" near the
          // deck, so it must stop counting toward the NEXT draw's cascade
          // step. Deliberately at COMMIT, not drag-start (§38) — a gesture
          // that crossed the threshold and then returned to its exact
          // starting point (the `moved` check above already treats that as a
          // no-op) must leave membership untouched.
          if (resolvedSpawnStack.includes(cardDrag.instanceId)) {
            onDrawSpawnStackChange(resolvedSpawnStack.filter((id) => id !== cardDrag.instanceId))
          }
        }
      }
    }
    // §26/§31/§32/§46 — Rotation commit: snap to the nearest 90°; identical
    // to the start rotation is a no-op (no Core dispatch, no MRU).
    if (cardRotate && event.pointerId === cardRotate.pointerId) {
      setCardRotate(null)
      const snapped = nearestCardRotation(cardRotate.previewAngleDeg)
      if (snapped !== cardRotate.startRotation) {
        run({ type: 'rotateBoardCard', instanceId: cardRotate.instanceId, rotation: snapped })
      }
    }
    // Hands-on Follow-up 6 §29 — Rotate promotion (Right Drag, or the
    // Handle) is now the ONLY way `cardRotate` ever gets set, so its
    // nearest-90 snap-and-commit above already covers both; nothing
    // Right-Drag-specific is needed in this branch at all.
    //
    // A native `pointerup` for a mouse only fires once EVERY button has
    // released, so reaching this handler at all means a still-pending
    // (never-promoted) right-button candidate's press cycle is over —
    // cleared here as a redundant safety net for the plain-click case (the
    // promoted case already cleared `rightGestureRef` itself at promotion).
    if (rightGestureRef.current && event.pointerId === rightGestureRef.current.pointerId) {
      rightGestureRef.current = null
    }
  }

  function onDeckLayerPointerCancel(event: ReactPointerEvent<HTMLDivElement>): void {
    // §19/§33/§42 — pointercancel discards every Card gesture's transient
    // preview without committing: selection (already applied at pointerdown)
    // is deliberately left untouched (§57).
    if (pendingCardClick && event.pointerId === pendingCardClick.pointerId) setPendingCardClick(null)
    if (cardDrag && event.pointerId === cardDrag.pointerId) setCardDrag(null)
    if (cardRotate && event.pointerId === cardRotate.pointerId) setCardRotate(null)
    // Hands-on Follow-up 6 §12/§27 — same stuck-state backstop as every
    // other gesture ref above: pointercancel never commits a Flip and never
    // promotes a pending right-button candidate to Rotate. Cleared
    // unconditionally (not just pointerId-matched) since stuck state is
    // worse than an over-eager clear of something that, by definition, no
    // longer has a live gesture.
    pendingMiddleClickRef.current = null
    rightGestureRef.current = null
    rightSuppressContextMenuRef.current = null
    // §24 — pointercancel (e.g. the OS reassigns the pointer, a palm-reject,
    // a touch gesture takeover) rolls back rather than commits.
    if (pan && event.pointerId === pan.pointerId) {
      onViewChange(pan.startView)
      setPan(null)
    }
    // Mouse-only Pan input correction — a pending candidate never touched
    // `view`, so there's nothing to roll back; just drop it.
    if (pendingBlankPan && event.pointerId === pendingBlankPan.pointerId) setPendingBlankPan(null)
    if (deckDrag && event.pointerId === deckDrag.pointerId) {
      onDeckViewChange(deckDrag.startView)
      setDeckDrag(null)
    }
    if (deckResize && event.pointerId === deckResize.pointerId) {
      onDeckViewChange(deckResize.startView)
      setDeckResize(null)
    }
  }

  /** §16 — the +/- buttons zoom anchored on the viewport's own center, i.e. `camera` never moves, only `zoom` does. */
  function zoomByStep(direction: 1 | -1): void {
    if (viewLocked || viewLockOn) return
    const board = liveBoardBox()
    const center = viewportCenterPixel(board)
    // Hands-on fix — functional update, same reason as the wheel handler:
    // two clicks landing in the same tick must not both read the same
    // pre-update `view` and silently collapse into a single step.
    onViewChange((current) => anchoredZoom(current, board, center, current.zoom + direction * ZOOM_BUTTON_STEP))
  }

  /**
   * Hands-on fix — the zoom slider's primary control. Same viewport-center
   * anchor as `zoomByStep` (`camera` never moves from a slider drag, exactly
   * like +/-), and the same functional-updater form for the same same-tick
   * safety, even though a single native `range` input drag typically fires
   * one `change` per frame rather than several in one tick.
   */
  function setZoomTo(targetZoom: number): void {
    if (viewLocked || viewLockOn) return
    const board = liveBoardBox()
    const center = viewportCenterPixel(board)
    onViewChange((current) => anchoredZoom(current, board, center, targetZoom))
  }

  /**
   * §25-27 — Fit is a one-shot reset, not a tracked mode (no `isFitMode`
   * anywhere): per the resolved architecture (see `formalView.ts`'s own
   * module doc), the board already always presents its full content at
   * zoom 1, centered — so "fit the whole board in the viewport" reduces to
   * exactly that fixed target. Ctrl+wheel/±/Pan freely move away from it
   * afterward; pressing Fit again just re-applies the same reset.
   */
  function fitView(): void {
    if (viewLocked) return
    onViewChange({ zoom: DEFAULT_ZOOM, camera: { x: 0.5, y: 0.5 } })
  }

  /**
   * Hands-on Follow-up 6 §33/§46-§48, reshaped TWICE by the Follow-up 6
   * Limited Blocking Fix (B-1) — the step the NEXT Draw/Browse-take-out will
   * be assigned. The first B-1 pass made an EXISTING member's own render
   * step self-matched against its real position (`initialDrawStepFor`) so
   * closing a hole could never visually reposition it (§37/§48) — but that
   * surfaced a SECOND collision this function alone caused: a pure
   * `members.length` count (the original §11 formula) assumes every
   * CURRENTLY active member occupies a step exactly equal to ITS OWN
   * position in the list — false the instant an EARLIER member leaves,
   * since `initialDrawStepFor` deliberately does NOT renumber the
   * survivors. A 2-member stack that loses its FIRST member still has
   * `members.length === 1`, so the naive formula hands the very next Draw
   * the SAME step (1) the surviving member is still frozen at — the exact
   * QA-reported duplicate.
   *
   * Fixed by treating this as a gap-search instead of a count: collect the
   * step each CURRENT active member is actually frozen at (never their list
   * position), then return the SMALLEST step in `[0, MAX_DRAW_SPAWN_STEP]`
   * none of them occupy. This is what actually realizes §46's "reuse a
   * vacated step" intent — a pure count only ever reuses a vacated step by
   * coincidence (when the removed member was the LAST one); a real gap
   * search reuses it unconditionally, regardless of WHICH member left. Once
   * every step up to the cap is occupied, every value collides with some
   * member's own capped position anyway (`boardCardRenderRect`'s own
   * `Math.min(step, MAX_DRAW_SPAWN_STEP)`), so returning the cap itself is
   * correct and matches §34's own explicitly PERMITTED "5th-and-beyond
   * overlaps" cap behavior — this is never confused with an unintended hole
   * collision below the cap, only ever with itself, on purpose.
   */
  function nextSpawnIndex(): number {
    const occupiedSteps = new Set<number>()
    for (const memberId of resolvedSpawnStack) {
      const member = table.boardCards[memberId]
      if (!member) continue
      const step = initialDrawStepFor(member.position, deckRect, cardPixelSize, boardBox)
      if (step !== null) occupiedSteps.add(step)
    }
    for (let step = 0; step <= MAX_DRAW_SPAWN_STEP; step += 1) {
      if (!occupiedSteps.has(step)) return step
    }
    return MAX_DRAW_SPAWN_STEP
  }

  /**
   * Stage 8G B-3 fix, cascade step source replaced by Hands-on Follow-up 6
   * §30-§51 — the Core position a freshly-created Board Card should be
   * dispatched with: its OWN predicted Active-Spawn-Stack index's cascade
   * center, projected into Developer space. Sharing this with
   * `isCardAtInitialDrawPosition` (both keyed on the SAME predicted index) is
   * what keeps the fallback self-consistent from the moment of dispatch.
   */
  function predictedDrawPosition(): Point {
    return formalCenterToDeveloperPosition(
      cascadeCenterForSlot(nextSpawnIndex(), deckRect, cardPixelSize, boardBox),
    )
  }

  // Stage 8C — Draw. Uses the EXISTING `drawTopCard` Core operation.
  // Hands-on Follow-up 6 §33 — the drawn Card's instanceId is known
  // SYNCHRONOUSLY, before dispatch: `drawTopCard` always draws
  // `table.deck.instanceIds[0]` (confirmed in `src/core/operations.ts`), so
  // its Active Spawn Stack membership can be registered immediately, with no
  // render-diffing effect needed to detect "a new card appeared."
  function drawCard(): void {
    if (modalLocked || deckCount === 0) return
    const instanceId = table.deck?.instanceIds[0]
    if (instanceId !== undefined) {
      // B-1 fix — append, never re-key by a separately-computed index: this
      // new member's own predicted cascade step (`nextSpawnIndex()`, used by
      // `predictedDrawPosition()` just below) is simply the list's length
      // BEFORE this append, so there is nothing here that can ever drift out
      // of sync with an existing member's own already-rendered position.
      onDrawSpawnStackChange([...resolvedSpawnStack, instanceId])
      const contentId = table.cardInstances[instanceId]?.contentId
      const imageAssetId = contentId ? table.cardContents[contentId]?.imageAssetId : undefined
      if (drawsShowImage && imageAssetId && Object.hasOwn(runtimeAssets, imageAssetId)) {
        awaitFrontImage(instanceId)
      }
    }
    run({ type: 'drawTopCard', boardPosition: predictedDrawPosition(), face: settings.drawFace })
  }

  function flipCard(instanceId: InstanceId): void {
    const card = table.boardCards[instanceId]
    if (!card) return
    run({ type: 'setBoardCardFace', instanceId, face: card.face === 'front' ? 'back' : 'front' })
    setContextMenu(null)
  }

  function rotateCard(instanceId: InstanceId): void {
    const card = table.boardCards[instanceId]
    if (!card) return
    run({ type: 'rotateBoardCard', instanceId, rotation: nextRotation[card.rotation] })
    setContextMenu(null)
  }

  /**
   * §9 — "正位置に戻す" is face=front AND rotation=0°, expressed as up to two
   * sequential dispatches of EXISTING operations rather than a new Core API.
   * Guarded per-field so an already-correct field is never redundantly
   * dispatched (each would otherwise return a harmless `NO_STATE_CHANGE`).
   */
  function resetCardOrientation(instanceId: InstanceId): void {
    const card = table.boardCards[instanceId]
    if (!card) return
    if (card.face !== 'front') run({ type: 'setBoardCardFace', instanceId, face: 'front' })
    if (card.rotation !== 0) run({ type: 'rotateBoardCard', instanceId, rotation: 0 })
    setContextMenu(null)
  }

  function returnCard(instanceId: InstanceId, placement: DeckPlacement): void {
    run({ type: 'returnBoardCardToDeck', instanceId, placement })
    setContextMenu(null)
  }

  /**
   * Main Stage 8J — "取り除く" (Remove) from the Card context menu. Unlike
   * `returnCard`/`flipCard`/`rotateCard` just above, this only ARMS a
   * confirmation (`removeConfirm`, a further `contextMenu` variant — see its
   * own doc comment) rather than dispatching immediately: Remove's existing
   * Core semantics (`removeBoardCard`) are irreversible for the rest of the
   * session (the Card moves to `removedInstanceIds`, which nothing currently
   * restores from), unlike Return's own reversible "goes back to the deck,
   * redrawable later" contract — so this is deliberately NOT given Return's
   * no-confirmation treatment.
   */
  function requestRemoveCard(instanceId: InstanceId): void {
    setContextMenu({ kind: 'removeConfirm', cardId: instanceId })
  }

  function cancelRemoveCard(): void {
    setContextMenu(null)
  }

  /**
   * The only Core-mutating step. Resolves its target live from `table.
   * boardCards` (never a snapshot taken when the confirmation opened) —
   * if the Card already left the board by the time this runs (a Developer-
   * side removal, a fresh session/import replacement, or any other path,
   * while the confirmation happened to be open), this is a safe no-op close
   * rather than a dispatch against a stale/nonexistent instance. In the
   * ordinary case this reconfirms nothing the stale-target reconciliation
   * above hasn't already checked — it exists so this function is correct
   * even taken in isolation.
   */
  function confirmRemoveCard(): void {
    if (contextMenu?.kind === 'removeConfirm') {
      const instanceId = contextMenu.cardId
      if (Object.hasOwn(table.boardCards, instanceId)) {
        run({ type: 'removeBoardCard', instanceId })
      }
    }
    setContextMenu(null)
  }

  function shuffleDeckOnly(): void {
    run({ type: 'shuffleDeck', instanceIds: shuffleInstanceIds(table.deck?.instanceIds ?? []) })
    setContextMenu(null)
  }

  function requestReturnAllAndShuffle(): void {
    setContextMenu({ kind: 'returnAllConfirm', count: boardCards.length })
  }

  /**
   * §16 / B-2 — return EVERY current Board Card (this Table has only one
   * Deck, so all of them qualify — there is no separate Removed zone to
   * exclude) to the deck top, then shuffle. Sequenced as N
   * `returnBoardCardToDeck` + 1 `shuffleDeck` dispatch — never a new Core
   * operation. The shuffle's permutation must be a full permutation of
   * whatever the deck looks like AFTER the returns, but Formal never
   * computes that order itself (that would mean re-deriving "return to top
   * prepends" as UI-owned logic — Core/the reducer stays the sole authority
   * on Deck order). Instead `previewTableAfterOperations` asks Core's own
   * `applyOperation` what the returns produce, purely to read
   * `.deck.instanceIds` off the result; the SAME operation objects are then
   * actually dispatched via `run` below, so the live session ends up in
   * exactly that state by construction (`applyOperation` is a pure,
   * deterministic function of state + operation).
   *
   * Atomicity: everything here runs synchronously inside one click handler,
   * so no other input can interleave between the preview and the dispatches
   * — JS doesn't yield back to the event loop mid-handler, and React batches
   * the resulting `run()` state updates rather than re-rendering between
   * them. No stale-closure risk either: the preview and the dispatches both
   * read the same `table` this render closed over, and since nothing else
   * can run in between, that snapshot cannot go stale before the dispatches
   * complete.
   */
  function confirmReturnAllAndShuffle(): void {
    const returnOperations: CoreOperation[] = boardCards.map((boardCard) => ({
      type: 'returnBoardCardToDeck',
      instanceId: boardCard.instanceId,
      placement: 'top',
    }))
    const afterReturns = previewTableAfterOperations(table, returnOperations)
    const shuffleOperation: CoreOperation = {
      type: 'shuffleDeck',
      instanceIds: shuffleInstanceIds(afterReturns.deck?.instanceIds ?? []),
    }

    for (const operation of returnOperations) run(operation)
    run(shuffleOperation)
    setContextMenu(null)
  }

  function cancelReturnAllAndShuffle(): void {
    setContextMenu(null)
  }

  // Stage 8D — Deck Browse. "山札を見る" opens a confirmation first (reusing
  // the SAME outer `contextMenu` state machinery and confirm-dialog markup
  // as Return-All, via the new `browseConfirm` kind) rather than opening
  // Browse immediately.
  function requestBrowseConfirm(): void {
    setContextMenu({ kind: 'browseConfirm' })
  }

  function confirmOpenDeckBrowser(): void {
    setContextMenu(null)
    setMenuOpen(false)
    setDeckBrowser({ selectedCardId: null, enlargedCardId: null, contextMenu: null })
  }

  function cancelOpenDeckBrowser(): void {
    setContextMenu(null)
  }

  function closeDeckBrowser(): void {
    setDeckBrowser(null)
  }

  /**
   * §13/§16 — a plain select. While nothing is enlarged, this only ever
   * changes `selectedCardId` (no Core change, per §13). While Browse is
   * ALREADY showing an enlarged card, selecting a different one switches the
   * enlarge to follow it too (§16) — the natural "still in lightbox mode"
   * behavior; from a non-enlarged state, only `enlargeBrowseCard` (below)
   * enters that mode.
   */
  function selectBrowseCard(instanceId: InstanceId): void {
    setDeckBrowser((current) => {
      if (!current) return current
      return {
        ...current,
        selectedCardId: instanceId,
        enlargedCardId: current.enlargedCardId !== null ? instanceId : current.enlargedCardId,
      }
    })
  }

  /** §14 — double-click is this Stage's "appropriate operation" to enter enlarge from a non-enlarged state. */
  function enlargeBrowseCard(instanceId: InstanceId): void {
    setDeckBrowser((current) =>
      current ? { ...current, selectedCardId: instanceId, enlargedCardId: instanceId } : current,
    )
  }

  /** §15 — Escape's OWN priority chain (above) already handles this case too; this is the explicit close-button path. Selection is deliberately left untouched. */
  function closeBrowseEnlarge(): void {
    setDeckBrowser((current) => (current ? { ...current, enlargedCardId: null } : current))
  }

  /**
   * §17 — the Browse Card menu, positioned by the raw pointer (viewport
   * coordinates: Browse is a `position: fixed` overlay, not board-relative,
   * so it clamps against the viewport rather than `liveBoardBox()`).
   */
  function openBrowseCardContextMenu(event: ReactMouseEvent<HTMLDivElement>, cardId: InstanceId): void {
    if (!deckBrowser) return
    event.preventDefault()
    event.stopPropagation()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const clamped = clampMenuPosition(event.clientX, event.clientY, BROWSE_CARD_MENU_APPROX_SIZE, viewport)
    setDeckBrowser({ ...deckBrowser, contextMenu: { cardId, x: clamped.x, y: clamped.y } })
  }

  /**
   * §18-22 — the only Core-mutating Browse action. Reuses the EXISTING
   * `takeCardFromDeck` operation and the Stage 8C Draw placement path
   * unchanged: Formal never computes a render position here — the new Board
   * Card simply appears in `table.boardCards`, and the existing
   * `resolveBoardCardSlots` reconciliation (above) assigns it a stable slot
   * on this same render, exactly as it already does for a Draw. `boardCards`
   * is read BEFORE this dispatch (this render's snapshot), matching
   * `drawCard`'s own usage. After a successful take-out, ALL of Browse's
   * transient sub-state resets (§22) — not only if it happened to reference
   * the taken card — matching the spec literally.
   *
   * Hands-on Follow-up 6 §52 — Browse take-out participates in the SAME
   * Active Spawn Stack lifecycle a Draw does, via this same
   * `predictedDrawPosition()` call: registered as a spawn-stack member
   * before dispatch, exactly like `drawCard` above (the given `instanceId`
   * is already known here — Browse always operates on a specific card the
   * user picked, unlike Draw which must look up the deck's own top card).
   */
  function takeOutBrowseCard(instanceId: InstanceId): void {
    onDrawSpawnStackChange([...resolvedSpawnStack, instanceId])
    run({
      type: 'takeCardFromDeck',
      instanceId,
      boardPosition: predictedDrawPosition(),
    })
    setDeckBrowser({ selectedCardId: null, enlargedCardId: null, contextMenu: null })
  }

  /** Keeps a menu/dialog fully on-board — clamped to the nearest edge, never re-centered. */
  function clampMenuPosition(
    x: number,
    y: number,
    size: PixelSize,
    board: PixelSize,
  ): { x: number; y: number } {
    const maxX = Math.max(0, board.width - size.width)
    const maxY = Math.max(0, board.height - size.height)
    return { x: Math.min(Math.max(x, 0), maxX), y: Math.min(Math.max(y, 0), maxY) }
  }

  /**
   * Phase 4-A — a long press opens the menu with the finger still down. The
   * pending press is dropped so that lifting or sliding the finger afterwards
   * cannot move anything behind the menu, and its click is ignored. Nothing
   * opens while something is genuinely being dragged or with several fingers.
   */
  function openMenuFromPress(target: InstanceId | 'deck'): void {
    if (multiTouchRef.current || viewLocked) return
    if (cardDrag || cardRotate || pan || deckResize || deckDrag?.moving) return
    const press = pendingCardClick ?? deckDrag
    if (press) longPressFingerRef.current = { pointerId: press.pointerId, liftedAt: null, superseded: false }
    setPendingCardClick(null)
    setPendingBlankPan(null)
    setDeckDrag(null)
    openTouchMenu(target)
  }

  function cancelLongPress(): void {
    window.clearTimeout(longPressTimerRef.current)
  }

  /**
   * iOS never sends `contextmenu` for a long press, so it is timed here; where
   * the browser does send one (Android), whichever comes first opens the menu.
   * The press being lifted, moved or interrupted changes the state this
   * depends on, which stops the timer. `flushSync` so that no movement can
   * still be judged against the press the menu has just replaced.
   *
   * After the page has stalled, the overdue timer can run before the moves and
   * the lift that happened meanwhile are delivered. A late timer therefore lets
   * those in first: they stop it if this was a tap or a drag after all. Only
   * once, so that a phone whose timers always run late still gets its menu.
   */
  const onLongPress = useEffectEvent((target: InstanceId | 'deck') => {
    if (target !== 'deck' && !Object.hasOwn(table.boardCards, target)) return
    flushSync(() => openMenuFromPress(target))
  })
  useEffect(() => {
    const target = pendingCardClick?.longPress ? pendingCardClick.instanceId : deckDrag?.longPress && !deckDrag.moving ? 'deck' : null
    if (target === null) return
    const due = performance.now() + LONG_PRESS_MS
    longPressTimerRef.current = window.setTimeout(() => {
      if (performance.now() - due <= LONG_PRESS_LATE_MS) onLongPress(target)
      else longPressTimerRef.current = window.setTimeout(() => onLongPress(target), LONG_PRESS_CATCH_UP_MS)
    }, LONG_PRESS_MS)
    return cancelLongPress
  }, [pendingCardClick, deckDrag])

  /**
   * Phase 4-A — the visible touch buttons open the SAME `contextMenu` state a
   * right-click does; only the frame differs, and it ignores `x`/`y`.
   */
  function openTouchMenu(target: InstanceId | 'deck'): void {
    if (viewLocked) return
    setMenuOpen(false)
    setViewPanelOpen(false)
    contextInteractionOriginRef.current = lastFocusedElementRef.current
    setContextMenu(
      target === 'deck' ? { kind: 'deck', x: 0, y: 0 } : { kind: 'card', cardId: target, x: 0, y: 0 },
    )
  }

  function openCardDetailFromMenu(instanceId: InstanceId): void {
    setContextMenu(null)
    setCardDetail(instanceId)
  }

  /** A face-down Card is not named here: unlike opening Card Detail, merely opening its menu should not reveal it. */
  function touchMenuCardTitle(instanceId: InstanceId): string {
    if (table.boardCards[instanceId]?.face === 'back') return '裏向きのカード'
    return cardNameOf(instanceId)
  }

  function openCardContextMenu(event: ReactMouseEvent<HTMLDivElement>, cardId: InstanceId): void {
    // Hands-on Follow-up 6 §22/§24, cycle-scoped exactly like the Same-Card
    // Context Suppression Blocking Fix's own chord suppression was — a Right
    // Drag that just promoted to a Rotate for THIS card (see
    // `rightSuppressContextMenuRef`'s own doc comment) suppresses the
    // resulting native `contextmenu` outright: no custom menu either,
    // checked (and consumed) before anything else so it wins regardless of
    // `modalLocked`. The `cycleId` match is what stops a promoted gesture's
    // suppression from surviving to incorrectly catch this SAME Card's
    // NEXT, wholly ordinary right-click (RR-13/RR-14): that next click's own
    // `pointerdown` already bumped `rightCycleIdRef`, so an older cycle's
    // suppression can never match here again. Normal right-click behavior
    // below is completely unchanged (§23 — "最重要regression").
    if (
      rightSuppressContextMenuRef.current?.instanceId === cardId &&
      rightSuppressContextMenuRef.current.cycleId === rightCycleIdRef.current
    ) {
      rightSuppressContextMenuRef.current = null
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (modalLocked) return
    event.preventDefault()
    event.stopPropagation()
    if (touchLayout) {
      openMenuFromPress(cardId)
      return
    }
    // Main Stage 8K Blocking B-3 — captured HERE, at the earliest possible
    // moment the context interaction begins, before the menu item the user
    // is about to click can ever receive its own native focus and
    // overwrite `lastFocusedElementRef` out from under this Card's own
    // eventual `removeConfirm`. See `contextInteractionOriginRef`'s own doc
    // comment for the full chain of reasoning.
    contextInteractionOriginRef.current = lastFocusedElementRef.current
    const board = liveBoardBox()
    const pointer = pointOnLayer(event.clientX, event.clientY)
    const clamped = clampMenuPosition(pointer.x, pointer.y, CARD_MENU_APPROX_SIZE, board)
    setContextMenu({ kind: 'card', cardId, x: clamped.x, y: clamped.y })
  }

  function openDeckContextMenu(event: ReactMouseEvent<HTMLDivElement>): void {
    if (modalLocked) return
    event.preventDefault()
    event.stopPropagation()
    if (touchLayout) {
      openMenuFromPress('deck')
      return
    }
    // Main Stage 8K Blocking B-3 — see `openCardContextMenu`'s identical
    // capture just above for why this must happen here and not later.
    contextInteractionOriginRef.current = lastFocusedElementRef.current
    const board = liveBoardBox()
    const pointer = pointOnLayer(event.clientX, event.clientY)
    const clamped = clampMenuPosition(pointer.x, pointer.y, DECK_MENU_APPROX_SIZE, board)
    setContextMenu({ kind: 'deck', x: clamped.x, y: clamped.y })
  }

  // What actually renders — `cardWidthRatio` of the CURRENT board, shared by
  // the Deck box and every Board Card below: always board-relative, so it
  // scales on every resize rather than only shrinking reactively when it no
  // longer fits.
  const cardPixelSize = deriveCardPixelSize(deckView.cardWidthRatio, boardBox)
  const deckRect = boxForCenterAndSize(deckView.center, cardPixelSize, boardBox)
  // Final Hands-on UI / Rendering Improvement Pass §16-21 — Ghost bug
  // re-investigation candidate D ("DeckとCardで別々のpromotion条件がある
  // こと"): the Deck had NO scoped promotion of its own at all — it only ever
  // rode on `.formal-view-transform`'s own now-removed PERMANENT `will-
  // change: transform` (see App.css). Giving it the exact same "promote only
  // while actively gesturing" treatment `isActiveGesture` already gives each
  // Board Card (below) closes that asymmetry without touching the shared
  // parent layer or any coordinate math.
  const isDeckActiveGesture = deckDrag !== null || deckResize !== null
  const contextMenuCard = contextMenu?.kind === 'card' ? table.boardCards[contextMenu.cardId] : undefined

  // Stage 8D — Deck Browse render data. Always the LIVE deck order (§8/§9):
  // no snapshot/copy is ever taken, so this list is simply the current
  // `table.deck.instanceIds`, in that exact order (index 0 first = the top).
  const deckInstanceIds = table.deck?.instanceIds ?? []
  const enlargedCardId = deckBrowser?.enlargedCardId ?? null
  const enlargedInstance = enlargedCardId ? table.cardInstances[enlargedCardId] : undefined
  const enlargedContent = enlargedInstance ? table.cardContents[enlargedInstance.contentId] : undefined
  const enlargedRuntimeAsset =
    enlargedContent?.imageAssetId && Object.hasOwn(runtimeAssets, enlargedContent.imageAssetId)
      ? runtimeAssets[enlargedContent.imageAssetId]
      : undefined
  const browseContextMenu = deckBrowser?.contextMenu ?? null
  const browseSelectedId = deckBrowser?.selectedCardId ?? null
  function cardNameOf(instanceId: InstanceId): string {
    const instance = table.cardInstances[instanceId]
    return (instance && table.cardContents[instance.contentId]?.name) || String(instanceId)
  }

  // Hands-on fix — a background image is defined once here and rendered in
  // exactly ONE of two places below, never both: while a deck is loaded it
  // renders INSIDE `.formal-view-transform` (behind the Deck/Board Cards) so
  // it moves 1:1 with Pan/Zoom like everything else there; before a deck is
  // loaded (Settings — and so a background image — is reachable even then)
  // there is no View/transform layer at all, so it renders in its original
  // spot, unscaled, exactly as before this fix. Still `pointer-events: none`
  // either way — a pure presentation layer, never a Play input target.
  const backgroundLayer = settings.backgroundImage ? (
    <div className="formal-board-background" data-testid="formal-board-background" aria-hidden="true">
      <RuntimeAssetImage asset={settings.backgroundImage} alt="" fallback={null} />
    </div>
  ) : null
  const deckSurfaceActive = deckLoaded && Boolean(table.deck)

  // Phase 4-A — the menu items themselves, shared by the PC (pointer-anchored)
  // and touch (centred) frames so the two can never offer different actions.
  const cardMenuItems = (cardId: InstanceId) => (
    <>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => flipCard(cardId)}
      >
        表裏を切り替える
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => rotateCard(cardId)}
      >
        90°回転
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => resetCardOrientation(cardId)}
      >
        正位置に戻す
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => returnCard(cardId, 'top')}
      >
        山札の上へ戻す
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => returnCard(cardId, 'bottom')}
      >
        山札の下へ戻す
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={() => requestRemoveCard(cardId)}
      >
        取り除く
      </button>
    </>
  )
  const deckMenuItems = (
    <>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={requestBrowseConfirm}
      >
        山札を見る
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={shuffleDeckOnly}
      >
        シャッフル
      </button>
      <button
        type="button"
        role="menuitem"
        className="formal-context-menu-item"
        onClick={requestReturnAllAndShuffle}
      >
        盤面上のカードをすべて戻してシャッフル
      </button>
    </>
  )
  // Phase 4-A — on touch, a confirmation closes only through its own buttons.
  // The blank-board handler would otherwise dismiss it on the way down and let
  // the rest of that tap reach the control underneath.
  const confirmBackdropGuard = touchLayout
    ? { onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => event.stopPropagation() }
    : {}

  return (
    <main
      className={touchLayout ? 'formal-play touch-layout' : 'formal-play'}
      data-testid="formal-play"
      onPointerDownCapture={onSurfacePointerDownCapture}
      onClickCapture={onSurfaceClickCapture}
      onDoubleClickCapture={onSurfaceDoubleClickCapture}
    >
      <section ref={boardSectionRef} className="formal-board" aria-label="Play board" data-testid="formal-board">
        {/*
         * §13/§36/§37 — a background image is a pure presentation layer: full
         * board, behind everything (first in DOM, no explicit z-index — see
         * App.css), `pointer-events: none` so it can never intercept Play
         * input. No image at all falls through to `.formal-board`'s own white
         * background (§11's "remove" case), so this only needs to render when
         * one is actually set. Hands-on fix — only rendered HERE (unscaled)
         * before a deck is loaded; once one is, `backgroundLayer` instead
         * renders inside `.formal-view-transform` below, so it moves with
         * Pan/Zoom like the Deck/Board Cards do.
         */}
        {!deckSurfaceActive ? backgroundLayer : null}

        <div className="formal-menu">
          <button
            type="button"
            className="formal-menu-button"
            aria-label="メニュー"
            aria-haspopup="true"
            aria-expanded={menuOpen}
            disabled={modalLocked}
            onClick={() => {
              if (modalLocked) return
              setMenuOpen((open) => !open)
            }}
          >
            ☰
          </button>
          {menuOpen ? (
            <div className="formal-menu-panel" role="menu" data-testid="formal-menu-panel">
              <button
                type="button"
                role="menuitem"
                className="formal-menu-item"
                data-testid="formal-menu-settings"
                disabled={importPending || importConfirm !== null}
                onClick={openSettings}
              >
                設定
              </button>
              <button
                type="button"
                role="menuitem"
                className="formal-menu-item"
                disabled={importPending || importConfirm !== null}
                onClick={() => openHelp('.formal-menu-button')}
              >
                使い方
              </button>
            </div>
          ) : null}
        </div>

        {/*
         * Stage 7 Import feedback / warning confirmation as a Play-Area
         * overlay, never normal document flow — the board's 100vh sizing must
         * hold regardless of Import state (B-1). Dropped further down while
         * the menu panel is open so the two overlays never share the same
         * region (B-2) — real separation, not a z-index cover-up.
         */}
        <div
          className={menuOpen ? 'formal-import-overlay menu-open' : 'formal-import-overlay'}
          data-testid="formal-import-overlay"
        >
          {importFeedback ? (
            <p className="import-feedback" role="alert" data-import-feedback>
              {importFeedback}
            </p>
          ) : null}

          <ImportWarningConfirm
            confirm={importConfirm}
            pending={importPending}
            onContinue={onImportContinue}
            onCancel={onImportCancel}
          />
        </div>

        {deckLoaded && table.deck ? (
          <button
            type="button"
            className="formal-draw-button"
            data-testid="formal-draw-button"
            disabled={deckCount === 0 || modalLocked}
            onClick={drawCard}
          >
            1枚引く
          </button>
        ) : null}

        {touchLayout && deckLoaded && table.deck ? (
          <>
            <div className="formal-touch-actions" data-testid="formal-touch-actions">
              <button
                type="button"
                data-testid="formal-touch-deck-button"
                aria-haspopup="menu"
                disabled={viewLocked}
                onClick={() => openTouchMenu('deck')}
              >
                山札操作
                <small>{deckCount}枚</small>
              </button>
              <button
                type="button"
                data-testid="formal-touch-card-button"
                aria-haspopup="menu"
                disabled={viewLocked || selectedBoardCardId === null}
                onClick={() => {
                  if (selectedBoardCardId !== null) openTouchMenu(selectedBoardCardId)
                }}
              >
                カード操作
                <small>{selectedBoardCardId === null ? '未選択' : '選択中'}</small>
              </button>
            </div>
            <button
              type="button"
              className="formal-touch-view-toggle"
              data-testid="formal-touch-view-toggle"
              aria-expanded={viewPanelOpen}
              onClick={() => setViewPanelOpen((open) => !open)}
            >
              表示
              <small>{viewPanelOpen ? '閉じる' : `${formatZoomPercent(view.zoom)}%`}</small>
            </button>
          </>
        ) : null}

        {/*
         * Stage 8F — View controls: a small bottom-right corner overlay
         * (§38 — clear of the top-left menu, top-right Draw button, and the
         * center Deck), rendered OUTSIDE `.formal-deck-loaded` entirely so a
         * click/wheel here structurally can never reach Deck/Card selection
         * or the board's own pointer handlers (§39) — no `stopPropagation()`
         * needed, same reasoning Deck Browse's own backdrop already uses.
         */}
        {deckLoaded && table.deck && (!touchLayout || viewPanelOpen) ? (
          <div className="formal-view-controls" data-testid="formal-view-controls">
            {/*
             * Hands-on fix — the slider is the primary zoom control (+/-/Fit
             * stay as secondary, fine/reset actions below it), on its own row
             * so it can span the pill's full width without forcing the pill
             * itself wider than the corner has room for. `view.zoom` is the
             * only value read or written here — `step` is a UI-only grain,
             * never a second zoom state.
             */}
            <input
              type="range"
              className="formal-view-zoom-slider"
              aria-label="ズームスライダー"
              data-testid="formal-view-zoom-slider"
              min={MIN_MANUAL_ZOOM}
              max={MAX_MANUAL_ZOOM}
              step={0.01}
              value={view.zoom}
              disabled={viewLocked || viewLockOn}
              onChange={(event) => {
                if (isSliderBlocked(event.currentTarget)) return
                setZoomTo(Number(event.target.value))
              }}
            />
            <div className="formal-view-controls-row">
              {/*
               * Hands-on Follow-up 2 §3-§8 — View Lock toggle, placed right in
               * the View controls corner (not buried in Settings, §5) so it's
               * reachable mid-play. Only freezes Pan/Zoom (`viewLockOn`, this
               * component's own local state) — never disabled itself by
               * `viewLocked` (the separate modal/import lock): the two are
               * independent reasons View input might be blocked, and the user
               * should always be able to toggle THEIR OWN lock regardless of
               * whether a modal also happens to be open right now.
               */}
              <button
                type="button"
                className={viewLockOn ? 'formal-view-lock-button locked' : 'formal-view-lock-button'}
                aria-label="画面固定"
                aria-pressed={viewLockOn}
                data-testid="formal-view-lock-button"
                onClick={() => setViewLockOn((current) => !current)}
              >
                {viewLockOn ? '🔒 画面固定' : '🔓 画面固定'}
              </button>
              <button
                type="button"
                className="formal-view-zoom-button"
                aria-label="ズームアウト"
                data-testid="formal-view-zoom-out"
                disabled={viewLocked || viewLockOn}
                onClick={() => zoomByStep(-1)}
              >
                −
              </button>
              <span className="formal-view-zoom-display" data-testid="formal-view-zoom-display">
                {formatZoomPercent(view.zoom)}%
              </span>
              <button
                type="button"
                className="formal-view-zoom-button"
                aria-label="ズームイン"
                data-testid="formal-view-zoom-in"
                disabled={viewLocked || viewLockOn}
                onClick={() => zoomByStep(1)}
              >
                ＋
              </button>
              <button
                type="button"
                className="formal-view-fit-button"
                data-testid="formal-view-fit"
                disabled={viewLocked}
                onClick={fitView}
              >
                全体表示
              </button>
            </div>
          </div>
        ) : null}

        {deckLoaded && table.deck ? (
          <div
            ref={deckLayerRef}
            // Stage 8L — cursor-only hook: `pan-disabled` never changes any
            // interaction, it only stops the `grab` cursor below from
            // suggesting Pan works while `viewLocked`/`viewLockOn` — the
            // SAME existing condition every real Pan/Zoom guard already
            // checks — actually blocks it.
            className={viewLocked || viewLockOn ? 'formal-deck-loaded pan-disabled' : 'formal-deck-loaded'}
            data-testid="formal-deck-loaded"
            onPointerDownCapture={onDeckLayerPointerDownCapture}
            onPointerDown={onBackgroundPointerDown}
            onPointerMove={onDeckLayerPointerMove}
            onPointerUp={onDeckLayerPointerUp}
            onPointerCancel={onDeckLayerPointerCancel}
            // Phase 4-A — a long press on empty board has no menu of ours, and
            // must not open the browser's. Cards and the Deck stop their own.
            onContextMenu={touchLayout ? (event) => event.preventDefault() : undefined}
            // Hands-on Follow-up — the pointer leaving the WHOLE layer (e.g.
            // onto the top-left menu overlay) is not itself a `pointermove`,
            // so the proximity check inside `onDeckLayerPointerMove` never
            // gets a chance to turn the handle back off on its own.
            onPointerLeave={() => {
              if (rotationHoverId !== null) setRotationHoverId(null)
            }}
          >
            {/*
             * Stage 8F — everything positioned in board (logical) pixels —
             * the Deck and every Board Card, computed exactly as Stage 8B/8C
             * already did, completely unchanged — renders INTO this one
             * transformed layer. `viewTransformCss` converts board-pixel
             * coordinates to screen pixels for display only; it never
             * changes `deckRect`/`boardCardRenderRect` themselves, so
             * nothing downstream (drag/resize math aside — see
             * `beginDeckDrag` etc.) needs to know zoom/pan happened. Menus,
             * Browse, Settings, and confirmations stay OUTSIDE this layer
             * (further down), unscaled, positioned by raw pointer/viewport
             * coordinates exactly as before Stage 8F.
             */}
            <div
              className="formal-view-transform"
              data-testid="formal-view-transform"
              style={{ transform: viewTransformCss(view, boardBox) }}
            >
              {/*
               * Hands-on fix — rendered first (behind the Deck/Board Cards
               * below, §29), sized to the whole board exactly like it was
               * outside this layer, so it now moves 1:1 with Pan/Zoom.
               */}
              {backgroundLayer}
              {/*
               * Stage 8B — the Deck itself: a selectable, draggable, resizable
               * object at a board-local (normalized) position, never a browser
               * page position. Existing board cards below share its rendered
               * size — one size contract for every card image on this surface.
               */}
              <div
                className={deckView.selected ? 'formal-deck-object selected' : 'formal-deck-object'}
              data-testid="formal-deck-object"
              aria-label="山札"
              aria-pressed={deckView.selected}
              style={
                {
                  left: deckRect.left,
                  top: deckRect.top,
                  width: deckRect.width,
                  height: deckRect.height,
                  // B-1 fix — a unitless custom property (never `px`, so
                  // `.formal-deck-label`'s CSS can multiply it directly in
                  // `calc()`) carrying the Deck's ACTUAL current rendered
                  // width. `deriveCardPixelSize` deliberately has no 63px
                  // floor for responsive (non-drag) sizing (see its own B-3
                  // comment) — a narrow board can and does produce a Deck
                  // under 63px, even under 30px — so the label's own
                  // font/padding/radius must scale off this real value, not
                  // a fixed desktop constant.
                  '--card-w': deckRect.width,
                  ...(isDeckActiveGesture ? { willChange: 'left, top' } : {}),
                } as CSSProperties
              }
              onPointerDown={beginDeckDrag}
              onContextMenu={openDeckContextMenu}
              // Main Stage 8I — Advanced Draw / Gestures: double-click Draw
              // reuses the EXISTING `drawCard()` (the Draw button's own
              // handler, unchanged) rather than a new Draw path — same
              // `modalLocked`/`deckCount === 0` guard, same
              // `predictedDrawPosition`/Active Spawn Stack registration, same
              // Core `drawTopCard` dispatch, same "MRU fronts via Core,
              // selection untouched" contract. `drawCard` takes no
              // parameters, so the native `dblclick` event React passes here
              // is simply ignored — no different from `onClick={drawCard}`
              // on the Draw button just above.
              onDoubleClick={drawCard}
            >
              {/*
               * Hands-on fix — the Deck is visually "the top card, face
               * down," so it shares the exact same back presentation
               * contract as a face=back Board Card (§4/§5): `cardBackImage`
               * wins when set (rendered here directly, since `.formal-deck-
               * pile` is already `position: absolute` and so already a valid
               * containing block for the shared, absolutely positioned
               * `.card-image` — no extra wrapper needed), else `cardBackColor`
               * fills it; `cardBorderMode` always applies. Settings is a
               * live prop, so any change re-renders this immediately —
               * nothing here is snapshotted.
               */}
              <div
                className="formal-deck-pile"
                aria-hidden="true"
                style={{
                  borderColor: CARD_BORDER_COLORS[settings.cardBorderMode],
                  ...(settings.cardBackImage ? {} : { background: settings.cardBackColor }),
                }}
              >
                {settings.cardBackImage ? (
                  <RuntimeAssetImage asset={settings.cardBackImage} alt="" fallback={null} />
                ) : null}
              </div>
              <p className="formal-deck-label">
                <strong>山札</strong>
                <span data-testid="deck-count">{deckCount}枚</span>
              </p>
              {deckView.selected ? (
                <button
                  type="button"
                  className="formal-deck-resize-handle"
                  aria-label="山札のサイズを変更"
                  data-testid="formal-deck-resize-handle"
                  onPointerDown={beginDeckResize}
                />
              ) : null}
            </div>

            <div className="formal-board-cards" data-testid="formal-board-cards">
              {boardCards.map((card) => {
                const instance = table.cardInstances[card.instanceId]
                const content = instance ? table.cardContents[instance.contentId] : undefined
                const runtimeAsset =
                  content?.imageAssetId && Object.hasOwn(runtimeAssets, content.imageAssetId)
                    ? runtimeAssets[content.imageAssetId]
                    : undefined
                const isDragging = cardDrag?.instanceId === card.instanceId
                const isRotating = cardRotate?.instanceId === card.instanceId
                const isSelected = selectedBoardCardId === card.instanceId
                // Stage 8G B-1 fix — an in-progress drag's own live preview
                // wins over everything else; otherwise `currentCardRect`
                // derives straight from Core's own `card.position` (the
                // single authoritative source, reflecting whichever surface
                // — Formal or Developer — moved it last), falling back to
                // the deterministic spawn-cascade position (Hands-on
                // Follow-up 6 §30-§51, self-matched by `initialDrawStepFor`
                // per the Follow-up 6 Limited Blocking Fix — the Active
                // Spawn Stack, replacing the old stable-slot-cumulative
                // cascade) only while the Card has never moved away from its
                // own Draw-assigned position.
                const rect = isDragging
                  ? boardCardRectFromCenter(cardDrag.previewCenter, cardPixelSize, boardBox, cardDrag.rotation)
                  : currentCardRect(card.position, card.rotation, boardBox)
                // §26-§31/§39, retargeted by Hands-on Follow-up 3 §20-§25,
                // then Follow-up 4 §12-§19, then unified by Follow-up 5
                // §16-§19 — middle-drag now IS the Rotation Handle gesture
                // (same `cardRotate` state), so this preview override
                // already covers both; nothing middle-drag-specific remains.
                const displayRotationDeg = isRotating ? cardRotate.previewAngleDeg : card.rotation
                const showRotationZone =
                  isSelected && (rotationHoverId === card.instanceId || isRotating)
                // Hands-on Follow-up §8-§11 — ghost/trail fix: Stage 8F's
                // own `will-change: transform` on `.formal-view-transform`
                // (App.css) promotes the WHOLE board layer to one compositor
                // texture, but a Card's `left`/`top` are LAYOUT properties —
                // changing them still repaints that Card's own sub-region
                // every frame before the parent's texture is refreshed, and
                // Board Cards never existed as a rapidly-left/top-animated
                // element before Stage 8G's own drag/rotate/flip gestures (the
                // Deck was the only such element Stage 8F ever needed to fix).
                // Promoting ONLY the actively-interacting Card to its own
                // compositor layer — never all Cards permanently, which
                // §11 of the request explicitly warns against — gives it the
                // same "blit the new frame as one texture" treatment Stage 8F
                // already established as the fix for this exact class of bug.
                const isActiveGesture = isDragging || isRotating
                const imageWait = awaitingFrontImage.get(card.instanceId)
                const isAwaitingImage =
                  imageWait !== undefined &&
                  card.face === 'front' &&
                  settings.frontDisplayMode === 'IMAGE' &&
                  runtimeAsset !== undefined
                return (
                  <div
                    key={card.instanceId}
                    className={isSelected ? 'formal-board-card selected' : 'formal-board-card'}
                    data-testid={`formal-board-card-${card.instanceId}`}
                    data-instance-id={card.instanceId}
                    data-face={card.face}
                    data-rotation={card.rotation}
                    data-selected={isSelected}
                    style={{
                      left: rect.left,
                      top: rect.top,
                      width: rect.width,
                      height: rect.height,
                      ...(isActiveGesture ? { willChange: 'left, top, transform' } : {}),
                    }}
                    onPointerDown={(event) => onCardPointerDown(event, card.instanceId)}
                    onContextMenu={(event) => openCardContextMenu(event, card.instanceId)}
                    onDoubleClick={(event) => openCardDetail(event, card.instanceId)}
                  >
                    {/*
                     * B-1 — the rotation transform goes on the INNER surface,
                     * never on `.formal-board-card` itself: the outer box is
                     * the fixed, unrotated hit target (pointer events, the
                     * context-menu target, and its own left/top/width/height
                     * placement) that `boardCardRenderRect`'s clamping reasons
                     * about; only the visual card — border, background, and
                     * the image — actually spins. `transform` never affects
                     * layout, so the outer box's size/position stay exactly
                     * as placed regardless of rotation.
                     */}
                    {/*
                     * Hands-on Follow-up QA Blocking Fix B-1 — originally
                     * introduced as a SEPARATE wrapper OUTSIDE the rotated
                     * surface so a Face Flip's `scaleX` squeeze would apply
                     * in already-screen-oriented space regardless of the
                     * Card's own Core rotation. Face Flip has since become an
                     * instant commit-at-release (Middle Click, Hands-on
                     * Follow-up 6 §7-§13) with no drag progress to preview at
                     * all, so this wrapper carries no dynamic style any more
                     * (kept as a plain structural layer: `.formal-board-card-
                     * flip` in `App.css` still sizes it to 100%/100%, and a
                     * future screen-space-scale gesture, if one is ever
                     * added, has this same composition already in place).
                     */}
                    <div
                      className="formal-board-card-flip"
                      style={isAwaitingImage ? { visibility: 'hidden' } : undefined}
                    >
                      {/*
                       * Stage 8E §38 — face=front follows `frontDisplayMode`
                       * (pure presentation, §17: never touches `card`/
                       * `content` itself); face=back shows the shared back
                       * presentation — `cardBackImage` if set, else a flat
                       * `cardBackColor` fill — never the Card's name (that
                       * placeholder ended with a real back presentation
                       * existing). `.formal-board-card-surface` is already
                       * `position: relative` (the B-1 containing-block fix),
                       * so the back image needs no extra wrapper — it fills
                       * it exactly like the front image does.
                       */}
                      <div
                        className="formal-board-card-surface"
                        style={{
                          // Existing (pre-Stage-8G) rotation tests assert
                          // this string exactly as `rotate(Ndeg)` — now
                          // ALWAYS true again, since Flip no longer composes
                          // into this same transform at all.
                          transform: `rotate(${displayRotationDeg}deg)`,
                          borderColor: CARD_BORDER_COLORS[settings.cardBorderMode],
                          ...(card.face === 'back' && !settings.cardBackImage
                            ? { background: settings.cardBackColor }
                            : {}),
                        }}
                      >
                        {card.face === 'front' ? (
                          settings.frontDisplayMode === 'IMAGE' && runtimeAsset ? (
                            <RuntimeAssetImage
                              asset={runtimeAsset}
                              alt={content?.name ?? String(card.instanceId)}
                              fallback={<strong>{content?.name ?? card.instanceId}</strong>}
                              onReady={isAwaitingImage ? () => endFrontImageWait(card.instanceId, imageWait) : undefined}
                            />
                          ) : (
                            <strong>{content?.name ?? card.instanceId}</strong>
                          )
                        ) : settings.cardBackImage ? (
                          <RuntimeAssetImage asset={settings.cardBackImage} alt="" fallback={null} />
                        ) : null}
                      </div>
                    </div>
                    {/*
                     * Hands-on Follow-up — the rotation handle. Only rendered
                     * for the currently SELECTED Card, sharing the Card's own
                     * `displayRotationDeg` transform (a sibling layer, never
                     * inside `.formal-board-card-surface`'s own `overflow:
                     * hidden`) so the handle rotates together with the Card —
                     * always at its own logical "top." Visibility
                     * (`showRotationZone`) is now driven entirely by the
                     * whole-Card proximity check computed in
                     * `onDeckLayerPointerMove` (§4 of the follow-up request —
                     * "near the Card," not "above the Card"), not by hovering
                     * this element itself — the zone keeps only the pointerdown
                     * guard (§24: a press on its own background must start
                     * neither a Card move nor a blank Pan) and the handle's own
                     * rotate-start handler.
                     */}
                    {/*
                     * Final Hands-on UI / Rendering Improvement Pass §2-7 —
                     * the earlier "stem + small circle" affordance read as an
                     * abstract PowerPoint-style handle, disconnected from the
                     * Card itself. This replaces it with a single tab flush
                     * against the Card's own top edge (no gap/stem — §2:
                     * "接続されたタブ / つまみ型UI") containing an inline SVG
                     * rotate icon, so its purpose ("rotate this Card") reads
                     * at a glance rather than needing to be inferred. Visible-
                     * SIZE vs. actual HIT-SIZE stay exactly as separated as
                     * before (§6 of this request = the previously-fixed B-2
                     * contract, unchanged): the `<button>` itself IS the
                     * 28x26px hit target (still ≥26x26), so this is a pure
                     * visual redesign — `showRotationZone`/`beginCardRotate`/
                     * every interaction-priority contract below is untouched.
                     */}
                    {isSelected ? (
                      <div
                        className="formal-card-rotate-layer"
                        style={{ transform: `rotate(${displayRotationDeg}deg)` }}
                      >
                        <div
                          // Stage 8L — `rotating` is a pure CSS hook (cursor
                          // only, added alongside the pre-existing
                          // `visible` toggle) for the `grab`/`grabbing`
                          // cursor swap; `showRotationZone`/`isRotating`
                          // themselves and everything they already drive
                          // are untouched.
                          className={[
                            'formal-card-rotate-zone',
                            showRotationZone ? 'visible' : '',
                            isRotating ? 'rotating' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-testid={`formal-card-rotate-zone-${card.instanceId}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          // Main Stage 8H §4 — a `dblclick` on the handle (two
                          // quick undragged presses) is a real, achievable
                          // browser sequence distinct from `pointerdown`
                          // above; without this it would bubble straight up
                          // to the Card's own `onDoubleClick` and incorrectly
                          // open Card Detail (CD-8).
                          onDoubleClick={(event) => event.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="formal-card-rotate-handle"
                            aria-label="カードを回転"
                            data-testid={`formal-card-rotate-handle-${card.instanceId}`}
                            onPointerDown={(event) => beginCardRotate(event, card.instanceId)}
                          >
                            <svg
                              className="formal-card-rotate-icon"
                              data-testid={`formal-card-rotate-icon-${card.instanceId}`}
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path
                                fill="currentColor"
                                d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08a5.99 5.99 0 0 1-5.65 4c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"
                              />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
            {/*
             * Final Hands-on UI / Rendering Improvement Pass §8-14 — the
             * PREVIOUS Board Boundary attempt drew a fixed border on
             * `.formal-board` itself (outside `.formal-view-transform`), which
             * only ever marked the VIEWPORT the user looks through — it never
             * scaled with Zoom, moved with Pan, or shrank at Fit, so it could
             * never represent "the logical board Card/Deck can actually move
             * within" as intended. This element instead lives INSIDE
             * `.formal-view-transform`, as a plain `position: absolute; inset:
             * 0` sibling of the Deck/Board Cards — meaning it is, by
             * construction, the exact same board-pixel rectangle
             * `clampTopLeft`/`clampRotatedVisualTopLeft` already clamp Card/
             * Deck positions against (§13), and it receives the identical
             * Zoom/Pan transform every other child of this layer does (§10):
             * at Fit/100% it exactly frames the viewport; at <100% it shrinks
             * inside it; at >100%/after a Pan, part or all of it can move
             * outside the viewport, exactly mirroring how far Card/Deck can
             * actually be dragged. `pointer-events: none` — purely decorative,
             * never a Play input target.
             */}
            <div className="formal-board-boundary" aria-hidden="true" data-testid="formal-board-boundary" />
            </div>

            {contextMenu?.kind === 'card' && contextMenuCard ? (
              touchLayout ? (
                <FormalTouchMenu
                  title={touchMenuCardTitle(contextMenu.cardId)}
                  menuLabel="カードメニュー"
                  testId="formal-card-context-menu"
                  onClose={() => setContextMenu(null)}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="formal-context-menu-item"
                    onClick={() => openCardDetailFromMenu(contextMenu.cardId)}
                  >
                    詳細を見る
                  </button>
                  {cardMenuItems(contextMenu.cardId)}
                </FormalTouchMenu>
              ) : (
                <div
                  className="formal-context-menu"
                  role="menu"
                  aria-label="カードメニュー"
                  data-testid="formal-card-context-menu"
                  style={{ left: contextMenu.x, top: contextMenu.y }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {cardMenuItems(contextMenu.cardId)}
                </div>
              )
            ) : null}

            {contextMenu?.kind === 'deck' ? (
              touchLayout ? (
                <FormalTouchMenu
                  title={`山札（${deckCount}枚）`}
                  menuLabel="山札メニュー"
                  testId="formal-deck-context-menu"
                  onClose={() => setContextMenu(null)}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="formal-context-menu-item"
                    disabled={deckCount === 0}
                    onClick={() => {
                      drawCard()
                      setContextMenu(null)
                    }}
                  >
                    1枚引く
                  </button>
                  {deckMenuItems}
                </FormalTouchMenu>
              ) : (
                <div
                  className="formal-context-menu"
                  role="menu"
                  aria-label="山札メニュー"
                  data-testid="formal-deck-context-menu"
                  style={{ left: contextMenu.x, top: contextMenu.y }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {deckMenuItems}
                </div>
              )
            ) : null}

            {contextMenu?.kind === 'returnAllConfirm' ? (
              <div className="formal-confirm-backdrop" data-testid="formal-return-all-confirm" {...confirmBackdropGuard}>
                <div
                  ref={returnAllConfirmDialogRef}
                  className="formal-confirm-dialog"
                  role="alertdialog"
                  aria-modal="true"
                  aria-label="盤面上のカードをすべて戻してシャッフルしますか"
                  tabIndex={-1}
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) =>
                    handleDestructiveConfirmKeyDown(event, returnAllConfirmDialogRef, returnAllConfirmConfirmButtonRef)
                  }
                >
                  <p>盤面上のカード {contextMenu.count} 枚を山札へ戻してシャッフルしますか？</p>
                  <div className="formal-confirm-actions">
                    <button type="button" ref={returnAllConfirmCancelButtonRef} onClick={cancelReturnAllAndShuffle}>
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="formal-confirm-destructive"
                      ref={returnAllConfirmConfirmButtonRef}
                      onClick={confirmReturnAllAndShuffle}
                    >
                      戻してシャッフル
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {contextMenu?.kind === 'browseConfirm' ? (
              <div className="formal-confirm-backdrop" data-testid="formal-browse-confirm" {...confirmBackdropGuard}>
                <div
                  className="formal-confirm-dialog"
                  role="alertdialog"
                  aria-modal="true"
                  aria-label="山札の中身を確認しますか"
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <p>山札の中身を確認しますか？</p>
                  <div className="formal-confirm-actions">
                    <button type="button" ref={browseConfirmCancelButtonRef} onClick={cancelOpenDeckBrowser}>
                      キャンセル
                    </button>
                    <button type="button" onClick={confirmOpenDeckBrowser}>
                      見る
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {contextMenu?.kind === 'removeConfirm' ? (
              <div className="formal-confirm-backdrop" data-testid="formal-remove-confirm" {...confirmBackdropGuard}>
                <div
                  ref={removeConfirmDialogRef}
                  className="formal-confirm-dialog"
                  role="alertdialog"
                  aria-modal="true"
                  aria-label="カードを取り除きますか？"
                  tabIndex={-1}
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) =>
                    handleDestructiveConfirmKeyDown(event, removeConfirmDialogRef, removeConfirmConfirmButtonRef)
                  }
                >
                  <p>
                    このカードをゲームから取り除きます。
                    <br />
                    現在のセッションでは元に戻せません。
                  </p>
                  <div className="formal-confirm-actions">
                    <button type="button" ref={removeConfirmCancelButtonRef} onClick={cancelRemoveCard}>
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="formal-confirm-destructive"
                      ref={removeConfirmConfirmButtonRef}
                      onClick={confirmRemoveCard}
                    >
                      取り除く
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="formal-empty">
            <h2 className="formal-empty-title">デッキが読み込まれていません</h2>
            <p className="formal-empty-hint">デッキを読み込むか、Deck Creatorで作成してください</p>
            <div className="formal-empty-actions">
              <button
                type="button"
                className="formal-load-deck"
                disabled={importPending}
                onClick={() => fileInputRef.current?.click()}
              >
                デッキを読み込む
              </button>
              <button type="button" className="formal-creator-entry secondary" onClick={onOpenCreator}>
                Deck Creator
              </button>
              <button
                type="button"
                className="formal-empty-help secondary"
                disabled={importPending || importConfirm !== null}
                onClick={() => openHelp('.formal-empty-help')}
              >
                使い方
              </button>
            </div>
          </div>
        )}

        {/*
         * Stage 8D — Deck Browse. Rendered as a SIBLING of `.formal-deck-loaded`
         * (not nested inside it), so its clicks structurally cannot bubble
         * into the board's own `onBackgroundPointerDown` at all — no
         * `stopPropagation()` gymnastics needed for §6's "never leaks to the
         * background" contract. `position: fixed` (see App.css) means it
         * covers the whole viewport regardless of where it sits in the tree.
         */}
        {deckBrowser ? (
          <div className="formal-deck-browser-backdrop" data-testid="formal-deck-browser">
            {/*
             * §6 — the outer scrim is deliberately inert: no onClick/onPointerDown
             * at all, so a click on it truly does nothing (not even closing the
             * Browse Card menu — that's the INNER panel's job, just below).
             */}
            <div
              className="formal-deck-browser"
              role="dialog"
              aria-modal="true"
              aria-label="山札"
              onPointerDown={() => {
                // §29 — a blank click INSIDE the panel (bubbled here, since
                // every interactive element within — cards, Close, the menu
                // itself — is a plain click target with no stopPropagation of
                // its own except the menu) closes the Browse Card menu only.
                // It never closes Browse itself.
                if (deckBrowser.contextMenu) setDeckBrowser({ ...deckBrowser, contextMenu: null })
              }}
            >
              <header className="formal-deck-browser-header">
                <strong>山札</strong>
                <button
                  type="button"
                  ref={deckBrowserCloseButtonRef}
                  className="formal-deck-browser-close"
                  data-testid="formal-deck-browser-close"
                  onClick={closeDeckBrowser}
                >
                  閉じる
                </button>
              </header>
              <div className="formal-deck-browser-body">
                <p className="formal-deck-browser-count" data-testid="formal-deck-browser-count">
                  {deckInstanceIds.length}枚
                </p>
                {deckInstanceIds.length === 0 ? (
                  <p className="formal-deck-browser-empty" data-testid="formal-deck-browser-empty">
                    山札にカードがありません
                  </p>
                ) : (
                  <div className="formal-deck-browser-list" data-testid="formal-deck-browser-list">
                    {deckInstanceIds.map((instanceId) => {
                      const instance = table.cardInstances[instanceId]
                      const content = instance ? table.cardContents[instance.contentId] : undefined
                      const runtimeAsset =
                        content?.imageAssetId && Object.hasOwn(runtimeAssets, content.imageAssetId)
                          ? runtimeAssets[content.imageAssetId]
                          : undefined
                      const isSelected = deckBrowser.selectedCardId === instanceId
                      return (
                        <div
                          key={instanceId}
                          className={
                            isSelected ? 'formal-deck-browser-card selected' : 'formal-deck-browser-card'
                          }
                          data-testid={`formal-deck-browser-card-${instanceId}`}
                          aria-pressed={isSelected}
                          style={{ borderColor: CARD_BORDER_COLORS[settings.cardBorderMode] }}
                          onClick={() => selectBrowseCard(instanceId)}
                          onDoubleClick={() => enlargeBrowseCard(instanceId)}
                          onContextMenu={(event) => openBrowseCardContextMenu(event, instanceId)}
                        >
                          {/* §39 — Browse always shows front content, following `frontDisplayMode` like the Board Card front does. */}
                          {settings.frontDisplayMode === 'IMAGE' && runtimeAsset ? (
                            <RuntimeAssetImage
                              asset={runtimeAsset}
                              alt={content?.name ?? String(instanceId)}
                              fallback={<strong>{content?.name ?? instanceId}</strong>}
                            />
                          ) : (
                            <strong>{content?.name ?? instanceId}</strong>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              {touchLayout && deckInstanceIds.length > 0 ? (
                <footer className="formal-deck-browser-actions" data-testid="formal-deck-browser-actions">
                  <span>
                    {browseSelectedId === null ? 'カードをタップして選択' : cardNameOf(browseSelectedId)}
                  </span>
                  <button
                    type="button"
                    disabled={browseSelectedId === null}
                    onClick={() => {
                      if (browseSelectedId !== null) enlargeBrowseCard(browseSelectedId)
                    }}
                  >
                    拡大する
                  </button>
                  <button
                    type="button"
                    disabled={browseSelectedId === null}
                    onClick={() => {
                      if (browseSelectedId !== null) takeOutBrowseCard(browseSelectedId)
                    }}
                  >
                    取り出す
                  </button>
                </footer>
              ) : null}
            </div>

            {enlargedCardId ? (
              <div className="formal-deck-browser-enlarge-backdrop" data-testid="formal-deck-browser-enlarge">
                <div
                  className="formal-deck-browser-enlarge"
                  role="dialog"
                  aria-modal="true"
                  aria-label={enlargedContent?.name ?? String(enlargedCardId)}
                  style={{ borderColor: CARD_BORDER_COLORS[settings.cardBorderMode] }}
                  onContextMenu={(event) => openBrowseCardContextMenu(event, enlargedCardId)}
                >
                  {/* §39 — same `frontDisplayMode` rule as the Browse list. */}
                  {settings.frontDisplayMode === 'IMAGE' && enlargedRuntimeAsset ? (
                    <div className="formal-deck-browser-enlarge-image">
                      <RuntimeAssetImage
                        asset={enlargedRuntimeAsset}
                        alt={enlargedContent?.name ?? String(enlargedCardId)}
                        fallback={<strong>{enlargedContent?.name ?? enlargedCardId}</strong>}
                      />
                    </div>
                  ) : (
                    <strong>{enlargedContent?.name ?? enlargedCardId}</strong>
                  )}
                  {touchLayout ? (
                    <div className="formal-deck-browser-enlarge-actions">
                      <button type="button" onClick={() => takeOutBrowseCard(enlargedCardId)}>
                        取り出す
                      </button>
                      <button type="button" onClick={closeBrowseEnlarge}>
                        閉じる
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="formal-deck-browser-enlarge-close" onClick={closeBrowseEnlarge}>
                      閉じる
                    </button>
                  )}
                </div>
              </div>
            ) : null}

            {browseContextMenu && touchLayout ? (
              <FormalTouchMenu
                title={cardNameOf(browseContextMenu.cardId)}
                menuLabel="山札カードメニュー"
                testId="formal-deck-browser-card-menu"
                onClose={() => setDeckBrowser({ ...deckBrowser, contextMenu: null })}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="formal-context-menu-item"
                  onClick={() => takeOutBrowseCard(browseContextMenu.cardId)}
                >
                  取り出す
                </button>
              </FormalTouchMenu>
            ) : null}

            {browseContextMenu && !touchLayout ? (
              <div
                className="formal-context-menu"
                role="menu"
                aria-label="山札カードメニュー"
                data-testid="formal-deck-browser-card-menu"
                style={{ left: browseContextMenu.x, top: browseContextMenu.y, position: 'fixed' }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="formal-context-menu-item"
                  onClick={() => takeOutBrowseCard(browseContextMenu.cardId)}
                >
                  取り出す
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/*
         * Stage 8E — Settings. Rendered as a further sibling, exactly like
         * Deck Browse above: `position: fixed` (App.css) so it covers the
         * whole viewport regardless of the board's own size/position, and its
         * own backdrop has no click handler at all (§6/§37), so a background
         * click structurally cannot close it, mutate Core, or leak to the
         * board underneath.
         */}
        {settingsOpen ? (
          <FormalSettingsModal settings={settings} onSettingsChange={onSettingsChange} onClose={closeSettings} />
        ) : null}

        {/*
         * Main Stage 8H — Card Detail. Rendered as a further sibling, exactly
         * like Settings/Deck Browse above (see `CardDetailModal`'s own doc
         * comment for why that needs no `stopPropagation` of its own). Every
         * displayed value is resolved HERE, straight from Core/Import-Export
         * state for THIS render (§7 — no Detail-only duplicate of Card data);
         * the stale-target reconciliation earlier in this render already
         * guarantees `table.boardCards[cardDetail]` exists whenever this
         * branch is reached.
         */}
        {cardDetail !== null && table.boardCards[cardDetail]
          ? (() => {
              const detailCard = table.boardCards[cardDetail]
              const detailInstance = table.cardInstances[cardDetail]
              const detailContent = detailInstance ? table.cardContents[detailInstance.contentId] : undefined
              const detailRuntimeAsset =
                detailContent?.imageAssetId && Object.hasOwn(runtimeAssets, detailContent.imageAssetId)
                  ? runtimeAssets[detailContent.imageAssetId]
                  : undefined
              return (
                <CardDetailModal
                  instanceId={cardDetail}
                  name={detailContent?.name ?? cardDetail}
                  face={detailCard.face}
                  frontDisplayMode={settings.frontDisplayMode}
                  frontRuntimeAsset={detailRuntimeAsset}
                  cardBackImage={settings.cardBackImage}
                  cardBackColor={settings.cardBackColor}
                  cardBorderMode={settings.cardBorderMode}
                  onClose={closeCardDetail}
                />
              )
            })()
          : null}

        {helpOpener !== null ? (
          <HelpDialog onClose={() => setHelpOpener(null)} returnFocusTo={helpOpener} />
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          aria-label="デッキを読み込む"
          accept=".cgnld,application/octet-stream"
          className="formal-file-input"
          // §27 modal lock — Import cannot start while Browse is open. The
          // `<input>` is the entry point itself (there is no separate visible
          // re-import button once a deck is loaded), so disabling it plus
          // guarding `onChange` locks the entry point directly, not just its
          // (nonexistent, in this state) trigger button.
          disabled={importPending || modalLocked}
          onChange={(event) => {
            const file = event.target.files?.[0]
            // Reset so re-selecting the same file still fires `change`.
            event.target.value = ''
            if (modalLocked) return
            if (file) onImportFile(file)
          }}
        />
        {importFileName ? (
          <p className="import-file-name" data-testid="import-file-name">
            {importPending ? `処理中… ${importFileName}` : importFileName}
          </p>
        ) : null}
      </section>
      {touchLayout ? (
        <p className="formal-orientation-hint" role="note" data-testid="formal-orientation-hint">
          端末を横向きにすると、盤面を大きく表示できます
        </p>
      ) : null}
    </main>
  )
}
