// All pilot times refer to Moscow. A service day is the requested arrival date.
export function nextServiceDay(now = new Date()) {
  const d = new Date(now.getTime() + 3 * 3600_000);
  do d.setUTCDate(d.getUTCDate() + 1);
  // Skip the fixed January holiday interval. This is not a full transfer calendar.
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || (d.getUTCMonth()===0 && d.getUTCDate()<=8));
  return d.toISOString().slice(0, 10);
}

export function departureTime(day: string, hour: number, durationSec: number) {
  const midnight = Date.parse(day + "T00:00:00+03:00");
  return new Date(midnight + (hour * 3600 - durationSec) * 1000).toISOString().replace(".000Z", "Z");
}

type Stop = {
  id: number;
  latitude: number;
  longitude: number;
  transport: string;
  travelTimeMinutes: number;
  arrivalHour: number;
};

// Identity, location and routing inputs only. Labels have no effect on travel times.
export function journeyKey(points: Stop[]) {
  return JSON.stringify(
    points
      .map((p) => [p.id, p.latitude, p.longitude, p.transport, p.travelTimeMinutes, p.arrivalHour])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  );
}
