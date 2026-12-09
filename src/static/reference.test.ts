import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStaticCities } from "./build.js";
import {
  checkAgainstLine,
  cleanStationName,
  compareAll,
  compareStations,
  distanceMeters,
  editDistance,
  formatReport,
  fortalezaStationRoutes,
  loadReferences,
  normalizeName,
  projectOnLine,
  type LonLat,
  type ReferenceStation,
} from "./reference.js";
import type { StaticCityData, StaticStop } from "./types.js";

const stop = (id: string, name: string, lat: number, lon: number): StaticStop => ({
  stopId: id,
  stopCode: id,
  stopName: name,
  stopLat: lat,
  stopLon: lon,
});
const ref = (name: string, lat: number, lon: number): ReferenceStation => ({ name, lat, lon });

// ~0.001 grau de latitude = ~111 m
function city(stops: StaticStop[], routeId = "4", direction = 0): StaticCityData {
  return {
    schemaVersion: 1,
    city: "sobral",
    cityId: "2",
    feed: { version: "1", startDate: "2026-01-01", endDate: "2027-12-31" },
    services: [],
    routes: [
      {
        routeId, agencyId: "1", cityId: "2", routeShortName: null, routeLongName: "Linha", routeDesc: "",
        routeType: 0, routeUrl: "", routeColor: "", routeTextColor: "", stopCount: stops.length,
      },
    ],
    stops,
    trips: [
      {
        tripId: "t", routeId, directionId: direction, headsign: "x", serviceId: "1",
        stopTimes: stops.map((s) => [s.stopId, "08:00:00", "08:00:00"] as [string, string, string]),
      },
    ],
  };
}

describe("nomes", () => {
  it("normalizeName tira acento, 'Estação' e 'INTEGRAÇÃO'", () => {
    expect(normalizeName("Estação Campo dos Velhos - INTEGRAÇÃO")).toBe("campo dos velhos");
    expect(normalizeName("Antônio Vieira")).toBe("antonio vieira");
    expect(normalizeName("Cohab Ii")).toBe("cohab ii");
  });
  it("cleanStationName só tira o prefixo e o sufixo", () => {
    expect(cleanStationName("Estação Campo dos Velhos - INTEGRAÇÃO")).toBe("Campo dos Velhos");
    expect(cleanStationName("Estação Cohab III")).toBe("Cohab III");
    expect(cleanStationName("ARACAPÉ")).toBe("ARACAPÉ");
  });
  it("editDistance e distanceMeters", () => {
    expect(editDistance("boulevar do arco", "boulevard do arco")).toBe(1);
    expect(editDistance("", "abc")).toBe(3);
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0.001, lon: 0 })).toBeCloseTo(111, 0);
  });
});

describe("fortalezaStationRoutes", () => {
  it("mapeia a coluna 'linha' para rotas do feed", () => {
    expect(fortalezaStationRoutes("SUL")).toEqual(["1"]);
    expect(fortalezaStationRoutes("OESTE")).toEqual(["2"]);
    expect(fortalezaStationRoutes("NORDESTE")).toEqual(["3"]);
    expect(fortalezaStationRoutes("RAMAL AEROPORTO")).toEqual(["7"]);
    expect(fortalezaStationRoutes("NORDESTE / RAMAL AEROPORT")).toEqual(["3", "7"]);
    expect(fortalezaStationRoutes("OUTRA")).toEqual([]);
  });
});

