export { POINT_TYPES, getPointType, type PointTypeInfo } from "@shared/point-types";

export const TRANSPORT_LABELS: Record<string, { emoji: string; label: string }> = {
  public_transport: { emoji: "🚇", label: "Общественный транспорт" },
  driving: { emoji: "🚗", label: "Автомобиль" },
  walking: { emoji: "🚶", label: "Пешком" },
};

// Short labels for the per-place transport chips.
export const TRANSPORT_CHOICES = [
  { value: "public_transport", emoji: "🚇", label: "Метро, автобус" },
  { value: "driving", emoji: "🚗", label: "На машине" },
  { value: "walking", emoji: "🚶", label: "Пешком" },
] as const;
