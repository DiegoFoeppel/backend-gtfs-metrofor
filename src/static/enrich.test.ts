import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStaticCities, buildStaticCitiesDetailed } from "./build.js";
import { applyReference, NEAREST_MAX_M, ROUTE_OVERRIDES } from "./enrich.js";
import { compareAll, formatReport, loadReferences, type CityReference, type ReferenceStation } from "./reference.js";
import type { City, StaticCityData, StaticStop } from "./types.js";

const stop = (id: string, name: string, lat: number, lon: number): StaticStop => ({
  stopId: id, stopCode: id, stopName: name, stopLat: lat, stopLon: lon,
});
const ref = (name: string, lat: number, lon: number): ReferenceStation => ({ name, lat, lon });

function cityData(city: City, routes: Record<string, StaticStop[]>): StaticCityData {
  const all = new Map<string, StaticStop>();
  for (const stops of Object.values(routes)) for (const s of stops) all.set(s.stopId, s);
  return {
    schemaVersion: 1, city, cityId: "2",
    feed: { version: "1", startDate: "2026-01-01", endDate: "2027-12-31" },
    services: [],
    routes: Object.keys(routes).map((routeId) => ({
      routeId, agencyId: "1", cityId: "2", routeShortName: null, routeLongName: `Linha ${routeId}`, routeDesc: "",
      routeType: 0, routeUrl: "", routeColor: "", routeTextColor: "", stopCount: routes[routeId].length,
    })),
    stops: [...all.values()],
    trips: Object.entries(routes).map(([routeId, stops]) => ({
      tripId: `t${routeId}`, routeId, directionId: 0, headsign: "x", serviceId: "1",
      stopTimes: stops.map((s) => [s.stopId, "08:00:00", "08:00:00"] as [string, string, string]),
    })),
  };
}

const wrap = (c: StaticCityData) =>
  ({ fortaleza: c, sobral: c, cariri: c }) as unknown as Record<City, StaticCityData>;
const refs = (stations: Record<string, ReferenceStation[]>): Partial<Record<City, CityReference>> => ({
  sobral: { stations: new Map(Object.entries(stations)), lines: new Map() },
});
const sobral = (c: StaticCityData) => ({ ...wrap(c), sobral: c }) as Record<City, StaticCityData>;

