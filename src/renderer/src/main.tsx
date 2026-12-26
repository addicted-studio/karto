import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import '@fontsource-variable/golos-text'
import '@fontsource-variable/piazzolla/opsz.css'
import '@fontsource-variable/piazzolla/opsz-italic.css'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element is missing')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
