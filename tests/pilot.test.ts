import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

// No production databases, key, network providers or user locations.
for (const name of ["DATABASE_URL", "DATA_DIR", "ADMIN_TOKEN", "DGIS_API_KEY", "DGIS_ISOCHRONE_URL", "FATERA_LIVE_PILOT"]) {
  delete process.env[name];
}
const { registerRoutes } = await import("../server/routes");
const { nextWeekdayStartTime } = await import("../server/providers/dgis");
const { routingProvider } = await import("../server/providers");
const nativeFetch = globalThis.fetch;
let server: Server;
let url: string;
const userId = "pilot-test";
const point = {
  userId, type: "work", name: "Офис", address: "Тест",
  latitude: 55.75, longitude: 37.6, travelTimeMinutes: 40,
  transport: "driving", arrivalHour: 9,
};
let districtPolygon = "";
const calls: any[] = [];
const routes: any[] = [];
let throttle = 0;
let rejectAt = 0;
let width = 0.1;
before(async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  server = await registerRoutes(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    if (target.host === "catalog.api.2gis.com") {
      districtPolygon = target.searchParams.get("polygon") ?? "";
      return Response.json({ result: { items: [{ name: "Тест", point: {lat: 55, lon: 37} }] } });
    }
    const body = JSON.parse(String(init?.body));
    if (!target.pathname.includes("isochrone")) {
      routes.push(body);
      if (throttle > 0) {
        throttle--;
        return new Response(null, {status:429});
      }
    }
    if (target.pathname.includes("public_transport")) return Response.json([{total_duration: 1200}]);
    if (target.pathname.includes("/routing/")) return Response.json({result: [{total_duration: 2401}]});
    assert.equal(target.pathname, "/isochrone/2.0.0");
    calls.push(body);
    const x = body.start.lon;
    if (rejectAt === x) return new Response("denied", { status: 403 });
    return Response.json({isochrones: [{geometry:
      `POLYGON((${x} 55,${x+width} 55,${x+width} 56,${x} 56,${x} 55))`}]});
  };
});
after(() => {
  globalThis.fetch = nativeFetch;
  server?.close();
});

const sessions = new Map<string,string>();
async function request(path: string, method = "GET", data?: object, status = 200) {
  // Fixture labels select independent cookie jars. No map identifier goes on the wire.
  const label = (data as any)?.userId ?? new URL(path,url).searchParams.get("userId") ?? userId;
  if (!sessions.has(label)) {
    const seed = await nativeFetch(url + "/api/attraction-points");
    assert.equal(seed.status,200);
    sessions.set(label,seed.headers.get("set-cookie")!.split(";")[0]);
  }
  if(path!=="events" && typeof label==="string" && [userId,"other"].includes(label)){
    path=path.replace(/\?userId=[^&]+/,"");
    if(data && (data as any).userId) {
      const {userId:unused,...rest}=data as any;
      data=rest;
    }
  }
  const res = await nativeFetch(url + "/api/" + path, {
    method, headers: {"Content-Type":"application/json", cookie:sessions.get(label)!},
    body: data ? JSON.stringify(data) : undefined,
  });
  assert.equal(res.status, status, path);
  return status === 204 ? null : res.json();
}
const add = (extra = {}) => request("attraction-points", "POST", {...point, ...extra}, 201);
const reset = () => request("reset", "POST", {userId}, 204);
const calculate = () => request("zones/calculate", "POST", {userId});

