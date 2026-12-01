import type { CollectionPropertyType } from '../collection.types';

export interface CollectionFixture {
  seed: number;
  properties: ReadonlyArray<{
    key: string;
    name: string;
    type: CollectionPropertyType;
  }>;
  records: ReadonlyArray<{
    key: string;
    title: string;
    values: Readonly<Record<string, string>>;
  }>;
}

function mulberry32(seed: number) {
  return () => {
    let value = (seed += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildCollectionFixture(
  recordCount: 5 | 10_000,
  seed = 20261201,
): CollectionFixture {
  const random = mulberry32(seed);
  const statuses = ['Backlog', 'In progress', 'Done'];
  const priorities = ['Low', 'Medium', 'High'];
  const properties = [
    { key: 'summary', name: 'Summary', type: 'text' as const },
    { key: 'estimate', name: 'Estimate', type: 'number' as const },
    { key: 'priority', name: 'Priority', type: 'select' as const },
    { key: 'status', name: 'Status', type: 'status' as const },
    { key: 'due', name: 'Due', type: 'date' as const },
    { key: 'owner', name: 'Owner', type: 'person' as const },
  ];

  const records = Array.from({ length: recordCount }, (_, index) => {
    const ordinal = index + 1;
    const day = String((index % 28) + 1).padStart(2, '0');
    return {
      key: `record-${String(ordinal).padStart(5, '0')}`,
      title: `Fixture record ${String(ordinal).padStart(5, '0')}`,
      values: {
        summary: `Deterministic fixture row ${ordinal}`,
        estimate: (Math.floor(random() * 100_000) / 100).toFixed(2),
        priority: priorities[index % priorities.length],
        status: statuses[index % statuses.length],
        due: `2027-${String((index % 12) + 1).padStart(2, '0')}-${day}`,
        owner: `fixture-user-${(index % 17) + 1}`,
      },
    };
  });

  return { seed, properties, records };
}
