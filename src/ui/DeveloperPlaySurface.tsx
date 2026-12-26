import { useRef, useState, type PointerEvent } from 'react'
import type {
  BoardCardState,
  CardFace,
  CardRotation,
  CoreOperation,
  InstanceId,
  Point,
} from '../core'
import { shuffleInstanceIds, type DemoSessionState } from './demoSession'
import { RuntimeAssetImage } from './RuntimeAssetImage'
import { ImportWarningConfirm, type ImportConfirmState } from './ImportWarningConfirm'

interface DragPreview {
  readonly instanceId: InstanceId
  readonly pointerId: number
  readonly grabOffset: Point
  readonly position: Point
}

const nextRotation: Readonly<Record<CardRotation, CardRotation>> = {
  0: 90,
  90: 180,
  180: 270,
  270: 0,
}

function nextDrawPosition(boardCardCount: number): Point {
  return {
    x: 300 + (boardCardCount % 3) * 150,
    y: 190 + Math.floor(boardCardCount / 3) * 210,
  }
}

function oppositeFace(face: CardFace): CardFace {
  return face === 'front' ? 'back' : 'front'
}

export interface DeveloperPlaySurfaceProps {
  /** The App-owned live session — read only; never re-created on a surface toggle. */
  readonly session: DemoSessionState
  /** Dispatch a Core operation on the live session (via `reduceDemoSession`). */
  readonly run: (operation: CoreOperation) => void
  /** Open the Deck Creator surface. */
  readonly onOpenCreator: () => void
  // Stage 7 `.cgnld` file-picker import — owned by App, shared with the Formal surface.
  readonly importPending: boolean
  readonly importFeedback: string | null
  readonly importFileName: string | null
  readonly importConfirm: ImportConfirmState | null
  readonly onImportFile: (file: File) => void
  readonly onImportContinue: () => void
  readonly onImportCancel: () => void
}

/**
 * The Developer Mode surface — the former default "Core play table" verification
 * UI, kept verbatim: Draw / Shuffle, a draggable Board, per-card Flip / Rotate /
 * Return, the Stage 6 runtime-asset image display, and the Stage 7 `.cgnld`
 * import + warning confirmation. Reached only via the Ctrl+Shift+D toggle; it
 * reads the same App-owned session as the Formal surface, never its own.
 */
