import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactElement,
} from 'react'
import { MAX_PROJECT_FIELDS } from '../../creator'
import { isImageCandidate } from './bulkImageCards'
import type {
  CardContentId,
  CreatorCardContent,
  FieldId,
  TemplateId,
} from '../../creator'
import { CardThumbnail } from './CardThumbnail'
import type { CreatorViewContext } from './creatorViewContext'
import { useTouchLayout } from '../useTouchLayout'
import {
  addSessionCardContent,
  addSessionFieldDefinition,
  addSessionTemplate,
  createSessionCardFromTemplate,
  deleteSessionCardContent,
  deleteSessionFieldDefinition,
  duplicateSessionCardContent,
  renameSessionFieldDefinition,
  setSessionCardFieldValue,
  setSessionCardName,
  setSessionDeckEntryCount,
} from './creatorSession'
import { createDefaultTemplateInput } from './templateDefaults'

interface CardListViewProps {
  readonly ctx: CreatorViewContext
  /**
   * Bulk Image import — image files dropped on, or picked for, the Card list.
   * CreatorApp shows the confirmation and runs the import; the list only detects
   * the drop / picker selection.
   */
  readonly onImagesDropped?: (files: readonly File[]) => void
  /** True while the Bulk Image confirmation is open or an import is running. */
  readonly imageImportBusy?: boolean
}

/**
 * The management screen. Cards are a single plain table: No / 画像 / カード名 /
 * 枚数 and every Project Field as an editable column. There is no per-row action
 * column — the user selects a card row and applies 編集 / 複製 / 削除 from the
 * toolbar above the table. A Project Field is just "a column of the card list",
 * so "＋ 項目を追加" lives with the column controls, on the right. Templates sit
 * in a matching table below; heavy per-card editing still lives in the editor.
 */
