import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { RuntimeAssetImage } from './RuntimeAssetImage'
import {
  loadSettingsImage,
  SETTINGS_BACKGROUND_ASSET_ID,
  SETTINGS_CARD_BACK_ASSET_ID,
  type FormalSettings,
} from './formalSettings'

export interface FormalSettingsModalProps {
  readonly settings: FormalSettings
  /**
   * B-1 fix — a `Dispatch<SetStateAction<...>>`-shaped updater (same contract
   * as a `useState` setter), not a plain `(next: FormalSettings) => void`.
   * Every field change here goes through the FUNCTIONAL form,
   * `onSettingsChange((current) => ({ ...current, field: value }))`, so it
   * always merges onto whatever App's state actually is at COMMIT time —
   * never a `settings` prop snapshot captured back when this render (or, for
   * an image pick, the `await` before it) started. That snapshot can be
   * arbitrarily stale by the time an async image load resolves: any sync
   * change (front/back/border/color), the other image slot's own load
   * finishing first, or even a Close→reopen (a brand-new prop object) can all
   * happen during the `await`, and spreading the old one back would silently
   * revert them.
   */
  readonly onSettingsChange: Dispatch<SetStateAction<FormalSettings>>
  readonly onClose: () => void
}

/**
 * Stage 8E — Formal Play Settings. A plain, always-immediate-apply form (§10:
 * no Apply button) rendered exactly like Stage 8D's Deck Browse: a
 * `position: fixed` backdrop with NO click handler of its own (§6/§37 — a
 * background/overlay click structurally cannot close Settings, mutate Core,
 * or leak to the Play board underneath, since this element is never an
 * ancestor of the board's own pointer handlers). Image busy-guards (§33/§34)
 * are local to this component: a slot's own in-flight validate blocks both a
 * second pick and a concurrent remove for that same slot (the Remove button
 * is disabled while busy), which is sufficient per §34 for concurrency
 * *within one mounted instance*.
 *
 * B-1 fix — that alone doesn't cover a Close→reopen: the OLD instance's
 * pending pick can still resolve after it unmounts and, without a guard,
 * commit onto whatever the NEW instance's Settings have become since. Two
 * more guards close that: `aliveRef` (false once this instance unmounts) and
 * a per-slot request generation (bumped on every new pick, so this
 * instance's own superseded-but-not-yet-settled pick can tell it's no longer
 * the latest). Neither is reachable through the current UI alone — Remove is
 * disabled while busy, and busy blocks a second same-slot pick — so today
 * only the Close→reopen path actually exercises them, but they cost nothing
 * and are the future-safety §6 asks for.
 */
