import { ProductPath } from '@dinkster/ui'

export function FolderPath(props: { readonly value: string }) {
  return <span class="storage-folder-path" dir="ltr"><ProductPath value={props.value} /></span>
}