describe("applyReference", () => {
  it("troca a coordenada pela da referência, mesmo com a parada longe", () => {
    const data = cityData("sobral", { "4": [stop("1", "Novo Recanto", -3.0, -40.0), stop("2", "Junco", -3.01, -40.0)] });
    const { corrections } = applyReference(sobral(data), refs({ "4": [ref("Estação Novo Recanto", -3.05, -40.1), ref("Estação Junco", -3.01, -40.0)] }));
    expect(data.stops[0]).toMatchObject({ stopLat: -3.05, stopLon: -40.1 });
    expect(corrections.find((c) => c.stopId === "1")!.movedM).toBeGreaterThan(1000);
    expect(corrections.find((c) => c.stopId === "2")!.movedM).toBeLessThan(1);
  });

  it("corrige só a capitalização do nome, e só quando a referência está em caixa mista", () => {
    const data = cityData("sobral", {
      "4": [stop("1", "Cohab Iii", -3.0, -40.0), stop("2", "Antonio Vieira", -3.01, -40.0), stop("3", "Aracapé", -3.02, -40.0)],
    });
    applyReference(sobral(data), refs({ "4": [ref("Estação Cohab III", -3.0, -40.0), ref("Estação Antônio Vieira", -3.01, -40.0), ref("ARACAPÉ", -3.02, -40.0)] }));
    expect(data.stops.map((s) => s.stopName)).toEqual(["Cohab III", "Antônio Vieira", "Aracapé"]); // maiúsculas da referência não viram nome
  });

  it("o nome vem da referência mesmo quando o feed tem erro de grafia", () => {
    const data = cityData("sobral", { "5": [stop("1", "Boulevar Do Arco", -3.0, -40.0)] });
    const { corrections } = applyReference(sobral(data), refs({ "5": [ref("Estação Boulevard do Arco", -3.0001, -40.0)] }));
    expect(data.stops[0].stopName).toBe("Boulevard do Arco");
    expect(corrections[0]).toMatchObject({ by: "similar", renamed: true });
  });

  it("Fortaleza: converte MAIÚSCULAS para Título, com de/da/do em minúscula e acentos", () => {
    const data = cityData("sobral", { "4": [stop("1", "Sao Joao Do Tauape", -3.0, -40.0), stop("2", "Raquel De Queiroz", -3.01, -40.0)] });
    applyReference(sobral(data), refs({ "4": [ref("SÃO JOÃO DO TAUAPE", -3.0, -40.0), ref("RACHEL DE QUEIROZ", -3.01, -40.0)] }));
    expect(data.stops.map((s) => s.stopName)).toEqual(["São João do Tauape", "Rachel de Queiroz"]);
  });

  it("corrige erros de digitação da própria referência (NAME_OVERRIDES)", () => {
    const data = cityData("sobral", { "4": [stop("1", "Alto Da Brasilia", -3.0, -40.0), stop("2", "Pontes Vieira", -3.01, -40.0)] });
    applyReference(sobral(data), refs({ "4": [ref("Estação Alto da Brasil", -3.0, -40.0), ref("PONTES VIERA", -3.01, -40.0)] }));
    expect(data.stops.map((s) => s.stopName)).toEqual(["Alto da Brasília", "Pontes Vieira"]);
  });

  it("mantém o sufixo de desambiguação do feed, em maiúsculas", () => {
    const data = cityData("sobral", { "3": [stop("5", "Parangaba", -3.0, -40.0), stop("31", "Parangaba - Ne", -3.0005, -40.0)] });
    applyReference(sobral(data), refs({ "3": [ref("PARANGABA", -3.0, -40.0), ref("PARANGABA", -3.0005, -40.0)] }));
    expect(data.stops.map((s) => s.stopName).sort()).toEqual(["Parangaba", "Parangaba - NE"]);
  });

  it("casamento só por proximidade: aplica até o limite e avisa acima dele", () => {
    const near = cityData("sobral", { "4": [stop("1", "Conjunto Esperança", -3.0, -40.0)] });
    applyReference(sobral(near), refs({ "4": [ref("ESPERANÇA", -3.0016, -40.0)] })); // ~180 m
    expect(near.stops[0]).toMatchObject({ stopLat: -3.0016, stopName: "Esperança" });

    const far = cityData("sobral", { "4": [stop("1", "Conjunto Esperança", -3.0, -40.0)] });
    const { corrections, issues } = applyReference(sobral(far), refs({ "4": [ref("ESPERANÇA", -3.0 - (NEAREST_MAX_M + 200) / 111000, -40.0)] }));
    expect(far.stops[0]).toMatchObject({ stopLat: -3.0, stopName: "Conjunto Esperança" });
    expect(corrections).toEqual([]);
    expect(issues[0].message).toContain("só por proximidade");
  });

  it("parada em duas rotas: vale a primeira correção e a divergência é registrada", () => {
    const shared = stop("56", "Campo Dos Velhos", -3.0, -40.0);
    const data = cityData("sobral", { "4": [shared], "5": [shared] });
    const { corrections, issues } = applyReference(sobral(data), refs({
      "4": [ref("Estação Campo dos Velhos - INTEGRAÇÃO", -3.01, -40.0)],
      "5": [ref("Estação Campo dos Velhos", -3.02, -40.0)],
    }));
    expect(corrections).toHaveLength(1);
    expect(shared.stopLat).toBe(-3.01);
    expect(shared.stopName).toBe("Campo dos Velhos");
    expect(issues[0].message).toContain("já corrigida por outra rota");
  });

  it("cidade sem referência fica intacta", () => {
    const data = cityData("cariri", { "6": [stop("1", "Escola", -7.0, -39.0)] });
    const { corrections } = applyReference({ ...wrap(data), cariri: data }, {});
    expect(corrections).toEqual([]);
    expect(data.stops[0].stopLat).toBe(-7.0);
  });
});

describe("ROUTE_OVERRIDES", () => {
  it("a Linha Sul (rota 1) é metrô, como estava no banco", () => {
    expect(ROUTE_OVERRIDES["1"]).toEqual({ routeType: 1 });
  });
});

