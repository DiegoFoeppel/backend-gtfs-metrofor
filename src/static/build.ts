// Monta os JSON do modo estático a partir dos .txt do feed GTFS (sem banco).
import fs from "node:fs";
import path from "node:path";
import { readCsv } from "../scripts/import-gtfs.js";
import {
  STATIC_SCHEMA_VERSION,
  type City,
  type StaticCityData,
  type StaticRoute,
  type StaticService,
  type StaticStop,
  type StaticStopTime,
  type StaticTrip,
} from "./types.js";
import { applyReference, ROUTE_OVERRIDES, type EnrichIssue, type StopCorrection } from "./enrich.js";
import type { CityReference } from "./reference.js";
import { validateStaticCityData } from "./validate.js";

type Row = Record<string, string>;

/**
 * Cidade de cada rota. O GTFS não traz isso (no banco é a coluna `routes.city_id`),
 * então fica aqui. Uma rota nova no feed sem entrada aqui faz o gerador falhar.
 */
export const ROUTE_CITY: Record<string, City> = {
  "1": "fortaleza",
  "2": "fortaleza",
  "3": "fortaleza",
  "7": "fortaleza",
  "4": "sobral",
  "5": "sobral",
  "6": "cariri",
};

/** Mesmo `city_id` do banco/API. */
export const CITY_ID: Record<City, string> = {
  fortaleza: "1",
  sobral: "2",
  cariri: "3",
};

export const CITIES = Object.keys(CITY_ID) as City[];

/** "20260101" -> "2026-01-01" (já em ISO passa direto). */
export const isoDate = (d: string) =>
  /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d;

/** "5:30:00" -> "05:30:00"; aceita 24h+. */
export const padTime = (t: string) => {
  const [h = "", m = "", s = ""] = t.trim().split(":");
  return `${h.padStart(2, "0")}:${m}:${s}`;
};

const orNull = (v: string | undefined) => (v === undefined || v === "" ? null : v);

function read(dir: string, file: string): Row[] {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) throw new Error(`Arquivo obrigatório ausente: ${p}`);
  return readCsv(p);
}

export type BuildOptions = {
  /** referências (data/reference) usadas para corrigir nome e posição das paradas; sem elas sai o feed puro */
  references?: Partial<Record<City, CityReference>>;
};

export type BuildResult = {
  cities: Record<City, StaticCityData>;
  corrections: StopCorrection[];
  issues: EnrichIssue[];
};

export function buildStaticCities(dir: string, options: BuildOptions = {}): Record<City, StaticCityData> {
  return buildStaticCitiesDetailed(dir, options).cities;
}

