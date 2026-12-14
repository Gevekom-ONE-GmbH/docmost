import { Alert, Box, Button, Container, Text, Title } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AuthLayout } from "@/features/auth/components/auth-layout.tsx";
import classes from "@/features/auth/components/auth.module.css";
import { DocumentTitle } from "@/components/ui/document-title.tsx";
import APP_ROUTE from "@/lib/app-route.ts";
import { ssoErrorMessageKey } from "@/features/sso/utils/sso-error";

export default function SsoErrorPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();

  return (
    <>
      <DocumentTitle title={t("Sign-in failed")} />
      <AuthLayout>
        <Container size={420} className={classes.container}>
          <Box p="xl" className={classes.containerBox}>
            <Title order={1} size="h2" ta="center" fw={500} mb="md">
              {t("Sign-in failed")}
            </Title>
            <Alert
              color="red"
              icon={<IconAlertCircle size={18} />}
              role="alert"
            >
              <Text size="sm">{t(ssoErrorMessageKey(params.get("code")))}</Text>
            </Alert>
            <Button
              component={Link}
              to={APP_ROUTE.AUTH.LOGIN}
              fullWidth
              mt="md"
            >
              {t("Back to login")}
            </Button>
          </Box>
        </Container>
      </AuthLayout>
    </>
  );
}
