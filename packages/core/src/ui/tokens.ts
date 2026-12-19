import palette from '@dinkster/branding/palette' with { type: 'json' }
import components from '@dinkster/branding/components' with { type: 'json' }

export interface TypeToken {
  readonly fontSize: number
  readonly lineHeight: number
  readonly fontWeight: 400 | 700
}

export interface MeaningToken {
  readonly foreground: string
  readonly background: string
  readonly border: string
  /** The foreground, faint over the panel: fills a message box so it does not read as an outlined button. */
  readonly fill: string
  /** A coloured button's translucent body over its containing surface. */
  readonly buttonFill: string
  /** A quiet coloured line, such as a canvas field or progress mark. */
  readonly restBorder: string
  /** A message's outline: the foreground at 38%. */
  readonly quietBorder: string
  /** A message's fill over the surface behind it: the foreground at 7%. */
  readonly quietBackground: string
  /** A button under the pointer: the foreground at 24%. */
  readonly wash: string
  /** The same button while pressed: the foreground at 28%. */
  readonly washPressed: string
}

/**
 * The share of a color laid over what is behind it to fill a label or message
 * with that color dimly: a meaning's fill and a node's tab on the canvas.
 */
export const DIM_FILL_SHARE = 0.16

/** Screen-pixel width shared by menus and refusal messages attached to nodes. */
export const CANVAS_ATTACHED_MAX_WIDTH = 340

/** `top` laid over `bottom` at `amount` (0 to 1), both #RRGGBB. */
const mixHex = (top: string, bottom: string, amount: number): string =>
  '#' +
  [1, 3, 5]
    .map((offset) => {
      const channel = (hex: string) =>
        Number.parseInt(hex.slice(offset, offset + 2), 16)
      return Math.round(channel(top) * amount + channel(bottom) * (1 - amount))
        .toString(16)
        .padStart(2, '0')
    })
    .join('')
    .toUpperCase()

const deepFreeze = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value))
    return value
  for (const nested of Object.values(value as Record<string, unknown>))
    deepFreeze(nested)
  Object.freeze(value)
  return value
}

export const brandColors = deepFreeze(palette.brand)

export interface SemanticDesignTokens {
  readonly space: {
    readonly 4: number
    readonly 8: number
    readonly 12: number
    readonly 16: number
    readonly 24: number
    readonly 32: number
  }
  readonly type: {
    readonly fontFamily: string
    readonly fontMono: string
    readonly metadata: TypeToken
    readonly canvas: TypeToken
    readonly body: TypeToken
    readonly section: TypeToken
    readonly title: TypeToken
    readonly weight: {
      readonly regular: 400
      readonly bold: 700
    }
  }
  readonly surface: {
    readonly frame: string
    readonly field: string
    readonly canvas: string
    readonly panel: string
    readonly inset: string
    readonly raised: string
    /** A quiet surface on a panel, such as the projects page's fact boxes: half the step to raised. */
    readonly quiet: string
    readonly selected: string
    /** A canvas row's field while it is open for editing. */
    readonly fieldOpen: string
    /** Selected text in any field, with its normal text color. */
    readonly textSelection: string
  }
  /** The two squares of the pattern drawn under a color with opacity; nothing is written on them. */
  readonly checker: {
    readonly dark: string
    readonly light: string
  }
  /** Picture transparency, shared by the canvas renderer and DOM previews. */
  readonly transparency: {
    readonly base: string
    readonly square: string
  }
  readonly text: {
    readonly primary: string
    readonly secondary: string
    readonly muted: string
    readonly disabled: string
    readonly inverse: string
    readonly onSelected: string
  }
  readonly border: {
    readonly pending: string
    readonly skipped: string
    readonly subtle: string
    /** Between subtle and strong: a quiet line under the pointer, such as a scrollbar thumb. */
    readonly hover: string
    readonly strong: string
    readonly focus: string
    /** The keyboard location, distinct from selected or open controls. */
    readonly keyboardFocus: string
    readonly selected: string
    /** A quiet line between two parts of one shape, such as a title bar and its body. */
    readonly divider: string
    /** Quieter than divider: a line between the items of one list in a small box over the canvas. */
    readonly faint: string
    /** The edge around a group of controls picked from as one. */
    readonly group: string
    /** The outline of a box or a button drawn on a node. */
    readonly box: string
  }
  /**
   * A button that stands raised on a node: its face at rest, under the
   * pointer and held down, the lit line along its top and the dark line
   * under it. A held button loses both lines; a disabled one fades by
   * interaction.disabledOpacity.
   */
  readonly button: {
    readonly face: string
    readonly faceHover: string
    readonly facePressed: string
    readonly litEdge: string
    readonly shade: string
  }
  readonly meaning: {
    readonly accent: MeaningToken
    readonly success: MeaningToken
    readonly warning: MeaningToken
    readonly danger: MeaningToken
    readonly info: MeaningToken
  }
  readonly action: {
    readonly primaryBg: string
    readonly primaryText: string
    readonly removeText: string
    readonly removeButtonText: string
    readonly neutralBg: string
    readonly neutralHover: string
    readonly neutralPressed: string
  }
  readonly shape: {
    readonly none: number
    readonly small: number
    readonly control: number
    readonly card: number
    readonly capsule: number
  }
  readonly interaction: {
    readonly compactControlHeight: number
    readonly primaryInputHeight: number
    readonly canvasInputHeight: number
    readonly focusRingWidth: number
    readonly indicatorWidth: number
    readonly hoverOverlay: string
    readonly pressedOverlay: string
    readonly selectedOverlay: string
    /** The active workflow tab's translucent tint at its top, fading into the canvas below. */
    readonly activeTabTint: string
    readonly disabledOpacity: number
    readonly unfocusedOpacity: number
  }
  readonly motion: {
    readonly fast: number
    readonly standard: number
    readonly reduced: number
    readonly easing: string
  }
  readonly elevation: {
    readonly low: string
    readonly high: string
  }
}

