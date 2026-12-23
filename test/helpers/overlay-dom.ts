import type { DomElement, DomElementFactory, DomInputElement, DomInteractiveElement, DomNode } from '@nerima-games/mx-ui'

export class FakeElement {
  readonly nodeType: 1 = 1
  textContent: string | null = ''
  value = ''
  readonly attributes: Map<string, string> = new Map<string, string>()
  readonly children: Array<DomNode> = []
  readonly listeners: Map<string, EventListenerOrEventListenerObject> = new Map<string, EventListenerOrEventListenerObject>()
  readonly style: { readonly setProperty: () => void; readonly removeProperty: () => void } = { setProperty: (): void => undefined, removeProperty: (): void => undefined }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value) }
  removeAttribute(name: string): void { this.attributes.delete(name) }
  appendChild(child: DomNode): void { this.children.push(child) }
  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null): void {
    if (callback !== null) this.listeners.set(type, callback)
  }
  focused = false
  focus(): void { this.focused = true }
}

export type OverlayDom = {
  readonly factory: DomElementFactory
  readonly parent: FakeElement
  readonly byTestId: (id: string) => FakeElement
  readonly screen: (id: string) => FakeElement
  /** The state a screen is showing, or `undefined` while it is hidden. */
  readonly screenState: (id: string) => string | undefined
}

/** Just enough DOM to mount an mx-ui view in the node test environment. */
export const createOverlayDom = (): OverlayDom => {
  const elements: Array<FakeElement> = []
  function createElement(tag: 'input'): DomInputElement
  function createElement(tag: 'button'): DomInteractiveElement
  function createElement(tag: string): DomElement
  function createElement(): DomElement {
    const element = new FakeElement()
    elements.push(element)
    return element
  }
  const factory: DomElementFactory = { createElement }
  const find = (name: string, value: string): FakeElement => {
    const found = elements.find((element) => element.attributes.get(name) === value)
    if (found === undefined) throw new Error(`missing ${name}=${value}`)
    return found
  }
  return {
    factory,
    parent: new FakeElement(),
    byTestId: (id: string): FakeElement => find('data-testid', id),
    screen: (id: string): FakeElement => find('data-screen', id),
    screenState: (id: string): string | undefined => {
      const root = find('data-screen', id)
      return root.attributes.has('hidden') ? undefined : root.attributes.get('data-screen-state')
    },
  }
}
