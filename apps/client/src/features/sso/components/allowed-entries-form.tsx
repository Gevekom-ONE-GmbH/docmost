import { useEffect, useState } from "react";
import { Button, Group, TagsInput, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom.ts";
import { updateWorkspace } from "@/features/workspace/services/workspace-service.ts";
import {
  isValidAllowedEntry,
  sanitizeAllowedEntries,
} from "@/features/sso/utils/allowed-entries";

export default function AllowedEntriesForm() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useAtom(workspaceAtom);
  const saved = workspace?.emailDomains ?? [];
  const [entries, setEntries] = useState<string[]>(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEntries(workspace?.emailDomains ?? []);
  }, [workspace?.emailDomains]);

  const handleChange = (values: string[]) => {
    const { valid, invalid } = sanitizeAllowedEntries(values);
    setError(
      invalid.length
        ? `${t("Not a valid domain or e-mail address")} (${invalid[0]})`
        : null,
    );
    setEntries(valid);
  };

  const dirty = JSON.stringify(entries) !== JSON.stringify(saved);

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await updateWorkspace({ emailDomains: entries });
      setWorkspace(updated);
      notifications.show({ message: t("Updated successfully") });
    } catch (err) {
      notifications.show({
        message:
          (err as any)?.response?.data?.message ??
          t("Failed to update setting"),
        color: "red",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Text fw={500}>{t("Allowed domains and addresses")}</Text>
      <Text size="sm" c="dimmed" mb="sm">
        {t(
          "Only these e-mail domains (example.com) or single addresses (name@example.com) may sign in or sign up. Leave empty to allow everyone.",
        )}
      </Text>
      <TagsInput
        value={entries}
        onChange={handleChange}
        placeholder={t("example.com or name@example.com")}
        splitChars={[",", " ", ";"]}
        error={error}
        aria-label={t("Allowed domains and addresses")}
        clearable
      />
      <Group justify="flex-end" mt="sm">
        <Button
          onClick={handleSave}
          loading={saving}
          disabled={!dirty || entries.some((e) => !isValidAllowedEntry(e))}
        >
          {t("Save")}
        </Button>
      </Group>
    </>
  );
}
