import { describe, expect, it } from 'vitest'
import {
  type CardContentId,
  type CreatorCardLayout,
  type FieldId,
  type TemplateId,
  wholeImageCardLayout,
} from '../../src/creator'
import { buildPlayableDeck } from '../../src/creator-playable'
import { planCardRender, resolveCardLayout } from '../../src/ui/creator/renderer'
import {
  applySuccess,
  assetStoreWith,
  fakeRuntime,
  newProject,
  template,
  withCard,
} from './testHelpers'

/**
 * Stage 9C-4 — all three appearance states resolve through the *same* renderer
 * path (`resolveCardLayout` + `planCardRender`) that the Card editor Preview and
 * the Playable / .cgnld pipeline both use, so detaching a Card never changes
 * what is drawn.
 */

const PROJECT_ID = '9c4a0000-0000-4000-8000-000000000001'
const TEMPLATE_ID = '9c4a0000-0000-4000-8000-000000000002'
const FIELD_ID = '9c4a0000-0000-4000-8000-000000000003'
const CARD_ID = '9c4a0000-0000-4000-8000-000000000004'

function planFor(project: ReturnType<typeof newProject>, id = CARD_ID) {
  const card = project.cardContents[id]
  return planCardRender({
    cardName: card.name,
    fields: card.fields,
    imageAssetId: card.imageAssetId,
    layout: resolveCardLayout(project, card),
  })
}

function templateLayout(project: ReturnType<typeof newProject>): CreatorCardLayout {
  const t = project.templates[TEMPLATE_ID]
  return { canvas: t.canvas, imageSlot: t.imageSlot, nameField: t.nameField, textFields: t.textFields }
}

describe('Stage 9C-4 — appearance stays put across states', () => {
  it('§ A Template → C individual layout (copy of the Template) renders identically', () => {
    let project = applySuccess(
      newProject(PROJECT_ID),
      { type: 'addTemplate', template: template('Cost') },
      TEMPLATE_ID,
      FIELD_ID,
    )
    project = applySuccess(project, { type: 'addCardContent' }, CARD_ID)
    project = applySuccess(project, {
      type: 'setCardTemplate',
      cardContentId: CARD_ID as CardContentId,
      templateId: TEMPLATE_ID as TemplateId,
    })
    project = applySuccess(project, {
      type: 'setCardFieldValue',
      cardContentId: CARD_ID as CardContentId,
      fieldId: FIELD_ID as FieldId,
      value: '5',
    })

    const planAsTemplate = planFor(project)

    project = applySuccess(project, {
      type: 'updateCardLayout',
      cardContentId: CARD_ID as CardContentId,
      layout: templateLayout(project),
    })
    expect(project.cardContents[CARD_ID].useTemplate).toBe(false)
    expect(project.cardContents[CARD_ID].customLayout).not.toBeNull()

    expect(planFor(project)).toEqual(planAsTemplate)
  })

  it('§ B no-template → C individual layout (copy of the whole-image SSOT) draws the same pixels', () => {
    let project = applySuccess(newProject(PROJECT_ID), { type: 'addCardContent' }, CARD_ID)

    const planNoTemplate = planFor(project)
    expect(planNoTemplate.hasLayout).toBe(false)
    expect(planNoTemplate.width).toBe(744)

    project = applySuccess(project, {
      type: 'updateCardLayout',
      cardContentId: CARD_ID as CardContentId,
      layout: wholeImageCardLayout(),
    })
    const planCustom = planFor(project)

    // `hasLayout` is metadata about which state the Card is in; everything the
    // renderer actually draws is unchanged.
    expect(planCustom.width).toBe(planNoTemplate.width)
    expect(planCustom.height).toBe(planNoTemplate.height)
    expect(planCustom.background).toBe(planNoTemplate.background)
    expect(planCustom.ops).toEqual(planNoTemplate.ops)
  })

  it('§ a detached (state C) Card still builds into a Playable deck', async () => {
    let project = applySuccess(
      newProject(PROJECT_ID),
      { type: 'addTemplate', template: template('Cost') },
      TEMPLATE_ID,
      FIELD_ID,
    )
    project = applySuccess(project, { type: 'addCardContent' }, CARD_ID)
    project = applySuccess(project, {
      type: 'setCardTemplate',
      cardContentId: CARD_ID as CardContentId,
      templateId: TEMPLATE_ID as TemplateId,
    })
    project = applySuccess(project, { type: 'setCardFieldValue', cardContentId: CARD_ID as CardContentId, fieldId: FIELD_ID as FieldId, value: '2' })
    project = applySuccess(project, {
      type: 'updateCardLayout',
      cardContentId: CARD_ID as CardContentId,
      layout: { ...templateLayout(project), canvas: { width: 360, height: 480, backgroundColor: '#f0f0f0' } },
    })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_ID as CardContentId, count: 1 })
    project = withCard(project, CARD_ID, { name: 'C' })

    const built = await buildPlayableDeck(project, assetStoreWith([]), fakeRuntime())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.deck.cards).toHaveLength(1)
  })
})
