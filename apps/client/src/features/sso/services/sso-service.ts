import api from "@/lib/api-client";
import {
  ICreateSsoProvider,
  ISsoProvider,
  IUpdateSsoProvider,
} from "@/features/sso/types/sso.types";

export async function getSsoProviders(): Promise<ISsoProvider[]> {
  const req = await api.post<ISsoProvider[]>("/sso/providers");
  return req.data;
}

export async function createSsoProvider(
  data: ICreateSsoProvider,
): Promise<ISsoProvider> {
  const req = await api.post<ISsoProvider>("/sso/providers/create", data);
  return req.data;
}

export async function updateSsoProvider(
  data: IUpdateSsoProvider,
): Promise<ISsoProvider> {
  const req = await api.post<ISsoProvider>("/sso/providers/update", data);
  return req.data;
}

export async function deleteSsoProvider(data: {
  providerId: string;
}): Promise<void> {
  await api.post("/sso/providers/delete", data);
}
