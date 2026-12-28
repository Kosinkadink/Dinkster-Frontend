/**
 * Canvas paint tokens project shared semantic roles and own the fixed
 * geometry used together by drawing, layout and hit testing.
 */

import { activeLocale, CANVAS_ATTACHED_MAX_WIDTH, canvasSemanticTokens, DIM_FILL_SHARE, semanticDesignTokens, semanticTokensForTheme, canonicalTypeIdOf, IMAGE_OPACITY_MAX, parseAssetTypeId, parseListTypeId, parseStreamTypeId, productMotion, productMotionProgress, recordTypeLabel, typeExprFromTypeId, typeAtomDisplayLabel, typeDisplayAliases, t, type NodeRunState, type TypeExpr, type TypeDisplayNames } from '@dinkster/core'

import { brandColors } from '@dinkster/core'
export { typeDisplayAliases } from '@dinkster/core'

/** Fixed paint geometry shared with layout and hit testing. */
export const canvasPaintTokens = {
  motion: {
    fast: productMotion.fast,
    fold: productMotion.fold,
    nodePlace: productMotion.nodePlace,
    nodeScale: productMotion.nodeScale,
    wireDelay: productMotion.wireDelay,
    wireDraw: productMotion.wireDraw,
    easeOutCurve: productMotion.easeOutCurve,
    sample: productMotionProgress,
  },
  detailMinScale: 0.3,
  attachedMaxWidth: CANVAS_ATTACHED_MAX_WIDTH,
  imageOpacityScale: IMAGE_OPACITY_MAX,
  editor: {
    imageCompare: { initialSplit: 50, percentScale: 100, dividerColor: '#ffffff', dividerWidth: 2, dividerHitRadius: 8 },
    boundingBox: { outsideColor: '#00000080', strokeColor: '#ffffff', strokeMinWidth: 1, strokeImageScale: 300 },
    painter: { defaultDimension: 512, initialColor: '#ffffff', backgroundColor: '#000000', initialBrushSize: 24 },
  },
  memory: {
    graphMinWidth: 240, graphFallbackWidth: 600, graphHeight: 96, graphTopInset: 8,
    reservedOpacity: 0.34, footprintOpacity: 0.62, strokeWidth: 1, capacityDash: [4, 3],
    heatmapMinWidth: 120, heatmapFallbackWidth: 480, cellPitch: 7, cellSize: 6,
    pageColor(resident: boolean, fraction: number): string {
      const target = resident ? [230, 126, 34] : [58, 58, 58]
      const source = resident ? [255, 220, 0] : [200, 60, 60]
      return `rgb(${target.map((channel, index) => Math.round(source[index]! * fraction + channel * (1 - fraction))).join(',')})`
    },
  },
  grid: { spacing: 32, minScreenSpacing: 12, dotRadius: 1.5 },
  frameGrid: { spacing: 10, minScreenSpacing: 5, dotRadius: 0.94 },
  frameResizeGrip: { inset: 4, length: 8, shortLength: 3 },
  hit: {
    pinRadius: 9,
    resizeSize: 10,
    linkRadius: 6,
    linkMidpointRadius: 12,
    reroutePadding: 4,
    rerouteSocketPadding: 5,
    overviewPinRadius: 5,
    overviewLinkRadius: 4,
    overviewRerouteRadius: 5,
  },
  scene: {
    nodeFallbackX: 40,
    nodeFallbackStepY: 120,
    rerouteFallbackStepY: 60,
    emptyGraphWidth: 320,
    boundaryGap: 120,
    fallbackValueMaxCharacters: 42,
  },
  viewport: { initialOffset: 40, fitMargin: 60, minFitScale: 0.1, maxFitScale: 2 },
  keyboardFocus: { stroke: 1, outset: 2 },
  graphCache: { tilePixels: 512, bleedPixels: 2, scaleSettleMs: 160 },
  badge: {
    radius: 3,
    baselineOffset: 0.5,
    /** The subgraph mark at the right end of the title bar. */
    /** `iconSize` is the drawn size of the mark's icon. */
    mark: { size: 20, hitSize: 20, iconSize: 14, padding: 3, gap: 3, machineNameShare: 2 / 3 },
    tab: {
      height: 20,
      fontSize: 11,
      /** Distance from the node's left and right outer edges to the first tab. */
      inset: 0,
      /** Gap between the node's painted outer edge and its tabs. */
      offset: 3,
      gap: 2,
      padding: 6,
      /** Drawn size of a tab's icon. */
      iconSize: 14,
      iconGap: 4,
      /** Gap in screen px between the node's lowest tab and its open problem box. */
      problemBoxGap: 4,
      /** Widest an open problem box gets, in screen px, and the room it keeps from each side of the canvas pane. */
      problemBox: { maxWidth: 400, paneMargin: 16 },
      maxLabelWidth: 120,
      stroke: 1,
      /** Shares of the tab's color: its fill over the canvas, its line over the canvas, its words over the title color. */
      fillMix: DIM_FILL_SHARE,
      hoverFillMix: 0.3,
      lineMix: 0.65,
      textMix: 0.7,
    },
    colors: {
      subgraph: '#4a4a5e',
      executionError: '#b3402f',
      warning: '#8a6d1f',
      expanded: '#315d73',
      info: '#3a5a68',
      documentError: '#c13f32',
    },
  },
  controller: {
    /** Drawn size of the mode icon as a share of its square chip, centered in it. */
    chipIconRatio: 0.6,
    edgeWidth: 12,
    glyphHalf: 3,
    verticalInset: canvasSemanticTokens.space[4],
    textGap: 6,
    fieldInset: 6,
  },
  dash: {
    anyPin: [2, 1.75],
    groupSelection: { world: [6, 4], screen: [4, 3] },
    ghost: { world: [6, 4], screen: [4, 3] },
    maybeAbsentLink: { world: [9, 5], screen: [5, 3] },
    selectionUnion: { world: [5, 4], screen: [4, 3] },
    marquee: { world: [4, 3], screen: [3, 2] },
    remote: [6, 4],
    companionUnderline: [1, 2],
    running: { world: [13, 9], screen: [9, 6] },
    boundary: { world: [5, 3], screen: [4, 3] },
  },
  stateDash: {
    pending: { world: [2, 3], screen: [2, 3] },
    cached: { world: [7, 3], screen: [5, 3] },
    skipped: { world: [2, 4], screen: [2, 4] },
    error: { world: [4, 2], screen: [4, 2] },
    muted: { world: [2, 3], screen: [2, 3] },
    bypassed: { world: [8, 3], screen: [5, 3] },
  },
  node: {
    titleWidthPadding: canvasSemanticTokens.space[8],
    portLabelPadding: 6,
    labelPinGap: canvasSemanticTokens.space[4],
    pairedPortGap: canvasSemanticTokens.space[24],
    sectionWidthPadding: 18,
    growthWidthPadding: 18,
    /** A lookup note's state line and compact retry action. */
    lookupNote: {
      stateRows: 2,
      retrySize: semanticDesignTokens.interaction.canvasInputHeight,
      retryIconSize: 14,
      markMinRadius: 3,
      /** The mark's radius as a share of the font size. */
      markRadiusScale: 0.45,
      markStroke: 1,
      /** The info mark's letter as a share of the mark's radius. */
      glyphScale: 1.6,
      glyphNudge: 0.5,
      textGap: canvasSemanticTokens.space[4] + 2,
    },
    widgetLabelPadding: canvasSemanticTokens.space[12],
    widgetValueMinWidth: 90,
    lineCellGap: canvasSemanticTokens.space[4],
    /** Rows an open text result shows by default at most; the node's bottom edge sizes it past that. */
    textOutputMaxRows: 6,
    /** Rows an open text result shows at least. */
    textOutputMinRows: 2,
    /** The existing player bar and padding, without the caption. */
    audioPreview: { minWidth: 240, minHeight: 32 },
    /** Matches an open frame editor's width, including its option box and node padding. */
    videoPreview: { minWidth: 296 },
    /**
     * The bar of a node whose preview is open: the text box's bar
     * (`widget.textBoxEdge`), its top `barRise` above the node's bottom edge
     * so it sits inside the node under the preview, as a text box's bar sits
     * inside its box, and a band around the edge that drags it. Arrow keys on
     * a pressed bar step a picture's height by `keyStep`; a text result steps
     * one row.
     */
    previewEdge: { barRise: 5, hitAbove: 5, hitBelow: 5, keyStep: 10 },
    missing: { portLabelPadding: 4, pairedPortGap: 16, tapLabelPadding: 20 },
    widgetPinGap: canvasSemanticTokens.space[4],
    pinOverhang: canvasSemanticTokens.space[12],
    modeOpacity: canvasSemanticTokens.interaction.disabledOpacity,
    /** Rows of a node a run skipped: it gave nothing, so its rows are quiet. */
    skippedRowOpacity: canvasSemanticTokens.interaction.disabledOpacity,
    /** `crisp` is the idle outline of a node look with crisp edges. */
    outline: { idle: 1.25, crisp: 1, strong: 2.5, unrecognizedFactor: 3, screen: 1, strongScreen: 2 },
    /**
     * A node that ran, in the frozen view: 2 px in its state's colour at half
     * strength. A cached node takes the same 2 px, dashed, in the neutral outline.
     */
    ranOutline: { stroke: 2, opacity: 0.5 },
    identityBodyTint: 0.18,
    identityHeaderTint: 0.72,
    errorBodyTint: 0.2,
    errorHeaderTint: 0.35,
    /** The flat-title look's rule under the title, inside the title bar. */
    headerRuleStroke: 1,
    titleBadgeGap: canvasSemanticTokens.space[4],
    titleStart: 23,
    /** The disclosure triangle and hover fill share the larger click target's center. */
    minimizeArrow: { left: 3, target: 18, hoverSize: 16, hoverRadius: 3 },
    drop: { outset: 2, opacity: 0.65, stroke: 1.5 },
    scope: { outset: 5, stroke: 2.5, minScreenStroke: 2 },
    progress: { height: 3, minScreenHeight: 1.5 },
    /** An unfolded field line's rail and a folded line's pin list. */
    line: {
      railReserve: 12,
      railOverhang: 1,
      railWidth: 11,
      railRadius: 3,
      chevron: { top: 3, width: 5, height: 2.5, stroke: 1.5 },
      railLineTop: 13,
      railLineBottom: 3,
      list: {
        gap: 10,
        rowHeight: semanticDesignTokens.interaction.canvasInputHeight + 2,
        padY: canvasSemanticTokens.space[4],
        padX: canvasSemanticTokens.space[4] * 1.5 + 1,
        pinSize: canvasSemanticTokens.space[12],
        labelGap: canvasSemanticTokens.space[4],
        radius: canvasSemanticTokens.shape.small,
        fontSize: semanticDesignTokens.type.canvas.fontSize,
        stroke: canvasSemanticTokens.interaction.indicatorWidth,
        separatorStroke: 1,
      },
    },
    /**
     * The space an editor shown in the node takes under its editor button
     * row when unfolded: a padded picture, then rows of its own controls.
     */
    editorSpace: {
      /** An unfolded editor keeps the node at least this wide. */
      minWidth: 260,
      pad: 6,
      gap: 6,
      /** A dragged picture height is kept within these. */
      pictureMin: 60,
      pictureMax: 1200,
      /** Height of the bar on a picture's bottom edge that is dragged. */
      resizeBar: 6,
    },
    /**
     * Sections, groups, members and a choice's option rows drawn as boxes.
     * Horizontal values step in from the node's edge; vertical ones sit on
     * the row grid, so a closed row is as tall as a field.
     */
    box: {
      stroke: 1,
      radius: 5,
      /** Each box inside a box steps in this far from the outline around it. */
      step: 8,
      /**
       * A field inside a box sits this far inside its outline, and the
       * outline's inner side lines up with a field outside any box, so a
       * field in one box is this much narrower on each side. Equal to
       * `step`, so a field is as wide as a box beside it in the same box.
       */
      fieldGap: 8,
      /** The open header is this much shorter than the closed row, inside the outline. */
      headerShrink: 2,
      /** From the last field in a box to its outline. */
      bottomGap: 4,
      /** Between two member boxes, so their outlines do not read as one thick line. */
      memberGap: 4,
      /** From a field or pin row to the outline of a box header under it. */
      headerGap: 4,
      /** From a box's outline to the box header, field or pin row after it. */
      boxGap: 4,
      /** An open box with no name: room above its outline for the tab, and below it. */
      tabGap: 6,
      tabPad: 4,
      tab: { width: 18, height: 10, inset: 5, radius: 3 },
      /** A choice's option box starts this far up its dropdown and pads its first row. */
      optionOverlap: 3,
      optionPad: 4,
      textInset: 6,
      arrow: { halfWidth: 3, length: 4 },
      labelGap: 6,
      countFontSize: 11,
      dotRadius: 2.5,
      dotGap: 6,
      /** Width of a member's grip; a member's header keeps it before the label. */
      gripWidth: 5,
      /** A grip's square of six dots, and the width of its target across its row. */
      grip: { height: 7, dot: 0.9, hit: 16 },
      /** Where a dragged member would land between the others. */
      dropLine: 2,
      /** A remove cross; a field it ends stops `fieldGap` before it. */
      cross: { size: 7, reserve: 18, stroke: 1, fieldGap: 4 },
      /** The bar at the left of the branch a Switch's pick names, against the group outline's inner side; as tall as the row less `inset`. */
      pickMark: { width: 3, inset: 4, radius: 1.5 },
      /** Name, arrow, dot and count room beside a header's text. */
      widthPadding: 40,
      /** Center distance of the pins a closed box gathers at one end, by how many there are. */
      clusterPitch: { two: 7, three: 6 },
      /** A ring in the node's color around each pressed-together pin, so pins of one color stay apart. */
      clusterRing: 1.5,
      /** Most pins drawn at one end of a closed box. */
      clusterMax: 3,
    },
    section: {
      horizontalInset: 1,
      verticalInset: 2,
      glyphInset: canvasSemanticTokens.space[4],
      arrowBack: 2.5,
      arrowTip: 3.5,
      arrowHalfWidth: canvasSemanticTokens.space[4],
      labelOffset: 9,
      labelReserve: 13,
      modifiedInset: 3,
      modifiedRadius: 2.5,
    },
  },
  region: {
    inset: 3,
    wallWidth: 40,
    footHeight: canvasSemanticTokens.space[8],
    markHeight: 18,
    markInset: 4,
    markLineGap: 4.5,
    stroke: 1,
    wallLabelCasingStroke: 4,
    glyphStroke: 1.4,
    returnLine: {
      trackGap: canvasSemanticTokens.space[8],
      inset: canvasSemanticTokens.space[8],
      radius: canvasSemanticTokens.space[8],
      stroke: 1.5,
      dot: 1,
      gap: 5,
      speed: 0.025,
      arrowSize: 4,
    },
  },
  pin: {
    dividerScreen: 1,
    dividerMinWorld: 0.75,
    dividerMaxWorld: canvasSemanticTokens.space[4],
    diamondScale: 1.25,
    /**
     * The pin for an input that takes one value or a list: the list diamond
     * behind a smaller circle with a dark ring around the circle. Multiples of
     * an ordinary pin's radius: the diamond's corner, the circle's radius and
     * the ring's width.
     */
    eitherDiamond: 1.65,
    eitherCircle: 0.75,
    eitherRing: 0.22,
    /** A pointed pin's radius grows by this many pixels, so an 11px disc becomes 13px on the same whole-pixel center. */
    hoverGrowth: 1,
    statusRingGap: 3.5,
    statusRingStroke: canvasSemanticTokens.interaction.indicatorWidth,
    outlineStroke: 1,
    optionalMinRadius: 1.5,
    optionalRadiusRatio: 0.32,
    overviewMinRadius: 2,
    ghostStroke: 1.5,
    ghostMinScreenStroke: 1,
  },
  /**
   * The running node: a steady 2 px outline in the running colour at 90%, and
   * a glow around it, as a box shadow of 1 px spread would draw it, that
   * breathes on a sine from 12 px blur at 32% to 17 px at 47%. Reduced
   * motion holds the midpoint.
   */
  running: {
    outlineStroke: 2,
    outlineOpacity: 0.9,
    pulsePeriodMs: 1400,
    reducedMotionPulse: 0.5,
    glowOpacity: 0.32,
    glowPulseOpacity: 0.15,
    glowBlur: 12,
    glowPulseBlur: 5,
    glowSpread: 1,
    accentStroke: 1.5,
    accentMinScreenStroke: 1.5,
    dashSpeed: 0.032,
  },
  toolbox: {
    buttonSize: 28,
    /** Drawn size of a button's icon, centered in the button. */
    iconSize: 16.8,
    gap: 5,
    padding: 6,
    selectionGap: canvasSemanticTokens.space[16],
    badgeGap: 6,
    separatorWidth: 1,
    separatorHeightRatio: 0.6,
    nodeSelectionOutset: 3,
    selectionStroke: canvasSemanticTokens.interaction.indicatorWidth,
    selectionMinScreenStroke: 2,
    cullScreenPadding: 1,
    boundarySelectionOutset: 2,
    multiSelectionPadding: canvasSemanticTokens.space[8],
    multiSelectionStroke: 1,
    panelRadius: canvasSemanticTokens.space[8],
    innerRadius: 3,
    borderStroke: 1,
    buttonRadius: 5,
    disabledOpacity: 0.4,
    glyphBaselineOffset: 0.5,
  },
  reroute: {
    radius: 13,
    socketGap: 8,
    socketRadius: 5,
    cullPadding: 6,
    stroke: 1,
    selectionOutset: 3,
    socketStroke: 2,
  },
  boundary: {
    stroke: 1.25,
    minScreenStroke: 1,
    dropOutset: 2,
    dropStroke: 2,
    labelPinGap: canvasSemanticTokens.space[4],
    /** Space between the panel title and the quieter text naming whose values its fields carry. */
    subtitleGap: canvasSemanticTokens.space[4],
    /** The row of the boundary item selected in the Boundary panel. */
    focusInset: 2,
    focusStroke: 1.5,
  },
  net: {
    gap: 10,
    height: 18,
    paddingX: 6,
    leadCullPadding: 1,
    leadStroke: 2,
    leadMinScreenStroke: 1,
    mismatchLeadStroke: 3,
    mismatchMinScreenStroke: 1.5,
    stroke: 1,
    mismatchStroke: 2,
    selectionOutset: 3,
    selectionStroke: 2,
    baselineOffset: 0.5,
  },
  presence: {
    linkStroke: 2.5,
    ghostOpacity: 0.55,
    dragStroke: 1.5,
    hoverStroke: 1,
    hoverOpacity: 0.5,
    hoverOutset: canvasSemanticTokens.space[4],
    selectionStroke: 2,
    selectionOpacity: 0.9,
    selectionOutset: 7,
    rerouteOutset: 6,
    rerouteRankGap: 3,
    cursor: { tailY: 16, notchX: 4.6, notchY: 12.2, tip: 11, stroke: 1.25 },
    label: { x: 12, y: 18, paddingX: 5, heightPadding: 7, color: '#fff', baselineOffset: 0.5 },
  },
  overlay: {
    marqueeOpacity: 0.08,
    marqueeStroke: 1,
    ghostStroke: 1.5,
    placementOpacity: 0.6,
  },
  group: {
    minSize: 60,
    foldedMinWidth: 220,
    statusGap: 15,
    runningRadius: 3,
    headerHeight: 26,
    fillOpacity: 0.14,
    headerOpacity: 0.45,
    borderOpacity: 0.8,
    stroke: 1,
    selectedStroke: 2,
    selectionOutset: 2,
    cullScreenPadding: 1,
  },
  type: {
    multilineLeadingNumerator: 4,
    multilineLeadingDenominator: 3,
    semiboldWeight: 600,
    titleEditorLeading: 1.4,
    /** Noto Sans capital height in ems; a pin's name centers its capitals on the pin. */
    capHeight: 0.714,
    smallMinSize: 9,
    smallReduction: 1,
  },
  /** The filled circle icon's radius is a share of the icon's drawn size. */
  icon: { circleRadiusRatio: 11 / 30, viewBoxSize: 24, stroke: 2 },
  virtualNote: {
    verticalPadding: canvasSemanticTokens.space[8],
    bodyTint: 0.28,
    bodyInset: 1,
    minLineHeight: canvasSemanticTokens.space[16],
    lineGap: 5,
    headingSizeOffset: canvasSemanticTokens.space[4],
    boldWeight: 700,
    regularWeight: 400,
    listIndent: canvasSemanticTokens.space[16],
  },
  preview: {
    palette: { availableWidthPadding: 16, maxHeight: 240, inset: 6 },
    search: { inset: 16, maxScale: 1.5 },
    appWidgetFallbackWidth: 320,
    unknownPlacement: { width: 180, height: 88 },
    stroke: 1,
    minRadius: 2,
    radiusInset: 1,
    checkerSize: canvasSemanticTokens.space[16],
    placeholderOpacity: 0.65,
    labelPadding: canvasSemanticTokens.space[8],
    mediaBadgeMinWidth: 48,
    mediaBadgePadding: canvasSemanticTokens.space[12],
    mediaBadgeHeight: 20,
    provenancePosition: 0.25,
    metadataPosition: 0.75,
    outputPadding: canvasSemanticTokens.space[4],
    staleStroke: 1,
    staleUnderlineOffset: 1,
    /** The "Preview" caption row over a preview or text result. */
    caption: {
      padLeft: 6,
      padRight: canvasSemanticTokens.space[8],
      gap: 6,
      thumbHeight: canvasSemanticTokens.space[16],
      thumbMaxWidth: 28,
      radius: canvasSemanticTokens.space[4],
      /** Icon buttons, count and size the host draws at the right of a picture's caption row. */
      controls: {
        buttonInset: 2,
        gap: canvasSemanticTokens.space[4],
        countPadding: 2,
        detailMargin: canvasSemanticTokens.space[4],
      },
    },
  },
  lensAffordance: {
    rowMinSize: 10,
    rowMaxSize: 14,
    rowPadding: canvasSemanticTokens.space[8],
    previewSize: canvasSemanticTokens.space[16],
    previewInset: canvasSemanticTokens.space[8],
    stroke: 1.5,
    radius: 3,
    /** Width of the accent bar at a chosen field's left edge. */
    bar: 3,
    check: { startX: 0.25, startY: 0.52, middleX: 0.43, middleY: 0.7, endX: 0.76, endY: 0.32 },
  },
  dataPanel: {
    borderInset: 1,
    minHeight: 10,
    minWidth: 20,
    valueGap: canvasSemanticTokens.space[8],
    clockSize: 10,
    clockGap: canvasSemanticTokens.space[4],
  },
  opacity: {
    hidden: 0,
    ghost: canvasSemanticTokens.interaction.disabledOpacity,
    scopeDim: 0.72,
  },
  link: {
    minControlOffset: 40,
    controlOffsetRatio: 0.5,
    squareExit: 10,
    diagonalExit: 15,
    softReturnThreshold: 35,
    softReturnExit: 36,
    softShoulder: 82,
    softExitReserve: 28,
    softCornerRatio: 0.45,
    softCornerRadius: 22,
    quadraticControlRatio: 2 / 3,
    paintPadding: canvasSemanticTokens.space[4],
    stroke: 2.5,
    minScreenStroke: 1,
    selectedStroke: 5.5,
    selectedMinScreenStroke: 2,
    mismatchStroke: 3,
    mismatchMinScreenStroke: 1.5,
    cullMinPadding: 5,
    cullScreenPadding: 1,
    midpointRadius: 3.5,
    hoveredMidpointRadius: 5,
    midpointStroke: 1,
    hoveredMidpointStroke: 1.5,
    namePaddingX: 4,
    namePaddingY: 2,
    nameRadius: 4,
  },
  widget: {
    /**
     * A row that opens an editor: `iconSize` is the drawn size of its kind icon
     * and chevron, `iconInset` the kind icon's distance from the row's left
     * edge and `trailingInset` the chevron's from its right edge. `iconReserve`
     * is the room before the name's label inset, so the name starts 8 px (the
     * mode icon gap) after the kind icon: iconInset + iconSize + 8 - labelInset.
     */
    opener: { iconSize: 12, iconInset: 6, trailingInset: 8, iconReserve: 20, stroke: 1, strokeInset: 0.5, trailingReserve: 24 },
    shapeChain: { iconSize: 15, bracketWidth: 7, bracketHeight: 32, cornerRadius: 5, gap: 20, stroke: 1.5 },
    /** The subgraph icon before the name of a field shown on the subgraph node without a wire; `size` is drawn. */
    subgraphMark: { size: 14, gap: canvasSemanticTokens.space[4] },
    readOnlyMark: { size: 14, gap: canvasSemanticTokens.space[4] },
    /**
     * A folded curve in the raised look: a square before its count, `inset`
     * inside the row and as tall as the row allows, `gap` before the count;
     * the plot sits `plotInset` inside its frame.
     */
    curve: { inset: 5, gap: 8, plotInset: 3, lineWidth: 1.5, pointRadius: 1.75, dash: [2, 2], lineStep: 16, edge: 1 },
    /** The color square directly before a color code, the gap between squares in a row of them, and its checker cells. */
    valueSwatch: { size: 10, radius: 2, gap: 6, checkerCell: 3, edge: 1 },
    /** A folded editor's small picture before its value, such as the stored frame. */
    valueThumbnail: { size: 16, radius: 2, gap: 6, fileNameGap: 4, entryGap: 8 },
    labelValueGap: 5,
    textPadding: 2,
    verticalInset: 2,
    radius: canvasSemanticTokens.space[4],
    labelWidthPadding: canvasSemanticTokens.space[12],
    labelClipPadding: canvasSemanticTokens.space[8],
    labelInset: 6,
    /** An automatic value's dot, drawn before "auto" when the default is used. */
    automaticDot: { radius: 3, gap: canvasSemanticTokens.space[4] },
    /** Room between a word about a value ("auto", "inactive") and the value: the open field's room between auto and its hint. */
    valueWordGap: canvasSemanticTokens.space[8],
    toggle: {
      trailingInset: 22,
      halfHeight: 5,
      width: 20,
      height: 10,
      radius: 5,
      thumbInset: 1,
      checkedOffset: 11,
      thumbSize: canvasSemanticTokens.space[8],
      thumbRadius: canvasSemanticTokens.space[4],
    },
    chevron: { stroke: 1.5, topOffset: -2, bottomOffset: 1 },
    // The shortest thumb of a text box's scrollbar, as the shared bar keeps it.
    scrollbarMinThumb: 24,
    /**
     * The short bar on a text box's bottom edge, measured from the row's
     * bottom. The bar widens under the pointer and while dragged;
     * the hit band spans the box's full width.
     */
    textBoxEdge: {
      width: 22,
      hotWidth: 34,
      height: 3,
      radius: 1.5,
      bottomOffset: 5,
      hitAbove: 7,
      hitBelow: 3,
      /** A box is 2 to 16 lines tall; an arrow key steps one line. */
      minLines: 2,
      maxLines: 16,
      keyStepLines: 1,
    },
    inactiveOpacity: canvasSemanticTokens.interaction.disabledOpacity,
    connectedOpacity: canvasSemanticTokens.interaction.disabledOpacity,
    hoverOpacity: 0.12,
    diagnosticStroke: 1,
    /** Outline and wash of the row whose line is pointed at in the node's problem box. */
    problemHighlightStroke: 2,
    problemHighlightOpacity: 0.18,
    /** Outline of the field a held wire would take. */
    dropStroke: 2,
    connectedGlyphOpacity: 0.35,
    stepperStroke: 1.5,
    /** Moves a 1 px line onto a pixel row's center. */
    pixelCenter: 0.5,
    rangeFillAccentOpacity: 0.2,
    dragLineStroke: 2,
    /** A seed's mode icon before its value: drawn size, room kept before it, gap to the value. */
    modeIconSize: canvasSemanticTokens.space[12],
    modeIconLead: canvasSemanticTokens.space[4],
    modeIconGap: canvasSemanticTokens.space[8],
    staleValueStroke: 1.5,
    companion: { stroke: 1, underlineOffset: canvasSemanticTokens.space[4] },
    fallbackValueWidthPadding: canvasSemanticTokens.space[8],
    fallback: { opacity: 0.75, textInset: 4 },
    /**
     * A button on a node (a group's add row, a declared button): its outline,
     * the room kept beside its words, how far a disabled one fades, and a
     * declared button's icon, working spinner and Cancel.
     */
    button: {
      stroke: 1,
      textPadding: canvasSemanticTokens.space[8],
      disabledOpacity: canvasSemanticTokens.interaction.disabledOpacity,
      iconSize: 12,
      iconGap: canvasSemanticTokens.space[4],
      spinnerRadius: 5,
      spinnerStroke: 1.5,
      cancelUnderlineOffset: 7,
      cancelUnderlineDash: [1, 2],
      cancelUnderlineStroke: 1,
      labelGap: 6,
    },
  },
  minimap: {
    fallbackWidth: 160,
    fallbackHeight: 96,
    margin: canvasSemanticTokens.space[8],
    maxScale: 0.25,
    viewportInset: 2,
    /** Wires: one stroke width; type colors nearly opaque, the one grey quieter. */
    linkStroke: 1,
    linkOpacity: 0.9,
    quietLinkOpacity: 0.55,
    /** Node boxes: corner radius (at most this share of a small box's side), outline width, and the outline of a run state. */
    nodeRadius: 2,
    nodeRadiusShare: 0.25,
    nodeStroke: 0.75,
    stateStroke: 1,
    /**
     * A box smaller than this on either side draws as a plain block with no
     * outline, and when most boxes are that small the wires draw straight.
     */
    roundedMinSize: 3,
    /** The title line: drawn only on a box at least this large, inset, and this tall. */
    titleMinWidth: 9,
    titleMinHeight: 6,
    titleInset: 2,
    titleHeight: 1.4,
    titleWidthRatio: 0.55,
    iconSize: 12,
    iconPadding: 3,
    /** Groups: a faint fill and a thin outline in the group's color. */
    groupRadius: 2.5,
    groupStroke: 0.75,
    groupFillOpacity: 0.1,
    groupStrokeOpacity: 0.38,
    minPointRadius: 0.5,
    minNodeSize: 2,
    bypassFill: 'rgba(75, 24, 75, 0.9)',
    remoteStroke: 1.5,
    remoteOpacity: 0.8,
    /** The area outside the current view is dimmed by the canvas color at this opacity. */
    outsideViewOpacity: 0.34,
    /** The view area: filled with its outline's color at this opacity, so it reads as a lit window. */
    viewportFillOpacity: 0.06,
    viewportStrokeOpacity: 0.4,
    /** While the pointer is over the minimap the view's fill and outline are a little stronger, so the minimap reads as live. */
    viewportFillHoverOpacity: 0.1,
    viewportStrokeHoverOpacity: 0.6,
    viewportStroke: 1,
    viewportRadius: 3,
    markerRadius: 7,
    markerInset: 1,
    markerFontWeight: 700,
    markerFontSize: 9,
  },
} as const

