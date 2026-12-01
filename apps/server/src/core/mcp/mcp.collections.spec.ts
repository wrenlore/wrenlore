import { mcpTools } from './mcp.schemas';

describe('Collections MCP schemas', () => {
  it('requires revision and idempotency contracts for structured writes', () => {
    expect(
      mcpTools.create_collection_record.input.safeParse({
        pageId: 'collection-page',
        expectedSchemaRevision: 4,
        title: 'Record',
        initialValues: {},
        requestKey: 'collection-create-1',
      }).success,
    ).toBe(true);
    expect(
      mcpTools.set_collection_value.input.safeParse({
        pageId: 'collection-page',
        recordPageId: '019ae890-0000-7000-8000-000000000006',
        propertyId: '019ae890-0000-7000-8000-000000000201',
        expectedRevision: 2,
        clear: true,
        value: 'forbidden',
        requestKey: 'collection-value-1',
      }).success,
    ).toBe(false);
  });
});
