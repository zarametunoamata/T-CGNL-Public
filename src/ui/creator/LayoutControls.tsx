import { useEffect, useRef, useState, type ReactElement } from 'react'
import { findFieldLabel, MAX_PROJECT_FIELDS, MAX_TEMPLATE_TEXT_FIELDS } from '../../creator'
import type {
  CreatorCardLayout,
  CreatorFieldDefinitionList,
  CreatorImageSlot,
  CreatorNameField,
  CreatorRect,
  CreatorTextField,
  FieldId,
} from '../../creator'
import { numberField } from './numberField'
import { DEFAULT_TEXT_STYLE, defaultLayoutTextField } from './templateDefaults'

interface LayoutControlsProps {
  readonly layout: CreatorCardLayout
  readonly fieldDefinitions: CreatorFieldDefinitionList
  readonly busy: boolean
  /** Called with a complete new layout on every geometry / style change. */
  readonly onChange: (next: CreatorCardLayout) => void
  /** Rename a placed Project Field (Project data — never detaches the Card). */
  readonly onRenameField: (fieldId: FieldId, label: string) => void
  /** Create a fresh Project Field (auto-named メモ<n>) and place it in this layout. */
  readonly onCreateField: () => void
}

const MAX_FIELD_PLACEMENTS = MAX_TEMPLATE_TEXT_FIELDS

function defaultImageSlot(layout: CreatorCardLayout): CreatorImageSlot {
  return {
    bounds: {
      x: 48,
      y: 48,
      width: Math.max(1, layout.canvas.width - 96),
      height: Math.max(1, Math.round(layout.canvas.height * 0.5)),
    },
    fit: 'cover',
  }
}

function defaultNameField(layout: CreatorCardLayout): CreatorNameField {
  return {
    bounds: {
      x: 48,
      y: Math.max(0, layout.canvas.height - 132),
      width: Math.max(1, layout.canvas.width - 96),
      height: 84,
    },
    style: { ...DEFAULT_TEXT_STYLE, fontSize: 40, fontWeight: 700, horizontalAlign: 'center' },
  }
}

/**
 * The shared geometry / style controls for one card appearance layout — the same
 * キャンバス / 画像枠 / カード名 / 文字項目 groups the Template editor exposes, but
 * driven directly off a {@link CreatorCardLayout} value. The component is fully
 * controlled: it holds no draft, and every change emits a complete new layout so
 * the Card appearance editor can commit it straight away (auto-detaching the
 * Card from its Template on the first real edit).
 */
