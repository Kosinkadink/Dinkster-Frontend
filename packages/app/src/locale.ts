import { activeLocale, diag, registerCatalog, setLocale, t, tNames, type Diagnostic, type MessageCatalog, type MessageParts, type MessageParams, type NameParams } from '@dinkster/core'
import english from './locales/en.json'
import chinese from './locales/zh.json'
import { SettingsRegistry } from './settings.js'
import { useSignal } from './solid-adapter.js'

export const LOCALE_SETTING_ID = 'dinkster.locale'

registerCatalog('en', english satisfies MessageCatalog)
registerCatalog('zh', chinese satisfies MessageCatalog)

export type AppMessageKey = keyof typeof english
type MessageGroupKey<Prefix extends string> = Extract<AppMessageKey, `${Prefix}.${string}`> extends `${Prefix}.${infer Key}` ? Key : never

/** The same rejected edit needs the same remedy in a menu or a field. */
export function editRefusalMessage(diagnostic: Diagnostic): string {
  const port = diagnostic.refs?.find((ref) => ref.direction === 'input' && ref.portId !== undefined)?.portId
  return diagnostic.code === 'doc.region.inputMissing' && port !== undefined
    ? t('canvas.repeat.startingValueMissing', { input: port }) : diagnostic.message
}

/** Retain the locale key across workers so a kept problem follows the displayed language. */
export function appDiagnostic(
  severity: Diagnostic['severity'], origin: Diagnostic['origin'], code: string,
  key: AppMessageKey, params: MessageParams = {}, rest?: Parameters<typeof diag>[4],
): Diagnostic {
  return { ...rest, ...diag(severity, origin, code, t(key, params)),
    data: { ...rest?.data, appMessage: { key, params } } }
}

export function useAppMessage(): (key: string, params?: MessageParams) => string {
  const locale = useSignal(activeLocale)
  return (key, params) => {
    locale()
    return t(key, params)
  }
}

/** Like `useAppMessage`, for sentences that name nodes, inputs and outputs. */
export function useAppNames(): (key: string, params?: NameParams) => MessageParts {
  const locale = useSignal(activeLocale)
  return (key, params) => {
    locale()
    return tNames(key, params)
  }
}

export function useModelKindLabel(form: 'plural' | 'singular' = 'plural'): (kind: string) => string {
  const message = useAppMessage()
  return (kind) => {
    const name = kind.replace(/^model\//, '')
    const canonical = ({ checkpoints: 'checkpoint', upscale_models: 'upscaler', upscale: 'upscaler', controlnets: 'controlnet', loras: 'lora' } as Record<string, string>)[name] ?? name
    const key = `${form === 'singular' ? 'models.kind' : 'storagePanel.kind'}.${canonical}`
    const label = message(key)
    const fallback = canonical.replaceAll('_', ' ').replaceAll('-', ' ')
    return label === key ? fallback.charAt(0).toUpperCase() + fallback.slice(1) : label
  }
}

export function useAppMessageGroup<Prefix extends string>(prefix: Prefix): () => Readonly<Record<MessageGroupKey<Prefix>, string>> {
  const message = useAppMessage()
  const messages = new Proxy({}, {
    get: (_target, key: string) => message(`${prefix}.${key}`),
  }) as Readonly<Record<MessageGroupKey<Prefix>, string>>
  return () => messages
}

export function registerLocaleSetting(settings: SettingsRegistry): void {
  settings.register({
    id: LOCALE_SETTING_ID,
    get name() { return t('settings.language.name') },
    category: 'dinkster',
    type: 'combo',
    defaultValue: 'auto',
    get options() {
      return [
        { value: 'auto', label: t('settings.language.option.auto') },
        { value: 'en', label: t('settings.language.option.en') },
        { value: 'zh', label: t('settings.language.option.zh') },
      ]
    },
  })
}

export function bindLocale(
  settings: SettingsRegistry,
  root: Pick<HTMLElement, 'dir' | 'lang'>,
  browserLocale: string,
  desktopLocale?: string,
): () => void {
  const update = () => {
    const selected = settings.get<string>(LOCALE_SETTING_ID)
    setLocale(selected === 'auto' ? (desktopLocale ?? browserLocale) : selected)
    root.lang = activeLocale.get().tag
    root.dir = activeLocale.get().dir
  }
  update()
  return settings.changed.subscribe(update)
}

export function bindPersistedLocale(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  root: Pick<HTMLElement, 'dir' | 'lang'>,
  browserLocale: string,
  desktopLocale?: string,
  events: {
    addEventListener(type: 'storage', listener: (event: StorageEvent) => void): void
    removeEventListener(type: 'storage', listener: (event: StorageEvent) => void): void
  } = globalThis,
): () => void {
  const settings = new SettingsRegistry(storage)
  registerLocaleSetting(settings)
  const disposeLocale = bindLocale(settings, root, browserLocale, desktopLocale)
  const receiveStorage = (event: StorageEvent) => settings.refreshFromStorage(event.key)
  events.addEventListener('storage', receiveStorage)
  return () => {
    events.removeEventListener('storage', receiveStorage)
    disposeLocale()
  }
}
