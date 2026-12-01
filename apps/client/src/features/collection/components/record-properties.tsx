import { Text } from "@mantine/core";
import type { IPage } from "@/features/page/types/page.types";
import { useCollectionRecord } from "../queries/collection-query";
import { ValueCell } from "./collection-cell";
import classes from "./collection.module.css";

export function RecordProperties({ page }: { page: IPage }) {
  const { data } = useCollectionRecord(page.id);
  if (!data || data.collection.properties.length === 0) return null;

  return (
    <div
      className={classes.recordProperties}
      aria-label="Collection properties"
    >
      {data.collection.properties.map((property) => (
        <div className={classes.recordProperty} key={property.id}>
          <Text size="xs" c="dimmed" fw={600}>
            {property.name}
          </Text>
          <ValueCell
            collection={data.collection}
            property={property}
            row={data.record}
          />
        </div>
      ))}
    </div>
  );
}
