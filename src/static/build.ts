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
import { CITY_DEFINITIONS, ROUTE_CITY, citiesOfFeed, type FeedName } from "./cities.js";
import { applyReference, ROUTE_OVERRIDES, type EnrichIssue, type StopCorrection } from "./enrich.js";
import type { CityReference } from "./reference.js";
import { validateStaticCityData } from "./validate.js";

type Row = Record<string, string>;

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
  /** feed lido em `dir`; só as cidades dele são geradas (padrão: metrofor) */
  feed?: FeedName;
  /** referências (data/reference) usadas para corrigir nome e posição das paradas; sem elas sai o feed puro */
  references?: Partial<Record<City, CityReference>>;
};

export type BuildResult = {
  /** só as cidades do feed pedido */
  cities: Record<City, StaticCityData>;
  corrections: StopCorrection[];
  issues: EnrichIssue[];
};

export function buildStaticCities(dir: string, options: BuildOptions = {}): Record<City, StaticCityData> {
  return buildStaticCitiesDetailed(dir, options).cities;
}

/** Igual a buildStaticCities, mas também devolve o que a referência corrigiu. */
export function buildStaticCitiesDetailed(dir: string, options: BuildOptions = {}): BuildResult {
  const cityList = citiesOfFeed(options.feed ?? "metrofor");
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

  const tripsByCity = new Map<City, StaticTrip[]>(cityList.map((c) => [c, []]));
  for (const t of tripsRows) {
    const city = ROUTE_CITY[t.route_id];
    if (!city || !tripsByCity.has(city)) throw new Error(`Rota ${t.route_id} (viagem ${t.trip_id}) sem cidade em static/cities.ts`);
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
  for (const city of cityList) {
    const trips = tripsByCity.get(city)!;

    const usedStopIds = new Set(trips.flatMap((t) => t.stopTimes.map((s) => s[0])));
    const rename = CITY_DEFINITIONS[city].stopName;
    const stops = [...usedStopIds]
      .map((id) => stopsById.get(id)!)
      .map((s) => (rename ? { ...s, stopName: rename(s.stopName) } : s))
      .sort((a, b) => a.stopName.localeCompare(b.stopName, "pt-BR") || a.stopId.localeCompare(b.stopId));

    const routes: StaticRoute[] = routesRows
      .filter((r) => ROUTE_CITY[r.route_id] === city)
      .map((r) => ({
        routeId: r.route_id,
        agencyId: r.agency_id ?? "",
        cityId: CITY_DEFINITIONS[city].cityId,
        routeShortName: orNull(r.route_short_name),
        routeLongName: ROUTE_OVERRIDES[r.route_id]?.routeLongName ?? r.route_long_name?.replace(/^Vlt\b/, "VLT") ?? "",
        routeDesc: ROUTE_OVERRIDES[r.route_id]?.routeDesc ?? r.route_desc ?? "",
        routeType: ROUTE_OVERRIDES[r.route_id]?.routeType ?? Number(r.route_type),
        routeUrl: r.route_url ?? "",
        routeColor: ROUTE_OVERRIDES[r.route_id]?.routeColor ?? r.route_color ?? "",
        routeTextColor: ROUTE_OVERRIDES[r.route_id]?.routeTextColor ?? r.route_text_color ?? "",
        stopCount: new Set(
          trips.filter((t) => t.routeId === r.route_id).flatMap((t) => t.stopTimes.map((s) => s[0])),
        ).size,
      }));

    const data: StaticCityData = {
      schemaVersion: STATIC_SCHEMA_VERSION,
      city,
      cityId: CITY_DEFINITIONS[city].cityId,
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

  for (const city of cityList) {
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
  const built = citiesOfFeed(options.feed ?? "metrofor");
  for (const city of built) {
    const file = path.join(outDir, `${city}.json`);
    const text = formatStaticJson(cities[city]);
    fs.writeFileSync(file, text);
    written.push({ file, bytes: Buffer.byteLength(text) });
  }
  return { written, corrections, issues, cities: built.map((c) => cities[c]) };
}
