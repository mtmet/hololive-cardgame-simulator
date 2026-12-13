// ビルド更新後に新しいJSと古いカードJSONが混在しないための配信ポリシー。
export function cacheControlForExtension(ext: string): string {
  if (ext === ".json" || ext === ".html") return "no-cache";
  return "public, max-age=3600";
}
