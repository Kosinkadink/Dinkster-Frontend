import { useAppMessage } from './locale.js'

export function BrandMark(props: {
  readonly symbol?: boolean
  readonly class?: string
}) {
  const message = useAppMessage()
  return props.symbol ? (
    <img
      class={`brand-symbol ${props.class ?? ''}`}
      src="/branding/svg/dinkster-symbol-color.svg"
      alt={message('brand.name')}
    />
  ) : (
    <span class={`brand-wordmark ${props.class ?? ''}`}>
      <img
        class="brand-on-dark"
        src="/branding/svg/dinkster-wordmark-color-dark.svg"
        alt={message('brand.name')}
      />
      <img
        class="brand-on-light"
        src="/branding/svg/dinkster-wordmark-color-light.svg"
        alt={message('brand.name')}
      />
    </span>
  )
}