test("Будний день, граница суток МСК и выезд за 40 минут до 9:00", () => {
  assert.equal(nextWeekdayStartTime(9,2400,new Date("2026-12-25T10:00:00Z")), "2026-12-28T05:20:00Z");
  assert.equal(nextWeekdayStartTime(9,2400,new Date("2026-12-23T22:00:00Z")), "2026-12-25T05:20:00Z");
});
test("Пустой список, валидация, добавление, правка, удаление и сброс", async () => {
  await request("zones/calculate","POST",{userId},400);
  await request("attraction-points","POST",{...point, travelTimeMinutes:61},400);
  await request("attraction-points","POST",{...point,longitude:181},400);
  const a = await add({longitude:131.9});
  assert.equal((await request("attraction-points?userId=pilot-test")).length,1);
  const path = "attraction-points/" + a.id;
  await request(path, "PATCH", {userId,latitude:100},400);
  await request(path, "PATCH", {userId:"other",type:"study"},404);
  const edited = await request(path,"PATCH",{userId,travelTimeMinutes:60});
  assert.equal(edited.transport,"driving");
  assert.equal(edited.travelTimeMinutes,60);
  await request(path+"?userId=other","DELETE",undefined,404);
  await request(path+"?userId=pilot-test","DELETE",undefined,204);
  await add();
  await reset();
  assert.deepEqual(await request("attraction-points?userId=pilot-test"),[]);
});
test("Без ключа видны круги, между разными городами пересечения нет",async () => {
  await add();
  const first = await calculate();
  assert.equal(first.mode,"circle");
  assert.ok(first.zones.length);
  await add({latitude:59.94,longitude:30.3});
  assert.deepEqual((await calculate()).zones,[]);
  await reset();
});
test("К месту, а не от него. Пересечение, разрыв, частичный отказ и восстановление",async () => {
  process.env.DGIS_API_KEY = "stub";
  await add();
  await add({longitude:37.65,transport:"public_transport"});
  const result = await calculate();
  assert.equal(result.mode,"isochrone");
  assert.equal(result.isochrones.length,2);
  assert.ok(result.optimalArea);
  assert.equal(Math.min(...result.optimalArea.coordinates[0][0].map((p:number[])=>p[0])),37.65);
  assert.deepEqual(calls.map(c=>c.reverse),[true,true]);
  assert.deepEqual(calls[0].durations,[2400]);
  assert.equal(calls[0].start.lon,37.6);
  assert.equal(calls[0].start_time.slice(-9),"05:20:00Z");
  width = 0.01;
  assert.equal((await calculate()).optimalArea,null);
  rejectAt = 37.65;
  const failed = await request("zones/calculate","POST",{},503);
  assert.equal(failed.mode,undefined);
  rejectAt = 0;
  assert.equal((await calculate()).mode,"isochrone");
  await reset();
});
test("Объединяются только одновременные запросы, готовые ответы не хранятся",async () => {
  process.env.DGIS_API_KEY = "stub";
  const req = {lat:55,lng:37,durationSec:1800,arrivalHour:9,transport:"walking" as const};
  const start = calls.length;
  await Promise.all([routingProvider.isochrone(req),routingProvider.isochrone(req)]);
  assert.equal(calls.length-start,1);
  await routingProvider.isochrone(req);
  assert.equal(calls.length-start,2);
});
test("Адрес жилья, превышение лимита на секунду и поиск", async()=>{
  process.env.DGIS_API_KEY = "stub";
  await add();
  await add({transport:"public_transport"});
  await request("check-address","POST",{userId,lat:91,lng:37},400);
  const {results} = await request("check-address","POST",{userId,lat:55,lng:37});
  assert.deepEqual(results.map((r:any)=>r.withinLimit),[false,true]);
  assert.equal((await request("geocode/search","POST",{q:"test"}))[0].displayName,"Тест");
  assert.equal((await request("geocode/reverse","POST",{lat:55,lng:37})).latitude,55);
  await reset();
});
test("Отзывы, события и закрытые служебные страницы",async()=>{
  const {id} = await request("feedback","POST",{userId,rating:"like"},201);
  await request("feedback/"+id,"PATCH",{userId,comment:"Спасибо"},204);
  await request("events","POST",{userId,name:"zone_shown"},204);
  for (const path of ["feedback","stats","diag"]) await request(path,"GET",undefined,404);
});