export function FormalSettingsModal({ settings, onSettingsChange, onClose }: FormalSettingsModalProps) {
  const aliveRef = useRef(true)
  useEffect(() => {
    // Reaffirmed on every effect run, not just the initial `useRef(true)`:
    // StrictMode (dev only) deliberately mounts, cleans up, and re-mounts
    // once, so the cleanup below already runs once before this component
    // ever actually stops being alive. Without resetting it back to `true`
    // here, the SECOND (real) mount would inherit `false` from that
    // synthetic first cleanup and every completion would look "stale"
    // forever — a real bug this exact effect exists to prevent, just aimed
    // at itself.
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const backgroundBusyRef = useRef(false)
  const backgroundRequestIdRef = useRef(0)
  const [backgroundBusy, setBackgroundBusy] = useState(false)
  const [backgroundError, setBackgroundError] = useState<string | null>(null)
  const cardBackBusyRef = useRef(false)
  const cardBackRequestIdRef = useRef(0)
  const [cardBackBusy, setCardBackBusy] = useState(false)
  const [cardBackError, setCardBackError] = useState<string | null>(null)

  async function pickBackgroundImage(file: File): Promise<void> {
    if (backgroundBusyRef.current) return
    const requestId = ++backgroundRequestIdRef.current
    backgroundBusyRef.current = true
    setBackgroundBusy(true)
    setBackgroundError(null)
    try {
      const result = await loadSettingsImage(file, SETTINGS_BACKGROUND_ASSET_ID)
      // Stale (a Close→reopen unmounted this instance, or — future-proofing,
      // not reachable today — a newer background request superseded this
      // one): drop it. `result.asset` was never handed to a mounted
      // `RuntimeAssetImage`, so it never acquired an Object URL — nothing to
      // revoke, nothing leaked, just discarded.
      if (!aliveRef.current || requestId !== backgroundRequestIdRef.current) return
      if (!result.ok) {
        setBackgroundError(result.error.message)
        return
      }
      // Functional update — merges onto whatever Settings actually are at
      // commit time, never the `settings` prop captured before this `await`.
      onSettingsChange((current) => ({ ...current, backgroundImage: result.asset }))
    } finally {
      // Only the still-current request owns clearing busy; a stale one's own
      // busy flag was already superseded (or this instance is gone).
      if (requestId === backgroundRequestIdRef.current) {
        backgroundBusyRef.current = false
        if (aliveRef.current) setBackgroundBusy(false)
      }
    }
  }

  function removeBackgroundImage(): void {
    if (backgroundBusyRef.current) return
    onSettingsChange((current) => ({ ...current, backgroundImage: undefined }))
  }

  async function pickCardBackImage(file: File): Promise<void> {
    if (cardBackBusyRef.current) return
    const requestId = ++cardBackRequestIdRef.current
    cardBackBusyRef.current = true
    setCardBackBusy(true)
    setCardBackError(null)
    try {
      const result = await loadSettingsImage(file, SETTINGS_CARD_BACK_ASSET_ID)
      if (!aliveRef.current || requestId !== cardBackRequestIdRef.current) return
      if (!result.ok) {
        setCardBackError(result.error.message)
        return
      }
      // §19/§20 — `cardBackColor` is deliberately left untouched: it is what
      // the Card falls back to if this image is later removed. Functional
      // update for the same reason as `pickBackgroundImage` above — this
      // must merge onto CURRENT Settings, including a `backgroundImage` (or
      // any other field) that changed or resolved during this `await`.
      onSettingsChange((current) => ({ ...current, cardBackImage: result.asset }))
    } finally {
      if (requestId === cardBackRequestIdRef.current) {
        cardBackBusyRef.current = false
        if (aliveRef.current) setCardBackBusy(false)
      }
    }
  }

  function removeCardBackImage(): void {
    if (cardBackBusyRef.current) return
    onSettingsChange((current) => ({ ...current, cardBackImage: undefined }))
  }

  return (
    <div className="formal-settings-backdrop" data-testid="formal-settings">
      <div className="formal-settings" role="dialog" aria-modal="true" aria-label="設定">
        <header className="formal-settings-header">
          <strong>設定</strong>
          <button type="button" className="formal-settings-close" data-testid="formal-settings-close" onClick={onClose}>
            閉じる
          </button>
        </header>

        <div className="formal-settings-body">
          <section className="formal-settings-section">
            <h3>背景</h3>
            <div className="formal-settings-row">
              <input
                type="file"
                accept="image/png,image/jpeg"
                aria-label="背景画像を選択"
                disabled={backgroundBusy}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void pickBackgroundImage(file)
                }}
              />
              <button
                type="button"
                data-testid="formal-settings-background-remove"
                disabled={backgroundBusy || !settings.backgroundImage}
                onClick={removeBackgroundImage}
              >
                解除
              </button>
            </div>
            {backgroundBusy ? <p aria-busy="true">処理中…</p> : null}
            {backgroundError ? (
              <p role="alert" className="formal-settings-error">
                {backgroundError}
              </p>
            ) : null}
            {settings.backgroundImage ? (
              <div className="formal-settings-preview formal-settings-background-preview">
                <RuntimeAssetImage asset={settings.backgroundImage} alt="背景画像プレビュー" fallback={null} />
              </div>
            ) : null}
          </section>

          <section className="formal-settings-section">
            <h3>表面</h3>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-front-display"
                data-testid="formal-settings-front-image"
                checked={settings.frontDisplayMode === 'IMAGE'}
                onChange={() => onSettingsChange((current) => ({ ...current, frontDisplayMode: 'IMAGE' }))}
              />
              画像
            </label>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-front-display"
                data-testid="formal-settings-front-name"
                checked={settings.frontDisplayMode === 'NAME'}
                onChange={() => onSettingsChange((current) => ({ ...current, frontDisplayMode: 'NAME' }))}
              />
              名前
            </label>
          </section>

          <section className="formal-settings-section">
            <h3>カード裏面</h3>
            <div className="formal-settings-row">
              <input
                type="file"
                accept="image/png,image/jpeg"
                aria-label="裏面画像を選択"
                disabled={cardBackBusy}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void pickCardBackImage(file)
                }}
              />
              <button
                type="button"
                data-testid="formal-settings-back-remove"
                disabled={cardBackBusy || !settings.cardBackImage}
                onClick={removeCardBackImage}
              >
                解除
              </button>
              <input
                type="color"
                aria-label="裏面の色"
                data-testid="formal-settings-back-color"
                value={settings.cardBackColor}
                onChange={(event) => {
                  const value = event.target.value
                  onSettingsChange((current) => ({ ...current, cardBackColor: value }))
                }}
              />
            </div>
            {cardBackBusy ? <p aria-busy="true">処理中…</p> : null}
            {cardBackError ? (
              <p role="alert" className="formal-settings-error">
                {cardBackError}
              </p>
            ) : null}
            {settings.cardBackImage ? (
              <div className="formal-settings-preview formal-settings-back-preview">
                <RuntimeAssetImage asset={settings.cardBackImage} alt="裏面画像プレビュー" fallback={null} />
              </div>
            ) : null}
          </section>

          <section className="formal-settings-section">
            <h3>枠線</h3>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-border"
                data-testid="formal-settings-border-black"
                checked={settings.cardBorderMode === 'BLACK'}
                onChange={() => onSettingsChange((current) => ({ ...current, cardBorderMode: 'BLACK' }))}
              />
              黒
            </label>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-border"
                data-testid="formal-settings-border-white"
                checked={settings.cardBorderMode === 'WHITE'}
                onChange={() => onSettingsChange((current) => ({ ...current, cardBorderMode: 'WHITE' }))}
              />
              白
            </label>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-border"
                data-testid="formal-settings-border-none"
                checked={settings.cardBorderMode === 'NONE'}
                onChange={() => onSettingsChange((current) => ({ ...current, cardBorderMode: 'NONE' }))}
              />
              なし
            </label>
          </section>

          <section className="formal-settings-section">
            <h3>ドロー</h3>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-draw"
                data-testid="formal-settings-draw-button"
                checked={settings.drawMode === 'BUTTON'}
                onChange={() => onSettingsChange((current) => ({ ...current, drawMode: 'BUTTON' }))}
              />
              「1枚引く」ボタン
            </label>
            <label className="formal-settings-radio formal-settings-radio-disabled">
              <input type="radio" name="formal-settings-draw" data-testid="formal-settings-draw-direct" checked={false} disabled />
              山札から直接ドラッグ（今後対応）
            </label>
          </section>

          <section className="formal-settings-section">
            <h3>ドロー時のカードの向き</h3>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-draw-face"
                data-testid="formal-settings-draw-face-back"
                checked={settings.drawFace === 'back'}
                onChange={() => onSettingsChange((current) => ({ ...current, drawFace: 'back' }))}
              />
              裏向き
            </label>
            <label className="formal-settings-radio">
              <input
                type="radio"
                name="formal-settings-draw-face"
                data-testid="formal-settings-draw-face-front"
                checked={settings.drawFace === 'front'}
                onChange={() => onSettingsChange((current) => ({ ...current, drawFace: 'front' }))}
              />
              表向き
            </label>
          </section>
        </div>
      </div>
    </div>
  )
}
