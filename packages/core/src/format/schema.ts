/**
 * JSON Schema (draft 2020-12) for the CURRENT workflow document format
 * (version 1, unstable until first release): the spec external tools
 * validate against (architecture section 16). Old versions load through the
 * migration chain in migrate.ts; this schema always describes the
 * post-migration shape.
 *
 * KEEP IN SYNC (enforced by test/format.schema.test.ts, which cross-checks
 * this schema against the hand-written runtime validator in validate.ts and
 * the golden workflow fixtures):
 * - src/format/document.ts (the TypeScript types)
 * - src/format/validate.ts (the dependency-free runtime validator)
 *
 * Forward-compatibility policy (additive-first): unknown properties are
 * ALLOWED everywhere. New optional fields must not break old validators;
 * breaking changes require a formatVersion bump + migration step.
 */

const extData = { type: 'object' } as const

const dynamicPortState = {
  type: 'object',
  properties: {
    members: { type: 'array', items: { type: 'string', minLength: 1 } },
    memberLabels: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
    selected: { type: 'string' },
    options: { type: 'array', items: { type: ['string', 'number', 'boolean'] } },
    seq: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
  },
} as const

const portRef = {
  type: 'object',
  required: ['node', 'port'],
  properties: {
    node: { type: 'string', minLength: 1 },
    port: { type: 'string', minLength: 1 },
  },
} as const

const rerouteRef = {
  type: 'object',
  required: ['reroute'],
  properties: {
    reroute: { type: 'string', minLength: 1 },
  },
} as const

const widgetTapRef = {
  type: 'object',
  required: ['node', 'tap'],
  properties: {
    node: { type: 'string', minLength: 1 },
    tap: { type: 'string', minLength: 1 },
  },
} as const

const boundaryBinding = {
  oneOf: [
    {
      type: 'object', required: ['kind', 'type'],
      properties: { kind: { const: 'unbound' }, type: { $ref: '#/$defs/typeExpr' }, fromInput: { type: 'string', minLength: 1 }, viaReroute: { type: 'string', minLength: 1 } },
      not: { anyOf: ['node', 'port', 'tap'].map((field) => ({ required: [field] })) },
    },
    {
      type: 'object',
      required: ['kind', 'node', 'port'],
      properties: {
        kind: { const: 'port' },
        node: { type: 'string', minLength: 1 },
        port: { type: 'string', minLength: 1 },
        viaReroute: { type: 'string', minLength: 1 },
      },
      not: { required: ['tap'] },
    },
    {
      type: 'object',
      required: ['kind', 'node', 'port'],
      properties: {
        kind: { const: 'construct' },
        node: { type: 'string', minLength: 1 },
        port: { type: 'string', minLength: 1 },
      },
      not: { anyOf: [{ required: ['tap'] }, { required: ['viaReroute'] }] },
    },
    {
      type: 'object',
      required: ['kind', 'node', 'tap'],
      properties: {
        kind: { const: 'widgetTap' },
        node: { type: 'string', minLength: 1 },
        tap: { type: 'string', minLength: 1 },
        viaReroute: { type: 'string', minLength: 1 },
      },
      not: { required: ['port'] },
    },
  ],
} as const

