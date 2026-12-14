import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStaticCitiesDetailed } from "./build.js";
import { buildLines } from "./shapes.js";

// usa o recorte versionado do feed do Grande Recife
const dir = path.resolve("data/gtfs_recife");
const { recife } = buildStaticCitiesDetailed(dir, { feed: "recife" }).cities;

describe("Recife a partir do recorte do feed", () => {
  it("tem só as linhas e estações da CBTU", () => {
    expect(recife.cityId).toBe("4");
    expect(recife.routes).toHaveLength(5);
    expect(recife.stops).toHaveLength(36);
    expect(recife.trips).toHaveLength(450);
  });

  it("ajusta os nomes (sem \"Estação\") e define cores", () => {
    expect(recife.stops.filter((s) => s.stopName.startsWith("Estação"))).toEqual([]);
    for (const r of recife.routes) expect(r.routeColor).toMatch(/^[0-9a-f]{6}$/i);
  });

  it("não tem serviço aos domingos", () => {
    expect(recife.services.filter((s) => s.days[6])).toEqual([]);
  });

  it("gera um traçado por linha, em [lon, lat]", () => {
    const { features } = buildLines(dir, recife);
    expect(features.map((f) => f.id)).toEqual(recife.routes.map((r) => r.routeId));
    for (const f of features) {
      const [lon, lat] = f.geometry.coordinates[0];
      expect(lon).toBeLessThan(-34);
      expect(lat).toBeGreaterThan(-9);
      expect(f.geometry.coordinates.length).toBeGreaterThan(10);
    }
  });
});