/**
 * The editors that fold out in the node, by widget view id: the picture's own
 * height (absent for an editor without one) and how many rows of controls sit
 * under it. These are the initial rows; the host reports the actual control
 * height when an editor adds a problem line or expands a section.
 */
export const IN_NODE_EDITORS: Readonly<Record<string, {
  readonly picture?: number
  readonly controlRows: number
  /**
   * The editor's own sections, closed at first, each one of the control rows
   * when closed and `rows` more when open. Their open state is kept with the
   * node's sections, under `<value key>.<section id>`.
   */
  readonly sections?: readonly { readonly id: string; readonly rows: number }[]
  /**
   * Where a curve that declares a histogram has one more control row, counted
   * from the first control row: the histogram's line, with its input's pin.
   * The row is there whether or not the input has a wire, so the height
   * follows the declaration and not a run.
   */
  readonly histogramLine?: number
}>> = {
  // Record strip (two rows), Microphone, Limit, the stored clip's line.
  'core.audioRecord': { controlRows: 5 },
  // Start camera or Capture frame and Stop; the stored frame's line.
  'core.webcam': { picture: 180, controlRows: 2 },
  // Camera projection, Field of view, Model placement and Animation closed.
  'core.load3d': {
    picture: 200,
    controlRows: 4,
    // Model position, rotation and scale; Animation clip, its time, its speed, Play.
    sections: [{ id: 'placement', rows: 3 }, { id: 'animation', rows: 4 }],
  },
  // Wipe divider, Image A frame, Image B frame.
  'core.imageCompare': { picture: 180, controlRows: 3 },
  'core.crop': { picture: 144, controlRows: 1 },
  'core.trim': { picture: 144, controlRows: 3 },
  // A picked point's x and y, or the frame ruler while the mask has more than one frame.
  'core.shape': { picture: 200, controlRows: 0 },
  'core.regions': { picture: 200, controlRows: 0 },
  'core.videoFrames': { picture: 180, controlRows: 1 },
  // The camera position under the orbit and elevation pictures.
  'core.cameraAngle': { picture: 150, controlRows: 1 },
  // Interpolation; Position; Value; Delete point; and, for a curve that declares a histogram,
  // the histogram's line after them.
  'core.curve': { picture: 180, controlRows: 4, histogramLine: 4 },
  'core.saveTarget': { controlRows: 2 },
}

