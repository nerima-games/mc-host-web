import type { Page } from '@playwright/test'

export type TextReading = {
  readonly text: string
  readonly px: number
  readonly font: string
  /** `null` when the text lies over an image or the game world, where no single ratio exists. */
  readonly contrast: number | null
}

export type TargetReading = { readonly name: string; readonly width: number; readonly height: number }

/** Every visible text with its font size and its WCAG 2 contrast ratio against the colours painted behind it. */
export const readTexts = (page: Page): Promise<TextReading[]> => page.evaluate(() => {
  type Rgba = [number, number, number, number]
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  if (context === null) throw new Error('no 2d canvas')
  const rgba = (color: string): Rgba => {
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data
    return [r, g, b, a / 255]
  }
  const over = (top: Rgba, under: Rgba): Rgba => {
    const mix = (index: 0 | 1 | 2): number => top[index] * top[3] + under[index] * (1 - top[3])
    return [mix(0), mix(1), mix(2), 1]
  }
  const luminance = (color: Rgba): number => {
    const [r, g, b] = color.slice(0, 3).map((value) => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (left: Rgba, right: Rgba): number => {
    const [dark, light] = [luminance(left), luminance(right)].sort((a, b) => a - b) as [number, number]
    return (light + 0.05) / (dark + 0.05)
  }
  const backdrop = (element: Element): Rgba | null => {
    const layers: Rgba[] = []
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at)
      if (style.backgroundImage !== 'none' || Number(style.opacity) < 1) return null
      const color = rgba(style.backgroundColor)
      layers.push(color)
      if (color[3] === 1) return layers.reduceRight((under, layer) => over(layer, under))
    }
    return null
  }
  const found: TextReading[] = []
  for (const element of document.body.querySelectorAll('*')) {
    const text = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join(' ').trim()
    const box = element.getBoundingClientRect()
    if (text === '' || box.width <= 1 || box.height <= 1 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    // WCAG 1.4.3 exempts a disabled control.
    if (element.closest(':disabled, [aria-disabled="true"]') !== null) continue
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    // Another screen covers it, so nobody reads it; `pointer-events: none` text hits what is under it instead.
    if (top !== null && getComputedStyle(element).pointerEvents !== 'none' && !element.contains(top) && !top.contains(element)) continue
    const style = getComputedStyle(element)
    const under = backdrop(element)
    found.push({
      text: text.slice(0, 60),
      px: Number.parseFloat(style.fontSize),
      font: style.fontFamily,
      contrast: under === null ? null : ratio(over(rgba(style.color), under), under),
    })
  }
  return found
})

/**
 * The size of each control's touch area: how far from its centre, along each axis, a
 * touch still reaches it. A hotbar slot may be drawn smaller than it is touched.
 */
export const readTargets = (page: Page): Promise<TargetReading[]> => page.evaluate(() => {
  const found: TargetReading[] = []
  for (const control of document.querySelectorAll('button, a[href], input, select, [role="button"]')) {
    // A control wrapped in a label is touched through the label.
    const area = control.closest('label') ?? control
    const box = area.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || !control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    const hits = (dx: number, dy: number): boolean => {
      const at = document.elementFromPoint(x + dx, y + dy)
      return at !== null && area.contains(at)
    }
    if (!hits(0, 0)) continue
    const reach = (dx: number, dy: number): number => {
      let distance = 0
      // The middle of each half pixel, so that a 44 px control reads as 44 whichever edge belongs to it.
      while (distance < 200 && hits(dx * (distance + 0.25), dy * (distance + 0.25))) distance += 0.5
      return distance
    }
    found.push({
      name: control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName,
      width: reach(-1, 0) + reach(1, 0),
      height: reach(0, -1) + reach(0, 1),
    })
  }
  return found
})
