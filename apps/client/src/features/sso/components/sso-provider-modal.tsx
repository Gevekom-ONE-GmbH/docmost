import { useEffect } from "react";
import {
  ActionIcon,
  Button,
  CopyButton,
  Group,
  Modal,
  PasswordInput,
  Stack,
  Switch,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { ISsoProvider } from "@/features/sso/types/sso.types";
import {
  useCreateSsoProviderMutation,
  useUpdateSsoProviderMutation,
} from "@/features/sso/queries/sso-query";

interface Props {
  opened: boolean;
  onClose: () => void;
  /** Provider to edit; omit to create a new one. */
  provider?: ISsoProvider | null;
}

export default function SsoProviderModal({ opened, onClose, provider }: Props) {
  const { t } = useTranslation();
  const createMutation = useCreateSsoProviderMutation();
  const updateMutation = useUpdateSsoProviderMutation();
  const isEdit = !!provider;

  const form = useForm({
    initialValues: {
      name: "",
      oidcIssuer: "",
      oidcClientId: "",
      oidcClientSecret: "",
      isEnabled: true,
      allowSignup: false,
      groupSync: false,
    },
    validate: {
      name: (v) => (v.trim() ? null : t("Name is required")),
      oidcIssuer: (v) => {
        try {
          const u = new URL(v.trim());
          return u.protocol === "https:" || u.protocol === "http:"
            ? null
            : t("Enter a valid URL");
        } catch {
          return t("Enter a valid URL");
        }
      },
      oidcClientId: (v) => (v.trim() ? null : t("Client ID is required")),
      oidcClientSecret: (v) =>
        isEdit && provider?.hasSecret
          ? null
          : v
            ? null
            : t("Client secret is required"),
    },
  });

  useEffect(() => {
    if (!opened) return;
    form.setValues({
      name: provider?.name ?? "",
      oidcIssuer: provider?.oidcIssuer ?? "",
      oidcClientId: provider?.oidcClientId ?? "",
      oidcClientSecret: "",
      isEnabled: provider?.isEnabled ?? true,
      allowSignup: provider?.allowSignup ?? false,
      groupSync: provider?.groupSync ?? false,
    });
    form.resetDirty();
    form.clearErrors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, provider?.id]);

  const handleSubmit = form.onSubmit(async (values) => {
    const base = {
      name: values.name.trim(),
      oidcIssuer: values.oidcIssuer.trim(),
      oidcClientId: values.oidcClientId.trim(),
      isEnabled: values.isEnabled,
      allowSignup: values.allowSignup,
      groupSync: values.groupSync,
      // An empty secret field means "unchanged" and is simply omitted.
      ...(values.oidcClientSecret
        ? { oidcClientSecret: values.oidcClientSecret }
        : {}),
    };
    try {
      if (provider) {
        await updateMutation.mutateAsync({ providerId: provider.id, ...base });
      } else {
        await createMutation.mutateAsync(base);
      }
      onClose();
    } catch {
      // error toast is shown by the mutation
    }
  });

  const loading = createMutation.isPending || updateMutation.isPending;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={isEdit ? t("Edit SSO provider") : t("Add SSO provider")}
      size="lg"
    >
      <form onSubmit={handleSubmit}>
        <Stack>
          <TextInput
            label={t("Name")}
            description={t("Shown on the sign-in button.")}
            placeholder="Gevekom"
            data-autofocus
            required
            {...form.getInputProps("name")}
          />
          <TextInput
            label={t("Issuer URL")}
            placeholder="https://auth.example.com"
            required
            {...form.getInputProps("oidcIssuer")}
          />
          <TextInput
            label={t("Client ID")}
            required
            autoComplete="off"
            {...form.getInputProps("oidcClientId")}
          />
          <PasswordInput
            label={t("Client secret")}
            placeholder={
              provider?.hasSecret ? t("Unchanged") : t("Client secret")
            }
            description={
              provider?.hasSecret
                ? t("Leave empty to keep the stored secret.")
                : undefined
            }
            autoComplete="new-password"
            required={!provider?.hasSecret}
            {...form.getInputProps("oidcClientSecret")}
          />
          {provider && (
            <TextInput
              label={t("Callback URL")}
              description={t(
                "Register this redirect URI with your identity provider.",
              )}
              value={provider.callbackUrl}
              readOnly
              rightSection={
                <CopyButton value={provider.callbackUrl}>
                  {({ copied, copy }) => (
                    <Tooltip label={copied ? t("Copied") : t("Copy")} withArrow>
                      <ActionIcon
                        variant="subtle"
                        onClick={copy}
                        aria-label={t("Copy")}
                      >
                        {copied ? (
                          <IconCheck size={16} />
                        ) : (
                          <IconCopy size={16} />
                        )}
                      </ActionIcon>
                    </Tooltip>
                  )}
                </CopyButton>
              }
            />
          )}
          <Switch
            label={t("Enabled")}
            {...form.getInputProps("isEnabled", { type: "checkbox" })}
          />
          <Switch
            label={t("Allow sign-up")}
            description={t(
              "Create an account automatically on first sign-in if none exists.",
            )}
            {...form.getInputProps("allowSignup", { type: "checkbox" })}
          />
          <Switch
            label={t("Sync space access from the portal")}
            description={t(
              "Creates read groups per Docmost space at sign-in and syncs membership with the projects from the portal (claim docmost_spaces). Keep off for wiki.svntn.ai.",
            )}
            {...form.getInputProps("groupSync", { type: "checkbox" })}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" loading={loading}>
              {isEdit ? t("Save") : t("Create")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