test("Локальный пилот принимает только валидный пример, не меняет личные точки и не подменяет изохроны кругами", async (t) => {
  const previous = process.env.NODE_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    delete process.env.FATERA_LIVE_PILOT;
    delete process.env.DGIS_API_KEY;
    rejectAt = 0;
  });
  const { address, userId: unused, ...sample } = point;
  const examplePoints = [
    { ...sample, id: -1 },
    { ...sample, id: -2, longitude: 37.605, transport: "public_transport" },
  ];
  const path = "zones/calculate";
  await request(path, "POST", { examplePoints }, 400);
  process.env.FATERA_LIVE_PILOT = "1";
  process.env.NODE_ENV = "development";
  delete process.env.DGIS_API_KEY;
  assert.deepEqual(await request("pilot/capabilities"), { livePilot: true, routing: false });
  const missing = await request(path, "POST", { examplePoints }, 503);
  assert.equal(missing.zones, undefined);
  process.env.DGIS_API_KEY = "stub";
  assert.deepEqual(await request("pilot/capabilities"), { livePilot: true, routing: true });
  const first = calls.length;
  for (const invalid of [[], [examplePoints[0], examplePoints[0]], [{ ...sample, id: 1 }],
    [{ ...sample, id: -1, latitude: 120 }], [{ ...sample, id: -1, travelTimeMinutes: 61 }],
    Array.from({ length: 21 }, (_, i) => ({ ...sample, id: -i - 1 }))]) {
    await request(path, "POST", { examplePoints: invalid }, 400);
  }
  assert.equal(calls.length, first);
  const saved = await add({ longitude: 37.7 });
  const zone = await request(path, "POST", { examplePoints });
  assert.equal(zone.mode, "isochrone");
  assert.deepEqual(zone.isochrones.map((item: any) => item.pointId), [-1, -2]);
  assert.equal(calls.length - first, 2);
  assert.ok(zone.optimalArea);
  const check = await request("check-address", "POST", { examplePoints, lat: 55, lng: 37 });
  assert.deepEqual(check.results.map((item: any) => item.pointId), [-1, -2]);
  rejectAt = 37.605;
  const partial = await request(path, "POST", { examplePoints }, 502);
  assert.deepEqual(partial.failedTransports, ["public_transport"]);
  assert.equal(partial.zones, undefined);
  assert.equal((await calculate()).isochrones[0].pointId, saved.id);
  rejectAt = 37.7;
  await request(path, "POST", { userId }, 502);
  await reset();
});

