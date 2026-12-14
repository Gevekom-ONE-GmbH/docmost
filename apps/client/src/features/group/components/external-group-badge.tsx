import { Badge } from "@mantine/core";
import { useTranslation } from "react-i18next";

export default function ExternalGroupBadge() {
  const { t } = useTranslation();
  return (
    <Badge variant="light" color="gray" size="sm">
      {t("Managed by the portal")}
    </Badge>
  );
}
