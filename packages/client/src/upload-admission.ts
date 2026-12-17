/**
 * What the engine's live node catalog says about byte uploads: per-kind byte
 * caps, null when uncapped, false when the engine takes no uploads, and
 * undefined before a live catalog arrives.
 */
export type UploadLimits = Readonly<Record<string, number>> | null | false | undefined

/** Whether a byte upload of one kind may be sent, and its cap when one applies. */
export interface UploadAdmission {
  readonly uploads: boolean
  readonly maxBytes: number | undefined
}

const CLASSIFIED_KINDS: ReadonlySet<string> = new Set([
  'media/image',
  'media/audio',
  'media/video',
  'media/model3d',
  'data/latent',
])

/**
 * The one reading of upload limits. Only a catalog that says the engine takes
 * no uploads turns them off; unknown and uncapped limits leave the engine to
 * judge each upload. Native copies and files the engine already holds are not
 * byte uploads and do not consult this.
 */
export function uploadAdmission(limits: UploadLimits, kind: string | undefined): UploadAdmission {
  if (limits === false) return { uploads: false, maxBytes: undefined }
  if (limits === null || limits === undefined) return { uploads: true, maxBytes: undefined }
  return {
    uploads: true,
    maxBytes: limits[kind !== undefined && CLASSIFIED_KINDS.has(kind) ? kind : 'generic'],
  }
}

/**
 * A byte upload refused in the browser, before any bytes are sent. Its code
 * is `uploads-unavailable` when the engine takes no uploads, or
 * `request-entity-too-large` (the engine's own 413 code) when the file is
 * over the cap for its kind.
 */
export class UploadRefusal extends Error {
  constructor(
    readonly code: 'uploads-unavailable' | 'request-entity-too-large',
    readonly kind: string | undefined,
    readonly size: number,
    readonly maxBytes: number | undefined,
  ) {
    super(
      code === 'uploads-unavailable'
        ? 'This engine does not take uploads.'
        : `The upload is ${size} bytes; this engine takes at most ${maxBytes} bytes.`,
    )
    this.name = 'UploadRefusal'
  }
}

/** Refuse a byte upload the admission does not allow; returns normally otherwise. */
export function admitUpload(admission: UploadAdmission, kind: string | undefined, size: number): void {
  if (!admission.uploads) throw new UploadRefusal('uploads-unavailable', kind, size, undefined)
  if (admission.maxBytes !== undefined && size > admission.maxBytes)
    throw new UploadRefusal('request-entity-too-large', kind, size, admission.maxBytes)
}
