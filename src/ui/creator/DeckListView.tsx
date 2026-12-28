import { useMemo, useRef, useState, type ReactElement } from 'react'
import type { DeckLibraryId, DeckLibraryRecordSummary } from '../../creator-library'
import type { CreatorViewContext } from './creatorViewContext'
import type { DeckLibraryUi } from './creatorLibraryController'

const EMPTY_RECORDS: readonly DeckLibraryRecordSummary[] = []

interface DeckListViewProps {
  readonly ctx: CreatorViewContext
  /**
   * Whether a deck is currently open for editing. `false` = the Creator has
   * just started and nothing is being worked on: no "作成中" pseudo-row.
   */
  readonly hasWorkspace: boolean
  /** Replaces the whole session with a brand new empty project. */
  readonly onNewDeck: () => void
  /**
   * Reads an external `.cgnlp` in as the new edit target. Same handler the
   * editor used before — it still routes through `importCgnlp` and the unsaved
   * replacement guard; only the entry point moved here, beside "新しいデッキ".
   */
  readonly onImportFile: (file: Blob) => void
  readonly library: DeckLibraryUi
  readonly activeLibraryId: DeckLibraryId | null
  readonly sessionDirty: boolean
}

/** Human-friendly `YYYY/MM/DD HH:mm` (falls back to the raw string). */
function formatTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

/**
 * The Deck Library screen. Its job is to browse stored decks — search, tag
 * filter, and the saved-deck list are the whole point of the screen, so those
 * lead.
 *
 * The one current-session affordance is a single "作成中" pseudo-row at the head
 * of the list, shown only while the current Project is not in the Library
 * (`activeLibraryId === null`). It looks like a Library row but is NOT a
 * repository record: no auto-save, no fake `DeckLibraryRecord`, no provisional
 * `libraryId`. Its "保存" promotes it to a real Library entry; its "編集" just
 * navigates to the card list.
 *
 * It never touches IndexedDB, `.cgnlp` serialisation, or the session CAS itself
 * — every user intent is forwarded to {@link DeckLibraryUi}.
 */
