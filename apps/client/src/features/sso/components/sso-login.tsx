import { Button, Divider, Stack } from "@mantine/core";
import { IconLogin2 } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useWorkspacePublicDataQuery } from "@/features/workspace/queries/workspace-query.ts";
import { getRedirectParam } from "@/lib/app-route.ts";
import { buildSsoLoginUrl } from "@/features/sso/utils/sso-redirect.ts";

/**
 * One sign-in button per enabled OIDC provider. Starts the login by browser
 * navigation so the server can set its cookies and redirect to the IdP.
 */
export default function SsoLogin({
  showDivider = true,
}: {
  showDivider?: boolean;
}) {
  const { t } = useTranslation();
  const { data } = useWorkspacePublicDataQuery();

  const providers = (data?.authProviders ?? []).filter(
    (p) => p.type === "oidc",
  );
  if (providers.length === 0) return null;

  const redirect = getRedirectParam();

  return (
    <>
      <Stack gap="sm">
        {providers.map((provider) => (
          <Button
            key={provider.id}
            component="a"
            href={buildSsoLoginUrl(provider.id, redirect)}
            variant="default"
            fullWidth
            leftSection={<IconLogin2 size={18} />}
          >
            {t("Sign in with {{name}}", { name: provider.name })}
          </Button>
        ))}
      </Stack>
      {showDivider && !data?.enforceSso && (
        <Divider my="md" label={t("or")} labelPosition="center" />
      )}
    </>
  );
}
