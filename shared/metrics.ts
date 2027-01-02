// Fixed identifiers only. No raw captions, URLs, search terms or map coordinates.
export const actions = {
  example: "Посмотреть пример",
  leave_example: "Выйти из примера",
  edit: "Редактировать точку",
  contact: "Связаться в Telegram",
  help: "Как это работает",
  pick: "Выбрать на карте",
  add: "Добавить ещё точку",
  save: "Сохранить точку",
  zones: "Как получилась эта зона?",
  amenities: "Что есть в этой зоне?",
  reset: "Начать заново",
  parks: "Парки",
  food: "Магазины",
  kids: "Детские сады",
  school: "Школы",
  sports: "Спорт",
  transport: "Транспорт",
  health: "Медицина",
  pharmacy: "Аптеки",
  dining: "Где поесть",
  entertainment: "Развлечения",
  cafes: "Кафе",
  coffee: "Кофейни",
  restaurants: "Рестораны",
  quick: "Фастфуд",
  courts: "Фуд-корты",
  bakeries: "Пекарни и десерты",
  bars: "Бары и пабы",
  malls: "Торговые центры",
  cinemas: "Кинотеатры",
  theatres: "Театры",
  culture: "Музеи и галереи",
  games: "Игры и квесты",
  family: "Семейный досуг",
  nightlife: "Ночные клубы",
  all_dining: "Все заведения",
  all_entertainment: "Все развлечения",
  clear: "Сбросить фильтры",
} as const;
export type Action = keyof typeof actions;
export const outcomes = [
  "open",
  "place_added",
  "zone_shown",
  "zone_empty",
  "zone_error",
  "point_map",
  "point_search",
  "demo_zone",
] as const;
export type Outcome = (typeof outcomes)[number];

export function channel(input: unknown) {
  if (typeof input !== "string" || !input) return "Прямой";
  switch (input.toLowerCase().replace(/^www\./, "")) {
    case "threads":
    case "threads.com":
    case "threads.net":
    case "l.threads.com":
    case "l.threads.net":
      return "Threads";
    case "tg":
    case "t.me":
    case "telegram":
      return "Telegram";
    case "vk.com":
    case "vk":
      return "ВКонтакте";
    case "instagram":
    case "instagram.com":
    case "l.instagram.com":
      return "Instagram";
    case "google":
    case "google.com":
    case "yandex.ru":
      return "Поиск";
    default:
      return "Другой";
  }
}
