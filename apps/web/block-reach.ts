import { CREATIVE_BLOCK_REACH, DEFAULT_BLOCK_REACH, type BlockReach } from '@nerima-games/mx-gameplay'

export const blockReachFor = (isCreativeMode: boolean): BlockReach =>
  isCreativeMode ? CREATIVE_BLOCK_REACH : DEFAULT_BLOCK_REACH

export const WITHER_MELEE_REACH = 5
export const ENDER_DRAGON_MELEE_REACH = 8
export const END_PORTAL_FRAME_SEARCH_DISTANCE = 9