/** Igual a buildStaticCities, mas também devolve o que a referência corrigiu. */
export function buildStaticCitiesDetailed(dir: string, options: BuildOptions = {}): BuildResult {
  const routesRows = read(dir, "routes.txt");
  const stopsRows = read(dir, "stops.txt");
  const tripsRows = read(dir, "trips.txt");
  const stopTimesRows = read(dir, "stop_times.txt");
  const calendarRows = read(dir, "calendar.txt");
  const [feedRow] = read(dir, "feed_info.txt");
  if (!feedRow) throw new Error("feed_info.txt vazio");

  const feed = {
    version: feedRow.feed_version ?? "",
    startDate: isoDate(feedRow.feed_start_date ?? ""),
    endDate: isoDate(feedRow.feed_end_date ?? ""),
  };

  const services: StaticService[] = calendarRows.map((c) => ({
    serviceId: c.service_id,
    days: [
      c.monday === "1",
      c.tuesday === "1",
      c.wednesday === "1",
      c.thursday === "1",
      c.friday === "1",
      c.saturday === "1",
      c.sunday === "1",
    ],
    startDate: isoDate(c.start_date),
    endDate: isoDate(c.end_date),
  }));

  const stopsById = new Map<string, StaticStop>();
  for (const s of stopsRows) {
    const lat = Number(s.stop_lat);
    const lon = Number(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error(`Parada ${s.stop_id}: coordenadas inválidas`);
    }
    stopsById.set(s.stop_id, {
      stopId: s.stop_id,
      stopCode: s.stop_code ?? "",
      stopName: s.stop_name ?? "",
      stopLat: lat,
      stopLon: lon,
    });
  }

  // stop_times agrupado por viagem, em ordem de stop_sequence
  const timesByTrip = new Map<string, { seq: number; st: StaticStopTime }[]>();
  for (const r of stopTimesRows) {
    const arrival = r.arrival_time || r.departure_time;
    const departure = r.departure_time || r.arrival_time;
    if (!arrival || !departure) {
      throw new Error(`stop_times: viagem ${r.trip_id}, parada ${r.stop_id} sem horário`);
    }
    if (!stopsById.has(r.stop_id)) {
      throw new Error(`stop_times: viagem ${r.trip_id} usa a parada ${r.stop_id}, que não existe em stops.txt`);
    }
    const list = timesByTrip.get(r.trip_id) ?? [];
    list.push({ seq: Number(r.stop_sequence), st: [r.stop_id, padTime(arrival), padTime(departure)] });
    timesByTrip.set(r.trip_id, list);
  }

  const tripsByCity = new Map<City, StaticTrip[]>(CITIES.map((c) => [c, []]));
  for (const t of tripsRows) {
    const city = ROUTE_CITY[t.route_id];
    if (!city) throw new Error(`Rota ${t.route_id} (viagem ${t.trip_id}) sem cidade em ROUTE_CITY`);
    const times = timesByTrip.get(t.trip_id);
    if (!times) throw new Error(`Viagem ${t.trip_id} sem stop_times`);
    times.sort((a, b) => a.seq - b.seq);
    tripsByCity.get(city)!.push({
      tripId: t.trip_id,
      routeId: t.route_id,
      directionId: Number(t.direction_id),
      headsign: (t.trip_headsign ?? "").trim(),
      serviceId: t.service_id,
      stopTimes: times.map((x) => x.st),
    });
  }

  const result = {} as Record<City, StaticCityData>;
  for (const city of CITIES) {
    const trips = tripsByCity.get(city)!;

    const usedStopIds = new Set(trips.flatMap((t) => t.stopTimes.map((s) => s[0])));
    const stops = [...usedStopIds]
      .map((id) => stopsById.get(id)!)
      .sort((a, b) => a.stopName.localeCompare(b.stopName, "pt-BR") || a.stopId.localeCompare(b.stopId));

    const routes: StaticRoute[] = routesRows
      .filter((r) => ROUTE_CITY[r.route_id] === city)
      .map((r) => ({
        routeId: r.route_id,
        agencyId: r.agency_id ?? "",
        cityId: CITY_ID[city],
        routeShortName: orNull(r.route_short_name),
        routeLongName: r.route_long_name ?? "",
        routeDesc: r.route_desc ?? "",
        routeType: ROUTE_OVERRIDES[r.route_id]?.routeType ?? Number(r.route_type),
        routeUrl: r.route_url ?? "",
        routeColor: r.route_color ?? "",
        routeTextColor: r.route_text_color ?? "",
        stopCount: new Set(
          trips.filter((t) => t.routeId === r.route_id).flatMap((t) => t.stopTimes.map((s) => s[0])),
        ).size,
      }));

    const data: StaticCityData = {
      schemaVersion: STATIC_SCHEMA_VERSION,
      city,
      cityId: CITY_ID[city],
      feed,
      services,
      routes,
      stops,
      trips,
    };
    result[city] = data;
  }

  const { corrections, issues } = options.references
    ? applyReference(result, options.references)
    : { corrections: [], issues: [] };

  for (const city of CITIES) {
    const data = result[city];
    // nomes corrigidos mudam a ordem alfabética
    data.stops.sort((a, b) => a.stopName.localeCompare(b.stopName, "pt-BR") || a.stopId.localeCompare(b.stopId));
    const errors = validateStaticCityData(data);
    if (errors.length) {
      throw new Error(`JSON de ${city} inválido:\n- ${errors.slice(0, 20).join("\n- ")}`);
    }
  }
  return { cities: result, corrections, issues };
}

/**
 * JSON válido com um item de array por linha (diffs legíveis no git),
 * sem indentação para o arquivo continuar pequeno.
 */
export function formatStaticJson(data: StaticCityData): string {
  const parts = Object.entries(data).map(([key, value]) =>
    Array.isArray(value)
      ? `"${key}":[\n${value.map((v) => JSON.stringify(v)).join(",\n")}\n]`
      : `"${key}":${JSON.stringify(value)}`,
  );
  return `{\n${parts.join(",\n")}\n}\n`;
}

export function writeStaticCities(dir: string, outDir: string, options: BuildOptions = {}) {
  const { cities, corrections, issues } = buildStaticCitiesDetailed(dir, options);
  fs.mkdirSync(outDir, { recursive: true });
  const written: { file: string; bytes: number }[] = [];
  for (const city of CITIES) {
    const file = path.join(outDir, `${city}.json`);
    const text = formatStaticJson(cities[city]);
    fs.writeFileSync(file, text);
    written.push({ file, bytes: Buffer.byteLength(text) });
  }
  return { written, corrections, issues };
}
