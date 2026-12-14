import { SettingsSwitch } from "@/components/settings/settings-switch";
import { notifications } from "@mantine/notifications";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom";
import { updateWorkspace } from "@/features/workspace/services/workspace-service";
import useUserRole from "@/hooks/use-user-role";

export function SpaceCreationSetting() {
  const { t } = useTranslation();
  const { isAdmin } = useUserRole();
  const [workspace, setWorkspace] = useAtom(workspaceAtom);
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (enabled: boolean) =>
      updateWorkspace({ membersCanCreateSpaces: enabled }),
    onSuccess: (updated) => {
      setWorkspace(updated);
      return client.invalidateQueries({ queryKey: ["current-user"] });
    },
    onError: () => {
      notifications.show({ message: t("Failed to update data"), color: "red" });
    },
  });
  if (!isAdmin) return null;

  return (
    <SettingsSwitch
      label={t("Allow members to create spaces")}
      description={t(
        "Spaces start private. Creators get Full access to their own spaces and can share them with others. Turning this off leaves existing spaces and access unchanged.",
      )}
      checked={workspace?.settings?.membersCanCreateSpaces === true}
      disabled={update.isPending}
      onChange={(event) => update.mutate(event.currentTarget.checked)}
    />
  );
}
