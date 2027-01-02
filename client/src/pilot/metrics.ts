// Retire the optional analytics identity for browsers that tried the previous pilot.
export function clearLegacyMetrics() {
  try {
    localStorage.removeItem("fatera-stats");
    localStorage.removeItem("fatera-metrics-v2");
  } catch {
    // Browsers with disabled storage can still use the map.
  }
}