export function LayoutControls({
  layout,
  fieldDefinitions,
  busy,
  onChange,
  onRenameField,
  onCreateField,
}: LayoutControlsProps): ReactElement {
  const transparent = layout.canvas.backgroundColor === null

  // Remember the last *enabled* image slot / card-name frame so unticking the
  // section and re-ticking it restores the user's geometry instead of
  // regenerating a default. The layout schema cannot hold a disabled section's
  // bounds, so this retention lives in presentation state only. Tracking the
  // latest non-null value on every render is the intended use of a ref here.
  const lastImageSlot = useRef<CreatorImageSlot | null>(layout.imageSlot)
  const lastNameField = useRef<CreatorNameField | null>(layout.nameField)
  useEffect(() => {
    if (layout.imageSlot !== null) lastImageSlot.current = layout.imageSlot
  }, [layout.imageSlot])
  useEffect(() => {
    if (layout.nameField !== null) lastNameField.current = layout.nameField
  }, [layout.nameField])

  function patchCanvas(next: Partial<CreatorCardLayout['canvas']>): void {
    onChange({ ...layout, canvas: { ...layout.canvas, ...next } })
  }

  function setImageSlot(next: CreatorImageSlot | null): void {
    onChange({ ...layout, imageSlot: next })
  }

  function patchImageBounds(next: Partial<CreatorRect>): void {
    if (layout.imageSlot === null) return
    setImageSlot({ ...layout.imageSlot, bounds: { ...layout.imageSlot.bounds, ...next } })
  }

  function setNameField(next: CreatorNameField | null): void {
    onChange({ ...layout, nameField: next })
  }

  function patchNameBounds(next: Partial<CreatorRect>): void {
    if (layout.nameField === null) return
    setNameField({ ...layout.nameField, bounds: { ...layout.nameField.bounds, ...next } })
  }

  function patchNameFontSize(fontSize: number): void {
    if (layout.nameField === null) return
    setNameField({ ...layout.nameField, style: { ...layout.nameField.style, fontSize } })
  }

  function replaceFields(nextFields: readonly CreatorTextField[]): void {
    onChange({ ...layout, textFields: nextFields })
  }

  function patchFieldById(fieldId: string, next: Partial<CreatorRect>): void {
    replaceFields(
      layout.textFields.map((field) =>
        field.fieldId === fieldId ? { ...field, bounds: { ...field.bounds, ...next } } : field,
      ),
    )
  }

  function patchFieldFontSizeById(fieldId: string, fontSize: number): void {
    replaceFields(
      layout.textFields.map((field) =>
        field.fieldId === fieldId ? { ...field, style: { ...field.style, fontSize } } : field,
      ),
    )
  }

  // The geometry a Field had when it was last turned off, so turning it back on
  // restores that placement instead of a default. Captured on the OFF toggle
  // (the placement being removed is current at that moment); reset on Card
  // switch (LayoutControls is remounted by cardContentId).
  const [retainedFields, setRetainedFields] = useState<ReadonlyMap<string, CreatorTextField>>(
    () => new Map(),
  )

  const atCap = layout.textFields.length >= MAX_FIELD_PLACEMENTS

  function toggleField(fieldId: FieldId, on: boolean): void {
    if (on) {
      if (layout.textFields.length >= MAX_FIELD_PLACEMENTS) return
      const restored =
        retainedFields.get(fieldId) ??
        defaultLayoutTextField(layout, fieldId, layout.textFields.length)
      replaceFields([...layout.textFields, { ...restored, fieldId }])
      return
    }
    const placed = layout.textFields.find((field) => field.fieldId === fieldId)
    if (placed) setRetainedFields((prev) => new Map(prev).set(fieldId, placed))
    replaceFields(layout.textFields.filter((field) => field.fieldId !== fieldId))
  }

  return (
    <div className="creator-layout-controls" data-testid="card-layout-controls">
      <fieldset>
        <legend>キャンバス</legend>
        {numberField('幅', layout.canvas.width, busy, (v) => patchCanvas({ width: v }), 1)}
        {numberField('高さ', layout.canvas.height, busy, (v) => patchCanvas({ height: v }), 1)}
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={transparent}
            disabled={busy}
            onChange={(event) =>
              patchCanvas({ backgroundColor: event.target.checked ? null : '#ffffff' })
            }
          />
          背景を透明にする
        </label>
        {transparent ? null : (
          <label className="creator-number">
            背景色
            <input
              type="text"
              value={layout.canvas.backgroundColor ?? '#ffffff'}
              disabled={busy}
              onChange={(event) => patchCanvas({ backgroundColor: event.target.value })}
            />
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend>画像枠</legend>
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={layout.imageSlot !== null}
            disabled={busy}
            onChange={(event) =>
              setImageSlot(
                event.target.checked
                  ? (lastImageSlot.current ?? defaultImageSlot(layout))
                  : null,
              )
            }
          />
          画像枠を使う
        </label>
        {layout.imageSlot !== null ? (
          <>
            {numberField('x', layout.imageSlot.bounds.x, busy, (v) => patchImageBounds({ x: v }))}
            {numberField('y', layout.imageSlot.bounds.y, busy, (v) => patchImageBounds({ y: v }))}
            {numberField('w', layout.imageSlot.bounds.width, busy, (v) => patchImageBounds({ width: v }), 1)}
            {numberField('h', layout.imageSlot.bounds.height, busy, (v) => patchImageBounds({ height: v }), 1)}
            <label className="creator-number">
              合わせ方
              <select
                value={layout.imageSlot.fit}
                disabled={busy}
                onChange={(event) => {
                  if (layout.imageSlot === null) return
                  setImageSlot({
                    ...layout.imageSlot,
                    fit: event.target.value === 'contain' ? 'contain' : 'cover',
                  })
                }}
              >
                <option value="cover">全体を覆う</option>
                <option value="contain">全体を表示</option>
              </select>
            </label>
          </>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>カード名</legend>
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={layout.nameField !== null}
            disabled={busy}
            onChange={(event) =>
              setNameField(
                event.target.checked
                  ? (lastNameField.current ?? defaultNameField(layout))
                  : null,
              )
            }
          />
          カード名を表示
        </label>
        {layout.nameField !== null ? (
          <>
            {numberField('x', layout.nameField.bounds.x, busy, (v) => patchNameBounds({ x: v }))}
            {numberField('y', layout.nameField.bounds.y, busy, (v) => patchNameBounds({ y: v }))}
            {numberField('w', layout.nameField.bounds.width, busy, (v) => patchNameBounds({ width: v }), 1)}
            {numberField('h', layout.nameField.bounds.height, busy, (v) => patchNameBounds({ height: v }), 1)}
            {numberField('文字サイズ', layout.nameField.style.fontSize, busy, (v) => patchNameFontSize(v), 1)}
          </>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>文字項目</legend>
        {fieldDefinitions.length === 0 ? (
          <p className="creator-meta">「項目を追加」で最初の項目を作成できます。</p>
        ) : (
          fieldDefinitions.map((definition) => {
            const placed = layout.textFields.find((field) => field.fieldId === definition.fieldId)
            const row =
              placed ??
              retainedFields.get(definition.fieldId) ??
              defaultLayoutTextField(layout, definition.fieldId, layout.textFields.length)
            const on = placed !== undefined
            const geomDisabled = busy || !on
            return (
              <div className="creator-template-field" key={definition.fieldId}>
                <label className="creator-checkbox">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={busy || (!on && atCap)}
                    onChange={(event) => toggleField(definition.fieldId, event.target.checked)}
                  />
                  表示
                </label>
                <label className="creator-number">
                  ラベル
                  <input
                    type="text"
                    value={findFieldLabel(fieldDefinitions, definition.fieldId) ?? ''}
                    disabled={busy}
                    onChange={(event) => onRenameField(definition.fieldId, event.target.value)}
                  />
                </label>
                {numberField('x', row.bounds.x, geomDisabled, (v) =>
                  patchFieldById(definition.fieldId, { x: v }),
                )}
                {numberField('y', row.bounds.y, geomDisabled, (v) =>
                  patchFieldById(definition.fieldId, { y: v }),
                )}
                {numberField('w', row.bounds.width, geomDisabled, (v) =>
                  patchFieldById(definition.fieldId, { width: v }), 1,
                )}
                {numberField('h', row.bounds.height, geomDisabled, (v) =>
                  patchFieldById(definition.fieldId, { height: v }), 1,
                )}
                {numberField('文字サイズ', row.style.fontSize, geomDisabled, (v) =>
                  patchFieldFontSizeById(definition.fieldId, v), 1,
                )}
              </div>
            )
          })
        )}
        <button
          type="button"
          className="creator-layout-field-add-button"
          disabled={busy || atCap || fieldDefinitions.length >= MAX_PROJECT_FIELDS}
          onClick={onCreateField}
        >
          項目を追加
        </button>
        {atCap ? (
          <p className="creator-meta">表示できる項目は最大 {MAX_FIELD_PLACEMENTS} 件です。</p>
        ) : null}
      </fieldset>
    </div>
  )
}

export default LayoutControls