/** Minimum zoom for text detail and transient media DOM. */
export const CANVAS_DETAIL_MIN_SCALE = canvasPaintTokens.detailMinScale

/** Node content and its controls share the configured detail threshold. */
export type CanvasDetailLevel = 'overview' | 'controls'

export function canvasDetailLevel(scale: number, detailMinScale: number = CANVAS_DETAIL_MIN_SCALE): CanvasDetailLevel {
  return scale >= detailMinScale ? 'controls' : 'overview'
}

export type NodeLook = 'original' | 'flat-title'

export interface RowGeometry {
  /** Height of a row that holds only pins. */
  readonly portRowHeight: number
  /** A widget field's inset from the top and bottom of its row. */
  readonly fieldInsetY: number
  /** A widget field's inset from the node's edge. */
  readonly fieldInsetX: number
  /** Width of the stepper zone at each end of a number field. */
  readonly stepperZone: number
  /** Distance from a field's end to its stepper glyph's center. */
  readonly stepperCenter: number
  readonly stepperStroke: number
  /** A number field's label, after the minus stepper's zone. */
  readonly stepperLabelInset: number
  /** Extra inset of a text field's value from the field's right end. */
  readonly textEndInset: number
  /** A pin's name, from the node's edge. */
  readonly portLabelInset: number
  /** Space from the title line to a first row that is boxed (a field, section or growth row). */
  readonly boxedTopInset: number
  /** Space from the title line to a first row of pins, whose text carries its own space. */
  readonly pinTopInset: number
  /**
   * Space from a last row of pins to the node's bottom edge; after a boxed row
   * it is padBottom. Both bottom insets include the 1px border, which is drawn
   * inside the node's box.
   */
  readonly pinBottomInset: number
}

