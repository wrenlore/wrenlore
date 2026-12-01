import { z } from 'zod';

export const COLLECTION_VIEW_DEFINITION_VERSION = 1;

export const collectionPropertyTypes = [
  'text',
  'number',
  'select',
  'status',
  'date',
  'person',
] as const;

export type CollectionPropertyType = (typeof collectionPropertyTypes)[number];

export const titleFieldReferenceSchema = z
  .object({ kind: z.literal('title') })
  .strict();
export const propertyFieldReferenceSchema = z
  .object({ kind: z.literal('property'), propertyId: z.string().uuid() })
  .strict();
export const fieldReferenceSchema = z.discriminatedUnion('kind', [
  titleFieldReferenceSchema,
  propertyFieldReferenceSchema,
]);

export type FieldReference = z.infer<typeof fieldReferenceSchema>;

export const collectionFilterSchema = z
  .object({
    field: fieldReferenceSchema,
    operator: z.enum([
      'equals',
      'not_equals',
      'contains',
      'starts_with',
      'greater_than',
      'greater_than_or_equal',
      'less_than',
      'less_than_or_equal',
      'is_empty',
      'is_not_empty',
    ]),
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  })
  .strict()
  .superRefine((filter, ctx) => {
    const unary =
      filter.operator === 'is_empty' || filter.operator === 'is_not_empty';
    if (unary && filter.value !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${filter.operator} has no value`,
      });
    }
    if (!unary && filter.value === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${filter.operator} requires a value`,
      });
    }
  });

export const collectionSortSchema = z
  .object({
    field: fieldReferenceSchema,
    direction: z.enum(['asc', 'desc']),
  })
  .strict();

export const collectionSummaryFunctions = [
  'empty',
  'filled',
  'unique',
  'sum',
  'average',
  'min',
  'max',
  'median',
  'range',
  'stddev',
  'earliest',
  'latest',
] as const;
export type CollectionSummaryFunction =
  (typeof collectionSummaryFunctions)[number];

export const collectionSummarySchema = z
  .object({
    field: fieldReferenceSchema,
    function: z.enum(collectionSummaryFunctions),
  })
  .strict();