export function CardListView({
  ctx,
  onImagesDropped,
  imageImportBusy = false,
}: CardListViewProps): ReactElement {
  const { project } = ctx.session
  const { busy } = ctx
  const [newColumnLabel, setNewColumnLabel] = useState('')
  const [renamingFieldId, setRenamingFieldId] = useState<FieldId | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [addingColumn, setAddingColumn] = useState(false)
  const [focusCardId, setFocusCardId] = useState<CardContentId | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const imagePickerRef = useRef<HTMLInputElement>(null)
  // The name input of the card that should take focus after an add / create — see
  // the focus effect below. Attached only to that one row.
  const focusInputRef = useRef<HTMLInputElement>(null)
  // Session-local delete preference — never persisted (not in the Project model,
  // .cgnlp, or storage); resets to off on reload.
  const [skipZeroCountDeleteConfirm, setSkipZeroCountDeleteConfirm] = useState(false)

  // Phase 4-B — on touch layouts the table is drawn as one block per card (CSS
  // only, so the inputs and their state are the same elements), and the parts
  // used less often are folded away so the cards come first.
  const touchLayout = useTouchLayout()
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [fieldsOpen, setFieldsOpen] = useState(false)

  const imageImportAvailable = onImagesDropped !== undefined
  const dndEnabled = imageImportAvailable && !busy && !imageImportBusy

  /** Files chosen through the "画像を一括追加" picker feed the same import flow as a drop. */
  function onImagesPicked(event: ChangeEvent<HTMLInputElement>): void {
    const files = Array.from(event.target.files ?? [])
    // Reset immediately so re-selecting the same file still fires `change`.
    event.target.value = ''
    if (files.length > 0) onImagesDropped?.(files.filter(isImageCandidate))
  }

  /** True when a drag carries files (not e.g. a text selection or a table row). */
  function dragHasFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function onDragOver(event: DragEvent<HTMLDivElement>): void {
    if (!dndEnabled || !dragHasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragActive) setDragActive(true)
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>): void {
    // Ignore leaves into a child element.
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragActive(false)
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    if (!dndEnabled || !dragHasFiles(event)) return
    event.preventDefault()
    setDragActive(false)
    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length > 0) onImagesDropped?.(files.filter(isImageCandidate))
  }

  const fields = project.fieldDefinitions
  const cards = project.cardOrder.map((id) => project.cardContents[id])
  const templates = Object.values(project.templates)

  /** Copies actually in the deck — the sum of every DeckEntry count (count 0 adds nothing). */
  const deckTotalCopies = Object.values(project.deck.entries).reduce(
    (sum, entry) => sum + entry.count,
    0,
  )

  /**
   * The selected card lives on CreatorApp (so it survives an editor
   * round-trip). Treat a selection that is no longer in `cardOrder` (deleted)
   * as none, so the toolbar operations only ever act on a card that exists.
   */
  const selectedCardId =
    ctx.selectedCardId !== null && project.cardOrder.includes(ctx.selectedCardId)
      ? ctx.selectedCardId
      : null
  const hasSelection = selectedCardId !== null
  const selectedIndex = selectedCardId !== null ? project.cardOrder.indexOf(selectedCardId) : -1
  const selectedName = selectedCardId !== null ? project.cardContents[selectedCardId].name.trim() : ''

  /**
   * Give the freshly added / created card's name input focus WITHOUT scrolling
   * to it (React's `autoFocus` calls `focus()` with no `preventScroll`, which
   * would yank a below-the-fold new row into view). The new row is appended at
   * the tail, so leaving the viewport where it was is the desired behaviour;
   * native browser scroll anchoring handles list-length changes on its own.
   * `focusCardId` is left set (as before) — a mount-once signal; the effect only
   * re-runs when it changes to another card. On a phone the new row is brought
   * into view instead: the "add" button is always on screen there, so the row
   * would otherwise be created, and typed into, out of sight.
   */
  useEffect(() => {
    if (focusCardId === null) return
    focusInputRef.current?.focus({ preventScroll: true })
    if (touchLayout) focusInputRef.current?.scrollIntoView?.({ block: 'center' })
    // Only a newly added card moves the page, never a layout change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCardId])

  function addCard(): void {
    if (busy) return
    const result = addSessionCardContent(ctx.session, ctx.runtime)
    if (ctx.applyResult(result) && result.ok) {
      // Stay on the card list; the user opens the editor explicitly via "編集".
      const order = result.session.project.cardOrder
      const created = order[order.length - 1]
      if (created) {
        setFocusCardId(created)
        ctx.selectCard(created)
      }
    }
  }

  function setName(cardContentId: CardContentId, name: string): void {
    if (busy) return
    ctx.applyResult(setSessionCardName(ctx.session, cardContentId, name))
  }

  function changeCount(cardContentId: CardContentId, current: number, delta: number): void {
    if (busy) return
    const next = Math.max(0, current + delta)
    if (next === current) return
    ctx.applyResult(setSessionDeckEntryCount(ctx.session, cardContentId, next))
  }

  function editSelectedCard(): void {
    if (busy || !selectedCardId) return
    ctx.navigate({ kind: 'editor', target: { kind: 'card', cardContentId: selectedCardId } })
  }

  function duplicateSelectedCard(): void {
    if (busy || !selectedCardId) return
    ctx.applyResult(duplicateSessionCardContent(ctx.session, selectedCardId, ctx.runtime))
  }

  function deleteSelectedCard(): void {
    if (busy || !selectedCardId) return
    // A Card with any copies in the deck always confirms; the checkbox only ever
    // skips the confirm for a deck count of 0.
    const deckCount = project.deck.entries[selectedCardId]?.count ?? 0
    if (deckCount > 0 || !skipZeroCountDeleteConfirm) {
      const name = project.cardContents[selectedCardId]?.name ?? ''
      const shown = name.trim().length > 0 ? name : 'このカード'
      if (!confirmDialog(`「${shown}」を削除しますか？`)) return
    }
    // The neighbour to select next: the Card that shifts into the deleted slot
    // (the "next" Card), or the one before it, computed from the post-delete
    // order. On a failed delete or a cancelled confirm, selection is untouched.
    // The viewport is left to the browser's native scroll anchoring — no manual
    // scroll correction (that double-counted the browser and caused a one-row
    // jump; see Stage 9C-7 follow-up 2).
    const indexBefore = project.cardOrder.indexOf(selectedCardId)
    const result = deleteSessionCardContent(ctx.session, selectedCardId)
    if (!ctx.applyResult(result) || !result.ok) return
    const orderAfter = result.session.project.cardOrder
    ctx.selectCard(orderAfter[indexBefore] ?? orderAfter[indexBefore - 1] ?? null)
  }

  function setFieldValue(cardContentId: CardContentId, fieldId: FieldId, value: string): void {
    ctx.applyResult(setSessionCardFieldValue(ctx.session, cardContentId, fieldId, value))
  }

  function addColumn(): void {
    if (busy) return
    // A blank / whitespace-only name is allowed: the session op auto-assigns
    // `メモ<n>` (Stage 9C-3). A typed name is trimmed and used as-is.
    const result = addSessionFieldDefinition(ctx.session, newColumnLabel.trim(), ctx.runtime)
    if (ctx.applyResult(result)) {
      setNewColumnLabel('')
      setAddingColumn(false)
    }
  }

  function startColumnRename(fieldId: FieldId, label: string): void {
    if (busy) return
    setRenamingFieldId(fieldId)
    setRenameDraft(label)
  }

  function submitColumnRename(fieldId: FieldId): void {
    if (busy) return
    const label = renameDraft.trim()
    if (label.length === 0) return
    ctx.applyResult(renameSessionFieldDefinition(ctx.session, fieldId, label))
    setRenamingFieldId(null)
  }

  function deleteColumn(fieldId: FieldId, label: string): void {
    if (busy) return
    const shown = label.trim().length > 0 ? label : 'この項目'
    if (
      !confirmDialog(
        `「${shown}」を削除しますか？\n` +
          'この項目に入力されているすべてのカードの内容と、テンプレート上の配置も削除されます。',
      )
    ) {
      return
    }
    ctx.applyResult(deleteSessionFieldDefinition(ctx.session, fieldId))
    if (renamingFieldId === fieldId) setRenamingFieldId(null)
  }

  function addTemplate(): void {
    if (busy) return
    const before = new Set(Object.keys(project.templates))
    // A new Project already ships with "Standard Card"; keep button-added
    // Templates uniquely named.
    const taken = new Set(templates.map((t) => t.name))
    let name = 'Standard Card'
    for (let n = 2; taken.has(name); n += 1) name = `Standard Card ${n}`
    const result = addSessionTemplate(ctx.session, createDefaultTemplateInput(name), ctx.runtime)
    if (ctx.applyResult(result) && result.ok) {
      const created = Object.keys(result.session.project.templates).find((id) => !before.has(id))
      if (created) {
        ctx.navigate({
          kind: 'editor',
          target: { kind: 'template', templateId: created as TemplateId },
        })
      }
    }
  }

  function createCardFromTemplate(templateId: TemplateId): void {
    if (busy) return
    const result = createSessionCardFromTemplate(ctx.session, templateId, ctx.runtime)
    if (ctx.applyResult(result) && result.ok) {
      // "このテンプレートでカード作成" adds one Card here and selects it — it does
      // NOT open the editor. The user enters the editor explicitly via "編集".
      const order = result.session.project.cardOrder
      const created = order[order.length - 1]
      if (created) {
        setFocusCardId(created)
        ctx.selectCard(created)
      }
    }
  }

  function templatePreviewCard(templateId: TemplateId): CreatorCardContent {
    return {
      cardContentId: `tpl-preview-${templateId}` as CardContentId,
      name: '',
      imageAssetId: null,
      fields: {},
      templateId,
      useTemplate: true,
      customLayout: null,
    }
  }

  const imagePicker = imageImportAvailable ? (
    <>
      <button
        type="button"
        onClick={() => imagePickerRef.current?.click()}
        disabled={!dndEnabled}
      >
        画像を一括追加
      </button>
      <input
        ref={imagePickerRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,image/png,image/jpeg"
        className="creator-visually-hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={onImagesPicked}
      />
    </>
  ) : null
  const skipConfirmToggle = (
    <label className="creator-checkbox creator-card-ops-note">
      <input
        type="checkbox"
        checked={skipZeroCountDeleteConfirm}
        disabled={busy}
        onChange={(event) => setSkipZeroCountDeleteConfirm(event.target.checked)}
      />
      0枚のカードは確認せず削除する
    </label>
  )

  return (
    <div
      className="creator-card-list"
      data-drop-active={dragActive || undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <section className="creator-templates" aria-label="Templates">
        <div className="creator-section-head">
          <h2>テンプレート</h2>
          {touchLayout && templates.length > 0 ? (
            <button
              type="button"
              className="link"
              aria-expanded={templatesOpen}
              onClick={() => setTemplatesOpen(!templatesOpen)}
            >
              {templatesOpen ? '閉じる' : `一覧を開く（${templates.length}）`}
            </button>
          ) : null}
          <button type="button" onClick={addTemplate} disabled={busy}>
            テンプレートを追加
          </button>
        </div>
        {templates.length === 0 ? (
          <p className="creator-empty">テンプレートはまだありません。</p>
        ) : touchLayout && !templatesOpen ? null : (
          <div className="creator-card-table-scroll">
            <table className="creator-template-table">
              <thead>
                <tr>
                  <th scope="col">画像</th>
                  <th scope="col">名前</th>
                  <th scope="col">デフォルト</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((template) => {
                  const isDefault = template.templateId === project.defaultTemplateId
                  const name = template.name || '（無名テンプレート）'
                  return (
                    <tr key={template.templateId}>
                      <td>
                        <CardThumbnail
                          project={project}
                          card={templatePreviewCard(template.templateId)}
                          size={64}
                        />
                      </td>
                      <td>{name}</td>
                      <td>
                        {isDefault ? (
                          <span className="creator-default-badge">★ デフォルト</span>
                        ) : null}
                      </td>
                      <td>
                        <div className="creator-card-row-actions">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              ctx.navigate({
                                kind: 'editor',
                                target: { kind: 'template', templateId: template.templateId },
                              })
                            }
                          >
                            編集
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => createCardFromTemplate(template.templateId)}
                          >
                            このテンプレートでカード作成
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="creator-cards" aria-label="Card list">
        <div className="creator-section-head">
          <h2>カード</h2>

          {/* Card operations — 編集 / 複製 / 削除 act on the selected row. */}
          <div className="creator-card-ops" role="group" aria-label="カード操作">
            <button type="button" onClick={addCard} disabled={busy}>
              カードを追加
            </button>
            {touchLayout ? null : imagePicker}
            <button type="button" onClick={editSelectedCard} disabled={busy || !hasSelection}>
              編集
            </button>
            <button type="button" onClick={duplicateSelectedCard} disabled={busy || !hasSelection}>
              複製
            </button>
            <button type="button" onClick={deleteSelectedCard} disabled={busy || !hasSelection}>
              削除
            </button>
            {touchLayout ? (
              // The group is pinned to the bottom of the screen, away from the row it acts on.
              <p className="creator-card-ops-target" data-testid="card-ops-target">
                {selectedCardId === null
                  ? 'カードをタップして選択'
                  : `選択中: ${selectedIndex + 1}. ${selectedName || '（無名カード）'}`}
              </p>
            ) : (
              skipConfirmToggle
            )}
          </div>
          {touchLayout ? (
            <div className="creator-card-options">
              {imagePicker}
              {skipConfirmToggle}
            </div>
          ) : null}

          <span className="creator-deck-total" data-testid="card-list-deck-total">
            合計 {deckTotalCopies}枚
          </span>

          {/* Project Field / メモ column controls — the right-hand context. */}
          <div className="creator-card-columns" role="group" aria-label="項目">
            <span className="creator-card-columns-title">項目</span>
            {addingColumn ? (
              <form
                className="creator-card-columns-add"
                onSubmit={(event) => {
                  event.preventDefault()
                  addColumn()
                }}
              >
                <label>
                  新しい項目名
                  <input
                    type="text"
                    autoFocus
                    value={newColumnLabel}
                    placeholder="空欄なら自動で命名"
                    disabled={busy}
                    onChange={(event) => setNewColumnLabel(event.target.value)}
                  />
                </label>
                <button type="submit" disabled={busy}>
                  追加
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setAddingColumn(false)
                    setNewColumnLabel('')
                  }}
                >
                  キャンセル
                </button>
              </form>
            ) : fields.length >= MAX_PROJECT_FIELDS ? (
              <span className="creator-meta">項目は最大 {MAX_PROJECT_FIELDS} 件まで追加できます。</span>
            ) : (
              <button type="button" disabled={busy} onClick={() => setAddingColumn(true)}>
                ＋ 項目を追加
              </button>
            )}
            {touchLayout && fields.length > 0 ? (
              <button
                type="button"
                className="link"
                aria-expanded={fieldsOpen}
                onClick={() => setFieldsOpen(!fieldsOpen)}
              >
                {fieldsOpen ? '項目の管理を閉じる' : '項目を管理'}
              </button>
            ) : null}
          </div>
        </div>

        {imageImportAvailable ? (
          dragActive ? (
            <p className="creator-drop-hint" role="status">
              画像をドロップしてカードを追加
            </p>
          ) : (
            <p className="creator-meta creator-drop-note">
              画像は「画像を一括追加」またはドラッグ＆ドロップで追加できます（PNG / JPEG）
            </p>
          )
        ) : null}

        {cards.length === 0 ? (
          <p className="creator-empty">カードはまだありません。「カードを追加」で追加します。</p>
        ) : null}

        {cards.length > 0 || fields.length > 0 ? (
          <div className="creator-card-table-scroll">
            <table className="creator-card-table" data-fields-open={fieldsOpen || undefined}>
              <thead>
                <tr>
                  <th scope="col" className="creator-card-col-no">
                    No
                  </th>
                  <th scope="col">画像</th>
                  <th scope="col">カード名</th>
                  <th scope="col">枚数</th>
                  {fields.map((definition) => {
                    const label = definition.label || '（無名の項目）'
                    return (
                      <th scope="col" key={definition.fieldId}>
                        {renamingFieldId === definition.fieldId ? (
                          <form
                            className="creator-col-rename"
                            onSubmit={(event) => {
                              event.preventDefault()
                              submitColumnRename(definition.fieldId)
                            }}
                          >
                            <label>
                              項目名
                              <input
                                type="text"
                                autoFocus
                                value={renameDraft}
                                disabled={busy}
                                onChange={(event) => setRenameDraft(event.target.value)}
                              />
                            </label>
                            <button
                              type="submit"
                              disabled={busy || renameDraft.trim().length === 0}
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRenamingFieldId(null)}
                            >
                              キャンセル
                            </button>
                          </form>
                        ) : (
                          <span className="creator-col-head">
                            <span className="creator-col-label">{label}</span>
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`「${label}」の項目名を変更`}
                              onClick={() => startColumnRename(definition.fieldId, definition.label)}
                            >
                              項目名を変更
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`「${label}」の項目を削除`}
                              onClick={() => deleteColumn(definition.fieldId, definition.label)}
                            >
                              項目を削除
                            </button>
                          </span>
                        )}
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {cards.map((card, index) => {
                  const count = project.deck.entries[card.cardContentId]?.count ?? 0
                  const rowLabel = card.name.trim().length > 0 ? card.name : `カード${index + 1}`
                  const isSelected = card.cardContentId === selectedCardId
                  return (
                    <tr
                      key={card.cardContentId}
                      className="creator-card-row"
                      data-card-content-id={card.cardContentId}
                      data-selected={isSelected}
                      aria-label={`${rowLabel} を選択`}
                      tabIndex={0}
                      onClick={() => ctx.selectCard(card.cardContentId)}
                      onKeyDown={(event) => {
                        // Only a key on the row itself selects it — never a
                        // bubbled key from an input / button in a cell.
                        if (event.target !== event.currentTarget) return
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        ctx.selectCard(card.cardContentId)
                      }}
                    >
                      <td className="creator-card-col-no">{index + 1}</td>
                      <td className="creator-card-col-thumb">
                        <CardThumbnail
                          project={project}
                          card={card}
                          size={80}
                          assets={ctx.session.assets}
                        />
                      </td>
                      <td className="creator-card-col-name">
                        <input
                          type="text"
                          className="creator-card-name-input"
                          aria-label={`カード名 ${index + 1}`}
                          placeholder="（無名カード）"
                          ref={card.cardContentId === focusCardId ? focusInputRef : undefined}
                          value={card.name}
                          disabled={busy}
                          onChange={(event) => setName(card.cardContentId, event.target.value)}
                        />
                      </td>
                      <td className="creator-card-col-count">
                        <span className="creator-card-count" aria-label={`${rowLabel} の枚数`}>
                          <button
                            type="button"
                            aria-label="枚数を減らす"
                            disabled={busy || count === 0}
                            onClick={() => changeCount(card.cardContentId, count, -1)}
                          >
                            −
                          </button>
                          <span data-testid="selected-count">{count}</span>
                          <button
                            type="button"
                            aria-label="枚数を増やす"
                            disabled={busy}
                            onClick={() => changeCount(card.cardContentId, count, 1)}
                          >
                            ＋
                          </button>
                        </span>
                      </td>
                      {fields.map((definition) => (
                        <td
                          key={definition.fieldId}
                          className="creator-card-col-field"
                          data-label={definition.label || '（無名の項目）'}
                        >
                          <input
                            type="text"
                            className="creator-card-field-cell"
                            aria-label={`${definition.label || '項目'} ${index + 1}`}
                            value={card.fields[definition.fieldId] ?? ''}
                            disabled={busy}
                            onChange={(event) =>
                              setFieldValue(card.cardContentId, definition.fieldId, event.target.value)
                            }
                          />
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {/*
          A blank tail reserve (Stage 9C-7 follow-up 3): keeps the document's
          scrollable range from shrinking the instant a card near the bottom is
          removed, so the browser does not clamp the viewport upward. Purely
          visual whitespace — not focusable, ignores the pointer. Only when the
          list has rows.
        */}
        {cards.length > 0 ? (
          <div className="creator-card-list-scroll-reserve" aria-hidden="true" />
        ) : null}
      </section>
    </div>
  )
}

/** `window.confirm` where available (jsdom / SSR safe), defaulting to "yes". */
function confirmDialog(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
  return window.confirm(message)
}

export default CardListView
