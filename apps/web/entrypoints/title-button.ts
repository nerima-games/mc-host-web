/** A button the title screens need and mx-ui does not draw. The page's own style sheet styles it by `action`. */
export const createTitleButton = (
  document: Pick<Document, 'createElement'>,
  action: string,
  onClick: () => void,
): HTMLButtonElement => {
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('data-title-action', action)
  button.addEventListener('click', onClick)
  return button
}