export const semanticTokensForTheme = (
  theme: 'dark' | 'light',
): SemanticDesignTokens => {
  const colors = palette[theme]
  const withAlpha = (color: string, strength: number): string =>
    color +
    Math.round(strength * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()
  const meaning = (foreground: string): MeaningToken => ({
    foreground,
    background: colors.bg.surface,
    border: foreground,
    fill: mixHex(foreground, colors.bg.surface, DIM_FILL_SHARE),
    buttonFill: withAlpha(foreground, DIM_FILL_SHARE),
    restBorder: withAlpha(foreground, 0.55),
    quietBorder: withAlpha(foreground, 0.38),
    quietBackground: withAlpha(foreground, 0.07),
    wash: withAlpha(foreground, 0.24),
    washPressed: withAlpha(foreground, 0.28),
  })
  return deepFreeze({
    space: components.space,
    type: components.type as SemanticDesignTokens['type'],
    surface: {
      frame: colors.bg.frame,
      field: colors.bg.field,
      canvas: colors.bg.canvas,
      panel: colors.bg.surface,
      inset: colors.bg.canvas,
      raised: colors.bg.raised,
      quiet: colors.bg.quiet,
      selected: colors.bg.hover,
      fieldOpen: colors.bg.fieldOpen,
      textSelection: mixHex(
        colors.text.secondary,
        colors.bg.field,
        theme === 'dark' ? 0.32 : DIM_FILL_SHARE,
      ),
    },
    checker: { dark: '#8D97A1', light: '#E8E8E8' },
    transparency: {
      base: colors.bg.field,
      square: mixHex(colors.border.default, colors.bg.field, 0.6),
    },
    text: {
      primary: colors.text.primary,
      secondary: colors.text.secondary,
      muted: colors.text.muted,
      disabled: colors.text.muted,
      inverse: colors.action.primaryText,
      onSelected: colors.text.primary,
    },
    border: {
      pending: colors.border.pending,
      skipped: colors.border.skipped,
      subtle: colors.border.default,
      hover: colors.border.hover,
      strong: colors.text.muted,
      focus: colors.status.info,
      keyboardFocus: colors.text.secondary,
      selected: colors.text.primary,
      // Looks are decided in the dark theme; the light theme keeps its border.
      divider: colors.border.divider,
      faint: colors.border.faint,
      group: colors.border.group,
      box: theme === 'dark' ? '#343A41' : colors.border.default,
    },
    button: {
      face: theme === 'dark' ? colors.bg.raised : colors.bg.surface,
      faceHover: colors.bg.hover,
      facePressed: colors.bg.pressed,
      litEdge: theme === 'dark' ? colors.border.hover : colors.bg.surface,
      shade: theme === 'dark' ? colors.bg.field : colors.border.hover,
    },
    meaning: {
      accent: meaning(colors.status.info),
      success: meaning(colors.status.success),
      warning: meaning(colors.status.warning),
      danger: meaning(colors.status.danger),
      info: meaning(colors.status.info),
    },
    action: {
      ...colors.action,
      removeText:
        theme === 'dark' ? colors.action.primaryText : colors.bg.surface,
      // The lightest 8-bit coral step meeting 4.5:1 on the pressed raised fill.
      removeButtonText:
        theme === 'dark'
          ? mixHex('#FFFFFF', colors.status.danger, 0.2411)
          : colors.status.danger,
      neutralBg: withAlpha(colors.text.primary, 0.08),
      neutralHover: withAlpha(colors.text.primary, 0.12),
      neutralPressed: withAlpha(colors.text.primary, 0.16),
    },
    shape: components.shape,
    interaction: {
      ...components.interaction,
      hoverOverlay: colors.bg.hover,
      pressedOverlay: colors.bg.pressed,
      selectedOverlay: colors.bg.hover,
      activeTabTint: colors.bg.activeTabTint,
    },
    motion: components.motion,
    elevation: components.elevation,
  } as const satisfies SemanticDesignTokens)
}

export const semanticDesignTokens = semanticTokensForTheme('dark')

export interface CanvasSemanticTokenProjection {
  readonly space: SemanticDesignTokens['space']
  readonly type: Pick<
    SemanticDesignTokens['type'],
    'fontFamily' | 'fontMono' | 'metadata' | 'body' | 'weight'
  >
  readonly surface: SemanticDesignTokens['surface']
  readonly text: SemanticDesignTokens['text']
  readonly border: SemanticDesignTokens['border']
  readonly meaning: SemanticDesignTokens['meaning']
  readonly shape: SemanticDesignTokens['shape']
  readonly interaction: Pick<
    SemanticDesignTokens['interaction'],
    'focusRingWidth' | 'indicatorWidth' | 'selectedOverlay' | 'disabledOpacity'
  >
}

export const canvasSemanticTokens: CanvasSemanticTokenProjection = deepFreeze({
  space: semanticDesignTokens.space,
  type: {
    fontFamily: semanticDesignTokens.type.fontFamily,
    fontMono: semanticDesignTokens.type.fontMono,
    metadata: semanticDesignTokens.type.metadata,
    body: semanticDesignTokens.type.body,
    weight: semanticDesignTokens.type.weight,
  },
  surface: semanticDesignTokens.surface,
  text: semanticDesignTokens.text,
  border: semanticDesignTokens.border,
  meaning: semanticDesignTokens.meaning,
  shape: semanticDesignTokens.shape,
  interaction: {
    focusRingWidth: semanticDesignTokens.interaction.focusRingWidth,
    indicatorWidth: semanticDesignTokens.interaction.indicatorWidth,
    selectedOverlay: semanticDesignTokens.interaction.selectedOverlay,
    disabledOpacity: semanticDesignTokens.interaction.disabledOpacity,
  },
})

const px = (value: number): string => `${value}px`
const ms = (value: number): string => `${value}ms`

export type SemanticCssVariableName = `--dinkster-${string}`

export const semanticCssVariablesForTheme = (
  semanticDesignTokens: SemanticDesignTokens,
) =>
  deepFreeze({
    '--dinkster-action-primary-bg': semanticDesignTokens.action.primaryBg,
    '--dinkster-action-primary-text': semanticDesignTokens.action.primaryText,
    '--dinkster-action-remove-text': semanticDesignTokens.action.removeText,
    '--dinkster-action-remove-button-text':
      semanticDesignTokens.action.removeButtonText,
    '--dinkster-action-neutral-bg': semanticDesignTokens.action.neutralBg,
    '--dinkster-action-neutral-hover': semanticDesignTokens.action.neutralHover,
    '--dinkster-action-neutral-pressed':
      semanticDesignTokens.action.neutralPressed,
    '--dinkster-border-width': px(components.layout.borderWidth),
    '--dinkster-canvas-attached-max-width': px(CANVAS_ATTACHED_MAX_WIDTH),
    '--dinkster-field-value-padding-start': px(
      components.layout.fieldValuePaddingStart,
    ),
    '--dinkster-space-4': px(semanticDesignTokens.space[4]),
    '--dinkster-space-8': px(semanticDesignTokens.space[8]),
    '--dinkster-space-12': px(semanticDesignTokens.space[12]),
    '--dinkster-space-16': px(semanticDesignTokens.space[16]),
    '--dinkster-space-24': px(semanticDesignTokens.space[24]),
    '--dinkster-space-32': px(semanticDesignTokens.space[32]),
    '--dinkster-font-family': semanticDesignTokens.type.fontFamily,
    '--dinkster-font-mono': semanticDesignTokens.type.fontMono,
    '--dinkster-type-metadata-size': px(
      semanticDesignTokens.type.metadata.fontSize,
    ),
    '--dinkster-type-metadata-line': px(
      semanticDesignTokens.type.metadata.lineHeight,
    ),
    '--dinkster-type-metadata-weight': String(
      semanticDesignTokens.type.metadata.fontWeight,
    ),
    '--dinkster-type-canvas-size': px(
      semanticDesignTokens.type.canvas.fontSize,
    ),
    '--dinkster-type-canvas-line': px(
      semanticDesignTokens.type.canvas.lineHeight,
    ),
    '--dinkster-type-canvas-weight': String(
      semanticDesignTokens.type.canvas.fontWeight,
    ),
    '--dinkster-type-body-size': px(semanticDesignTokens.type.body.fontSize),
    '--dinkster-type-body-line': px(semanticDesignTokens.type.body.lineHeight),
    '--dinkster-type-body-weight': String(
      semanticDesignTokens.type.body.fontWeight,
    ),
    '--dinkster-type-section-size': px(
      semanticDesignTokens.type.section.fontSize,
    ),
    '--dinkster-type-section-line': px(
      semanticDesignTokens.type.section.lineHeight,
    ),
    '--dinkster-type-section-weight': String(
      semanticDesignTokens.type.section.fontWeight,
    ),
    '--dinkster-type-title-size': px(semanticDesignTokens.type.title.fontSize),
    '--dinkster-type-title-line': px(
      semanticDesignTokens.type.title.lineHeight,
    ),
    '--dinkster-type-title-weight': String(
      semanticDesignTokens.type.title.fontWeight,
    ),
    '--dinkster-weight-regular': String(
      semanticDesignTokens.type.weight.regular,
    ),
    '--dinkster-weight-bold': String(semanticDesignTokens.type.weight.bold),
    '--dinkster-surface-frame': semanticDesignTokens.surface.frame,
    '--dinkster-surface-field': semanticDesignTokens.surface.field,
    '--dinkster-surface-canvas': semanticDesignTokens.surface.canvas,
    '--dinkster-surface-panel': semanticDesignTokens.surface.panel,
    '--dinkster-surface-inset': semanticDesignTokens.surface.inset,
    '--dinkster-surface-raised': semanticDesignTokens.surface.raised,
    '--dinkster-surface-quiet': semanticDesignTokens.surface.quiet,
    '--dinkster-surface-selected': semanticDesignTokens.surface.selected,
    '--dinkster-surface-field-open': semanticDesignTokens.surface.fieldOpen,
    '--dinkster-surface-text-selection':
      semanticDesignTokens.surface.textSelection,
    '--dinkster-checker-dark': semanticDesignTokens.checker.dark,
    '--dinkster-checker-light': semanticDesignTokens.checker.light,
    '--dinkster-transparency-base': semanticDesignTokens.transparency.base,
    '--dinkster-transparency-square': semanticDesignTokens.transparency.square,
    '--dinkster-text-primary': semanticDesignTokens.text.primary,
    '--dinkster-text-secondary': semanticDesignTokens.text.secondary,
    '--dinkster-text-muted': semanticDesignTokens.text.muted,
    '--dinkster-text-disabled': semanticDesignTokens.text.disabled,
    '--dinkster-text-inverse': semanticDesignTokens.text.inverse,
    '--dinkster-text-on-selected': semanticDesignTokens.text.onSelected,
    '--dinkster-border-subtle': semanticDesignTokens.border.subtle,
    '--dinkster-border-hover': semanticDesignTokens.border.hover,
    '--dinkster-border-strong': semanticDesignTokens.border.strong,
    '--dinkster-border-focus': semanticDesignTokens.border.focus,
    '--dinkster-border-keyboard-focus':
      semanticDesignTokens.border.keyboardFocus,
    '--dinkster-border-selected': semanticDesignTokens.border.selected,
    '--dinkster-border-divider': semanticDesignTokens.border.divider,
    '--dinkster-border-faint': semanticDesignTokens.border.faint,
    '--dinkster-border-group': semanticDesignTokens.border.group,
    '--dinkster-border-box': semanticDesignTokens.border.box,
    '--dinkster-button-face': semanticDesignTokens.button.face,
    '--dinkster-button-face-hover': semanticDesignTokens.button.faceHover,
    '--dinkster-button-face-pressed': semanticDesignTokens.button.facePressed,
    '--dinkster-button-lit-edge': semanticDesignTokens.button.litEdge,
    '--dinkster-button-shade': semanticDesignTokens.button.shade,
    '--dinkster-accent-foreground':
      semanticDesignTokens.meaning.accent.foreground,
    '--dinkster-accent-background':
      semanticDesignTokens.meaning.accent.background,
    '--dinkster-accent-border': semanticDesignTokens.meaning.accent.border,
    '--dinkster-accent-fill': semanticDesignTokens.meaning.accent.fill,
    '--dinkster-accent-button-fill':
      semanticDesignTokens.meaning.accent.buttonFill,
    '--dinkster-accent-rest-border':
      semanticDesignTokens.meaning.accent.restBorder,
    '--dinkster-accent-quiet-border':
      semanticDesignTokens.meaning.accent.quietBorder,
    '--dinkster-accent-quiet-background':
      semanticDesignTokens.meaning.accent.quietBackground,
    '--dinkster-accent-wash': semanticDesignTokens.meaning.accent.wash,
    '--dinkster-accent-wash-pressed':
      semanticDesignTokens.meaning.accent.washPressed,
    '--dinkster-success-foreground':
      semanticDesignTokens.meaning.success.foreground,
    '--dinkster-success-background':
      semanticDesignTokens.meaning.success.background,
    '--dinkster-success-border': semanticDesignTokens.meaning.success.border,
    '--dinkster-success-fill': semanticDesignTokens.meaning.success.fill,
    '--dinkster-success-button-fill':
      semanticDesignTokens.meaning.success.buttonFill,
    '--dinkster-success-rest-border':
      semanticDesignTokens.meaning.success.restBorder,
    '--dinkster-success-quiet-border':
      semanticDesignTokens.meaning.success.quietBorder,
    '--dinkster-success-quiet-background':
      semanticDesignTokens.meaning.success.quietBackground,
    '--dinkster-success-wash': semanticDesignTokens.meaning.success.wash,
    '--dinkster-success-wash-pressed':
      semanticDesignTokens.meaning.success.washPressed,
    '--dinkster-warning-foreground':
      semanticDesignTokens.meaning.warning.foreground,
    '--dinkster-warning-background':
      semanticDesignTokens.meaning.warning.background,
    '--dinkster-warning-border': semanticDesignTokens.meaning.warning.border,
    '--dinkster-warning-fill': semanticDesignTokens.meaning.warning.fill,
    '--dinkster-warning-rest-border':
      semanticDesignTokens.meaning.warning.restBorder,
    '--dinkster-warning-quiet-border':
      semanticDesignTokens.meaning.warning.quietBorder,
    '--dinkster-warning-quiet-background':
      semanticDesignTokens.meaning.warning.quietBackground,
    '--dinkster-warning-wash': semanticDesignTokens.meaning.warning.wash,
    '--dinkster-warning-wash-pressed':
      semanticDesignTokens.meaning.warning.washPressed,
    '--dinkster-danger-foreground':
      semanticDesignTokens.meaning.danger.foreground,
    '--dinkster-danger-background':
      semanticDesignTokens.meaning.danger.background,
    '--dinkster-danger-border': semanticDesignTokens.meaning.danger.border,
    '--dinkster-danger-fill': semanticDesignTokens.meaning.danger.fill,
    '--dinkster-danger-button-fill':
      semanticDesignTokens.meaning.danger.buttonFill,
    '--dinkster-danger-rest-border':
      semanticDesignTokens.meaning.danger.restBorder,
    '--dinkster-danger-quiet-border':
      semanticDesignTokens.meaning.danger.quietBorder,
    '--dinkster-danger-quiet-background':
      semanticDesignTokens.meaning.danger.quietBackground,
    '--dinkster-danger-wash': semanticDesignTokens.meaning.danger.wash,
    '--dinkster-danger-wash-pressed':
      semanticDesignTokens.meaning.danger.washPressed,
    '--dinkster-info-foreground': semanticDesignTokens.meaning.info.foreground,
    '--dinkster-info-background': semanticDesignTokens.meaning.info.background,
    '--dinkster-info-border': semanticDesignTokens.meaning.info.border,
    '--dinkster-info-fill': semanticDesignTokens.meaning.info.fill,
    '--dinkster-info-rest-border': semanticDesignTokens.meaning.info.restBorder,
    '--dinkster-info-quiet-border':
      semanticDesignTokens.meaning.info.quietBorder,
    '--dinkster-info-quiet-background':
      semanticDesignTokens.meaning.info.quietBackground,
    '--dinkster-info-wash': semanticDesignTokens.meaning.info.wash,
    '--dinkster-info-wash-pressed':
      semanticDesignTokens.meaning.info.washPressed,
    '--dinkster-radius-none': px(semanticDesignTokens.shape.none),
    '--dinkster-radius-small': px(semanticDesignTokens.shape.small),
    '--dinkster-radius-control': px(semanticDesignTokens.shape.control),
    '--dinkster-radius-card': px(semanticDesignTokens.shape.card),
    '--dinkster-radius-capsule': px(semanticDesignTokens.shape.capsule),
    '--dinkster-control-compact-height': px(
      semanticDesignTokens.interaction.compactControlHeight,
    ),
    '--dinkster-input-primary-height': px(
      semanticDesignTokens.interaction.primaryInputHeight,
    ),
    '--dinkster-input-canvas-height': px(
      semanticDesignTokens.interaction.canvasInputHeight,
    ),
    '--dinkster-focus-ring-width': px(
      semanticDesignTokens.interaction.focusRingWidth,
    ),
    '--dinkster-indicator-width': px(
      semanticDesignTokens.interaction.indicatorWidth,
    ),
    '--dinkster-interaction-hover':
      semanticDesignTokens.interaction.hoverOverlay,
    '--dinkster-interaction-pressed':
      semanticDesignTokens.interaction.pressedOverlay,
    '--dinkster-interaction-selected':
      semanticDesignTokens.interaction.selectedOverlay,
    '--dinkster-interaction-active-tab-tint':
      semanticDesignTokens.interaction.activeTabTint,
    '--dinkster-interaction-disabled-opacity': String(
      semanticDesignTokens.interaction.disabledOpacity,
    ),
    '--dinkster-interaction-unfocused-opacity': String(
      semanticDesignTokens.interaction.unfocusedOpacity,
    ),
    '--dinkster-motion-fast': ms(semanticDesignTokens.motion.fast),
    '--dinkster-motion-standard': ms(semanticDesignTokens.motion.standard),
    '--dinkster-motion-reduced': ms(semanticDesignTokens.motion.reduced),
    '--dinkster-motion-easing': semanticDesignTokens.motion.easing,
    '--dinkster-motion-curve': `cubic-bezier(${components.motion.curve.join(', ')})`,
    '--dinkster-motion-tab-mark': ms(components.motion.tabMark),
    '--dinkster-motion-tab-content': ms(components.motion.tabContent),
    '--dinkster-motion-tab-offset': px(components.motion.tabOffset),
    '--dinkster-motion-menu-open': ms(components.motion.menuOpen),
    '--dinkster-motion-menu-close': ms(components.motion.menuClose),
    '--dinkster-motion-menu-offset': px(components.motion.menuOffset),
    '--dinkster-motion-menu-scale': String(components.motion.menuScale),
    '--dinkster-elevation-low': semanticDesignTokens.elevation.low,
    '--dinkster-elevation-high': semanticDesignTokens.elevation.high,
    '--dinkster-modal-backdrop': components.modalBackdrop,
    '--dinkster-media-backdrop': components.mediaBackdrop,
  } as const satisfies Readonly<Record<SemanticCssVariableName, string>>)

export const semanticCssVariables =
  semanticCssVariablesForTheme(semanticDesignTokens)

const cssDeclarations = (theme: 'dark' | 'light') =>
  Object.entries(semanticCssVariablesForTheme(semanticTokensForTheme(theme)))
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n')

export const semanticCssRoot = `:root { color-scheme: dark;\n${cssDeclarations('dark')}\n}\n[data-theme="light"] { color-scheme: light;\n${cssDeclarations('light')}\n}`
