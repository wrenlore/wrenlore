import { Badge, Group, Modal, ScrollArea, Stack, Text } from "@mantine/core";
import { useCollectionEvents } from "../queries/collection-query";

interface CollectionHistoryProps {
  collectionId: string;
  opened: boolean;
  onClose: () => void;
}

function label(operation: string) {
  return operation
    .replace(/\./g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function CollectionHistory({
  collectionId,
  opened,
  onClose,
}: CollectionHistoryProps) {
  const events = useCollectionEvents(collectionId, opened);
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Collection history"
      size="lg"
    >
      <ScrollArea h={520} offsetScrollbars>
        <Stack gap={0}>
          {events.data?.map((event) => (
            <Group
              key={event.id}
              justify="space-between"
              align="flex-start"
              py="sm"
              wrap="nowrap"
              style={{
                borderBottom: "1px solid var(--mantine-color-default-border)",
              }}
            >
              <Stack gap={3}>
                <Text size="sm" fw={500}>
                  {label(event.operation)}
                </Text>
                <Text size="xs" c="dimmed">
                  {new Date(event.createdAt).toLocaleString()}
                </Text>
              </Stack>
              <Badge variant="light" color="gray">
                {event.agentName
                  ? `Agent: ${event.agentName}`
                  : event.actorType}
              </Badge>
            </Group>
          ))}
          {events.data?.length === 0 && (
            <Text size="sm" c="dimmed" py="xl" ta="center">
              No structured changes yet.
            </Text>
          )}
        </Stack>
      </ScrollArea>
    </Modal>
  );
}
