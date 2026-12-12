import { expect, it } from 'vitest'
import { classifyBackend } from '../perf/environment'

it('accepts only a renderer that identifies Metal and rejects software rendering', () => {
  for (const value of [null, '', 'Apple M4', 'OpenGL', 'Metallic']) expect(classifyBackend(value)).toBe('unverified')
  expect(classifyBackend('ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)')).toBe('metal')
  expect(classifyBackend('ANGLE (SwiftShader, Metal)')).toBe('swiftshader')
})
