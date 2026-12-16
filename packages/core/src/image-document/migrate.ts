import { canonicalJson } from '../compile/hash.js'
import { diag, type Diagnostic } from '../diagnostics.js'
import type { JsonObject } from '../format/document.js'
import { ownJson } from '../format/json.js'
import { checkImageDocument } from './invariants.js'
import {
  IMAGE_DOCUMENT_FORMAT,
  IMAGE_DOCUMENT_FORMAT_VERSION,
  MAX_IMAGE_DOCUMENT_BYTES,
  type ImageDocument,
} from './model.js'
import { validateImageDocumentShape } from './validate.js'

const MAX_IMAGE_JSON_NODES = 1_000_000

export interface LoadImageDocumentOptions {
  readonly maxDocumentBytes?: number
}

export interface LoadImageDocumentResult {
  readonly document?: ImageDocument
  readonly diagnostics: readonly Diagnostic[]
}

export function serializeImageDocument(document: ImageDocument): string {
  return canonicalJson(document)
}

export function loadImageDocument(
  input: unknown,
  options?: LoadImageDocumentOptions,
): LoadImageDocumentResult {
  const requestedMaximum = options?.maxDocumentBytes
  const maximumBytes = typeof requestedMaximum === 'number' &&
      Number.isSafeInteger(requestedMaximum) && requestedMaximum > 0
    ? Math.min(requestedMaximum, MAX_IMAGE_DOCUMENT_BYTES)
    : MAX_IMAGE_DOCUMENT_BYTES
  const ingress = ownJson(input, {
    limits: {
      maxDepth: 64,
      maxNodes: MAX_IMAGE_JSON_NODES,
      maxChars: maximumBytes,
    },
  })
  if (!ingress.ok) {
    return {
      diagnostics: [diag('error', 'import', 'image.notJson', `ImageDocument rejected: ${ingress.reason}`)],
    }
  }
  const inputValue = ingress.value
  if (typeof inputValue !== 'object' || inputValue === null || Array.isArray(inputValue)) {
    return {
      diagnostics: [diag('error', 'import', 'image.format.unknown', 'not a recognizable ImageDocument')],
    }
  }
  const raw = inputValue as JsonObject
  if (raw['format'] !== IMAGE_DOCUMENT_FORMAT) {
    return {
      diagnostics: [diag('error', 'import', 'image.format.unknown', 'not a recognizable ImageDocument')],
    }
  }

  const version = raw['formatVersion']
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > IMAGE_DOCUMENT_FORMAT_VERSION) {
    return {
      diagnostics: [diag(
        'error',
        'import',
        'image.version.future',
        `ImageDocument formatVersion ${version} is newer than supported version ${IMAGE_DOCUMENT_FORMAT_VERSION}`,
      )],
    }
  }

  const encodedBytes = new TextEncoder().encode(canonicalJson(raw)).byteLength
  if (encodedBytes > maximumBytes) {
    return {
      diagnostics: [diag(
        'error',
        'import',
        'image.size.exceeded',
        `canonical ImageDocument is ${encodedBytes} bytes; maximum is ${maximumBytes}`,
      )],
    }
  }

  const diagnostics = validateImageDocumentShape(raw)
  if (diagnostics.some((item) => item.severity === 'error')) return { diagnostics }
  const document = raw as unknown as ImageDocument
  const invariantDiagnostics = checkImageDocument(document)
  const allDiagnostics = [...diagnostics, ...invariantDiagnostics]
  if (invariantDiagnostics.some((item) => item.severity === 'error')) return { diagnostics: allDiagnostics }
  return { document, diagnostics: allDiagnostics }
}
