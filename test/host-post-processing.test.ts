import { chunkShaderSource, particleShaderSource, waterShaderSource } from '@nerima-games/mc-render'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { withOutputColor, worldThree } from '../apps/web/entrypoints/host-post-processing'

const SAMPLE = 'texture2D(uRefractionMap, distorted)'

describe('world shaders under post-processing', () => {
  it.each([
    ['chunk', chunkShaderSource().fragmentShader, 0],
    ['particle', particleShaderSource().fragmentShader, 0],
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

  it('converts for a linear target and leaves the shader alone for the canvas, in a copy too', () => {
    const { fragmentShader } = chunkShaderSource()
    const material = new worldThree.ShaderMaterial({ fragmentShader })
    expect(material).toBeInstanceOf(THREE.ShaderMaterial)
    const compiled = (of: THREE.Material, outputColorSpace: string): string => {
      const program = { fragmentShader, outputColorSpace }
      Reflect.apply(of.onBeforeCompile, of, [program])
      return program.fragmentShader
    }
    for (const of of [material, material.clone()]) {
      expect(of.fragmentShader).toBe(fragmentShader)
      expect(compiled(of, THREE.SRGBColorSpace)).toBe(fragmentShader)
      expect(compiled(of, THREE.LinearSRGBColorSpace)).toBe(withOutputColor(fragmentShader))
    }
    material.dispose()
  })
})
