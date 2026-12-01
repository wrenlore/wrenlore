function configuredScale(config: Record<string, unknown>) {
  const scale = config.scale;
  return typeof scale === "number" && Number.isInteger(scale) && scale >= 0
    ? Math.min(scale, 12)
    : undefined;
}

export function formatCollectionNumber(
  raw: string | number,
  config: Record<string, unknown> = {},
) {
  const source = String(raw).trim();
  if (!source) return source;
  const value = Number(source);
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    return source;
  }
  const scale = configuredScale(config);
  return new Intl.NumberFormat(undefined, {
    useGrouping: true,
    minimumFractionDigits: scale,
    maximumFractionDigits: scale ?? 6,
  }).format(value);
}