describe("buildStaticCities com referência", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "gtfs-enrich-"));
    const w = (f: string, t: string) => fs.writeFileSync(path.join(dir, f), t);
    w("feed_info.txt", "feed_start_date,feed_end_date,feed_version\n20260101,20271231,1.0\n");
    w("calendar.txt", "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n1,1,1,1,1,1,1,1,20260101,20271231\n");
    w("routes.txt", "route_id,route_long_name,route_type,agency_id\n1,Linha Sul,0,1\n4,Vlt Sobral - Linha Norte,0,1\n");
    w("stops.txt", "stop_id,stop_code,stop_name,stop_lat,stop_lon\n10,A,Zeta,-3.80,-38.58\n11,B,Alfa,-3.81,-38.58\n53,NRE,Novo Recanto,-3.6779,-40.3502\n54,CHIII,Cohab Iii,-3.6667,-40.3741\n");
    w("trips.txt", "trip_id,trip_headsign,direction_id,service_id,route_id\n1001, Alfa,0,1,1\n4001, Cohab Iii,0,1,4\n");
    w("stop_times.txt", "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n1001,08:00:00,08:00:00,10,1\n1001,08:05:00,08:05:00,11,2\n4001,08:00:00,08:00:00,53,1\n4001,08:09:00,08:09:00,54,2\n");
    // referência de Sobral (um arquivo só, como os do site)
    fs.writeFileSync(
      path.join(dir, "Linha Norte do VLT de Sobral.geojson"),
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          { type: "Feature", properties: { Name: "Estação Novo Recanto" }, geometry: { type: "Point", coordinates: [-40.3413, -3.6628] } },
          { type: "Feature", properties: { Name: "Estação Cohab III" }, geometry: { type: "Point", coordinates: [-40.3741, -3.6667] } },
        ],
      }),
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("sem referência sai o feed puro; com referência, as paradas são corrigidas", () => {
    const raw = buildStaticCities(dir);
    expect(raw.sobral.stops.find((s) => s.stopId === "53")).toMatchObject({ stopLat: -3.6779, stopLon: -40.3502 });
    expect(raw.sobral.stops.find((s) => s.stopId === "54")!.stopName).toBe("Cohab Iii");

    const { cities, corrections } = buildStaticCitiesDetailed(dir, { references: loadReferences(dir) });
    expect(cities.sobral.stops.find((s) => s.stopId === "53")).toMatchObject({ stopLat: -3.6628, stopLon: -40.3413 });
    expect(cities.sobral.stops.find((s) => s.stopId === "54")!.stopName).toBe("Cohab III");
    expect(corrections.map((c) => c.stopId).sort()).toEqual(["53", "54"]);
    expect(cities.fortaleza.stops.map((s) => s.stopName)).toEqual(["Alfa", "Zeta"]); // sem referência, intacta e ordenada
  });

  it("reordena as paradas depois de renomear", () => {
    const { cities } = buildStaticCitiesDetailed(dir, { references: loadReferences(dir) });
    expect(cities.sobral.stops.map((s) => s.stopName)).toEqual(["Cohab III", "Novo Recanto"]);
  });

  it("aplica os overrides de rota mesmo sem referência", () => {
    expect(buildStaticCities(dir).fortaleza.routes[0].routeType).toBe(1);
    expect(buildStaticCities(dir).sobral.routes[0].routeType).toBe(0);
  });

  it("o resultado corrigido passa no super check da referência", () => {
    const references = loadReferences(dir);
    const { cities } = buildStaticCitiesDetailed(dir, { references });
    const sobralOnly = compareAll(cities, { sobral: references.sobral });
    expect(formatReport(sobralOnly.filter((r) => r.city === "sobral")).problems).toBe(0);
  });
});

// com os arquivos reais: depois do enriquecimento, nada pode divergir da referência
const REAL_FEED = path.resolve("data/gtfs_metrofor");
const REAL_REF = path.resolve("data/reference");
describe.skipIf(!fs.existsSync(path.join(REAL_FEED, "stops.txt")) || !fs.existsSync(REAL_REF))("arquivos reais", () => {
  const references = loadReferences(REAL_REF);

  it("o resultado final não tem nenhuma divergência (nomes, posição, traçado e ordem)", () => {
    const { cities } = buildStaticCitiesDetailed(REAL_FEED, { references });
    const { text, problems } = formatReport(compareAll(cities, references));
    expect(problems, text).toBe(0);
  });

  it("nenhum aviso de correção ambígua", () => {
    expect(buildStaticCitiesDetailed(REAL_FEED, { references }).issues).toEqual([]);
  });
});