export const collectionViewDefinitionV1Schema = z
  .object({
    definitionVersion: z.literal(COLLECTION_VIEW_DEFINITION_VERSION),
    layout: z.literal('table'),
    visibleColumns: z.array(fieldReferenceSchema).min(1).max(100),
    columnConfig: z.record(
      z.string(),
      z
        .object({ width: z.number().int().min(80).max(800).optional() })
        .strict(),
    ),
    filters: z.array(collectionFilterSchema).max(20),
    sorts: z.array(collectionSortSchema).max(3),
    summaries: z.array(collectionSummarySchema).max(100).default([]),
    group: propertyFieldReferenceSchema.optional(),
    pageSize: z.number().int().min(1).max(100),
    creationDefaults: z
      .record(z.string().uuid(), z.union([z.string(), z.number(), z.null()]))
      .optional(),
    extensions: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CollectionViewDefinitionV1 = z.infer<
  typeof collectionViewDefinitionV1Schema
>;

export function fieldReferenceKey(reference: FieldReference): string {
  return reference.kind === 'title'
    ? 'title'
    : `property:${reference.propertyId}`;
}

export function parseCollectionViewDefinition(
  input: unknown,
  properties?: ReadonlyMap<string, CollectionPropertyType>,
): CollectionViewDefinitionV1 {
  if (
    !input ||
    typeof input !== 'object' ||
    (input as { definitionVersion?: unknown }).definitionVersion !==
      COLLECTION_VIEW_DEFINITION_VERSION
  ) {
    const version = (input as { definitionVersion?: unknown } | null)
      ?.definitionVersion;
    throw new Error(
      `Unsupported Collection view definition version: ${String(version)}`,
    );
  }

  const parsed = collectionViewDefinitionV1Schema.parse(input);
  const visibleKeys = parsed.visibleColumns.map(fieldReferenceKey);
  if (!visibleKeys.includes('title')) {
    throw new Error('The virtual Title column is required');
  }
  if (new Set(visibleKeys).size !== visibleKeys.length) {
    throw new Error('Visible Collection columns must be unique');
  }

  if (properties) {
    const references = [
      ...parsed.visibleColumns,
      ...parsed.filters.map((filter) => filter.field),
      ...parsed.sorts.map((sort) => sort.field),
      ...parsed.summaries.map((summary) => summary.field),
      ...(parsed.group ? [parsed.group] : []),
      ...Object.keys(parsed.creationDefaults ?? {}).map(
        (propertyId) =>
          ({
            kind: 'property',
            propertyId,
          }) as const,
      ),
    ];
    for (const reference of references) {
      if (
        reference.kind === 'property' &&
        !properties.has(reference.propertyId)
      ) {
        throw new Error(
          `Property ${reference.propertyId} does not belong to this Collection`,
        );
      }
    }
    if (parsed.group) {
      const type = properties.get(parsed.group.propertyId);
      if (type !== 'select' && type !== 'status') {
        throw new Error('Grouping requires a Select or Status property');
      }
    }
    for (const [propertyId, value] of Object.entries(
      parsed.creationDefaults ?? {},
    )) {
      if (value === null) continue;
      const type = properties.get(propertyId);
      let valid = false;
      if (type === 'text') {
        valid = typeof value === 'string';
      } else if (type === 'number') {
        valid =
          (typeof value === 'string' || typeof value === 'number') &&
          /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(String(value).trim());
      } else if (type === 'date') {
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
          const date = new Date(value + 'T00:00:00.000Z');
          valid =
            !Number.isNaN(date.valueOf()) &&
            date.toISOString().slice(0, 10) === value;
        }
      } else if (type === 'select' || type === 'status' || type === 'person') {
        valid =
          typeof value === 'string' &&
          z.string().uuid().safeParse(value).success;
      }
      if (!valid) {
        throw new Error(
          'Creation default for property ' +
            propertyId +
            ' is not valid for ' +
            String(type),
        );
      }
    }
    const summaryKeys = parsed.summaries.map((summary) =>
      fieldReferenceKey(summary.field),
    );
    if (new Set(summaryKeys).size !== summaryKeys.length) {
      throw new Error('Each Collection column can have only one summary');
    }
    const allTypeFunctions = new Set<CollectionSummaryFunction>([
      'empty',
      'filled',
      'unique',
    ]);
    const numberFunctions = new Set<CollectionSummaryFunction>([
      ...allTypeFunctions,
      'sum',
      'average',
      'min',
      'max',
      'median',
      'range',
      'stddev',
    ]);
    const dateFunctions = new Set<CollectionSummaryFunction>([
      ...allTypeFunctions,
      'earliest',
      'latest',
      'range',
    ]);
    for (const summary of parsed.summaries) {
      const type =
        summary.field.kind === 'title'
          ? 'title'
          : properties.get(summary.field.propertyId);
      const allowed =
        type === 'number'
          ? numberFunctions
          : type === 'date'
            ? dateFunctions
            : allTypeFunctions;
      if (!allowed.has(summary.function)) {
        throw new Error(
          `${summary.function} is not valid for ${String(type)} columns`,
        );
      }
    }
  }

  return parsed;
}

export type CollectionCellState =
  | { state: 'absent'; revision: 0 }
  | { state: 'cleared'; type: CollectionPropertyType; revision: number }
  | {
      state: 'set';
      type: CollectionPropertyType;
      value: string;
      revision: number;
    };

export interface CollectionResultRow {
  pageId: string;
  slugId: string;
  title: string;
  titleRevision: number;
  canEdit: boolean;
  values: Readonly<Record<string, CollectionCellState>>;
}

export interface CollectionSummaryResult {
  field: FieldReference;
  function: CollectionSummaryFunction;
  value: string | number | null;
}

export interface CollectionQueryResult {
  collectionId: string;
  schemaRevision: number;
  viewId: string;
  viewRevision: number;
  rows: ReadonlyArray<CollectionResultRow>;
  nextCursor: string | null;
  total: number;
  summaries: ReadonlyArray<CollectionSummaryResult>;
  groups?: ReadonlyArray<{
    key: string | null;
    label: string;
    count: number;
    summaries: ReadonlyArray<CollectionSummaryResult>;
  }>;
}