test("Изохроны и маршруты совпадают по дате, направлению, транспорту и моменту выезда", async () => {
  process.env.DGIS_API_KEY = "stub";
  await add();
  await add({longitude:37.65,transport:"public_transport",arrivalHour:0});
  await add({longitude:37.66,transport:"walking"});
  const start = calls.length;
  const first = routes.length;
  const zone = await calculate();
  const inputs = {userId, lat:55, lng:37, journeyKey:zone.journeyKey, serviceDay:zone.serviceDay};
  const check = await request("check-address","POST",inputs);
  assert.equal(check.results.length,3);
  assert.equal(check.journeyKey,zone.journeyKey);
  assert.equal(check.serviceDay,zone.serviceDay);
  for (const [i,row] of check.results.entries()) {
    const contour = calls[start+i], route = routes[first+i];
    assert.equal(contour.reverse,true);
    assert.equal(contour.detailing,1);
    assert.equal(contour.start_time,row.departure);
    assert.equal(Date.parse(contour.start_time)/1000,route.utc ?? route.start_time);
    if (contour.transport === "public_transport") {
      assert.deepEqual(contour.public_transport_types,route.transport);
      assert.deepEqual(contour.start,route.target.point);
      assert.deepEqual(route.source.point,{lat:55,lon:37});
      assert.equal(Date.parse(row.departure),Date.parse(zone.serviceDay+"T00:00:00+03:00")-2400000);
    } else {
      assert.equal(route.transport,contour.transport);
      assert.equal(route.traffic_mode,"statistics");
      assert.deepEqual(route.points[1],{...contour.start,type:"stop"});
      assert.deepEqual(route.points[0],{lat:55,lon:37,type:"stop"});
    }
  }
  await reset();
});
test("Старая вкладка не перезаписывает правки и не смешивает разные расчёты", async () => {
  process.env.DGIS_API_KEY = "stub";
  const a = await add();
  const path = "attraction-points/"+a.id;
  const {journeyKey, serviceDay} = await calculate();
  const body = {userId,lat:55,lng:37,journeyKey,serviceDay};
  await request(path,"PATCH",{userId,travelTimeMinutes:15,previous:{travelTimeMinutes:40}});
  await request(path,"PATCH",{userId,travelTimeMinutes:30,previous:{travelTimeMinutes:40}},409);
  const updated = await request(path,"PATCH",{userId,name:"Учёба",previous:{name:a.name}});
  assert.equal(updated.travelTimeMinutes,15);
  const start = calls.length+routes.length;
  await request("zones/calculate","POST",body,409);
  await request("check-address","POST",body,409);
  await request("check-address","POST",{userId,lat:55,lng:37,serviceDay:"2020-01-01"},409);
  assert.equal(calls.length+routes.length,start);
  await reset();
});
test("429 даёт неизвестное время, а локальный пилот повторяет запрос один раз", async (t) => {
  process.env.DGIS_API_KEY = "stub";
  t.after(() => { delete process.env.FATERA_LIVE_PILOT; throttle=0; });
  await add();
  await add({transport:"public_transport"});
  const body = {userId,lat:55,lng:37};
  throttle=1;
  const partial = await request("check-address","POST",body);
  assert.deepEqual(partial.results.map((r:any)=>r.withinLimit),[null,true]);
  assert.equal(partial.results[0].minutes,null);
  assert.equal(partial.results[0].limited,true);
  assert.equal(partial.results[1].limited,undefined);
  const retry = { ...body, journeyKey:partial.journeyKey, serviceDay:partial.serviceDay };
  const id = partial.results[0].pointId;
  const before = routes.length;
  for (const invalid of [[],[id,id],[-999],["wrong"]]) {
    await request("check-address","POST",{...retry,retryPointIds:invalid},400);
  }
  const retried = await request("check-address","POST",{...retry,retryPointIds:[id]});
  assert.equal(retried.journeyKey,partial.journeyKey);
  assert.deepEqual(retried.results.map((r:any)=>r.pointId),[id]);
  assert.equal(routes.length-before,1);
  process.env.FATERA_LIVE_PILOT = "1";
  throttle=1;
  const first = routes.length;
  const recovered = await request("check-address","POST",body);
  assert.deepEqual(recovered.results.map((r:any)=>r.withinLimit),[false,true]);
  assert.equal(routes.length-first,3);
  assert.deepEqual(routes[first],routes[first+2]);
  await reset();
});

test("Обязательный сеанс браузера и сброс с зависимыми зонами",async()=>{
  assert.equal((await nativeFetch(url+"/api/zones")).status,401);
  for(const path of ["reset","zones/calculate","check-address"]){
    for(const userId of [{},["x"]," ","x".repeat(65)])await request(path,"POST",{userId},400);
  }
  const {storage}=await import("../server/storage-instance");
  const a=await add({name:"Работа"});
  const edited=await request("attraction-points/"+a.id,"PATCH",{userId,type:"study"});
  assert.equal(edited.name,"Учёба");
  const custom=await request("attraction-points/"+a.id,"PATCH",{userId,type:"hobby",name:"Танцы"});
  assert.equal(custom.name,"Танцы");
  const ownerId=(await storage.getAttractionPoint(a.id))!.userId;
  await storage.createZone({userId:ownerId,pointId:a.id,centerLatitude:55,centerLongitude:37,radiusMeters:5,zoneType:"ideal"});
  await reset();
  assert.deepEqual(await storage.getZones(ownerId),[]);
  assert.deepEqual(await storage.getAttractionPoints(ownerId),[]);
});

