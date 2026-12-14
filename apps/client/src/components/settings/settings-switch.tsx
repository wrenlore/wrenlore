import { useId } from "react";
import { Divider, Group, Switch, Text, type SwitchProps } from "@mantine/core";

type SettingsSwitchProps = Pick<
  SwitchProps,
  "label" | "description" | "checked" | "disabled" | "onChange" | "aria-label"
>;

export function SettingsSwitch({
  label,
  description,
  ...props
}: SettingsSwitchProps) {
  const id = useId();
  return (
    <>
      <Divider my="lg" />
      <Group justify="space-between" wrap="nowrap" gap="xl">
        <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <Text component="label" htmlFor={id} size="md">
            {label}
          </Text>
          <Text id={`${id}-description`} size="sm" c="dimmed">
            {description}
          </Text>
        </div>
        <Switch
          {...props}
          id={id}
          aria-describedby={`${id}-description`}
          style={{ flexShrink: 0 }}
        />
      </Group>
    </>
  );
}
