import { Divider, Stack } from "@mantine/core";
import { useTranslation } from "react-i18next";
import SettingsTitle from "@/components/settings/settings-title.tsx";
import { DocumentTitle } from "@/components/ui/document-title.tsx";
import useUserRole from "@/hooks/use-user-role.tsx";
import SsoProviderList from "@/features/sso/components/sso-provider-list";
import AllowedEntriesForm from "@/features/sso/components/allowed-entries-form";
import EnforceSsoSwitch from "@/features/sso/components/enforce-sso-switch";

export default function SecuritySso() {
  const { t } = useTranslation();
  const { isAdmin } = useUserRole();

  if (!isAdmin) {
    return null;
  }

  return (
    <>
      <DocumentTitle title={t("Security & SSO")} />
      <SettingsTitle title={t("Security & SSO")} />

      <Stack gap="xl">
        <SsoProviderList />
        <Divider />
        <AllowedEntriesForm />
        <Divider />
        <EnforceSsoSwitch />
      </Stack>
    </>
  );
}
