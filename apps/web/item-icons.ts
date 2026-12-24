/// <reference types="vite/client" />
import { itemIconAtlasForItemId } from '@nerima-games/mc-render'
import {
  defaultItemDisplayNameResolver,
  type ItemDisplayNameOptions,
  type ItemIconResolver,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import { Result } from 'effect'

import atlasUrl from '../../node_modules/@nerima-games/mc-render/dist/assets/item-icons/atlas.png?url&no-inline'

export const ITEM_ICON_ATLAS_HREF: string = new URL(atlasUrl, import.meta.url).href

export const itemIconResolverAt = (atlasHref: string): ItemIconResolver => (itemType) =>
  Result.map(itemIconAtlasForItemId(itemType), (icon) => ({ ...icon, url: atlasHref }))

const itemIconResolver = itemIconResolverAt(ITEM_ICON_ATLAS_HREF)

export const itemDisplayNameOptionsFor = (language: UiLanguage): ItemDisplayNameOptions => ({
  language,
  resolver: defaultItemDisplayNameResolver,
  iconResolver: itemIconResolver,
})
