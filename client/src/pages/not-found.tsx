export default function NotFound() {
  return <main className="grid min-h-screen place-items-center bg-[#091621] px-5 text-white">
    <div><p className="font-bold text-[#60edc0]">Fatera</p>
    <h1 className="mt-4 text-3xl font-semibold">Страница не найдена</h1>
    <p className="my-4 text-slate-300">Ошибка 404. Проверьте ссылку или откройте карту.</p>
    <a className="inline-block rounded-xl bg-[#60edc0] px-5 py-3 font-semibold text-slate-950" href="/">Вернуться на карту</a>
    </div>
  </main>;
}
