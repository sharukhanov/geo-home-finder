export type EventName = "open" | "place_added" | "zone_shown" | "address_checked";

// Legacy analytics are retired. Keep this signature for classic view callers.
export function track(_name: EventName, _props?: Record<string, unknown>): void {}
export const trackOnce = track;
