import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStaticCitiesDetailed } from "./build.js";
import { CITIES, CITY_DEFINITIONS, FEEDS, type FeedName } from "./cities.js";
import { buildItdp, loadItdp, type ItdpFeature } from "./itdp.js";

// usa os dados versionados do ITDP e dos feeds
const data = loadItdp(path.resolve("data/itdp"));
const stations = data.cities.flatMap((c) => c.stations);

const gtfsStops = (Object.keys(FEEDS) as FeedName[]).flatMap((feed) =>
  Object.values(buildStaticCitiesDetailed(path.resolve(FEEDS[feed]), { feed }).cities)
    .flatMap((city) => city?.stops ?? []),
);

/** distância aproximada em km, suficiente para vizinhança */
const km = (lon1: number, lat1: number, lon2: number, lat2: number) =>
  111 * Math.hypot(lat2 - lat1, (lon2 - lon1) * Math.cos((lat1 * Math.PI) / 180));

const point = (city: string, extra: Record<string, unknown> = {}): ItdpFeature => ({
  geometry: { type: "Point", coordinates: [-40, -5] },
  properties: {
    Cidade_n: city, Corredor: "L1", "Estação": " Centro ", Modo: "VLT",
    "Situação": "Operacional não TMA", Ano: 9999, ...extra,
  },
});
const gtfsPoints = CITIES.map((c) => point(CITY_DEFINITIONS[c].itdpName));

describe("visão geral do ITDP", () => {
  it("não traz nenhuma cidade que tem GTFS", () => {
    const gtfsNames = CITIES.map((c) => CITY_DEFINITIONS[c].itdpName);
    const names = data.cities.map((c) => c.name);
    expect(names.filter((n) => gtfsNames.includes(n))).toEqual([]);
    expect(data.cities.map((c) => c.id).filter((id) => (CITIES as string[]).includes(id))).toEqual([]);
  });

  it("não tem estação perto de uma parada dos feeds", () => {
    expect(gtfsStops.length).toBeGreaterThan(50);
    const near = stations.filter((s) =>
      gtfsStops.some((g) => km(s.position[0], s.position[1], g.stopLon, g.stopLat) < 2),
    );
    expect(near).toEqual([]);
  });

  it("tem as demais cidades, com limites em [lon, lat]", () => {
    expect(data.cities.map((c) => c.id)).toEqual([
      "belo-horizonte", "brasilia", "joao-pessoa", "maceio", "natal", "niteroi",
      "porto-alegre", "rio-de-janeiro", "salvador", "santos", "sao-paulo", "teresina",
    ]);
    for (const c of data.cities) {
      const [west, south, east, north] = c.bounds;
      expect(west).toBeLessThanOrEqual(east);
      expect(south).toBeLessThanOrEqual(north);
      expect(east).toBeLessThan(-34);
      expect(south).toBeGreaterThan(-31);
    }
  });

  it("trata \"não TMA\" como em operação, apara nomes e ignora o ano 9999", () => {
    const [city] = buildItdp([], [...gtfsPoints, point("Natal")]).cities;
    expect(city.stations).toEqual([
      {
        name: "Centro", line: "L1", terminal: false, mode: "vlt",
        status: "operating", year: null, position: [-40, -5],
      },
    ]);
  });

  it("falha com situação desconhecida ou cidade com GTFS que sumiu", () => {
    expect(() => buildItdp([], [...gtfsPoints, point("Natal", { "Situação": "Nova" })])).toThrow(/desconhecido/);
    expect(() => buildItdp([], [point("Natal")])).toThrow(/não encontradas/);
  });
});
