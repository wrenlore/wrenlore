import { Button, Group, Modal, Stack, TextInput } from "@mantine/core";
import { useAtom } from "jotai";
import { useState } from "react";
import { useNavigate } from "react-router";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom";
import { sortPositionKeys } from "@/features/page/tree/utils/utils";
import { buildPageUrl } from "@/features/page/page.utils";
import { queryClient } from "@/main";
import { useCreateCollection } from "../queries/collection-query";

interface CreateCollectionModalProps {
  opened: boolean;
  onClose: () => void;
  spaceId: string;
  spaceSlug: string;
}

export function CreateCollectionModal({
  opened,
  onClose,
  spaceId,
  spaceSlug,
}: CreateCollectionModalProps) {
  const [title, setTitle] = useState("");
  const [, setTreeData] = useAtom(treeDataAtom);
  const create = useCreateCollection();
  const navigate = useNavigate();

  const submit = async () => {
    const collection = await create.mutateAsync({
      title: title.trim() || "Untitled Collection",
      spaceId,
    });
    const page = collection.page;
    setTreeData((current) =>
      sortPositionKeys([
        ...current.filter((node) => node.id !== page.id),
        {
          id: page.id,
          slugId: page.slugId,
          name: page.title,
          icon: page.icon,
          kind: "collection" as const,
          position: page.position,
          spaceId: page.spaceId,
          parentPageId: page.parentPageId,
          hasChildren: false,
          canEdit: true,
          children: [],
        },
      ]),
    );
    await queryClient.invalidateQueries({
      queryKey: ["root-sidebar-pages", spaceId],
    });
    setTitle("");
    onClose();
    navigate(buildPageUrl(spaceSlug, page.slugId, page.title));
  };

  return (
    <Modal opened={opened} onClose={onClose} title="New Collection" centered>
      <Stack>
        <TextInput
          label="Name"
          placeholder="Projects"
          value={title}
          maxLength={255}
          autoFocus
          onChange={(event) => setTitle(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
        />
        <Group justify="end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={submit}>
            Create Collection
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
