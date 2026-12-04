import { render } from 'solid-js/web'
import { ProductAbout, reportProductEvent } from '@dinkster/ui'
import '@dinkster/ui/styles.css'

const parameters = new URLSearchParams(location.search)
const title = parameters.get('title') ?? 'Dinkster Desktop'
const version = parameters.get('version') ?? ''
document.title = title
reportProductEvent({ type: 'page-viewed', route: 'desktop-about' })
render(() => {
  return (
    <main class="dinkster-root dinkster-about-window" data-theme="dark">
      <ProductAbout title={title} version={version} theme="dark" />
    </main>
  )
}, document.getElementById('about-root')!)
