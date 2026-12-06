import { createSignal, onMount } from 'solid-js'
import { render } from 'solid-js/web'
import {
  ProductAuthCard,
  ProductButton,
  ProductField,
  ProductTextInput,
  reportProductEvent,
} from '@dinkster/ui'
import '@dinkster/ui/styles.css'

export interface AuthorizationConfig {
  clientName: string
  scopes: string[]
  consentToken: string
  /** The request asks to trust a machine whose app shows a sign-in code. */
  machineCode?: boolean
  machineCodeError?: 'code-required' | 'code-wrong'
  /** Too many wrong codes, or the code expired. */
  machineStopped?: boolean
}

const permissionDescriptions = new Map([
  ['openid', 'Recognize your account.'],
  ['profile', 'See your name and picture.'],
  ['email', 'See your email address.'],
  ['offline_access', 'Stay signed in between visits.'],
  [
    'machines:manage',
    'Trust machines with your account and stop trusting them. A trusted machine can receive your secrets.',
  ],
  [
    'projects:gateway',
    "See your projects and use Dinkster's online services with the access you have in each project.",
  ],
])

const codeErrors = {
  'code-required': 'Enter the code Dinkster is showing.',
  'code-wrong': 'That is not the code Dinkster is showing.',
}

// The service re-renders this page after a wrong code without echoing the
// code, and its CSP blocks fetch, so the typed code survives the post here.
// It is read and removed on every load.
const typedCodeKey = 'dinkster-authorization-typed-code'

function takeTypedCode() {
  try {
    const code = sessionStorage.getItem(typedCodeKey) ?? ''
    sessionStorage.removeItem(typedCodeKey)
    return code
  } catch {
    return ''
  }
}

function formatCode(text: string) {
  return (
    text
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .match(/.{1,4}/g) ?? []
  ).join('-')
}

export function authorizationView(
  root: HTMLElement,
  config: AuthorizationConfig,
) {
  const identityScopes = ['openid', 'profile', 'email']
  const fullProfile = identityScopes.every((scope) =>
    config.scopes.includes(scope),
  )
  const permissions = config.scopes.flatMap((scope) => {
    if (fullProfile && identityScopes.includes(scope))
      return scope === 'email'
        ? [{ scope, description: 'See your name, picture and email address.' }]
        : []
    return [{ scope, description: permissionDescriptions.get(scope) }]
  })
  const typedCode = takeTypedCode()
  const [codeError, setCodeError] = createSignal(config.machineCodeError)
  let codeInput: HTMLInputElement | undefined
  reportProductEvent({ type: 'page-viewed', route: 'authorization' })
  if (config.machineStopped)
    return render(
      () => (
        <div class="dinkster-root" data-density="site" data-theme="dark">
          <ProductAuthCard title="This sign-in was stopped">
            <div class="dinkster-consent-code">
              <p>
                Nothing was allowed. To sign in, start again from Dinkster on
                your computer.
              </p>
            </div>
          </ProductAuthCard>
        </div>
      ),
      root,
    )
  return render(() => {
    onMount(() => codeInput?.focus())
    return (
      <div class="dinkster-root" data-density="site" data-theme="dark">
        <ProductAuthCard title={`Let "${config.clientName}" use your account?`}>
          <div class="dinkster-consent-copy">
            <p class="dinkster-description">It will be able to:</p>
            <div class="dinkster-consent-permissions">
              {permissions.map((permission) => (
                <p>
                  {permission.description ?? (
                    <>
                      Use the permission{' '}
                      <span class="dinkster-mono">{permission.scope}</span>.
                    </>
                  )}
                </p>
              ))}
            </div>
          </div>
          {config.machineCode && (
            <div class="dinkster-consent-code">
              <ProductField
                label="Code shown by Dinkster on the computer you are signing in"
                error={codeError() ? codeErrors[codeError()!] : ''}
              >
                {(field) => (
                  <ProductTextInput
                    {...field}
                    ref={codeInput}
                    form="authorization-form"
                    name="user_code"
                    autocomplete="off"
                    autocapitalize="characters"
                    spellcheck={false}
                    value={
                      config.machineCodeError === 'code-wrong'
                        ? formatCode(typedCode)
                        : ''
                    }
                    onInput={(event) => {
                      const input = event.currentTarget
                      const typed = input.value
                        .slice(0, input.selectionStart ?? input.value.length)
                        .replace(/[^A-Za-z0-9]/g, '').length
                      input.value = formatCode(input.value)
                      const caret =
                        typed + Math.max(0, Math.floor((typed - 1) / 4))
                      input.setSelectionRange(caret, caret)
                    }}
                  />
                )}
              </ProductField>
              <p class="dinkster-description">
                If someone sent you a code or a link to this page, choose Deny.
              </p>
            </div>
          )}
          <form
            id="authorization-form"
            class="dinkster-actions"
            method="post"
            action="/authorize"
            onSubmit={(event) => {
              if (
                !codeInput ||
                (event.submitter as HTMLButtonElement | null)?.value !==
                  'approve'
              )
                return
              if (!codeInput.value) {
                event.preventDefault()
                setCodeError('code-required')
                codeInput.focus()
                return
              }
              try {
                sessionStorage.setItem(typedCodeKey, codeInput.value)
              } catch {
                // Without storage the field starts empty after a wrong code.
              }
            }}
          >
            <ProductTextInput
              hidden
              name="consent_token"
              value={config.consentToken}
              readOnly
            />
            <ProductButton
              type="submit"
              name="action"
              value="approve"
              intent="add"
              fill="solid"
            >
              Allow
            </ProductButton>
            <ProductButton type="submit" name="action" value="deny">
              Deny
            </ProductButton>
          </form>
        </ProductAuthCard>
      </div>
    )
  }, root)
}

const config = document.querySelector<HTMLMetaElement>(
  'meta[name="authorization-config"]',
)
if (config)
  authorizationView(
    document.getElementById('authorization-root')!,
    JSON.parse(config.content) as AuthorizationConfig,
  )
