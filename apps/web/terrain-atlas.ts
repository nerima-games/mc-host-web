/// <reference types="vite/client" />
import { ATLAS_PIXELS } from '@nerima-games/mc-render'
import { Result } from 'effect'
import * as THREE from 'three'
import atlasUrl from '../../node_modules/@nerima-games/mc-render/dist/assets/block-textures/atlas.png?url&no-inline'
import { atlasMipLevels, type AtlasLevel } from './atlas-mipmaps'

const TERRAIN_ATLAS_HREF: string = new URL(atlasUrl, import.meta.url).href

export type TerrainAtlasFailure = Readonly<{
  _tag: 'TerrainAtlasFailure'
  reason: 'unreadable' | 'unexpected-size'
  cause: unknown
}>

const readAtlasPixels = async (href: string): Promise<AtlasLevel> => {
  const response = await fetch(href)
  if (!response.ok) throw new Error(`terrain atlas request returned ${String(response.status)}`)
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' })
  try {
    const { width, height } = image
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (context === null) throw new Error('terrain atlas needs a 2d canvas context')
    context.drawImage(image, 0, 0)
    return { data: new Uint8Array(context.getImageData(0, 0, width, height).data), width, height }
  } finally {
    image.close()
  }
}

/** The chunk shader puts the image's top row at v = 1 and writes texels to the canvas unconverted. */
export const terrainAtlasTexture = (base: AtlasLevel): Result.Result<THREE.DataTexture, TerrainAtlasFailure> => {
  if (base.width !== ATLAS_PIXELS || base.height !== ATLAS_PIXELS) {
    return Result.fail({
      _tag: 'TerrainAtlasFailure',
      reason: 'unexpected-size',
      cause: { width: base.width, height: base.height },
    })
  }
  const texture = new THREE.DataTexture(base.data, base.width, base.height, THREE.RGBAFormat)
  texture.flipY = true
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestMipmapLinearFilter
  texture.mipmaps = atlasMipLevels(base)
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return Result.succeed(texture)
}

export const loadTerrainAtlas = async (
  href: string = TERRAIN_ATLAS_HREF,
): Promise<Result.Result<THREE.DataTexture, TerrainAtlasFailure>> => {
  try {
    return terrainAtlasTexture(await readAtlasPixels(href))
  } catch (cause) {
    return Result.fail({ _tag: 'TerrainAtlasFailure', reason: 'unreadable', cause })
  }
}
