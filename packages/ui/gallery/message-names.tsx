import { For } from 'solid-js'
import { messageName, names, type MessageParts } from '@dinkster/core'
import { ProductMessageText, ProductNameChip, ProductNodeName } from '../src/index.js'

const sentences: readonly MessageParts[] = [
  names`${messageName('input', 'req image', 'dev.image')} cannot take ${messageName('output', 'mask', 'dev.gallery.mask')} of ${messageName('node', 'Gallery: Source')}.`,
  names`${messageName('input', 'samples', 'LATENT')} needs latent data, but ${messageName('output', 'picture', 'IMAGE')} of ${messageName('node', 'Load image')} sends an image.`,
  names`Its wires loop back to it through ${messageName('node', 'Brighten')} and ${messageName('node', 'Sharpen')}.`,
  names`${messageName('input', 'images', 'list<IMAGE>')} takes a list, and one value is wired to it.`,
  names`${messageName('subgraph', 'Detail pass')} in ${messageName('workflow', 'Portrait')} no longer has ${messageName('input', 'strength', 'FLOAT')}.`,
]

/** Names inside messages: each kind on its own, then in running text. */
export function MessageNamesGallery() {
  return <div class="dinkster-stack" data-testid="message-names">
    <p>
      <ProductNodeName name="Gallery: Sockets" />{' '}
      <ProductNameChip kind="input" name="req image" type="dev.image" />{' '}
      <ProductNameChip kind="output" name="mask" type="dev.gallery.mask" />{' '}
      <ProductNameChip kind="input" name="images" type="list<IMAGE>" />{' '}
      <ProductNameChip kind="input" name="any in" />{' '}
      <ProductNameChip kind="subgraph" name="Detail pass" />{' '}
      <ProductNameChip kind="workflow" name="Portrait" />
    </p>
    <For each={sentences}>{(message) => <p><ProductMessageText parts={message} /></p>}</For>
  </div>
}
