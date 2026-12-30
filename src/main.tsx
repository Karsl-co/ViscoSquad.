import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/outfit'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/inter'
import '@fontsource-variable/montserrat'
import '@fontsource-variable/rubik'
import '@fontsource-variable/pixelify-sans'
import App from './App'
import ErrorBoundary from './components/ErrorBoundary'
import './index.css'
import './community.css'

// Comportamiento nativo de aplicación de escritorio:
// Bloquea el menú contextual del navegador WebView ("Guardar imagen", "Más herramientas", etc.)
// pero mantiene Copiar/Pegar dentro de cajas de texto editables.
const EDITABLE_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel'])

document.addEventListener(
  'contextmenu',
  (event) => {
    const target = event.target as HTMLElement | null
    const editable = target?.closest('textarea, [contenteditable="true"], input') as
      | HTMLInputElement
      | HTMLTextAreaElement
      | HTMLElement
      | null

    if (editable) {
      if (editable.tagName === 'TEXTAREA' || editable.isContentEditable) {
        return
      }
      if (editable.tagName === 'INPUT') {
        const type = ((editable as HTMLInputElement).type || 'text').toLowerCase()
        if (EDITABLE_INPUT_TYPES.has(type) && !(editable as HTMLInputElement).readOnly) {
          return
        }
      }
    }

    event.preventDefault()
  },
  true,
)

// Evitar arrastre fantasma de imágenes/iconos del WebView
document.addEventListener('dragstart', (event) => {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'IMG' || target.closest('img, a'))) {
    event.preventDefault()
  }
})

// En producción, bloquear atajos exclusivos del navegador (recargar, imprimir, ver código, DevTools)
if (import.meta.env.PROD) {
  document.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase()
    const mod = event.ctrlKey || event.metaKey
    if (
      event.key === 'F5' ||
      event.key === 'F12' ||
      (mod && (key === 'r' || key === 'p' || key === 's' || key === 'u')) ||
      (mod && event.shiftKey && (key === 'i' || key === 'j' || key === 'c'))
    ) {
      event.preventDefault()
    }
  })
}

const root = createRoot(document.getElementById('root') as HTMLElement)
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
