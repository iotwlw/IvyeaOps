import { api } from "./client";

export type LibraryKind = "prompts" | "materials";
type Entry = { id: string; category: string; updated_at: number };
export type Prompt = Entry & { title: string; content: string };
export type Material = Entry & { name: string; size: number; mime: string };
export type LibraryItem = Prompt | Material;
export type AssetRules = {
  max_bytes: number;
  max_items: number;
  quota_bytes: number;
  extensions: string[];
};

export async function readLibrary(kind: LibraryKind, signal: AbortSignal) {
  if (kind === "prompts") {
    const { data } = await api.get<{ items: Prompt[] }>("/library/prompts", { signal });
    return { items: data.items, rules: undefined };
  }
  const { data } = await api.get<AssetRules & { items: Material[] }>("/library/assets", { signal });
  const { items, ...rules } = data;
  return { items, rules };
}

export async function savePrompt(body: Pick<Prompt, "title" | "content" | "category">, id?: string) {
  return (id
    ? await api.put<Prompt>(`/library/prompts/${id}`, body)
    : await api.post<Prompt>("/library/prompts", body)).data;
}

export async function uploadMaterial(file: File, category: string) {
  const form = new FormData();
  form.append("file", file);
  form.append("category", category);
  return (await api.post<Material>("/library/assets", form, { timeout: 120000 })).data;
}

export async function renameMaterial(id: string, name: string, category: string) {
  return (await api.put<Material>(`/library/assets/${id}`, { name, category })).data;
}

export function deleteItem(item: LibraryItem) {
  return api.delete(`/library/${"title" in item ? "prompts" : "assets"}/${item.id}`);
}

export function previewUrl(item: Material) {
  return `/api/library/assets/${item.id}/preview`;
}

export async function materialFile(item: Material) {
  const { data } = await api.get<Blob>(`/library/assets/${item.id}/download`, {
    responseType: "blob", timeout: 120000,
  });
  return new File([data], item.name, { type: item.mime });
}