export interface DesignTokens {
  readonly typeDisplayNames?: TypeDisplayNames | undefined
  readonly rowHeight: number
  readonly headerHeight: number
  readonly padX: number
  readonly padBottom: number
  /** Media height the preview panel opens at before any manual resize. */
  readonly previewDefaultHeight: number
  /** Hard floor the media area can be shrunk to by resizing the node. */
  readonly previewMinHeight: number
  readonly previewCaptionHeight: number
  readonly previewGap: number
  readonly mediaTransportHeight: number
  readonly detailMinScale: number
  readonly nodeMinWidth: number
  readonly nodeMaxAutoWidth: number
  readonly pinRadius: number
  readonly cornerRadius: number
  readonly fontFamily: string
  readonly fontMono: string
  readonly fontSize: number
  readonly titleFontSize: number
  /**
   * Which rows are raised and what a closed row shows. `raised-editors`:
   * a row that opens an editor is raised, a value typed in its row is an
   * inset field, a color's square sits directly before its code over a
   * checker pattern, a curve is drawn in its row, and a value passed down a
   * wire shows the same summary as its own row. `inset-raised` is the
   * earlier look: color and asset rows raised, the square by the name, a
   * curve described in text and a passed structured value shown as code.
   */
  readonly widgetRowLook: 'inset-raised' | 'raised-editors'
  /** A remove cross on each stored member of a group that grows by hand. */
  readonly memberRemoveCross: boolean
  /**
   * How number, single-line text and seed rows are edited: in a card under
   * the row, or in the row itself. In-row editing tints a slider's fill with
   * the accent at rest and names a seed's mode before its value instead of
   * drawing the mode chip.
   */
  readonly widgetEditing: 'card' | 'in-row'
  /**
   * The node look: the original, or `flat-title` with taller fields,
   * tighter gaps, a dark body and a title bar in the body's own color over
   * a thin rule. `nodeLookTokens` gives the geometry and colors of each.
   */
  readonly nodeLook: NodeLook
  /**
   * At 100 percent, put the node's idle outline, its title bar's rule,
   * its row boxes and the steppers' lines on whole pixels: the outline is
   * 1 px drawn inside the node's box, and stepper lines sit on pixel
   * centers.
   */
  readonly crispEdges: boolean
  /** Placement inside widget and pin rows; the node look sets it. */
  readonly rowGeometry: RowGeometry
  readonly badgeTab: { readonly height: number; readonly fontSize: number; readonly inset: number }
  readonly titleOverflow: 'squeeze' | 'ellipsis'
  /** Spacious prompt typography; compact row metrics remain independent. */
  readonly multilineText: {
    readonly fontSize: number
    readonly lineHeight: number
    readonly padding: number
    /** Left inset of the text: the label's inset, so text and label start at one x. */
    readonly textInset: number
    /** Compact floating-label band, independent of the shared row height. */
    readonly labelHeight: number
    readonly scrollbarWidth: number
    /** Clear the rounded chrome edge without narrowing the scrollbar. */
    readonly scrollbarInset: number
  }
  readonly colors: {
    readonly canvasBackground: string
    readonly gridDot: string
    readonly pendingOutline: string
    readonly skippedOutline: string
    readonly nodeBody: string
    readonly nodeHeader: string
    readonly nodeSelectedHeader: string
    readonly nodeSelectedEdge: string
    /** Face of a raised opener row, lighter than the node body. */
    readonly widgetRaised: string
    /** Rule under a title bar drawn in the body's own color. */
    readonly nodeHeaderRule: string
    /** Structural and pseudo-node outline, stronger than inset chrome. */
    readonly nodeOutline: string
    readonly nodeIdleOutline: string
    readonly nodeBorder: string
    readonly nodeSelectedBorder: string
    readonly keyboardFocus: string
    /** Neutral group tint and border when the document supplies no color. */
    readonly groupDefault: string
    readonly title: string
    readonly label: string
    /** The accent mark on a pressed canvas icon toggle. */
    readonly pressedIcon: string
    readonly valueMark: string
    /** The two squares of the pattern under a color square with opacity. */
    readonly swatchChecker: string
    readonly swatchCheckerAlt: string
    readonly previewChecker: string
    readonly previewCheckerAlt: string
    /** The one-pixel edge inside a color square, so white, black and colors near the node still show. */
    readonly swatchEdge: string
    readonly value: string
    readonly widgetBackground: string
    /** Muted compact-control tracks and glyphs. */
    readonly widgetAffordance: string
    /** The resting thumb of Dinkster's drawn scrollbar, as the shared DOM bar paints it. */
    readonly scrollbarThumb: string
    /** Active compact-control state. */
    readonly widgetAffordanceActive: string
    /** Low-contrast bounded-numeric value-zone fill. */
    readonly widgetRangeFill: string
    /** Slider fill under in-row editing: the accent, tinted into the field. */
    readonly widgetRangeFillAccent: string
    readonly linkDefault: string
    readonly selection: string
    /**
     * Compatible connection-target rings during a link drag. White, per the
     * same design-language contract as nodeSelectedBorder: "where you can
     * drop" must not read as the blue live-affordance accent.
     */
    readonly dropTarget: string
    /** Subtle dot marking non-default values hidden by a collapsed section. */
    readonly modifiedIndicator: string
    /** A link drawn in a row, such as a lookup note's Try again. */
    readonly rowLink: string
    /** The cyan subgraph icon on a field shown on the subgraph node without a wire. */
    readonly subgraphMark: string
    /** The mark at the left of the branch a Switch's pick names. */
    readonly pickedBranch: string
    /** A box's outline, and the outline of a box inside a box. */
    readonly boxOutline: string
    readonly boxInnerOutline: string
    /** A box's header or closed row under the pointer. */
    readonly boxHover: string
    /** A box's member or row count. */
    readonly boxCount: string
    /** The dot on a closed box that holds a value that is not its default. */
    readonly boxChanged: string
    /** Ordinary node actions use the shared neutral fill. */
    readonly buttonFill: string
    readonly buttonFillHover: string
    readonly buttonFillPressed: string
    /** Shared member creation uses the add role's dim fill and label. */
    readonly addButtonFill: string
    readonly addButtonFillHover: string
    readonly addButtonFillPressed: string
    readonly addButtonText: string
    readonly memberRemove: string
    /** The existing disabled button face. */
    readonly buttonFace: string
    /** The lit top edge of a button that is not pressed. */
    readonly buttonLitEdge: string
    /** The dark line under a button that is not pressed. */
    readonly buttonShade: string
    /**
     * Companion (propagated) value text: what a link-driven input WOULD
     * execute with, rendered read-only in neutral italic text in place of
     * the dormant stored value.
     */
    readonly companionValue: string
    /**
     * Stale/unproven companion text. Theme authors must keep this semantic
     * token AA-contrasting against widgetBackground; it is not an
     * interaction, progress, or data-type accent.
     */
    readonly companionUnproven: string
    /**
     * Detail for a picture preview computed locally before a run. Exact
     * text and wired values use companionValue instead.
     */
    readonly companionEstimate: string
    /** Header chip naming a bypassed node's execution mode. */
    readonly bypassedBadge: string
    /**
     * Translucent wash over a BYPASSED node's body: bypass forwards values
     * through, so the purple tint (ComfyUI's convention) distinguishes it
     * from a muted node while both modes share the same dimming.
     */
    readonly bypassWash: string
    /**
     * Diagnostics paint: proven type-mismatch noodles and warned pins.
     * Distinct from stateColors.error (node RUN state) - this marks
     * document-level problems the solver proved, independent of execution.
     */
    readonly error: string
    /** The dot before a row's value that could not be worked out, so its default is used. */
    readonly warningMark: string
    readonly paid: string
  }
  /** Data-type -> pin/link color. Unknown types get a stable hashed hue. */
  readonly typeColors: Readonly<Record<string, string>>
  readonly typeFallbackLightness: number
  readonly stateColors: Readonly<Record<NodeRunState, string>>
  readonly progressBar: string
}