test("Отзывы принимают только ожидаемые поля и безопасно отображают старые записи",async t=>{
  const token="test-admin-".repeat(4);
  process.env.ADMIN_TOKEN=token;
  t.after(()=>{delete process.env.ADMIN_TOKEN});
  const sample={userId,rating:"like"};
  for(const invalid of [{userId:1},{userId:{}},{context:{places:{}}},{context:{districts:[false]}},
    {context:{places:[{type:{}}]}},{context:{places:[{limitMinutes:"<i>"}]}},{context:{places:[{arrivalHour:"<i>"}]}}]){
    await request("feedback","POST",{...sample,...invalid},400);
  }
  const {id}=await request("feedback","POST",{...sample,context:{places:[{type:"<em>",limitMinutes:20,arrivalHour:9}],districts:["<test>"]}},201);
  await request("feedback/"+id,"PATCH",{userId,comment:"<hello> & текст"},204);
  const {renderFeedbackPage}=await import("../server/feedback-page");
  const old=renderFeedbackPage([{id,createdAt:new Date(),rating:"like",userId:7 as any,comment:null,
    context:JSON.stringify({places:[{limitMinutes:"<i>",arrivalHour:"<b>bad"}]})}]);
  assert.ok(!old.includes("<i>")&&!old.includes("<b>bad"));
  const res=await nativeFetch(url+"/api/feedback",{headers:{Authorization:"Bearer "+token}});
  const html=await res.text();
  assert.equal(res.status,200);
  for(const word of ["&lt;em&gt;","&lt;test&gt;","&lt;hello&gt; &amp; текст","20 мин","09:00"])assert.ok(html.includes(word),word);
  assert.ok(!html.includes(token));
  assert.equal((await nativeFetch(url+"/api/feedback?token="+token)).status,404);
});

test("Закрытая статистика, выход, запрет сброса и резервная сводка при сбое",async t=>{
  const token="fixture-login-test-".repeat(2);
  process.env.ADMIN_TOKEN=token;
  t.after(()=>{delete process.env.ADMIN_TOKEN;});
  const login=(candidate:string,origin=url)=>nativeFetch(url+"/admin/login",{method:"POST",redirect:"manual",
    headers:{"content-type":"application/json",Origin:origin},body:JSON.stringify({token:candidate})});
  assert.equal((await login(token,"https://other.invalid")).status,403);
  assert.equal((await login("incorrect")).status,401);
  assert.equal((await nativeFetch(url+"/api/stats?token="+token)).status,404);
  assert.equal((await nativeFetch(url+"/api/stats/reset",{method:"POST"})).status,404);
  const res=await login(token);
  assert.equal(res.status,303);
  const header=res.headers.get("set-cookie")!;
  assert.match(header,/HttpOnly/);
  assert.match(header,/SameSite=Strict/);
  const cookie=header.split(";")[0];
  const get=(path:string)=>nativeFetch(url+path,{headers:{cookie}});
  const page=await get("/admin");
  assert.match(page.headers.get("cache-control")!,/no-store/);
  assert.match(page.headers.get("content-security-policy")!,/default-src 'none'/);
  const html=await page.text();
  assert.ok(html.includes("Обзор пилота")&&!html.includes(token)&&!html.includes("?token="));
  const {storage}=await import("../server/storage-instance");
  const real=Date.now();
  t.mock.method(Date,"now",()=>real+20000);
  t.mock.method(storage,"report",async()=>{throw Error("unavailable")});
  assert.equal((await (await get("/api/stats?format=json")).json()).stale,true);
  assert.equal((await get("/api/stats?days=90")).status,503);
  assert.equal((await get("/api/diag")).status,404);
  await nativeFetch(url+"/admin/logout",{method:"POST",headers:{cookie},redirect:"manual"});
  assert.equal((await get("/api/stats")).status,404);
});

