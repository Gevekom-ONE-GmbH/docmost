import { useState } from "react";
import { Alert, Button, Group, Modal, Switch, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom.ts";
import { updateWorkspace } from "@/features/workspace/services/workspace-service.ts";

export default function EnforceSsoSwitch() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useAtom(workspaceAtom);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enforced = !!workspace?.enforceSso;

  const apply = async (value: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const updated = await updateWorkspace({ enforceSso: value });
      setWorkspace(updated);
      notifications.show({ message: t("Updated successfully") });
      setConfirming(false);
    } catch (err) {
      // e.g. "no enabled provider" from the server
      const message =
        (err as any)?.response?.data?.message ?? t("Failed to update setting");
      setError(message);
      notifications.show({ message, color: "red" });
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = (value: boolean) => {
    if (value) setConfirming(true);
    else apply(false);
  };

  return (
    <>
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div>
          <Text fw={500}>{t("Enforce SSO")}</Text>
          <Text size="sm" c="dimmed">
            {t(
              "Members must sign in with single sign-on. Workspace owners can still sign in with a password.",
            )}
          </Text>
        </div>
        <Switch
          checked={enforced}
          disabled={saving}
          onChange={(e) => handleToggle(e.currentTarget.checked)}
          aria-label={t("Toggle sso enforcement")}
        />
      </Group>
      {error && (
        <Alert color="red" mt="sm">
          {error}
        </Alert>
      )}

      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={t("Enforce SSO")}
      >
        <Text size="sm" mb="md">
          {t(
            "After this, members can no longer sign in with a password. Make sure the SSO sign-in works for you first. Workspace owners are exempt.",
          )}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setConfirming(false)}>
            {t("Cancel")}
          </Button>
          <Button onClick={() => apply(true)} loading={saving}>
            {t("Enforce SSO")}
          </Button>
        </Group>
      </Modal>
    </>
  );
}