export const previousCanvasTypePaint: Pick<DesignTokens, 'typeColors' | 'typeFallbackLightness'> = {
  typeColors: {
    CLIP: '#FFD500',
    CLIP_VISION: '#A8DADC',
    CLIP_VISION_OUTPUT: '#ad7452',
    CONDITIONING: '#FFA931',
    CONTROL_NET: '#6EE7B7',
    IMAGE: '#64B5F6',
    LATENT: '#FF9CF9',
    MASK: '#81C784',
    REGION: '#9494F5',
    json: '#F05FA6',
    MODEL: '#B39DDB',
    STYLE_MODEL: '#C2FFAE',
    VAE: '#FF6E6E',
    NOISE: '#B0B0B0',
    GUIDER: '#66FFFF',
    SAMPLER: '#ECB4B4',
    SIGMAS: '#CDFFCD',
    TAESD: '#DCC274',
    STRING: '#2E7D32',
    INT: '#7B1FA2',
    FLOAT: '#00838F',
    BOOLEAN: '#C2185B',
    COMBO: '#5D4037',
    AUDIO: '#1565C0',
  },
  typeFallbackLightness: 62,
}

/** Engine model kinds reuse the named pin colors in every theme. */
export const modelKindColorMap: Readonly<Record<string, string>> = {
  'model/checkpoint': 'MODEL',
  'model/diffusion': 'MODEL',
  'model/text-encoder': 'CLIP',
  'model/vae': 'VAE',
  'model/controlnet': 'CONTROL_NET',
  'model/lora': 'LATENT',
  'model/upscale': 'IMAGE',
  'model/upscaler': 'IMAGE',
}