describe("compareStations", () => {
  it("tudo no lugar: sem divergências; acento e maiúscula não contam", () => {
    const stops = [stop("1", "Antonio Vieira", -3.0, -40.0), stop("2", "Junco", -3.01, -40.0)];
    const r = compareStations(stops, [ref("Estação Antônio Vieira", -3.0, -40.0), ref("Estação Junco", -3.01, -40.0)]);
    expect(r.matches.every((m) => m.sameName && m.by === "name" && m.distanceM! < 1)).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.extra).toEqual([]);
  });

  it("casa por nome mesmo com a parada longe e reporta a distância", () => {
    const stops = [stop("1", "Grendene", -3.0, -40.0), stop("2", "Junco", -3.01, -40.0)];
    const r = compareStations(stops, [ref("Estação Grendene", -3.01, -40.0), ref("Estação Junco", -3.01, -40.0)]);
    expect(r.matches[0].stop?.stopId).toBe("1");
    expect(Math.round(r.matches[0].distanceM!)).toBeGreaterThan(1000);
    expect(r.missing).toEqual([r.matches[0].reference]);
  });

  it("nome quase igual casa como 'similar'; sem nome parecido usa a mais próxima", () => {
    const stops = [stop("1", "Boulevar Do Arco", -3.0, -40.0), stop("2", "Xyz", -3.05, -40.0)];
    const r = compareStations(stops, [ref("Estação Boulevard do Arco", -3.0, -40.0), ref("Outro Nome", -3.05, -40.0)]);
    expect(r.matches[0]).toMatchObject({ by: "similar", sameName: false });
    expect(r.matches[1]).toMatchObject({ by: "nearest", sameName: false });
    expect(r.matches[1].stop?.stopId).toBe("2");
  });

  it("estação sem parada e parada sem estação são divergências", () => {
    const solo = compareStations([stop("1", "Junco", -3.0, -40.0)], [ref("Junco", -3.0, -40.0), ref("Fantasma", -3.9, -40.0)]);
    expect(solo.matches[1].stop).toBeNull();
    expect(solo.missing.map((m) => m.name)).toEqual(["Fantasma"]);

    const extra = compareStations([stop("1", "Junco", -3.0, -40.0), stop("2", "Sobra", -3.5, -40.0)], [ref("Junco", -3.0, -40.0)]);
    expect(extra.extra.map((s) => s.stopId)).toEqual(["2"]);
  });

  it("parada compartilhada com outra linha da cidade não é sobra", () => {
    const r = compareStations(
      [stop("1", "Junco", -3.0, -40.0), stop("2", "Campo Dos Velhos", -3.1, -40.0)],
      [ref("Estação Junco", -3.0, -40.0)],
      [ref("Estação Campo dos Velhos - INTEGRAÇÃO", -3.1, -40.0)],
    );
    expect(r.extra).toEqual([]);
  });
});

describe("linhas", () => {
  // linha reta leste-oeste: ~111 m a cada 0.001 grau de longitude perto do equador
  const line: LonLat[] = [[-40.0, 0], [-40.01, 0], [-40.02, 0], [-40.03, 0]];

  it("projectOnLine mede distância e posição ao longo da linha", () => {
    const p = projectOnLine([-40.01, 0.0005], line);
    expect(p.distanceM).toBeCloseTo(55.6, 0);
    expect(p.alongM).toBeCloseTo(1112, -1);
  });

  it("paradas sobre a linha e em ordem: sem problemas", () => {
    const stops = [stop("a", "A", 0, -40.0), stop("b", "B", 0.0003, -40.01), stop("c", "C", 0, -40.03)];
    expect(checkAgainstLine(city(stops), "4", line)).toEqual([]);
  });

  it("parada longe da linha", () => {
    const stops = [stop("a", "A", 0, -40.0), stop("b", "B", 0.003, -40.01), stop("c", "C", 0, -40.03)];
    const issues = checkAgainstLine(city(stops), "4", line);
    expect(issues.map((i) => [i.stop.stopId, i.kind])).toEqual([["b", "far"]]);
  });

  it("parada fora de ordem ao longo da linha", () => {
    const stops = [stop("a", "A", 0, -40.0), stop("c", "C", 0, -40.03), stop("b", "B", 0, -40.01)];
    const issues = checkAgainstLine(city(stops), "4", line);
    expect(issues.map((i) => [i.stop.stopId, i.kind])).toEqual([["b", "order"]]);
  });

  it("aceita o sentido inverso (linha desenhada ao contrário)", () => {
    const stops = [stop("c", "C", 0, -40.03), stop("b", "B", 0, -40.01), stop("a", "A", 0, -40.0)];
    expect(checkAgainstLine(city(stops), "4", line)).toEqual([]);
  });

  it("rota sem viagem no sentido 0 não gera problema", () => {
    const stops = [stop("a", "A", 0, -40.0), stop("b", "B", 0, -40.01)];
    expect(checkAgainstLine(city(stops, "4", 1), "4", line)).toEqual([]);
  });
});