const boundaryItem = {
  type: 'object',
  required: ['id', 'binds'],
  properties: {
    id: { type: 'string', minLength: 1 },
    displayName: { type: 'string' },
    binds: { $ref: '#/$defs/boundaryBinding' },
    // Fan-out targets (input items only - the outputs array below forbids
    // it). Entries must match the primary binding kind; the runtime validator
    // also rejects duplicates.
    alsoBinds: { type: 'array', minItems: 1, items: { $ref: '#/$defs/boundaryBinding' } },
    promoted: { type: 'boolean' },
    // Presentation only; invariants allow it on inputs shown as fields.
    wireHidden: { const: true },
    // Layout only; invariants place limits and visible on inputs.
    tooltip: { type: 'string', minLength: 1 },
    limits: {
      type: 'object',
      minProperties: 1,
      additionalProperties: false,
      properties: { min: { type: 'number' }, max: { type: 'number' } },
    },
    visible: {
      type: 'object',
      required: ['formula'],
      additionalProperties: false,
      properties: { formula: { type: 'string', minLength: 1 } },
    },
    ext: { $ref: '#/$defs/extData' },
  },
  allOf: [
    {
      if: {
        properties: { binds: { type: 'object', properties: { kind: { enum: ['widgetTap', 'unbound'] } }, required: ['kind'] } },
        required: ['binds'],
      },
      then: {
        allOf: [
          { not: { required: ['alsoBinds'] } },
          { not: { required: ['promoted'] } },
        ],
      },
    },
    {
      if: {
        properties: { binds: { type: 'object', properties: { kind: { const: 'port' } }, required: ['kind'] } },
        required: ['binds'],
      },
      then: {
        properties: {
          alsoBinds: {
            items: {
              $ref: '#/$defs/boundaryBinding',
              properties: { kind: { const: 'port' } },
              required: ['kind'],
            },
          },
        },
      },
    },
    {
      if: {
        properties: { binds: { type: 'object', properties: { kind: { const: 'construct' } }, required: ['kind'] } },
        required: ['binds'],
      },
      then: {
        not: { required: ['promoted'] },
        properties: {
          alsoBinds: {
            items: {
              $ref: '#/$defs/boundaryBinding',
              properties: { kind: { const: 'construct' } },
              required: ['kind'],
            },
          },
        },
      },
    },
  ],
} as const

