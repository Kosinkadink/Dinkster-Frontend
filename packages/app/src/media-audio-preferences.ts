export interface MediaAudioPreferences {
  readonly muted: boolean
  /** The last nonzero level, including while muted. */
  readonly level: number
  setVolume(value: number): void
}

let session = { muted: true, level: 1 }

/** Each opened item keeps its own copy, including across playback URL renewals. */
export function createAssetAudioPreferences(): MediaAudioPreferences {
  const audio = {
    ...session,
    setVolume(value: number) {
      audio.muted = value <= 0
      if (value > 0) audio.level = value
      session = { muted: audio.muted, level: audio.level }
    },
  }
  return audio
}
