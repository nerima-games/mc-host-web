import { chunkShaderSource, particleShaderSource, translucentChunkShaderSource, waterShaderSource } from '@nerima-games/mc-render'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { withOutputColor, worldThree } from '../apps/web/entrypoints/host-post-processing'

const SAMPLE = 'texture2D(uRefractionMap, distorted)'

describe('world shaders under post-processing', () => {
  it.each([
    ['chunk', chunkShaderSource().fragmentShader, 0],
    ['particle', particleShaderSource().fragmentShader, 0],
    ['translucent chunk', translucentChunkShaderSource().fragmentShader, 1],
    ['water', waterShaderSource().fragmentShader, 1],
  ] as const)('converts what the %s shader writes and reads', (_name, source, samples) => {
    const shader = withOutputColor(source)
    expect(shader.match(/void main\(\)/gu)).toHaveLength(1)
    expect(shader.trimEnd().endsWith('gl_FragColor = linearToOutputTexel(sRGBTransferEOTF(max(gl_FragColor, 0.0)));\n}')).toBe(true)
    expect(source.split(SAMPLE)).toHaveLength(samples + 1)
    expect(shader.split(`sRGBTransferOETF(${SAMPLE})`)).toHaveLength(samples + 1)
  })

  it('refuses a shader whose shape it does not know', () => {
    expect(() => withOutputColor('void other() {}')).toThrow('no main function')
    expect(() => withOutputColor('uniform sampler2D uRefractionMap;\nvoid main() { gl_FragColor = texture(uRefractionMap, uv); }')).toThrow('refraction map')
  })

  it('stays a shader material of three, and a copy is converted once', () => {
    const material = new worldThree.ShaderMaterial({ fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' })
    expect(material).toBeInstanceOf(THREE.ShaderMaterial)
    expect(material.clone().fragmentShader).toBe(material.fragmentShader)
    material.dispose()
  })
})
