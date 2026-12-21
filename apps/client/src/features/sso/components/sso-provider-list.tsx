import { useState } from "react";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Modal,
  Skeleton,
  Stack,
  Table,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconEdit, IconPlus, IconTrash } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  useDeleteSsoProviderMutation,
  useSsoProvidersQuery,
} from "@/features/sso/queries/sso-query";
import { ISsoProvider } from "@/features/sso/types/sso.types";
import SsoProviderModal from "@/features/sso/components/sso-provider-modal";

export default function SsoProviderList() {
  const { t } = useTranslation();
  const { data, isLoading } = useSsoProvidersQuery();
  const deleteMutation = useDeleteSsoProviderMutation();
  const [editing, setEditing] = useState<ISsoProvider | null>(null);
  const [creating, setCreating] = useState(false);
  const [toDelete, setToDelete] = useState<ISsoProvider | null>(null);

  const handleDelete = () => {
    if (!toDelete) return;
    deleteMutation.mutate(
      { providerId: toDelete.id },
      { onSettled: () => setToDelete(null) },
    );
  };

  return (
    <>
      <Group justify="space-between" mb="sm">
        <div>
          <Text fw={500}>{t("OpenID Connect providers")}</Text>
          <Text size="sm" c="dimmed">
            {t("Let members sign in with your identity provider.")}
          </Text>
        </div>
        <Button
          leftSection={<IconPlus size={16} />}
          onClick={() => setCreating(true)}
        >
          {t("Add SSO provider")}
        </Button>
      </Group>

      {isLoading ? (
        <Stack gap="xs">
          <Skeleton h={36} />
          <Skeleton h={36} />
        </Stack>
      ) : !data || data.length === 0 ? (
        <Text c="dimmed" size="sm">
          {t("No SSO providers found.")}
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={560}>
          <Table highlightOnHover verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("Name")}</Table.Th>
                <Table.Th>{t("Issuer URL")}</Table.Th>
                <Table.Th>{t("Status")}</Table.Th>
                <Table.Th w={90} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.map((p) => (
                <Table.Tr key={p.id}>
                  <Table.Td>{p.name}</Table.Td>
                  <Table.Td style={{ wordBreak: "break-all" }}>
                    {p.oidcIssuer}
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={p.isEnabled ? "green" : "gray"}>
                      {p.isEnabled ? t("Enabled") : t("Disabled")}
                    </Badge>{" "}
                    {p.groupSync && (
                      <Badge variant="light" color="blue">
                        {t("Group sync")}
                      </Badge>
                    )}{" "}
                    {p.daemonAutoLogin && (
                      <Badge variant="light" color="violet">
                        {t("Daemon auto-login")}
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap" justify="flex-end">
                      <Tooltip label={t("Edit")} withArrow>
                        <ActionIcon
                          variant="subtle"
                          aria-label={t("Edit")}
                          onClick={() => setEditing(p)}
                        >
                          <IconEdit size={16} />
                        </ActionIcon>
                      </Tooltip>
                      <Tooltip label={t("Delete")} withArrow>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t("Delete")}
                          onClick={() => setToDelete(p)}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      <SsoProviderModal opened={creating} onClose={() => setCreating(false)} />
      <SsoProviderModal
        opened={!!editing}
        provider={editing}
        onClose={() => setEditing(null)}
      />

      <Modal
        opened={!!toDelete}
        onClose={() => setToDelete(null)}
        title={t("Delete SSO provider")}
      >
        <Text size="sm" mb="md">
          {t("Are you sure you want to delete this SSO provider?")}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setToDelete(null)}>
            {t("Cancel")}
          </Button>
          <Button
            color="red"
            onClick={handleDelete}
            loading={deleteMutation.isPending}
          >
            {t("Delete")}
          </Button>
        </Group>
      </Modal>
    </>
  );
}