/** A field's box inset from the node's edge in the default look; a pin's name lines up with the field's label inside it. */
const defaultFieldInsetX = 8

export const defaultTokens: DesignTokens = {
  rowHeight: 26,
  headerHeight: 26,
  padX: 10,
  padBottom: 6,
  previewDefaultHeight: 180,
  previewMinHeight: 40,
  previewCaptionHeight: 22,
  previewGap: 6,
  mediaTransportHeight: 64,
  detailMinScale: CANVAS_DETAIL_MIN_SCALE,
  nodeMinWidth: 140,
  nodeMaxAutoWidth: 420,
  pinRadius: 5.5,
  cornerRadius: 6,
  fontFamily: canvasSemanticTokens.type.fontFamily,
  fontMono: canvasSemanticTokens.type.fontMono,
  fontSize: semanticDesignTokens.type.canvas.fontSize,
  titleFontSize: 13,
  widgetRowLook: 'raised-editors',
  memberRemoveCross: true,
  widgetEditing: 'in-row',
  nodeLook: 'flat-title',
  crispEdges: true,
  rowGeometry: {
    portRowHeight: 26,
    fieldInsetY: 1,
    fieldInsetX: defaultFieldInsetX,
    stepperZone: 22,
    stepperCenter: 12.5,
    stepperStroke: 1,
    stepperLabelInset: 2,
    textEndInset: 4,
    // A pin's name starts where a text or choice field's label does.
    portLabelInset: defaultFieldInsetX + canvasPaintTokens.widget.labelInset,
    boxedTopInset: 5,
    pinTopInset: 1,
    pinBottomInset: 2,
  },
  badgeTab: canvasPaintTokens.badge.tab,
  titleOverflow: 'ellipsis',
  // Painted values and their DOM editors share the standard canvas typography.
  multilineText: {
    fontSize: semanticDesignTokens.type.canvas.fontSize,
    lineHeight: semanticDesignTokens.type.canvas.lineHeight,
    padding: 6,
    textInset: 6,
    labelHeight: 18,
    scrollbarWidth: 6,
    scrollbarInset: 2,
  },
  colors: canvasColorsForTheme('dark'),
  ...canvasTypePaintForTheme('dark'),
  stateColors: {
    pending: canvasSemanticTokens.border.pending,
    running: canvasSemanticTokens.meaning.info.border,
    cached: '#9575cd',
    done: canvasSemanticTokens.meaning.success.border,
    error: canvasSemanticTokens.meaning.danger.border,
    // Normal non-error state (first-class absence), visually calm - never red.
    skipped: canvasSemanticTokens.border.skipped,
  },
  progressBar: canvasSemanticTokens.meaning.info.border,
}

