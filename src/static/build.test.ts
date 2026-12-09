import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStaticCities, formatStaticJson, isoDate, padTime } from "./build.js";
import { validateStaticCityData } from "./validate.js";

const REAL_FEED = path.resolve("data/gtfs_metrofor");

let dir: string;
const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);

// feed mínimo: rota 7 (Fortaleza) e rota 4 (Sobral), com os defeitos do feed real
function miniFeed(overrides: Record<string, string> = {}) {
  const files: Record<string, string> = {
    "feed_info.txt":
      "feed_publisher_name,feed_start_date,feed_end_date,feed_version\nMETROFOR,20260101,20271231,1.0\n",
    "calendar.txt":
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n1,1,1,1,1,1,0,0,20260101,20271231\n",
    "routes.txt":
      "route_id,route_short_name,route_long_name,route_desc,route_type,route_url,route_color,route_text_color,agency_id\n" +
      "7,,Vlt Aeroporto,Expedicionários - Aeroporto,0,https://x/7,5b54a4,FFFFFF,1\n" +
      "4,,Vlt Sobral - Linha Norte,Novo Recanto - Cohab III,0,https://x/4,547fc0,FFFFFF,1\n",
    "stops.txt":
      "stop_id,stop_code,stop_name,stop_lat,stop_lon\n" +
      "65,AEP,Aeroporto,-3.780111,-38.541842\n66,EXA,Expedicionarios,-3.771941,-38.543699\n" +
      "55,ABR,Alto Da Brasilia,-3.6767,-40.3492\n56,CAM,Campo dos Velhos,-3.69,-40.35\n",
    "trips.txt":
      "trip_id,trip_headsign,direction_id,block_id,shape_id,service_id,route_id\n" +
      "7001, Aeroporto,0,,,1,7\n4001, Cohab III,0,,,1,4\n",
    // fora de ordem de propósito; hora com 1 dígito; chegada vazia; hora > 24h
    "stop_times.txt":
      "departure_time,arrival_time,stop_sequence,stop_headsign,stop_id,trip_id\n" +
      "24:10:00,24:10:00,2,Aeroporto,65,7001\n" +
      "7:00:00,,1,X,66,7001\n" +
      "08:00:00,08:00:00,1,X,55,4001\n08:05:00,08:05:00,2,X,56,4001\n",
  };
  for (const [name, text] of Object.entries({ ...files, ...overrides })) write(name, text);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gtfs-static-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("helpers", () => {
  it("isoDate converte YYYYMMDD", () => {
    expect(isoDate("20260101")).toBe("2026-01-01");
    expect(isoDate("2026-01-01")).toBe("2026-01-01");
  });
  it("padTime completa a hora e aceita 24h+", () => {
    expect(padTime("5:30:00")).toBe("05:30:00");
    expect(padTime("24:10:00")).toBe("24:10:00");
  });
});

describe("buildStaticCities", () => {
  it("separa por cidade e gera dados válidos", () => {
    miniFeed();
    const c = buildStaticCities(dir);
    expect(c.fortaleza.routes.map((r) => r.routeId)).toEqual(["7"]);
    expect(c.sobral.routes.map((r) => r.routeId)).toEqual(["4"]);
    expect(c.cariri.trips).toEqual([]);
    expect(c.fortaleza.cityId).toBe("1");
    expect(c.sobral.cityId).toBe("2");
    for (const d of Object.values(c)) expect(validateStaticCityData(d)).toEqual([]);
  });

  it("ordena stop_times, normaliza horários e preenche chegada vazia", () => {
    miniFeed();
    const [trip] = buildStaticCities(dir).fortaleza.trips;
    expect(trip.stopTimes).toEqual([
      ["66", "07:00:00", "07:00:00"],
      ["65", "24:10:00", "24:10:00"],
    ]);
  });

  it("faz trim do headsign e converte calendar para ISO", () => {
    miniFeed();
    const c = buildStaticCities(dir);
    expect(c.fortaleza.trips[0].headsign).toBe("Aeroporto");
    expect(c.fortaleza.services[0]).toEqual({
      serviceId: "1",
      days: [true, true, true, true, true, false, false],
      startDate: "2026-01-01",
      endDate: "2027-12-31",
    });
    expect(c.fortaleza.feed).toEqual({ version: "1.0", startDate: "2026-01-01", endDate: "2027-12-31" });
  });

  it("calcula stopCount e só inclui paradas usadas pela cidade", () => {
    miniFeed();
    const c = buildStaticCities(dir);
    expect(c.fortaleza.routes[0].stopCount).toBe(2);
    expect(c.fortaleza.stops.map((s) => s.stopId).sort()).toEqual(["65", "66"]);
    expect(c.sobral.stops.map((s) => s.stopId).sort()).toEqual(["55", "56"]);
    expect(c.fortaleza.routes[0].routeShortName).toBeNull();
  });

  it("falha com rota sem cidade mapeada", () => {
    miniFeed({
      "trips.txt":
        "trip_id,trip_headsign,direction_id,block_id,shape_id,service_id,route_id\n9001,X,0,,,1,99\n",
    });
    expect(() => buildStaticCities(dir)).toThrow(/Rota 99.*ROUTE_CITY/);
  });

  it("falha com parada inexistente, horário ausente e arquivo faltando", () => {
    miniFeed({
      "stop_times.txt":
        "departure_time,arrival_time,stop_sequence,stop_id,trip_id\n07:00:00,07:00:00,1,999,7001\n",
    });
    expect(() => buildStaticCities(dir)).toThrow(/parada 999/);

    miniFeed({
      "stop_times.txt":
        "departure_time,arrival_time,stop_sequence,stop_id,trip_id\n,,1,66,7001\n",
    });
    expect(() => buildStaticCities(dir)).toThrow(/sem horário/);

    fs.rmSync(path.join(dir, "calendar.txt"));
    expect(() => buildStaticCities(dir)).toThrow(/calendar\.txt/);
  });

  it("é determinístico (mesma entrada, mesmo texto)", () => {
    miniFeed();
    const a = formatStaticJson(buildStaticCities(dir).fortaleza);
    const b = formatStaticJson(buildStaticCities(dir).fortaleza);
    expect(a).toBe(b);
  });
});

describe("formatStaticJson", () => {
  it("gera JSON válido com um item de array por linha", () => {
    miniFeed();
    const data = buildStaticCities(dir).fortaleza;
    const text = formatStaticJson(data);
    expect(JSON.parse(text)).toEqual(data);
    expect(text.split("\n").length).toBeGreaterThan(8);
  });
});

// o feed real fica em data/ (fora do git): só roda quando está presente
describe.skipIf(!fs.existsSync(path.join(REAL_FEED, "stops.txt")))("feed real", () => {
  it("gera as 3 cidades sem perder viagens, paradas ou passagens", () => {
    const c = buildStaticCities(REAL_FEED);
    const all = Object.values(c);
    const count = (file: string) =>
      fs.readFileSync(path.join(REAL_FEED, file), "utf8").trim().split(/\r?\n/).length - 1;
    expect(all.reduce((n, d) => n + d.trips.length, 0)).toBe(count("trips.txt"));
    expect(all.reduce((n, d) => n + d.stops.length, 0)).toBe(count("stops.txt"));
    expect(all.reduce((n, d) => n + d.trips.reduce((m, t) => m + t.stopTimes.length, 0), 0)).toBe(
      count("stop_times.txt"),
    );
    expect(c.sobral.routes.map((r) => r.routeId).sort()).toEqual(["4", "5"]);
    expect(c.cariri.routes.map((r) => r.routeId)).toEqual(["6"]);
  });
});
