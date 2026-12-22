(() => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext
  const wrapped = new WeakSet()
  const textures = new Map()
  const renderbuffers = new Map()
  const framebuffers = new Map()
  const textureBindings = new Map()
  let activeTexture = 0
  let framebuffer = null
  let renderbuffer = null
  let capturing = false
  let drawCalls = 0
  let triangles = 0
  const key = (unit, target) => `${unit}:${target}`
  const countTriangles = (gl, mode, count, instances = 1) => {
    if (mode === gl.TRIANGLES) triangles += Math.floor(count / 3) * instances
    if (mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN) triangles += Math.max(0, count - 2) * instances
  }
  const install = (gl) => {
    if (wrapped.has(gl)) return
    wrapped.add(gl)
    const wrap = (name, observe) => {
      const original = gl[name]
      if (typeof original !== 'function') return
      gl[name] = function (...args) { observe(...args); return original.apply(this, args) }
    }
    wrap('activeTexture', (unit) => { activeTexture = unit })
    wrap('bindTexture', (target, texture) => { textureBindings.set(key(activeTexture, target), texture) })
    wrap('texImage2D', (target, level, format, width, height, ...rest) => {
      if (level === 0 && typeof width === 'number' && typeof height === 'number') {
        const texture = textureBindings.get(key(activeTexture, target))
        if (texture) textures.set(texture, { width, height, format, kind: 'texture' })
      }
    })
    wrap('texStorage2D', (target, levels, format, width, height) => {
      const texture = textureBindings.get(key(activeTexture, target))
      if (texture) textures.set(texture, { width, height, format, kind: 'texture' })
    })
    wrap('bindFramebuffer', (target, value) => { if (target !== gl.READ_FRAMEBUFFER) framebuffer = value })
    wrap('bindRenderbuffer', (target, value) => { renderbuffer = value })
    wrap('renderbufferStorage', (target, format, width, height) => {
      if (renderbuffer) renderbuffers.set(renderbuffer, { width, height, format, kind: 'renderbuffer' })
    })
    wrap('renderbufferStorageMultisample', (target, samples, format, width, height) => {
      if (renderbuffer) renderbuffers.set(renderbuffer, { width, height, format, samples, kind: 'renderbuffer' })
    })
    const attach = (attachment, resource) => {
      if (!framebuffer) return
      if (!framebuffers.has(framebuffer)) framebuffers.set(framebuffer, new Map())
      framebuffers.get(framebuffer).set(attachment, resource)
    }
    wrap('framebufferTexture2D', (target, attachment, textarget, texture) => attach(attachment, texture))
    wrap('framebufferTextureLayer', (target, attachment, texture) => attach(attachment, texture))
    wrap('framebufferRenderbuffer', (target, attachment, renderbufferTarget, value) => attach(attachment, value))
    wrap('deleteFramebuffer', (value) => framebuffers.delete(value))
    wrap('deleteTexture', (value) => textures.delete(value))
    wrap('deleteRenderbuffer', (value) => renderbuffers.delete(value))
    wrap('drawArrays', (mode, first, count) => { if (capturing) { drawCalls++; countTriangles(gl, mode, count) } })
    wrap('drawElements', (mode, count) => { if (capturing) { drawCalls++; countTriangles(gl, mode, count) } })
    wrap('drawRangeElements', (mode, first, last, count) => { if (capturing) { drawCalls++; countTriangles(gl, mode, count) } })
    wrap('drawArraysInstanced', (mode, first, count, instances) => { if (capturing) { drawCalls++; countTriangles(gl, mode, count, instances) } })
    wrap('drawElementsInstanced', (mode, count, type, offset, instances) => { if (capturing) { drawCalls++; countTriangles(gl, mode, count, instances) } })
  }
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const context = originalGetContext.apply(this, args)
    if (context && (args[0] === 'webgl' || args[0] === 'webgl2')) install(context)
    return context
  }
  globalThis.__smoke12GlCounters = {
    start() { drawCalls = 0; triangles = 0; capturing = true },
    snapshot() {
      capturing = false
      const targets = [...framebuffers.values()].map((attachments) => [...attachments].map(([attachment, value]) => ({ attachment, ...(textures.get(value) ?? renderbuffers.get(value) ?? { kind: 'unknown' }) })))
      return { drawCalls, triangles, targets }
    },
  }
})()
