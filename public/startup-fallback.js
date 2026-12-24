// A module script that fails to fetch fires `error` on its element and runs nothing.
window.addEventListener('error', (event) => {
  if (event.target instanceof HTMLScriptElement) document.getElementById('startup-fallback').hidden = false
}, true)