describe("loadReferences", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ref-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (file: string, features: unknown[]) =>
    fs.writeFileSync(path.join(dir, file), JSON.stringify({ type: "FeatureCollection", features }));
  const point = (props: object, lon: number, lat: number) => ({
    type: "Feature", properties: props, geometry: { type: "Point", coordinates: [lon, lat, 0] },
  });

  it("lê estações (lon, lat) e a linha de um arquivo de Sobral", () => {
    write("Linha Norte do VLT de Sobral.geojson", [
      point({ Name: "Estação A" }, -40.1, -3.2),
      { type: "Feature", properties: { Name: "Linha" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } },
    ]);
    const r = loadReferences(dir).sobral!;
    expect(r.stations.get("4")).toEqual([{ name: "Estação A", lat: -3.2, lon: -40.1 }]);
    expect(r.lines.get("4")).toEqual([[0, 0], [1, 1]]);
  });

  it("reconhece os arquivos de Fortaleza mesmo com outro número no nome e distribui estações por linha", () => {
    write("Estações_de_Metro_E_VLT (9).geojson", [
      point({ estao: "PARANGABA", linha: "SUL" }, -38.56, -3.77),
      point({ estao: "EXPEDICIONÁRIOS", linha: "NORDESTE / RAMAL AEROPORT" }, -38.54, -3.77),
    ]);
    write("Linhas_de_Metrô_e_VLT (12).geojson", [
      { type: "Feature", properties: { id_linha: 4 }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [1, 1], [2, 2]]] } },
      { type: "Feature", properties: { id_linha: 99 }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [1, 1]]] } },
    ]);
    const r = loadReferences(dir).fortaleza!;
    expect(r.stations.get("1")!.map((s) => s.name)).toEqual(["PARANGABA"]);
    expect(r.stations.get("3")!.map((s) => s.name)).toEqual(["EXPEDICIONÁRIOS"]);
    expect(r.stations.get("7")!.map((s) => s.name)).toEqual(["EXPEDICIONÁRIOS"]);
    expect(r.lines.get("7")).toHaveLength(3); // id_linha 4 → rota 7; id 99 é ignorado
    expect([...r.lines.keys()]).toEqual(["7"]);
  });

  it("aceita MultiLineString com coordenadas de LineString (profundidade 2)", () => {
    write("VLT do Cariri.geojson", [
      { type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: [[0, 0], [1, 1]] } },
    ]);
    expect(loadReferences(dir).cariri!.lines.get("6")).toEqual([[0, 0], [1, 1]]);
  });

  it("ignora arquivos desconhecidos e pasta inexistente", () => {
    write("qualquer.geojson", [point({ Name: "x" }, 0, 0)]);
    expect(loadReferences(dir)).toEqual({});
    expect(loadReferences(path.join(dir, "nao-existe"))).toEqual({});
  });
});

describe("compareAll / formatReport", () => {
  it("monta o relatório por rota e conta os problemas", () => {
    const data = city([stop("1", "Junco", -3.0, -40.0), stop("2", "Cohab Iii", -3.01, -40.0)]);
    const cities = { sobral: data, fortaleza: { ...data, city: "fortaleza" }, cariri: { ...data, city: "cariri" } } as unknown as Record<"fortaleza" | "sobral" | "cariri", StaticCityData>;
    const references = {
      sobral: {
        stations: new Map([["4", [ref("Estação Junco", -3.0, -40.0), ref("Estação Cohab III", -3.2, -40.0)]]]),
        lines: new Map<string, LonLat[]>(),
      },
    };
    const reports = compareAll(cities, references);
    const sobral = reports.find((r) => r.city === "sobral")!;
    expect(sobral.stations!.matches).toHaveLength(2);
    expect(sobral.lineIssues).toBeNull();
    expect(reports.find((r) => r.city === "cariri")!.stations).toBeNull();

    const { text, problems } = formatReport(reports);
    expect(problems).toBe(1); // Cohab III a ~22 km
    expect(text).toContain("[ERRO] Estação Cohab III");
    expect(text).toContain("[ok  ] Estação Junco");
    expect(text).toContain("(sem estações de referência)");
  });
});

const REAL_FEED = path.resolve("data/gtfs_metrofor");
const REAL_REF = path.resolve("data/reference");
describe.skipIf(!fs.existsSync(path.join(REAL_FEED, "stops.txt")) || !fs.existsSync(REAL_REF))("arquivos reais", () => {
  const references = loadReferences(REAL_REF);

  it("há referência de estações e traçado para as 7 rotas", () => {
    const reports = compareAll(buildStaticCities(REAL_FEED), references);
    expect(reports).toHaveLength(7);
    for (const r of reports) {
      expect(r.stations, `estações da rota ${r.routeId}`).not.toBeNull();
      expect(r.lineIssues, `traçado da rota ${r.routeId}`).not.toBeNull();
    }
  });

  it("toda estação de referência casa com alguma parada do feed", () => {
    for (const r of compareAll(buildStaticCities(REAL_FEED), references)) {
      expect(r.stations!.matches.every((m) => m.stop !== null), `rota ${r.routeId}`).toBe(true);
    }
  });

  it("o número de estações bate com o stopCount de cada rota", () => {
    const cities = buildStaticCities(REAL_FEED);
    for (const [name, data] of Object.entries(cities)) {
      const refs = references[name as keyof typeof references]!;
      for (const route of data.routes) {
        // Sobral Sul para também em Campo dos Velhos, que só consta no arquivo da Linha Norte
        const shared = name === "sobral" && route.routeId === "5" ? 1 : 0;
        expect(refs.stations.get(route.routeId)?.length, `${name} rota ${route.routeId}`).toBe(route.stopCount - shared);
      }
    }
  });
});
