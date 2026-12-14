import {
  useMutation,
  useQuery,
  useQueryClient,
  UseQueryResult,
} from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import {
  createSsoProvider,
  deleteSsoProvider,
  getSsoProviders,
  updateSsoProvider,
} from "@/features/sso/services/sso-service";
import {
  ICreateSsoProvider,
  ISsoProvider,
  IUpdateSsoProvider,
} from "@/features/sso/types/sso.types";

export const SSO_PROVIDERS_KEY = "sso-providers";

function errorMessage(err: unknown, fallback: string): string {
  return (err as any)?.response?.data?.message ?? fallback;
}

export function useSsoProvidersQuery(): UseQueryResult<ISsoProvider[], Error> {
  return useQuery({
    queryKey: [SSO_PROVIDERS_KEY],
    queryFn: () => getSsoProviders(),
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: [SSO_PROVIDERS_KEY] });
    // The login page reads the enabled providers from the public workspace data.
    queryClient.invalidateQueries({ queryKey: ["workspace-public"] });
  };
}

export function useCreateSsoProviderMutation() {
  const { t } = useTranslation();
  const invalidate = useInvalidate();
  return useMutation<ISsoProvider, Error, ICreateSsoProvider>({
    mutationFn: (data) => createSsoProvider(data),
    onSuccess: () => {
      invalidate();
      notifications.show({ message: t("Created SSO provider") });
    },
    onError: (err) => {
      notifications.show({
        message: errorMessage(err, t("Failed to create SSO provider")),
        color: "red",
      });
    },
  });
}

export function useUpdateSsoProviderMutation() {
  const { t } = useTranslation();
  const invalidate = useInvalidate();
  return useMutation<ISsoProvider, Error, IUpdateSsoProvider>({
    mutationFn: (data) => updateSsoProvider(data),
    onSuccess: () => {
      invalidate();
      notifications.show({ message: t("Updated SSO provider") });
    },
    onError: (err) => {
      notifications.show({
        message: errorMessage(err, t("Failed to update SSO provider")),
        color: "red",
      });
    },
  });
}

export function useDeleteSsoProviderMutation() {
  const { t } = useTranslation();
  const invalidate = useInvalidate();
  return useMutation<void, Error, { providerId: string }>({
    mutationFn: (data) => deleteSsoProvider(data),
    onSuccess: () => {
      invalidate();
      notifications.show({ message: t("Deleted SSO provider") });
    },
    onError: (err) => {
      notifications.show({
        message: errorMessage(err, t("Failed to delete SSO provider")),
        color: "red",
      });
    },
  });
}