/** Named colors keep their hue while meeting contrast against each theme's node body. */
export function canvasTypePaintForTheme(theme: 'dark' | 'light'): Pick<DesignTokens, 'typeColors' | 'typeFallbackLightness'> {
  return {
    typeColors: {
      ...previousCanvasTypePaint.typeColors,
      ...(theme === 'dark' ? {
        INT: '#9D59BA', BOOLEAN: '#CC4077', COMBO: '#86716A',
      } : {
        CLIP: '#A18600', CLIP_VISION: '#6E8E90', CONDITIONING: '#BA7B24', CONTROL_NET: '#489778',
        IMAGE: '#4F8EC1', LATENT: '#B770B2', MASK: '#609563', REGION: '#5B5BC0', json: '#B83275', MODEL: '#9280B3',
        STYLE_MODEL: '#6F9264', VAE: '#DE6060', NOISE: '#888888', GUIDER: '#3C9595',
        SAMPLER: '#A67F7F', SIGMAS: '#739073', TAESD: '#9A8751',
      }),
    },
    typeFallbackLightness: theme === 'dark' ? 62 : 36,
  }
}

/** `#rrggbb` at an opacity, as an rgba() paint value. */
function accentTint(color: string, opacity: number): string {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color)
  if (!hex) return color
  return `rgba(${Number.parseInt(hex[1]!, 16)}, ${Number.parseInt(hex[2]!, 16)}, ${Number.parseInt(hex[3]!, 16)}, ${opacity})`
}

export function canvasColorsForTheme(theme: 'dark' | 'light'): DesignTokens['colors'] {
  const tokens = semanticTokensForTheme(theme)
  return {
    canvasBackground: tokens.surface.canvas,
    gridDot: tokens.border.subtle,
    pendingOutline: tokens.border.pending,
    skippedOutline: tokens.border.skipped,
    // The dark theme's flat-title look: the darker surface is the body and
    // the title bar, raised rows take the lighter one. The light theme
    // keeps its original surfaces.
    nodeBody: theme === 'dark' ? tokens.surface.panel : tokens.surface.raised,
    nodeHeader: tokens.surface.panel,
    nodeSelectedHeader: tokens.surface.selected,
    nodeSelectedEdge: tokens.text.secondary,
    widgetRaised: theme === 'dark' ? tokens.surface.raised : tokens.surface.panel,
    nodeHeaderRule: tokens.border.divider,
    nodeOutline: tokens.border.strong,
    nodeIdleOutline: tokens.border.subtle,
    nodeBorder: tokens.border.subtle,
    nodeSelectedBorder: tokens.border.selected,
    keyboardFocus: tokens.border.keyboardFocus,
    groupDefault: tokens.border.strong,
    title: tokens.text.primary,
    label: tokens.text.secondary,
    pressedIcon: tokens.meaning.accent.foreground,
    // A word or icon before a value that describes it, such as a seed's mode.
    valueMark: tokens.text.muted,
    swatchChecker: tokens.checker.dark,
    swatchCheckerAlt: tokens.checker.light,
    previewChecker: tokens.transparency.base,
    previewCheckerAlt: tokens.transparency.square,
    swatchEdge: tokens.border.strong,
    value: tokens.text.primary,
    widgetBackground: tokens.surface.field,
    widgetAffordance: tokens.text.disabled,
    scrollbarThumb: tokens.border.subtle,
    widgetAffordanceActive: tokens.border.focus,
    widgetRangeFill: tokens.interaction.selectedOverlay,
    widgetRangeFillAccent: accentTint(tokens.border.focus, canvasPaintTokens.widget.rangeFillAccentOpacity),
    // Link and execution-mode semantics do not change with shell themes.
    linkDefault: '#8d9aa5',
    bypassedBadge: '#69449a',
    bypassWash: 'rgba(147, 88, 220, 0.28)',
    selection: tokens.border.focus,
    dropTarget: tokens.border.selected,
    // The dot on a closed section that hides changed values. Yellow is kept
    // for problems.
    modifiedIndicator: tokens.meaning.accent.foreground,
    rowLink: tokens.meaning.accent.foreground,
    subgraphMark: tokens.meaning.accent.foreground,
    pickedBranch: tokens.meaning.accent.foreground,
    companionValue: tokens.text.secondary,
    companionUnproven: tokens.meaning.info.foreground,
    companionEstimate: tokens.meaning.success.foreground,
    error: tokens.meaning.danger.border,
    warningMark: tokens.meaning.warning.border,
    paid: theme === 'dark' ? brandColors.yellow.$value : '#704900',
    boxOutline: tokens.border.box,
    boxInnerOutline: theme === 'dark' ? '#2E3338' : '#E1E5E9',
    boxHover: theme === 'dark' ? '#22262B' : tokens.surface.raised,
    boxCount: tokens.text.muted,
    boxChanged: tokens.meaning.accent.border,
    buttonFill: tokens.action.neutralBg,
    buttonFillHover: tokens.action.neutralHover,
    buttonFillPressed: tokens.action.neutralPressed,
    addButtonFill: tokens.meaning.accent.buttonFill,
    addButtonFillHover: tokens.meaning.accent.wash,
    addButtonFillPressed: tokens.meaning.accent.washPressed,
    addButtonText: tokens.meaning.accent.foreground,
    memberRemove: tokens.meaning.danger.foreground,
    buttonFace: tokens.button.face,
    buttonLitEdge: tokens.button.litEdge,
    buttonShade: tokens.button.shade,
  }
}

/**
 * Display label for a canonical type-id STRING: the base element is aliased
 * through typeDisplayAliases while list/asset wrappers are kept. Presentation
 * only - the input remains the canonical value for matching and persistence.
 */
export const typeIdDisplayLabel = (typeId: string, names?: TypeDisplayNames): string => {
  const listInner = parseListTypeId(typeId)
  if (listInner !== undefined) return `list<${typeIdDisplayLabel(listInner, names)}>`
  const assetInner = parseAssetTypeId(typeId)
  if (assetInner !== undefined) return `asset<${typeIdDisplayLabel(assetInner, names)}>`
  const streamInner = parseStreamTypeId(typeId)
  if (streamInner !== undefined) return `stream<${typeIdDisplayLabel(streamInner, names)}>`
  return typeAtomDisplayLabel(typeId, names)
}

