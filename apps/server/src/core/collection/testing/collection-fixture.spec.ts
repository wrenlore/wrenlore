import { buildCollectionFixture } from './collection-fixture';

describe('Collection fixtures', () => {
  it('is deterministic for semantic and scale fixtures', () => {
    expect(buildCollectionFixture(5)).toEqual(buildCollectionFixture(5));
    const scale = buildCollectionFixture(10_000);
    expect(scale.records).toHaveLength(10_000);
    expect(scale.records[0]).toMatchObject({
      key: 'record-00001',
      title: 'Fixture record 00001',
    });
    expect(scale.records.at(-1)).toMatchObject({
      key: 'record-10000',
      title: 'Fixture record 10000',
    });
  });
});
