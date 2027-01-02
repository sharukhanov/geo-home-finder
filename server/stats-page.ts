import type { Report } from "./analytics";
import { actions, type Action } from "../shared/metrics";
import type { PhoneMonitor } from "./phone-metrics";

const header = `<!doctype html><html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fatera — Аналитика</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#ebf3fb;background:#091621;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;color-scheme:dark}
main{width:min(1080px,94%);margin:0 auto 56px}
header,nav,.line,.scale{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{height:74px;border-bottom:1px solid #284353}header b{font-size:24px;letter-spacing:-1px;margin-right:auto}
b i{color:#65e8c3;font-style:normal}a,button{font:inherit;color:#7ce6c6;background:none;text-decoration:none;border:0;padding:7px;cursor:pointer}
a:hover,button:hover{text-decoration:underline}h1{font-size:clamp(26px,4vw,36px);margin:28px 0 14px;letter-spacing:-.03em}
h2{font-size:19px;margin:0 0 12px}p,small,th,.scale{color:#a7becd;font-weight:400;font-size:13px}
nav{justify-content:space-between}nav div{display:flex;background:#122737;padding:3px;border-radius:11px}
nav a{font-size:14px;color:#c3d6e0;padding:7px 12px}nav a[aria-current]{background:#285263;color:white;border-radius:8px}
.grid{display:grid;grid-template-columns:1.1fr 1fr;gap:16px;margin-top:16px}
section,.login{background:#102332;border:1px solid #1e394a;border-radius:18px;padding:22px;min-width:0}
.wide{grid-column:1/-1}.numbers{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}
.numbers b{display:block;font-size:clamp(24px,3vw,34px);line-height:1.25}
.numbers span{font-size:13px;color:#abc4d3}.line{justify-content:space-between;margin-top:14px;font-size:14px;gap:4px}
.track{background:#213d50;border-radius:3px;height:7px;overflow:hidden;margin-top:6px}
.track div,.chart i{background:#65e8c3;height:100%}.chart{display:flex;align-items:flex-end;gap:3px;height:100px;border-bottom:1px solid #345365;margin-top:18px}
.chart i{flex:1;max-width:60px;border-radius:3px 3px 0 0}.chart i:hover{background:#a5d6ff}.scale{justify-content:space-between;margin-top:6px}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:9px 4px;text-align:right}td:first-child,th:first-child{text-align:left}td{border-top:1px solid #294353}td:last-child{color:#89edd0;font-weight:600}
details{margin-top:16px}summary{cursor:pointer;color:#a7dcef}p:last-child{margin-bottom:0}
.warn{color:#ffcb83}.login{margin:14vh auto;width:min(410px,94%);padding:30px}
.login input,.login button{font:inherit;width:100%;display:block;border-radius:10px;padding:12px;margin:9px 0 18px}
.login input{border:1px solid #446273;background:#091621}.login button{background:#65e8c3;color:#0b2231;font-weight:700}
@media(max-width:730px){.grid{grid-template-columns:1fr;gap:12px}.numbers{grid-template-columns:1fr 1fr}section{padding:15px}table,th{font-size:12px}td,th{padding:8px 2px}nav a{padding:7px}header{font-size:13px}.line{font-size:13px}}
</style></head><body>`;
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
function percent(n: number, d: number) {
  return d ? ((n / d) * 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "%" : "—";
}
export function renderLogin(error: boolean, phone = false) {
  return (
    header +
    `<main class="login"><b>Fatera <i>Аналитика</i></b><h1>Вход</h1>
 <form method="post" action="/admin/login">
 ${phone ? '<input type="hidden" name="page" value="phone">' : ""}
 <label>Ключ администратора<input type="password" name="token" autocomplete="current-password" maxlength="512" required></label>
 ${error ? '<p role="alert" class="warn">Ключ не подошёл. Проверьте его и повторите вход.</p>' : ""}
 <button>Войти</button></form><small>Сеанс действует 30 минут.</small></main></body></html>`
  );
}

export function renderStatsPage(r: Report, stale: boolean, status: string, quota?:{name:string,used:number,limit:number}[], localMonitor = false) {
  const url = (days: number, threads: boolean) =>
    "/admin?days=" + days + (threads ? "&amp;source=threads" : "");
  const tab = (label: string, days: number, threads: boolean) =>
    `<a ${r.days === days && r.threads === threads ? 'aria-current="page"' : ""} href="${url(days, threads)}">${label}</a>`;
  const peak = Math.max(1, ...r.series.map((s) => s.visitors));
  const dates = r.series.map((s) => s.date.slice(5).split("-").reverse().join("."));
  function clicks(demo: boolean) {
    const rows = r.targets.filter((v) => v.demo === demo);
    if (!rows.length) return "<p>За этот период показов кнопок пока нет.</p>";
    return `<table><thead><tr><th>Кнопка</th><th>Видели</th><th>Нажали</th><th>Кликов</th><th>Доля</th></tr></thead><tbody>${rows
      .map(
        (v) =>
          `<tr><td>${escape(actions[v.target])}</td><td>${v.views}</td><td>${v.clicked}</td><td>${v.hits}</td><td>${percent(v.clicked, v.views)}</td></tr>`,
      )
      .join("")}</tbody></table>`;
  }
  return (
    header +
    `<main>
 <header><b>Fatera <i>Аналитика</i></b><a href="/api/feedback">Отзывы</a><form method="post" action="/admin/logout"><button>Выйти</button></form></header>
 <h1>Обзор пилота</h1>
 ${localMonitor ? '<a href="/admin/phone">Проверка с телефона →</a>' : ""}
 <p>Посетитель — один браузер. Перезагрузка в тот же день увеличивает число открытий и не считается возвратом.</p>
 ${quota ? `<section><h2>Запросы к 2ГИС</h2><p>За весь период лимита этой копии. Расход ключа в других сервисах сюда не входит.</p>
 ${quota.map(q=>`<div class="line"><span>${escape(q.name)}</span><b>${q.used} из ${q.limit}</b></div>`).join("")}</section>` : ""}
 <nav><div>${[1, 7, 30, 90].map((d) => tab(d === 1 ? "Сегодня" : d + " дней", d, r.threads)).join("")}</div><div>${tab("Все источники", r.days, false)}${tab("Threads", r.days, true)}</div></nav>
 <p class="${stale || status.includes(".") ? "warn" : ""}">${stale ? "Сбой обновления. Показана сохранённая сводка. " : ""}Данные на ${new Date(r.asOf).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК. ${escape(status)}. <a href="${url(r.days, r.threads)}">Обновить</a></p>
 ${r.truncated ? '<p class="warn">Часть истории за пределами лимита. Дата первого входа и возвраты могут быть неточными.</p>' : ""}
 ${!r.visitors ? "<p>Пока нет открытий пилота с новой аналитикой за этот период. Старые тесты и классическая версия учитываются отдельно.</p>" : ""}
 <div class="grid">
 <section class="wide">
 <div class="numbers">
 <div><span>Посетители</span><b>${r.visitors}</b><small>Новых — ${r.newVisitors}</small></div>
 <div><span>Открытия</span><b>${r.opens}</b><small>Включая перезагрузки</small></div>
 <div><span>Возвращались</span><b>${percent(r.returning, r.visitors)}</b><small>${r.returning} из ${r.visitors} в разные дни</small></div>
 <div><span>Дошли до своей зоны</span><b>${percent(r.funnel[2], r.visitors)}</b><small>${r.funnel[2]} после добавления точки</small></div>
 </div>
 ${
   r.visitors && r.days > 1
     ? `<div class="chart" role="img" aria-label="Посетители по дням">${r.series.map((s, i) => `<i title="${dates[i]} — ${s.visitors}" style="height:${(s.visitors / peak) * 100}%"></i>`).join("")}</div>
 <div class="scale"><span>${dates[0]}</span><span>Посетители по дням, максимум ${peak}</span><span>${dates.at(-1)}</span></div>`
     : ""
 }
 </section>
 <section><h2>Путь до результата</h2>
 ${["Открыли Fatera", "Добавили свою точку", "Получили зону", "Открыли инфраструктуру"]
   .map((label, i) => {
     const n = r.funnel[i];
     return `<div class="line"><span>${label}</span><b>${n}  ${percent(n, r.visitors)}</b></div><div class="track"><div style="width:${(n / (r.visitors || 1)) * 100}%"></div></div>`;
   })
   .join("")}
 <p>Шаги по порядку за период. Доли от всех посетителей. Пример и пустой результат в воронку не входят.</p></section>
 <section><h2>Удержание новых посетителей</h2>
 <table><tr><th>День</th><th>Вернулись</th><th>В группе</th><th>Доля</th></tr>${r.retention.map((v) => `<tr><td>D${v.offset}</td><td>${v.returned}</td><td>${v.eligible}</td><td>${percent(v.returned, v.eligible)}</td></tr>`).join("")}</table>
 <p>Повторное открытие ровно на указанный день после первого визита. В группе только те, у кого этот день уже закончился. Для D30 выберите 90 дней.</p></section>
 ${r.days > 1 ? `<section class="wide"><h2>Сколько дней заходили в сервис</h2>
 <table><thead><tr><th>Дней за период</th><th>Браузеров</th><th>Доля</th></tr></thead>
 <tbody>${r.activeDays.map((n,i)=>`<tr><td>${["1 день","2–3 дня","4 дня и больше"][i]}</td><td>${n}</td><td>${percent(n,r.visitors)}</td></tr>`).join("")}</tbody></table>
 <p>Учитываем разные календарные дни по Москве в выбранном периоде.</p></section>` : ""}
 <section class="wide"><h2>Клики по кнопкам</h2>${clicks(false)}
 <p>Доля посетителей, нажавших кнопку, среди тех, кто её видел. Столбец «Кликов» включает повторные нажатия.</p>
 <details><summary>Действия в примере</summary>${clicks(true)}</details></section>
 <section><h2>Источники первого визита</h2>
 ${r.sources.length ? `<table><tr><th>Источник</th><th>Пришли</th><th>Добавили точку</th></tr>${r.sources.map((s) => `<tr><td>${escape(s.source)}</td><td>${s.visitors}</td><td>${s.activated}</td></tr>`).join("")}</table>` : "<p>Пока нет визитов.</p>"}
 <p>Для ссылки в Threads добавьте <code>?utm_source=threads</code>. Показы публикации доступны в самой соцсети.</p></section>
 <section><h2>Выбор места и расчёты</h2>
 ${[
   ["Выбрали на карте, посетителей", r.mapUsers],
   ["Выбрали из поиска, посетителей", r.searchUsers],
   ["Расчёты с зоной", r.success],
   ["Без пересечения", r.empty],
   ["Ошибки расчёта", r.failed],
   ["Расчёты в примере", r.demoResults],
 ]
   .map(([l, n]) => `<div class="line"><span>${l}</span><b>${n}</b></div>`)
   .join("")}</section>
 </div><p>Посетитель — один браузер. Очистка данных браузера меняет идентификатор. Периоды считаются по Москве, включая сегодня. <a href="${url(r.days, r.threads)}&amp;format=json">Открыть сводку JSON</a></p>
 </main></body></html>`
  );
}

export function renderPhonePage({report:r,recent}:ReturnType<PhoneMonitor["snapshot"]>){
  const labels:Record<string,string>={
    open:"Открытие сервиса",point_map:"Выбор точки на карте",point_search:"Выбор адреса",
    place_added:"Точка добавлена",zone_shown:"Зона найдена",zone_empty:"Зоны не пересекаются",
    zone_error:"Ошибка расчёта",demo_zone:"Зона примера",
  };
  const time=(at:string|number)=>new Date(at).toLocaleTimeString("ru-RU",{timeZone:"Europe/Moscow"});
  const name=(key:string,target?:Action)=>key==="click" && target?actions[target]:labels[key]??"Действие";
  const clicks=r.targets.reduce((n,t)=>n+t.hits,0);
  return header.replace("</head>",'<meta http-equiv="refresh" content="5"></head>')+
  `<main><header><b>Fatera <i>Тест</i></b><a href="/admin">Обзор пилота</a><form method="post" action="/admin/logout"><button>Выйти</button></form></header>
  <h1>Проверка с телефона</h1>
  <p>Только тестовая Wi-Fi копия за последние два часа. Эти события не входят в основную сводку. Обновлено в ${time(r.asOf)} мск. Следующее обновление через 5 секунд.</p>
  ${r.truncated?'<p class="warn">Показаны только последние 5 000 событий.</p>':""}
  <section><div class="numbers">
  <div><span>Браузеры</span><b>${r.visitors}</b></div>
  <div><span>Открытия</span><b>${r.opens}</b></div>
  <div><span>Нажатия</span><b>${clicks}</b></div>
  <div><span>Добавили точку</span><b>${r.funnel[1]}</b></div>
  </div></section>
  <div class="grid"><section><h2>Последние действия</h2>
  ${recent.length?`<table><tr><th>МСК</th><th>Действие</th><th>Режим</th></tr>${recent.map(row=>
    `<tr><td>${time(row.at)}</td><td>${escape(name(row.name,row.target))}</td><td>${row.demo?"Пример":"Карта"}</td></tr>`).join("")}</table>`:"<p>Откройте тестовую ссылку на телефоне. Нажмите «Как это работает».</p>"}</section>
  <section><h2>Клики по кнопкам</h2>
  <table><tr><th>Кнопка</th><th>Видели</th><th>Нажали</th><th>Клики</th></tr>
  ${r.targets.map(t=>`<tr><td>${escape(actions[t.target])}${t.demo?" · пример":""}</td><td>${t.views}</td><td>${t.clicked}</td><td>${t.hits}</td></tr>`).join("")}</table>
  <p>«Видели» и «Нажали» учитывают уникальные браузеры. «Клики» включает повторные нажатия.</p></section></div></main></body></html>`;
}