const PREVIEW_KIND_WORDS: Readonly<Record<string, string>> = {
  IMAGE: 'image', MASK: 'mask', VIDEO: 'video', AUDIO: 'audio',
  INT: 'number', FLOAT: 'number', STRING: 'text', COMBO: 'text', BOOLEAN: 'yes/no',
}

/** Plain kind words shared by preview headings and value rows. */
export const previewKindLabel = (typeId: string, names?: TypeDisplayNames): string => {
  const inner = parseListTypeId(typeId)
  if (inner !== undefined) return `list<${previewKindLabel(inner, names)}>`
  if (Object.hasOwn(PREVIEW_KIND_WORDS, typeId)) return PREVIEW_KIND_WORDS[typeId]!
  const label = typeIdDisplayLabel(typeId, names)
  return label === typeId ? typeId.replaceAll('_', ' ').toLowerCase() : label
}

/** Stable fallback color for unlisted data types. */
export function typeColor(tokens: DesignTokens, typeName: string): string {
  // A structured type colors as its base element type ('list<IMAGE>' and
  // 'asset<IMAGE>' -> IMAGE's color): users track WHAT data flows by color;
  // list-ness/asset-ness is a label/badge concern. Peeling nests until the
  // base element (single canonical parser, core-owned).
  let base = typeName
  for (let inner = parseListTypeId(base) ?? parseAssetTypeId(base); inner !== undefined; inner = parseListTypeId(base) ?? parseAssetTypeId(base)) base = inner
  const canonical = base
  base = typeDisplayAliases[base] ?? base
  const namespaced = base.startsWith('comfy.') || base.startsWith('core.')
    ? base.slice(base.indexOf('.') + 1)
    : base
  // Own-property reads only: typeColors is a plain object, so a type named
  // like an inherited member (e.g. 'constructor') must miss, not resolve.
  const colorOf = (key: string): string | undefined =>
    Object.hasOwn(tokens.typeColors, key) ? tokens.typeColors[key] : undefined
  const known = colorOf(canonical) ?? colorOf(base) ?? colorOf(namespaced.toUpperCase())
  if (known) return known
  let h = 0
  for (let i = 0; i < base.length; i++) h = (h * 31 + base.charCodeAt(i)) >>> 0
  // The hsl() form cannot exactly collide with any hex table entry.
  return `hsl(${h % 360} 45% ${tokens.typeFallbackLightness}%)`
}

export interface PresentedType {
  /** Canonical semantic identity, when the TypeExpr is recursively closed. */
  readonly canonicalName?: string
  /** Presentation label only. Never use this for compatibility decisions. */
  readonly label: string
  readonly color: string
  readonly tooltip: string
}

/** Display label for a TypeExpr without changing its semantic identity. */
const typeExprLabelWith = (type: TypeExpr, atom: (id: string) => string, record: (type: Extract<TypeExpr, { kind: 'record' }>) => string = (type) => type.name, join: (items: string[]) => string = (items) => items.join(' | ')): string => {
  const format = (item: TypeExpr): string => typeExprLabelWith(item, atom, record, join)
  switch (type.kind) {
    case 'concrete': {
      const parsed = typeExprFromTypeId(type.name)
      return parsed.kind === 'concrete' ? atom(type.name) : format(parsed)
    }
    case 'record': return record(type)
    case 'record_field': return 'Record field'
    case 'union': return join(type.names.map((name) => format(typeExprFromTypeId(name))))
    case 'wildcard': return 'Any'
    case 'tuple': return `tuple<${type.elements.map((element, index) => `${index}: ${format(element)}`).join(', ')}>`
    case 'tuple_element': return `${type.element === undefined ? type.input : format(type.element)}[${type.index}]`
    case 'variable':
      return type.allowedTypes !== undefined && type.allowedTypes.length > 0
        ? join(type.allowedTypes.map(format))
        : type.templateId
    case 'list': return `list<${format(type.element)}>`
    case 'asset': return `asset<${format(type.element)}>`
    case 'stream': return `stream<${format(type.element)}>`
  }
}

/**
 * Canonical (unaliased) rendering of a TypeExpr. Use for values that must
 * later match canonical type ids (e.g. search filter tokens), never for
 * user-facing labels.
 */
export const typeExprCanonicalLabel = (type: TypeExpr): string => typeExprLabelWith(type, (id) => id)

/**
 * One presentation boundary for pin labels, colors, and tooltip hints.
 * COMBO keeps a plain string payload while remaining its own socket type.
 */
export function presentedType(
  tokens: DesignTokens,
  type: TypeExpr,
): PresentedType {
  const canonicalName = canonicalTypeIdOf(type)
  if (canonicalName === 'COMBO') {
    return {
      ...(canonicalName !== undefined ? { canonicalName } : {}),
      label: 'COMBO',
      color: typeColor(tokens, 'COMBO'),
      tooltip: t('canvas.hover.type.combo'),
    }
  }
  if (type.kind === 'wildcard') {
    return {
      label: 'Any',
      color: tokens.colors.linkDefault,
      tooltip: t('canvas.hover.type.any'),
    }
  }
  if (type.kind === 'variable' && (type.allowedTypes === undefined || type.allowedTypes.length === 0)) {
    return {
      label: type.templateId,
      color: tokens.colors.linkDefault,
      tooltip: `${t('canvas.hover.type.any')}\n${t('canvas.hover.type.match')}`,
    }
  }
  const label = typeExprLabelWith(type, (id) => typeAtomDisplayLabel(id, tokens.typeDisplayNames), recordTypeLabel)
  return {
    ...(canonicalName !== undefined ? { canonicalName } : {}),
    label,
    color: canonicalName === undefined ? tokens.colors.linkDefault : typeColor(tokens, canonicalName),
    tooltip: typeExprLabelWith(type, (id) => typeAtomDisplayLabel(id, tokens.typeDisplayNames), recordTypeLabel,
      (items) => new Intl.ListFormat(activeLocale.get().tag.startsWith('zh') ? activeLocale.get().tag : 'en-GB', { type: 'disjunction' }).format(items)),
  }
}

/**
 * The tokens a node look changes, to spread over a theme's tokens. The
 * defaults are the flat-title look; `original` restores the earlier sizes
 * in both themes and the earlier dark colors, for side-by-side review.
 */
export function nodeLookTokens(look: NodeLook, theme: 'dark' | 'light'): Partial<DesignTokens> {
  if (look === 'flat-title') return { nodeLook: look }
  const colors = canvasColorsForTheme(theme)
  const original = semanticTokensForTheme(theme)
  return {
    nodeLook: look,
    crispEdges: false,
    rowHeight: 24,
    headerHeight: 28,
    padBottom: 8,
    rowGeometry: {
      portRowHeight: 24,
      fieldInsetY: 2,
      fieldInsetX: 5.5 + canvasSemanticTokens.space[4],
      stepperZone: 12,
      stepperCenter: 6,
      stepperStroke: 1.5,
      stepperLabelInset: 6,
      textEndInset: 0,
      portLabelInset: 10 + 5.5 + canvasSemanticTokens.space[4],
      boxedTopInset: 0,
      pinTopInset: 0,
      pinBottomInset: 8,
    },
    colors: {
      ...colors,
      nodeBody: original.surface.raised,
      nodeHeader: original.surface.panel,
      widgetRaised: original.surface.panel,
      nodeHeaderRule: original.border.subtle,
      valueMark: colors.label,
      widgetBackground: original.surface.inset,
    },
  }
}