export function DeveloperPlaySurface({
  session,
  run,
  onOpenCreator,
  importPending,
  importFeedback,
  importFileName,
  importConfirm,
  onImportFile,
  onImportContinue,
  onImportCancel,
}: DeveloperPlaySurfaceProps) {
  const { table, status, runtimeAssets } = session
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)

  const deckCount = table.deck?.instanceIds.length ?? 0
  const boardCards = Object.values(table.boardCards).sort((left, right) => left.mru - right.mru)

  function pointOnBoard(clientX: number, clientY: number): Point {
    const bounds = boardRef.current?.getBoundingClientRect()
    return { x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) }
  }

  function beginDrag(event: PointerEvent<HTMLDivElement>, card: BoardCardState): void {
    if (event.button !== 0) return
    event.preventDefault()
    const pointer = pointOnBoard(event.clientX, event.clientY)
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDragPreview({
      instanceId: card.instanceId,
      pointerId: event.pointerId,
      grabOffset: { x: pointer.x - card.position.x, y: pointer.y - card.position.y },
      position: card.position,
    })
  }

  function previewDrag(event: PointerEvent<HTMLDivElement>): void {
    if (!dragPreview || event.pointerId !== dragPreview.pointerId) return
    const pointer = pointOnBoard(event.clientX, event.clientY)
    setDragPreview({
      ...dragPreview,
      position: {
        x: pointer.x - dragPreview.grabOffset.x,
        y: pointer.y - dragPreview.grabOffset.y,
      },
    })
  }

  function commitDrag(event: PointerEvent<HTMLDivElement>): void {
    if (!dragPreview || event.pointerId !== dragPreview.pointerId) return
    const pointer = pointOnBoard(event.clientX, event.clientY)
    const position = {
      x: pointer.x - dragPreview.grabOffset.x,
      y: pointer.y - dragPreview.grabOffset.y,
    }
    const instanceId = dragPreview.instanceId
    setDragPreview(null)
    run({ type: 'moveBoardCard', instanceId, position })
  }

  function cancelDrag(): void {
    setDragPreview(null)
  }

  function drawTopCard(): void {
    run({ type: 'drawTopCard', boardPosition: nextDrawPosition(boardCards.length) })
  }

  function shuffleDeck(): void {
    run({
      type: 'shuffleDeck',
      instanceIds: table.deck ? shuffleInstanceIds(table.deck.instanceIds) : [],
    })
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">T-CGNL α ver.1 · Developer Mode</p>
          <h1>Core play table</h1>
          <p className="intro">
            A temporary interaction surface for verifying the UI → Core operation path.
          </p>
        </div>
        <div className="header-actions" aria-label="Deck operations">
          <button type="button" onClick={drawTopCard}>
            Draw
          </button>
          <button type="button" className="secondary" onClick={shuffleDeck}>
            Shuffle
          </button>
          <label className="import-file">
            <span>Import .cgnld</span>
            <input
              type="file"
              aria-label="Import .cgnld"
              accept=".cgnld,application/octet-stream"
              disabled={importPending}
              onChange={(event) => {
                const file = event.target.files?.[0]
                // Reset so re-selecting the same file still fires `change`.
                event.target.value = ''
                if (file) onImportFile(file)
              }}
            />
            {importFileName ? (
              <span className="import-file-name" data-testid="import-file-name">
                {importPending ? `処理中… ${importFileName}` : importFileName}
              </span>
            ) : null}
          </label>
          <button type="button" className="secondary" onClick={onOpenCreator}>
            Deck Creator
          </button>
        </div>
      </header>

      <section className="status-strip" aria-label="Core status">
        <span className={`status-dot status-${status.kind}`} aria-hidden="true" />
        <output aria-live="polite" data-status-kind={status.kind}>
          {status.message}
        </output>
      </section>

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

      <section className="workspace" aria-label="Temporary play table">
        <div
          ref={boardRef}
          className="board"
          data-testid="board"
          onPointerMove={previewDrag}
          onPointerUp={commitDrag}
          onPointerCancel={cancelDrag}
        >
          <div className="board-heading">
            <span>Board</span>
            <small>Drag a card, then release to commit its Core position.</small>
          </div>

          {table.deck ? (
            <aside
              className="deck-zone"
              aria-label="Deck"
              style={{
                left: table.deck.position.x,
                top: table.deck.position.y,
                width: table.deck.cardSize.width,
                height: table.deck.cardSize.height,
              }}
            >
              <div className="deck-card" aria-hidden="true">
                <span>T-CGNL</span>
              </div>
              <strong>Deck</strong>
              <span data-testid="deck-count">{deckCount} cards</span>
            </aside>
          ) : (
            <p className="empty-state">No Deck registered</p>
          )}

          {boardCards.map((card) => {
            const position =
              dragPreview?.instanceId === card.instanceId ? dragPreview.position : card.position
            const instance = table.cardInstances[card.instanceId]
            const content = instance ? table.cardContents[instance.contentId] : undefined
            const runtimeAsset =
              content?.imageAssetId && Object.hasOwn(runtimeAssets, content.imageAssetId)
                ? runtimeAssets[content.imageAssetId]
                : undefined

            return (
              <div
                key={card.instanceId}
                className="board-card"
                data-testid={`board-card-${card.instanceId}`}
                data-instance-id={card.instanceId}
                data-position-x={position.x}
                data-position-y={position.y}
                data-face={card.face}
                data-rotation={card.rotation}
                aria-label={`Board card ${card.instanceId}`}
                aria-grabbed={dragPreview?.instanceId === card.instanceId}
                style={{
                  left: position.x,
                  top: position.y,
                  width: table.deck?.cardSize.width,
                  minHeight: table.deck?.cardSize.height,
                  zIndex: card.mru,
                }}
                onPointerDown={(event) => beginDrag(event, card)}
              >
                <div
                  className={`card-surface face-${card.face}`}
                  style={{ transform: `rotate(${card.rotation}deg)` }}
                >
                  <span className="card-face-label">{card.face}</span>
                  {card.face === 'front' && runtimeAsset ? (
                    <RuntimeAssetImage
                      asset={runtimeAsset}
                      alt={content?.name ?? String(card.instanceId)}
                      fallback={<strong>{content?.name ?? card.instanceId}</strong>}
                    />
                  ) : (
                    <strong>{content?.name ?? card.instanceId}</strong>
                  )}
                  <small>{card.instanceId}</small>
                  <span className="rotation-label">{card.rotation}°</span>
                </div>

                <div
                  className="card-controls"
                  aria-label={`Temporary controls for ${card.instanceId}`}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() =>
                      run({
                        type: 'setBoardCardFace',
                        instanceId: card.instanceId,
                        face: oppositeFace(card.face),
                      })
                    }
                  >
                    Flip
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run({
                        type: 'rotateBoardCard',
                        instanceId: card.instanceId,
                        rotation: nextRotation[card.rotation],
                      })
                    }
                  >
                    Rotate
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run({
                        type: 'returnBoardCardToDeck',
                        instanceId: card.instanceId,
                        placement: 'top',
                      })
                    }
                  >
                    Return top
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run({
                        type: 'returnBoardCardToDeck',
                        instanceId: card.instanceId,
                        placement: 'bottom',
                      })
                    }
                  >
                    Return bottom
                  </button>
                </div>
              </div>
            )
          })}

          {boardCards.length === 0 ? (
            <p className="board-empty">Draw from the Deck to place a card on the Board.</p>
          ) : null}
        </div>
      </section>

      <footer className="stage-note">
        Image display and Core controls are temporary Stage 6 verification UI—not final gameplay
        gestures.
      </footer>
    </main>
  )
}
