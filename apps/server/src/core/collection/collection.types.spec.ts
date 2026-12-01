import {
  parseCollectionViewDefinition,
  type CollectionPropertyType,
} from './collection.types';

const propertyId = '019ae890-0000-7000-8000-000000000001';

function validDefinition() {
  return {
    definitionVersion: 1,
    layout: 'table',
    visibleColumns: [{ kind: 'title' }, { kind: 'property', propertyId }],
    columnConfig: { title: { width: 280 } },
    filters: [],
    sorts: [],
    pageSize: 50,
    extensions: { 'example.future': { preserved: true } },
  };
}

describe('Collection view definitions', () => {
  const properties = new Map<string, CollectionPropertyType>([
    [propertyId, 'number'],
  ]);

  it('accepts a tagged Title/property definition and keeps extensions', () => {
    const parsed = parseCollectionViewDefinition(validDefinition(), properties);
    expect(parsed.extensions).toEqual({
      'example.future': { preserved: true },
    });
    expect(parsed.summaries).toEqual([]);
  });

  it('accepts type-compatible summaries and rejects incompatible ones', () => {
    const parsed = parseCollectionViewDefinition(
      {
        ...validDefinition(),
        summaries: [
          {
            field: { kind: 'property', propertyId },
            function: 'sum',
          },
        ],
      },
      properties,
    );
    expect(parsed.summaries).toHaveLength(1);

    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          summaries: [{ field: { kind: 'title' }, function: 'sum' }],
        },
        properties,
      ),
    ).toThrow('not valid');

    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          summaries: [
            { field: { kind: 'title' }, function: 'filled' },
            { field: { kind: 'title' }, function: 'unique' },
          ],
        },
        properties,
      ),
    ).toThrow('only one summary');
  });

  it('rejects unknown newer versions visibly', () => {
    expect(() =>
      parseCollectionViewDefinition(
        { ...validDefinition(), definitionVersion: 2 },
        properties,
      ),
    ).toThrow('Unsupported Collection view definition version: 2');
  });

  it('requires the virtual Title column', () => {
    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          visibleColumns: [{ kind: 'property', propertyId }],
        },
        properties,
      ),
    ).toThrow('virtual Title');
  });

  it('rejects a foreign property reference', () => {
    expect(() =>
      parseCollectionViewDefinition(validDefinition(), new Map()),
    ).toThrow('does not belong');
  });

  it('validates creation defaults against Collection property IDs and types', () => {
    expect(
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          creationDefaults: { [propertyId]: '12.50' },
        },
        properties,
      ).creationDefaults,
    ).toEqual({ [propertyId]: '12.50' });

    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          creationDefaults: {
            '019ae890-0000-7000-8000-000000000099': '12.50',
          },
        },
        properties,
      ),
    ).toThrow('does not belong');

    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          creationDefaults: { [propertyId]: 'twelve' },
        },
        properties,
      ),
    ).toThrow('not valid for number');
  });

  it('limits sorts and requires Select/Status grouping', () => {
    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          group: { kind: 'property', propertyId },
        },
        properties,
      ),
    ).toThrow('Grouping requires');

    expect(() =>
      parseCollectionViewDefinition(
        {
          ...validDefinition(),
          sorts: Array.from({ length: 4 }, () => ({
            field: { kind: 'title' },
            direction: 'asc',
          })),
        },
        properties,
      ),
    ).toThrow();
  });
});
