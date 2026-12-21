import { useEffect, useState } from "react";
import {
  ActionIcon,
  Alert,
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

export default function SsoProviderModal({
  opened,
  onClose,
  provider: providerProp,
}: Props) {
  const { t } = useTranslation();
  const createMutation = useCreateSsoProviderMutation();
  const updateMutation = useUpdateSsoProviderMutation();
  // After a successful create the modal stays open in edit mode for the new
  // provider, so the callback URL can be copied right away.
  const [createdProvider, setCreatedProvider] = useState<ISsoProvider | null>(
    null,
  );
  const provider = providerProp ?? createdProvider;
  const isEdit = !!provider;

  const form = useForm({
    initialValues: {
      name: "",
      oidcIssuer: "",
      oidcClientId: "",
      oidcClientSecret: "",
      isEnabled: false,
      allowSignup: false,
      groupSync: false,
      daemonAutoLogin: false,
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
      // Client ID and secret are only mandatory when the provider is enabled.
      oidcClientId: (v, values) =>
        !values.isEnabled || v.trim() ? null : t("Client ID is required"),
      oidcClientSecret: (v, values) =>
        !values.isEnabled || v || provider?.hasSecret
          ? null
          : t("Client secret is required"),
    },
  });

  const fillForm = (provider: ISsoProvider | null | undefined) => {
    form.setValues({
      name: provider?.name ?? "",
      oidcIssuer: provider?.oidcIssuer ?? "",
      oidcClientId: provider?.oidcClientId ?? "",
      oidcClientSecret: "",
      isEnabled: provider?.isEnabled ?? false,
      allowSignup: provider?.allowSignup ?? false,
      groupSync: provider?.groupSync ?? false,
      daemonAutoLogin: provider?.daemonAutoLogin ?? false,
    });
    form.resetDirty();
    form.clearErrors();
  };

  useEffect(() => {
    if (!opened) return;
    setCreatedProvider(null);
    fillForm(providerProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, providerProp?.id]);

  const handleSubmit = form.onSubmit(async (values) => {
    const base = {
      name: values.name.trim(),
      oidcIssuer: values.oidcIssuer.trim(),
      oidcClientId: values.oidcClientId.trim(),
      isEnabled: values.isEnabled,
      allowSignup: values.allowSignup,
      groupSync: values.groupSync,
      daemonAutoLogin: values.daemonAutoLogin,
      // An empty secret field means "unchanged" and is simply omitted.
      ...(values.oidcClientSecret
        ? { oidcClientSecret: values.oidcClientSecret }
        : {}),
    };
    try {
      if (provider) {
        await updateMutation.mutateAsync({ providerId: provider.id, ...base });
        onClose();
      } else {
        const created = await createMutation.mutateAsync(base);
        setCreatedProvider(created);
        fillForm(created);
      }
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
          {!isEdit && (
            <Alert color="blue" variant="light">
              {t(
                "The callback URL for the identity provider appears after saving. Only then enter client ID and secret and enable the provider.",
              )}
            </Alert>
          )}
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
            withAsterisk={form.values.isEnabled}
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
            withAsterisk={form.values.isEnabled && !provider?.hasSecret}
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
          <Switch
            label={t("Sign in directly on computers with the gevekom daemon")}
            description={t(
              "If the gevekom local daemon runs on the computer, the login page starts this provider right away and shows no password form. Other computers keep the normal login page.",
            )}
            {...form.getInputProps("daemonAutoLogin", { type: "checkbox" })}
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
