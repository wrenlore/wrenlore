import { Group, Loader, Stack, Switch, Text } from "@mantine/core";
import {
  useCollectionFeatureStatus,
  useUpdateCollectionFeatureStatus,
} from "../queries/collection-query";

export function CollectionSetting() {
  const status = useCollectionFeatureStatus();
  const update = useUpdateCollectionFeatureStatus();

  if (status.isLoading) return <Loader size="xs" />;
  if (!status.data) return null;

  return (
    <Group justify="space-between" align="center" mt="xl" wrap="nowrap">
      <Stack gap={2}>
        <Text fw={500}>Collections</Text>
        <Text size="sm" c="dimmed">
          Add structured Table views to pages in this workspace.
        </Text>
      </Stack>
      <Switch
        aria-label="Enable Collections"
        checked={status.data.enabled}
        disabled={update.isPending}
        onChange={(event) => update.mutate(event.currentTarget.checked)}
      />
    </Group>
  );
}