export function DeckListView({
  ctx,
  hasWorkspace,
  onNewDeck,
  onImportFile,
  library,
  activeLibraryId,
  sessionDirty,
}: DeckListViewProps): ReactElement {
  /** The real `.cgnlp` picker, kept out of sight behind "編集用ファイルを読み込む". */
  const loadInputRef = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<DeckLibraryId | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  /**
   * UI-only: the row the user last clicked on the Deck Library screen. It is
   * *not* `activeLibraryId` — that is the entry the current CreatorSession is
   * associated with. Both can coexist (edit A, click B). Never leaves this
   * component; never touches CreatorProject / `.cgnlp` / repository metadata.
   * Seeded from `activeLibraryId` on mount (§10).
   */
  const [rawSelectedId, setRawSelectedId] = useState<DeckLibraryId | null>(() => activeLibraryId)

  const busy = ctx.busy || library.busy
  const project = ctx.session.project
  const draftName =
    project.projectName != null && project.projectName.trim().length > 0
      ? project.projectName
      : '（名称未設定のデッキ）'
  const records = useMemo(
    () => (library.state.kind === 'ready' ? library.state.records : EMPTY_RECORDS),
    [library.state],
  )

  // A selected row that no longer exists (deleted) is dropped here, in render,
  // rather than in an effect — so §14 / §38 fall out for free. A row merely
  // hidden by the search / tag filter is still in `records`, so selection
  // survives a filter and comes back when it clears (§19).
  const selectedLibraryId =
    rawSelectedId !== null && records.some((row) => row.libraryId === rawSelectedId)
      ? rawSelectedId
      : null

  const tagCandidates = useMemo(
    () => [...new Set(records.flatMap((row) => row.tags))].sort((a, b) => a.localeCompare(b)),
    [records],
  )

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return records.filter(
      (row) =>
        (query === '' || row.projectName.toLowerCase().includes(query)) &&
        (tagFilter === null || row.tags.includes(tagFilter)),
    )
  }, [records, search, tagFilter])

  return (
    <section className="creator-deck-list" aria-label="Deck list">
      <div className="creator-deck-list-head">
        <h2>デッキライブラリ</h2>
        <div className="creator-deck-start" role="group" aria-label="編集を始める">
          <button type="button" className="link" disabled={busy} onClick={onNewDeck}>
            新しいデッキ
          </button>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => loadInputRef.current?.click()}
          >
            編集用ファイルを読み込む
          </button>
          <input
            ref={loadInputRef}
            className="creator-visually-hidden"
            type="file"
            accept=".cgnlp,application/octet-stream"
            aria-label="編集用ファイルを読み込む"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) onImportFile(file)
            }}
          />
        </div>
      </div>

      <label className="creator-deck-search">
        デッキ名で検索
        <input
          type="search"
          value={search}
          disabled={busy}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>

      {tagCandidates.length > 0 ? (
        <div className="creator-deck-tag-filter" role="group" aria-label="Tag filter">
          {tagCandidates.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed={tagFilter === tag}
              disabled={busy}
              onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
            >
              {tag}
            </button>
          ))}
          {tagFilter !== null ? (
            <button type="button" disabled={busy} onClick={() => setTagFilter(null)}>
              タグフィルタを解除
            </button>
          ) : null}
        </div>
      ) : null}

      {hasWorkspace && activeLibraryId === null ? (
        <div className="creator-deck-draft" data-testid="deck-draft">
          <h3 className="creator-deck-draft-head">現在作成中</h3>
          <ul className="creator-library-rows">
            <li className="creator-library-row creator-library-row--draft" data-draft="true">
              <div className="creator-library-row-main">
                <span className="creator-card-name">{draftName}</span>
                <span className="creator-draft-state" data-testid="deck-draft-state">
                  作成中
                </span>
                <span className="creator-draft-unsaved" data-testid="deck-draft-unsaved">
                  未保存
                </span>
              </div>
              <div className="creator-library-row-actions">
                {/* Saving lives on the editing screen now; this row only leads back to it. */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => ctx.navigate({ kind: 'card-list' })}
                >
                  編集
                </button>
              </div>
            </li>
          </ul>
        </div>
      ) : null}

      {library.state.kind === 'loading' ? (
        <p className="creator-empty">デッキライブラリを読み込み中…</p>
      ) : null}

      {library.state.kind === 'error' ? (
        <p className="creator-empty" data-testid="deck-library-error">
          {library.state.message}
        </p>
      ) : null}

      {library.state.kind === 'ready' && records.length === 0 ? (
        <div className="creator-empty" data-testid="deck-library-empty">
          <p>保存されたデッキはまだありません。</p>
          <button type="button" disabled={busy} onClick={onNewDeck}>
            新しいデッキを作成
          </button>
        </div>
      ) : null}

      {library.state.kind === 'ready' && records.length > 0 && filtered.length === 0 ? (
        <p className="creator-empty">条件に一致するデッキがありません。</p>
      ) : null}

      {filtered.length > 0 ? (
        <ul className="creator-library-rows">
          {filtered.map((row) => {
            const isActive = row.libraryId === activeLibraryId
            const isSelected = row.libraryId === selectedLibraryId
            const name = row.projectName.trim().length > 0 ? row.projectName : '（名称未設定）'
            return (
              <li
                key={row.libraryId}
                className="creator-library-row"
                data-active={isActive}
                data-selected={isSelected}
                tabIndex={0}
                aria-label={`${name} を選択`}
                onClick={() => setRawSelectedId(row.libraryId)}
                onKeyDown={(event) => {
                  // Only the row itself — never a bubbled key from a child
                  // button / input — toggles selection.
                  if (event.target !== event.currentTarget) return
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  setRawSelectedId(row.libraryId)
                }}
              >
                <div className="creator-library-row-main">
                  <span className="creator-card-name">{name}</span>
                  {/*
                    The edit path is now identical for every saved deck, so the
                    row no longer carries an "開いています" label. This stays only
                    as a non-visual probe so automation can still tell which row
                    the current session is associated with (row also has
                    `data-active`).
                  */}
                  {isActive ? (
                    <span
                      className="creator-visually-hidden"
                      data-testid="library-active-badge"
                    />
                  ) : null}
                  {isActive && sessionDirty ? (
                    <span className="creator-draft-unsaved" data-testid="library-active-unsaved">
                      未保存の変更あり
                    </span>
                  ) : null}
                  <span className="creator-meta">更新 {formatTimestamp(row.updatedAt)}</span>
                </div>

                <div
                  className="creator-library-row-tags"
                  aria-label={`${name} のタグ`}
                >
                  {row.tags.map((tag) => (
                    <span key={tag} className="creator-tag">
                      {tag}
                      <button
                        type="button"
                        aria-label={`タグ「${tag}」を削除`}
                        disabled={busy}
                        onClick={() =>
                          library.setTags(
                            row.libraryId,
                            row.tags.filter((each) => each !== tag),
                          )
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    aria-label={`${name} にタグを追加`}
                    placeholder="タグを追加"
                    enterKeyHint="done"
                    disabled={busy}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      const value = event.currentTarget.value
                      if (value.trim().length === 0) return
                      library.setTags(row.libraryId, [...row.tags, value])
                      event.currentTarget.value = ''
                    }}
                  />
                </div>

                <div className="creator-library-row-actions">
                  {/*
                    One "編集" affordance for every saved deck. When it is already
                    the current session, that just returns to the card list — no
                    reload, no replacement, no re-association. Otherwise it goes
                    through the existing whole-session replacement flow (the old
                    "開く").
                  */}
                  <button
                    type="button"
                    className="creator-primary"
                    disabled={busy}
                    onClick={() =>
                      isActive
                        ? ctx.navigate({ kind: 'card-list' })
                        : library.open(row.libraryId)
                    }
                  >
                    編集
                  </button>
                  {library.playInMainAvailable ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => library.playInMain(row.libraryId)}
                    >
                      このデッキで遊ぶ
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRenamingId(row.libraryId)
                      setRenameDraft(row.projectName)
                    }}
                  >
                    名前変更
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => library.duplicate(row.libraryId)}
                  >
                    複製
                  </button>
                  <button
                    type="button"
                    className="creator-danger"
                    disabled={busy}
                    onClick={() => library.remove(row.libraryId, row.projectName)}
                  >
                    削除
                  </button>
                </div>

                {renamingId === row.libraryId ? (
                  <form
                    className="creator-library-rename"
                    onSubmit={(event) => {
                      event.preventDefault()
                      library.rename(row.libraryId, renameDraft)
                      setRenamingId(null)
                    }}
                  >
                    <label>
                      新しいデッキ名
                      <input
                        type="text"
                        value={renameDraft}
                        disabled={busy}
                        onChange={(event) => setRenameDraft(event.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="creator-primary"
                      disabled={busy || renameDraft.trim().length === 0}
                    >
                      名前を保存
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRenamingId(null)}
                    >
                      キャンセル
                    </button>
                  </form>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}

export default DeckListView