test("Запись без ожидания таймера, повторное открытие и защита повреждённого файла",async t=>{
  const {FileStorage}=await import("../server/file-storage");
  const fs=await import("node:fs/promises");
  const dir=await fs.mkdtemp((await import("node:os")).tmpdir()+"/fatera-save-");
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  const file=dir+"/state.json";
  const store=new FileStorage(file);
  await store.createAttractionPoint(point);
  const pending=store.save();
  await store.createFeedback({userId,rating:"like"});
  await Promise.all([pending,store.save()]);
  const copy=new FileStorage(file);
  assert.equal((await copy.getAttractionPoints(userId)).length,1);
  assert.equal((await copy.listFeedback(10)).length,1);
  await fs.writeFile(file,"invalid");
  const broken=new FileStorage(file);
  await assert.rejects(broken.save());
  assert.equal(await fs.readFile(file,"utf8"),"invalid");
});

test("Источник обложки определяется только безопасным доменом",async()=>{
  const {imageOrigin}=await import("../server/static");
  assert.equal(imageOrigin('bad"host',true,""),"");
  assert.equal(imageOrigin("127.0.0.1:5000",false,""),"http://127.0.0.1:5000");
  assert.equal(imageOrigin("untrusted.test",true,"https://example.org/a"),"https://example.org");
});

test("Для районов выбирается наибольшая площадь даже при меньшем числе вершин",async t=>{
  process.env.DGIS_API_KEY="test";
  t.after(()=>{delete process.env.DGIS_API_KEY;});
  const {dgisProvider}=await import("../server/providers/dgis");
  await dgisProvider.districtsInPolygon!({type:"MultiPolygon",coordinates:[
    [[[1,1],[1.1,1],[1.2,1.1],[1.1,1.2],[1,1.2],[1,1]]],
    [[[37,55],[38,55],[38,56],[37,56],[37,55]]]
  ]});
  assert.match(districtPolygon,/37\.000000 55\.000000/);
});

test("Два профиля. Знание владельца и номера точки не даёт прав на карту или отзыв", async () => {
  await reset();
  const a = await add();
  const { storage } = await import("../server/storage-instance");
  const realOwner = (await storage.getAttractionPoint(a.id))!.userId;
  assert.ok(!("userId" in a));
  assert.deepEqual(await request("attraction-points?userId=other"), []);
  const other = sessions.get("other")!;
  const second = async (path:string,method="GET",body?:object,cookie=other) =>
    nativeFetch(url+"/api/"+path,{method,headers:{"Content-Type":"application/json",cookie},
      body:body ? JSON.stringify(body):undefined});
  assert.equal((await second("attraction-points?userId="+realOwner)).status,400);
  const target="attraction-points/"+a.id;
  assert.equal((await second(target,"PATCH",{userId:realOwner,name:"Другой"})).status,400);
  assert.equal((await second(target,"PATCH",{name:"Другой"})).status,404);
  assert.equal((await second(target,"DELETE")).status,404);
  assert.equal((await second("zones/calculate","POST",{})).status,400);
  assert.equal((await second("reset","POST",{})).status,204);
  assert.equal((await second("reset","POST",{},other.slice(0,-2)+"XX")).status,401);
  assert.equal((await second("reset","POST",{},"")).status,401);
  const {id} = await request("feedback","POST",{rating:"like"},201);
  assert.equal((await second("feedback/"+id,"PATCH",{comment:"Другой"})).status,404);
  assert.deepEqual(await request("attraction-points"),[a]);
  await reset();
});

test("Январские каникулы и выходные не входят в прогноз",async()=>{
  const { nextServiceDay }=await import("../shared/journey");
  assert.equal(nextServiceDay(new Date("2026-12-31T12:00:00Z")),"2027-01-11");
});

test("Исчерпанный бюджет прерывает расчёт до отправки и не мешает чтению карты",async t=>{
  process.env.DGIS_API_KEY="fixture";
  process.env.DGIS_LIMIT_ISOCHRONE="0";
  t.after(()=>{delete process.env.DGIS_LIMIT_ISOCHRONE;delete process.env.DGIS_API_KEY;});
  await add();
  const before=calls.length;
  await request("zones/calculate","POST",{},429);
  assert.equal(calls.length,before);
  assert.equal((await request("attraction-points")).length,1);
  await reset();
});