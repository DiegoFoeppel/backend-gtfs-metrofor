import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStaticCities } from "./build.js";
import {
  compareAll,
  compareRoute,
  distanceMeters,
  editDistance,
  formatReport,
  normalizeName,
  readReferenceStations,
  REFERENCE_FILES,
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

// ~0.001 grau de latitude = ~111 m
function city(stops: StaticStop[], routeIds = ["4"]): StaticCityData {
  return {
    schemaVersion: 1,
    city: "sobral",
    cityId: "2",
    feed: { version: "1", startDate: "2026-01-01", endDate: "2027-12-31" },
    services: [],
    routes: [],
    stops,
    trips: routeIds.map((routeId) => ({
      tripId: `t${routeId}`,
      routeId,
      directionId: 0,
      headsign: "x",
      serviceId: "1",
      stopTimes: stops.map((s) => [s.stopId, "08:00:00", "08:00:00"] as [string, string, string]),
    })),
  };
}

const ref = (name: string, lat: number, lon: number): ReferenceStation => ({ name, lat, lon });

describe("normalizeName", () => {
  it("tira acento, 'Estação' e 'INTEGRAÇÃO'", () => {
    expect(normalizeName("Estação Campo dos Velhos - INTEGRAÇÃO")).toBe("campo dos velhos");
    expect(normalizeName("Antônio Vieira")).toBe("antonio vieira");
    expect(normalizeName("Cohab Ii")).toBe("cohab ii");
  });
});

describe("editDistance / distanceMeters", () => {
  it("conta edições", () => {
    expect(editDistance("boulevar do arco", "boulevard do arco")).toBe(1);
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("", "abc")).toBe(3);
  });
  it("calcula metros", () => {
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 0 })).toBe(0);
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0.001, lon: 0 })).toBeCloseTo(111, 0);
  });
});

describe("compareRoute", () => {
  it("tudo no lugar: sem divergências, nome com acento/maiúscula não conta", () => {
    const data = city([stop("1", "Antonio Vieira", -3.0, -40.0), stop("2", "Junco", -3.01, -40.0)]);
    const r = compareRoute(data, "4", [ref("Estação Antônio Vieira", -3.0, -40.0), ref("Estação Junco", -3.01, -40.0)]);
    expect(r.matches.every((m) => m.sameName && m.distanceM! < 1)).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.extra).toEqual([]);
    expect(formatReport([r]).problems).toBe(0);
  });

  it("casa por nome mesmo com a parada longe e reporta a distância", () => {
    const data = city([stop("1", "Grendene", -3.0, -40.0), stop("2", "Junco", -3.01, -40.0)]);
    // Grendene do feed está ~1,1 km do lugar oficial; Junco está certo
    const r = compareRoute(data, "4", [ref("Estação Grendene", -3.01, -40.0), ref("Estação Junco", -3.01, -40.0)]);
    const g = r.matches[0];
    expect(g.stop?.stopId).toBe("1");
    expect(Math.round(g.distanceM!)).toBeGreaterThan(1000);
    expect(r.missing).toEqual([g.reference]);
    expect(formatReport([r]).problems).toBe(1);
  });

  it("tolera nome quase igual (Boulevar x Boulevard) sem contar como erro", () => {
    const data = city([stop("1", "Boulevar Do Arco", -3.0, -40.0), stop("2", "Sumare", -3.05, -40.0)]);
    const r = compareRoute(data, "4", [ref("Estação Boulevard do Arco", -3.0, -40.0), ref("Estação Sumaré", -3.05, -40.0)]);
    expect(r.matches[0].stop?.stopId).toBe("1");
    expect(r.matches[0].sameName).toBe(false);
    expect(formatReport([r]).problems).toBe(0);
    expect(formatReport([r]).text).toContain("[nome]");
  });

  it("usa a parada mais próxima quando o nome não ajuda", () => {
    const data = city([stop("1", "Xyz", -3.0, -40.0)]);
    const r = compareRoute(data, "4", [ref("Estação Outro Nome", -3.0, -40.0)]);
    expect(r.matches[0].stop?.stopId).toBe("1");
  });

  it("estação sem parada e parada sem estação são divergências", () => {
    const data = city([stop("1", "Junco", -3.0, -40.0), stop("2", "Sobra", -3.5, -40.0)]);
    const r = compareRoute(data, "4", [ref("Estação Junco", -3.0, -40.0), ref("Estação Fantasma", -3.9, -40.0)]);
    expect(r.matches.find((m) => m.reference.name.includes("Fantasma"))?.stop?.stopId).toBe("2");
    const solo = compareRoute(city([stop("1", "Junco", -3.0, -40.0)]), "4", [
      ref("Estação Junco", -3.0, -40.0),
      ref("Estação Fantasma", -3.9, -40.0),
    ]);
    expect(solo.matches[1].stop).toBeNull();
    expect(solo.missing.map((m) => m.name)).toEqual(["Estação Fantasma"]);

    const extra = compareRoute(data, "4", [ref("Estação Junco", -3.0, -40.0)]);
    expect(extra.extra.map((s) => s.stopId)).toEqual(["2"]);
  });

  it("parada compartilhada com outra linha da cidade não é sobra", () => {
    const data = city([stop("1", "Junco", -3.0, -40.0), stop("2", "Campo Dos Velhos", -3.1, -40.0)]);
    const r = compareRoute(data, "4", [ref("Estação Junco", -3.0, -40.0)], [ref("Estação Campo dos Velhos - INTEGRAÇÃO", -3.1, -40.0)]);
    expect(r.extra).toEqual([]);
  });
});

describe("readReferenceStations", () => {
  it("lê só os Points, na ordem [lon, lat]", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ref-"));
    const file = path.join(dir, "x.geojson");
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          { type: "Feature", properties: { Name: "Estação A" }, geometry: { type: "Point", coordinates: [-40.1, -3.2, 0] } },
          { type: "Feature", properties: { Name: "Linha" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } },
        ],
      }),
    );
    expect(readReferenceStations(file)).toEqual([{ name: "Estação A", lat: -3.2, lon: -40.1 }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const REAL_FEED = path.resolve("data/gtfs_metrofor");
const REAL_REF = path.resolve("data/reference");
describe.skipIf(!fs.existsSync(path.join(REAL_FEED, "stops.txt")) || !fs.existsSync(REAL_REF))(
  "arquivos reais",
  () => {
    it("lê todas as estações de referência e casa cada uma com uma parada do feed", () => {
      const reports = compareAll(buildStaticCities(REAL_FEED), REAL_REF);
      expect(reports.map((r) => r.routeId)).toEqual(REFERENCE_FILES.map((f) => f.routeId));
      for (const r of reports) {
        expect(r.matches.length).toBeGreaterThan(0);
        expect(r.matches.every((m) => m.stop !== null)).toBe(true);
      }
    });
  },
);