export const WORKFLOW_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://dinkster.dev/schemas/workflow-v1.schema.json',
  title: 'Dinkster workflow document, format version 1',
  type: 'object',
  required: ['format', 'formatVersion', 'lineage', 'root', 'graphs', 'view'],
  properties: {
    format: { const: 'dinkster-workflow' },
    formatVersion: { const: 1 },
    lineage: { type: 'string', minLength: 1 },
    root: { type: 'string', minLength: 1 },
    graphs: {
      type: 'object',
      additionalProperties: { $ref: '#/$defs/graphDef' },
    },
    occurrenceTopologies: {
      type: 'object',
      additionalProperties: { $ref: '#/$defs/occurrenceTopology' },
    },
    occurrenceListCounts: {
      type: 'object',
      additionalProperties: {
        type: 'object', required: ['owner', 'graphId', 'counts'],
        properties: {
          owner: { $ref: '#/$defs/occurrenceRef' },
          graphId: { type: 'string', minLength: 1 },
          counts: { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 9007199254740991 } },
        },
      },
    },
    surfaces: {
      type: 'object',
      additionalProperties: { $ref: '#/$defs/controlSurface' },
    },
    surfaceSeq: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    imageStorageFloat16: { type: 'boolean' },
    view: { $ref: '#/$defs/viewState' },
    environment: { $ref: '#/$defs/environmentStamp' },
    meta: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        created: { type: 'string' },
        modified: { type: 'string' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    ext: { $ref: '#/$defs/extData' },
  },
  $defs: {
    environmentStamp: {
      type: 'object',
      description:
        'Producing-environment record, stamped from the live node catalog at save. Advisory only: never identity, never load-bearing; malformed stamps are sanitized away with a warning at load.',
      required: ['packs', 'nodes'],
      properties: {
        dinkster: {
          type: 'object',
          required: ['version', 'schemaWire'],
          properties: {
            version: { type: 'string', minLength: 1 },
            schemaWire: { type: 'integer' },
            services: {
              type: 'object',
              required: ['name'],
              properties: { name: { enum: ['production', 'qa', 'custom'] } },
            },
          },
        },
        frontend: {
          type: 'object',
          required: ['version'],
          properties: { version: { type: 'string', minLength: 1 } },
        },
        packs: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              version: { type: 'string', minLength: 1 },
              artifactDigest: { type: 'string', minLength: 1 },
              source: { type: 'string', minLength: 1 },
              publisher: { type: 'string', minLength: 1 },
            },
          },
        },
        nodes: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['signature'],
            properties: {
              pack: { type: 'string', minLength: 1 },
              signature: { type: 'string', minLength: 1 },
              inputLabels: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
            },
          },
        },
      },
    },
    extData,
    portRef,
    rerouteRef,
    widgetTapRef,
    // A link endpoint is a node port, a reroute junction, or (source side
    // only) a widget tap. anyOf (not
    // oneOf): unknown extra properties are allowed everywhere
    // (additive-first), so an endpoint carrying a foreign key must not
    // double-match. Widget taps PRODUCE, never consume - the target def
    // excludes them, mirroring the runtime validator.
    linkSource: {
      anyOf: [
        { $ref: '#/$defs/portRef' },
        { $ref: '#/$defs/rerouteRef' },
        { $ref: '#/$defs/widgetTapRef' },
      ],
    },
    linkTarget: {
      anyOf: [
        { $ref: '#/$defs/portRef' },
        { $ref: '#/$defs/rerouteRef' },
      ],
    },
    occurrenceRef: {
      type: 'object',
      required: ['instancePath', 'node'],
      properties: {
        instancePath: { type: 'array', items: { type: 'string', minLength: 1 } },
        node: { type: 'string', minLength: 1 },
      },
    },
    boundaryRouteLeg: {
      type: 'object',
      required: ['graph', 'boundaryId', 'binding'],
      properties: {
        graph: { type: 'string', minLength: 1 },
        boundaryId: { type: 'string', minLength: 1 },
        binding: { $ref: '#/$defs/boundaryBinding' },
      },
    },
    occurrenceBoundaryEndpoint: {
      type: 'object',
      required: ['kind', 'occurrence', 'address', 'route'],
      properties: {
        kind: { const: 'boundary' },
        occurrence: { $ref: '#/$defs/occurrenceRef' },
        address: {
          type: 'object',
          required: ['port'],
          properties: {
            port: { type: 'string', minLength: 1 },
          },
        },
        route: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/$defs/boundaryRouteLeg' },
        },
      },
    },
    occurrenceLinkSource: {
      anyOf: [
        {
          type: 'object',
          required: ['kind', 'endpoint'],
          properties: { kind: { const: 'body' }, endpoint: { $ref: '#/$defs/linkSource' } },
        },
        { $ref: '#/$defs/occurrenceBoundaryEndpoint' },
      ],
    },
    occurrenceLinkTarget: {
      anyOf: [
        {
          type: 'object',
          required: ['kind', 'endpoint'],
          properties: { kind: { const: 'body' }, endpoint: { $ref: '#/$defs/linkTarget' } },
        },
        { $ref: '#/$defs/occurrenceBoundaryEndpoint' },
      ],
    },
    occurrenceLinkData: {
      type: 'object',
      required: ['id', 'from', 'to'],
      properties: {
        id: { type: 'string', minLength: 1 },
        from: { $ref: '#/$defs/occurrenceLinkSource' },
        to: { $ref: '#/$defs/occurrenceLinkTarget' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    parentDeliveryIdentity: {
      oneOf: [
        {
          type: 'object',
          required: ['kind', 'graph', 'linkId'],
          properties: {
            kind: { const: 'link' },
            graph: { type: 'string', minLength: 1 },
            linkId: { type: 'string', minLength: 1 },
          },
        },
        {
          type: 'object',
          required: ['kind', 'graph', 'netId', 'to'],
          properties: {
            kind: { const: 'netSink' },
            graph: { type: 'string', minLength: 1 },
            netId: { type: 'string', minLength: 1 },
            to: { $ref: '#/$defs/portRef' },
          },
        },
      ],
    },
    suppressedDelivery: {
      oneOf: [
        {
          type: 'object',
          required: ['kind', 'linkId'],
          properties: {
            kind: { const: 'link' },
            linkId: { type: 'string', minLength: 1 },
          },
        },
        {
          type: 'object',
          required: ['kind', 'netId', 'to'],
          properties: {
            kind: { const: 'netSink' },
            netId: { type: 'string', minLength: 1 },
            to: { $ref: '#/$defs/portRef' },
          },
        },
        {
          type: 'object',
          required: ['kind', 'delivery', 'route'],
          properties: {
            kind: { const: 'projectedLeg' },
            delivery: { $ref: '#/$defs/parentDeliveryIdentity' },
            route: {
              type: 'array',
              minItems: 1,
              items: { $ref: '#/$defs/boundaryRouteLeg' },
            },
          },
        },
      ],
    },
    occurrenceTopology: {
      type: 'object',
      required: ['owner', 'bodyGraph', 'links', 'nextOrdinal'],
      properties: {
        owner: { $ref: '#/$defs/occurrenceRef' },
        bodyGraph: { type: 'string', minLength: 1 },
        links: { type: 'object', additionalProperties: { $ref: '#/$defs/occurrenceLinkData' } },
        reroutes: { type: 'object', additionalProperties: { $ref: '#/$defs/rerouteData' } },
        suppressedDeliveries: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/$defs/suppressedDelivery' },
        },
        nextOrdinal: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        actorCursors: {
          type: 'object',
          propertyNames: { pattern: '^[A-Za-z0-9_-]+$', not: { const: '__proto__' } },
          additionalProperties: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    typeExpr: {
      oneOf: [
        { type: 'object', required: ['kind', 'name'], properties: { kind: { const: 'concrete' }, name: { type: 'string', minLength: 1 } } },
        { type: 'object', required: ['kind', 'names'], properties: { kind: { const: 'union' }, names: { type: 'array', minItems: 2, items: { type: 'string', minLength: 1 } } } },
        { type: 'object', required: ['kind'], properties: { kind: { const: 'wildcard' } } },
        { type: 'object', required: ['kind', 'templateId'], properties: { kind: { const: 'variable' }, templateId: { type: 'string', minLength: 1 }, allowedTypes: { type: 'array', items: { $ref: '#/$defs/typeExpr' } } } },
        { type: 'object', required: ['kind', 'element'], properties: { kind: { enum: ['list', 'asset', 'stream'] }, element: { $ref: '#/$defs/typeExpr' } } },
        { type: 'object', required: ['kind', 'elements'], properties: { kind: { const: 'tuple' }, elements: { type: 'array', items: { $ref: '#/$defs/typeExpr' } } } },
        { type: 'object', required: ['kind', 'name', 'fields'], properties: { kind: { const: 'record' }, name: { type: 'string', minLength: 1 }, fields: { type: 'array', items: { type: 'object', required: ['id', 'name', 'type', 'optional'], properties: { id: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1 }, type: { $ref: '#/$defs/typeExpr' }, optional: { type: 'boolean' } } } } } },
        { type: 'object', required: ['kind', 'input', 'index'], properties: { kind: { const: 'record_field' }, input: { type: 'string', minLength: 1 }, index: { type: 'string', minLength: 1 } } },
        { type: 'object', required: ['kind', 'index'], properties: { kind: { const: 'tuple_element' }, input: { type: 'string' }, element: { $ref: '#/$defs/typeExpr' }, index: { type: ['string', 'number'] } } },
      ],
    },
    boundaryBinding,
    boundaryItem,
    boundaryInput: {
      allOf: [
        { $ref: '#/$defs/boundaryItem' },
        { required: ['kind'], properties: { kind: { const: 'input' } } },
        {
          not: {
            properties: { binds: { type: 'object', properties: { kind: { const: 'widgetTap' } }, required: ['kind'] } },
            required: ['binds'],
          },
        },
      ],
    },
    // Fan-out is input-side only: an output has exactly one source.
    boundaryOutput: {
      allOf: [
        { $ref: '#/$defs/boundaryItem' },
        { required: ['kind'], properties: { kind: { const: 'output' } } },
        { not: { required: ['alsoBinds'] } },
        { not: { required: ['wireHidden'] } },
        { not: { required: ['limits'] } },
        { not: { required: ['visible'] } },
        { properties: { binds: { properties: { kind: { enum: ['port', 'construct', 'widgetTap', 'unbound'] } } } } },
      ],
    },
    // Sections and lines are layout only: they open no value scope.
    boundaryEntry: {
      type: 'object',
      required: ['kind'],
      properties: { kind: { enum: ['input', 'output', 'section', 'line'] } },
      allOf: [
        { if: { properties: { kind: { const: 'input' } } }, then: { $ref: '#/$defs/boundaryInput' } },
        { if: { properties: { kind: { const: 'output' } } }, then: { $ref: '#/$defs/boundaryOutput' } },
        {
          if: { properties: { kind: { const: 'section' } } },
          then: {
            additionalProperties: false,
            required: ['kind', 'id', 'rows'],
            properties: {
              kind: { const: 'section' },
              id: { type: 'string', minLength: 1 },
              displayName: { type: 'string' },
              collapsedByDefault: { const: true },
              openName: { const: false },
              rows: { type: 'array', items: { $ref: '#/$defs/boundaryEntry' } },
            },
          },
        },
        {
          if: { properties: { kind: { const: 'line' } } },
          then: {
            additionalProperties: false,
            required: ['kind', 'rows'],
            properties: {
              kind: { const: 'line' },
              rows: { type: 'array', minItems: 2, maxItems: 4, items: { $ref: '#/$defs/boundaryInput' } },
            },
          },
        },
      ],
    },
    dynamicPortState,
    nodeData: {
      type: 'object',
      required: ['id', 'type', 'values'],
      properties: {
        id: { type: 'string', minLength: 1 },
        type: { type: 'string', minLength: 1 },
        virtual: { const: true },
        values: { type: 'object' },
        generatePolicy: { const: 'everyRun' },
        modelProfile: {
          type: 'object', required: ['eligible'],
          properties: { eligible: { type: 'array', items: { type: 'string' } }, family: { type: 'string' }, source: { type: 'string' } },
        },
        additionalInputs: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1, pattern: '^[^\\u0000]+$' } },
        controllers: {
          type: 'object',
          additionalProperties: { enum: ['fixed', 'increment', 'decrement', 'randomize'] },
        },
        numberChains: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              ratio: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', exclusiveMinimum: 0 } },
            },
          },
        },
        mode: { enum: ['active', 'muted', 'bypassed'] },
        dynamic: {
          type: 'object',
          additionalProperties: { $ref: '#/$defs/dynamicPortState' },
        },
        region: { $ref: '#/$defs/regionContract' },
        title: { type: 'string' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    regionContract: {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: {
        kind: { const: 'repeat' },
        countPort: { type: 'string', minLength: 1 },
        untilOutput: { type: 'string', minLength: 1 },
        elementPorts: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
        statePorts: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
        outputRoles: {
          type: 'object',
          propertyNames: { minLength: 1 },
          additionalProperties: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind'],
                properties: { kind: { const: 'gather' } },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind'],
                properties: { kind: { const: 'flatten' } },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind'],
                properties: { kind: { const: 'compact' } },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind'],
                properties: { kind: { const: 'last' } },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'statePort'],
                properties: {
                  kind: { const: 'state' },
                  statePort: { type: 'string', minLength: 1 },
                },
              },
            ],
          },
        },
        binding: { enum: ['zip', 'cross', 'broadcast'] },
        cachePolicy: { enum: ['reuse', 'rerun'] },
        executionTarget: { type: 'string', minLength: 1, pattern: '^\\S+$' },
      },
    },
    linkData: {
      type: 'object',
      required: ['id', 'from', 'to'],
      properties: {
        id: { type: 'string', minLength: 1 },
        from: { $ref: '#/$defs/linkSource' },
        to: { $ref: '#/$defs/linkTarget' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    rerouteData: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    namedNetData: {
      type: 'object',
      required: ['id', 'name', 'source', 'sinks'],
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        source: { $ref: '#/$defs/portRef' },
        sinks: { type: 'array', items: { $ref: '#/$defs/portRef' } },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    graphDef: {
      type: 'object',
      required: ['id', 'name', 'nodes', 'links', 'nets', 'reroutes', 'nextOrdinal'],
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string' },
        nodes: { type: 'object', additionalProperties: { $ref: '#/$defs/nodeData' } },
        links: { type: 'object', additionalProperties: { $ref: '#/$defs/linkData' } },
        nets: { type: 'object', additionalProperties: { $ref: '#/$defs/namedNetData' } },
        reroutes: { type: 'object', additionalProperties: { $ref: '#/$defs/rerouteData' } },
        boundary: {
          type: 'object',
          required: ['body'],
          properties: {
            body: { type: 'array', items: { $ref: '#/$defs/boundaryEntry' } },
          },
        },
        nextOrdinal: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        actorCursors: {
          type: 'object',
          // Keys are actor ids embedded verbatim in allocated ids: safe id
          // alphabet only, '__proto__' excluded (mirrors isValidActorId /
          // validate.ts - it can never be an own plain-object key, so it
          // could never round-trip through this map).
          propertyNames: { pattern: '^[A-Za-z0-9_-]+$', not: { const: '__proto__' } },
          additionalProperties: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    controlSurface: {
      type: 'object',
      required: ['id', 'type', 'config'],
      properties: {
        id: { type: 'string', minLength: 1 },
        type: { type: 'string', minLength: 1 },
        config: { type: 'object' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    vec2: {
      type: 'object',
      required: ['x', 'y'],
      properties: { x: { type: 'number' }, y: { type: 'number' } },
    },
    nodeViewState: {
      type: 'object',
      properties: {
        position: { $ref: '#/$defs/vec2' },
        size: {
          type: 'object',
          required: ['width', 'height'],
          properties: { width: { type: 'number' }, height: { type: 'number' } },
        },
        collapsed: { type: 'boolean' },
        pinned: { type: 'boolean' },
        views: { type: 'object', additionalProperties: { type: 'string' } },
        textLines: { type: 'object', additionalProperties: { type: 'number' } },
        previewFolded: { type: 'boolean' },
        previewHeight: { type: 'number', exclusiveMinimum: 0 },
        minimizedPreviewOpen: { type: 'boolean' },
        sections: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['collapsed'],
            properties: { collapsed: { type: 'boolean' } },
          },
        },
        editors: { $ref: '#/$defs/editorFolds' },
        histogramVisibility: { type: 'object', additionalProperties: { type: 'boolean' } },
        pictureHeights: { $ref: '#/$defs/pictureHeights' },
        color: { type: 'string' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    editorFolds: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        required: ['unfolded'],
        properties: { unfolded: { type: 'boolean' } },
      },
    },
    pictureHeights: { type: 'object', additionalProperties: { type: 'number' } },
    groupViewState: {
      type: 'object',
      required: ['id', 'title', 'bounds'],
      properties: {
        id: { type: 'string', minLength: 1 },
        title: { type: 'string' },
        bounds: {
          type: 'object',
          required: ['x', 'y', 'width', 'height'],
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
        },
        color: { type: 'string' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    rerouteViewState: {
      type: 'object',
      required: ['position'],
      properties: {
        position: { $ref: '#/$defs/vec2' },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    boundaryNodeViewState: {
      type: 'object',
      required: ['position'],
      properties: {
        position: { $ref: '#/$defs/vec2' },
        width: { type: 'number', exclusiveMinimum: 0 },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    graphViewState: {
      type: 'object',
      required: ['nodes'],
      properties: {
        nodes: { type: 'object', additionalProperties: { $ref: '#/$defs/nodeViewState' } },
        groups: { type: 'object', additionalProperties: { $ref: '#/$defs/groupViewState' } },
        groupMembership: {
          type: 'object',
          required: ['nodes', 'reroutes', 'groups', 'boundary'],
          properties: Object.fromEntries(['nodes', 'reroutes', 'groups', 'boundary'].map((kind) => [kind, {
            type: 'object', additionalProperties: { type: 'string', minLength: 1 },
          }])),
        },
        groupSeq: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        reroutes: { type: 'object', additionalProperties: { $ref: '#/$defs/rerouteViewState' } },
        collapsedNets: { type: 'array', items: { type: 'string' } },
        boundary: {
          type: 'object',
          properties: {
            inputs: { $ref: '#/$defs/boundaryNodeViewState' },
            outputs: { $ref: '#/$defs/boundaryNodeViewState' },
          },
          additionalProperties: false,
        },
        inputsPanel: {
          type: 'object',
          properties: {
            sections: { $ref: '#/$defs/nodeViewState/properties/sections' },
            editors: { $ref: '#/$defs/editorFolds' },
            pictureHeights: { $ref: '#/$defs/pictureHeights' },
          },
          additionalProperties: false,
        },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    viewState: {
      type: 'object',
      required: ['graphs'],
      properties: {
        graphs: { type: 'object', additionalProperties: { $ref: '#/$defs/graphViewState' } },
        occurrenceReroutes: { type: 'object', additionalProperties: {
          type: 'object', additionalProperties: { $ref: '#/$defs/rerouteViewState' },
        } },
        surfaces: { type: 'object', additionalProperties: { type: 'object' } },
        bookmarks: { type: 'object', additionalProperties: { $ref: '#/$defs/viewBookmark' } },
        ext: { $ref: '#/$defs/extData' },
      },
    },
    viewBookmark: {
      type: 'object',
      required: ['graphStack', 'instancePath', 'view'],
      properties: {
        graphStack: { type: 'array', items: { type: 'string' }, minItems: 1 },
        instancePath: { type: 'array', items: { type: 'string' } },
        view: {
          type: 'object',
          required: ['x', 'y', 'width', 'height'],
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number', exclusiveMinimum: 0 },
            height: { type: 'number', exclusiveMinimum: 0 },
          },
        },
        ext: { $ref: '#/$defs/extData' },
      },
    },
  },
} as const
