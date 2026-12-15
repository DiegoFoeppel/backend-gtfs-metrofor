// Visão geral das cidades sem GTFS, a partir do mapa de transporte de média e alta capacidade do
// ITDP Brasil (MobiliDADOS): linhas e estações, sem horários. Uma cidade vem de uma fonte só:
// as que têm feed (`itdpName` em cities.ts) ficam de fora, nada é misturado com o GTFS.
// Os GeoJSON em data/itdp/ são o recorte de trem, metrô, VLT e monotrilho do KML do ITDP.
// O arquivo gerado é separado dos JSON por cidade (não usa types.ts nem validate.ts).
import fs from "node:fs";
import path from "node:path";
import { CITIES, CITY_DEFINITIONS } from "./cities.js";

export const ITDP_SCHEMA_VERSION = 1;

const SOURCE = { name: "ITDP Brasil — MobiliDADOS", year: 2025 };

const MODES = { "Metrô": "metro", Trem: "train", VLT: "vlt", Monotrilho: "monorail" } as const;

// "Não TMA" quer dizer fora do critério de média/alta capacidade do ITDP, mas em operação
const STATUSES = {
  Operacional: "operating",
  "Operacional não TMA": "operating",
  "Em construção": "construction",
  Planejado: "planned",
  Fechado: "closed",
  Cancelado: "cancelled",
} as const;

export type ItdpMode = (typeof MODES)[keyof typeof MODES];
export type ItdpStatus = (typeof STATUSES)[keyof typeof STATUSES];

/** [lon, lat] */
type Position = [number, number];

type ItdpItem = {
  mode: ItdpMode;
  status: ItdpStatus;
  /** ano de inauguração (ou previsto); `null` se o ITDP não sabe */
  year: number | null;
};

export type ItdpLine = ItdpItem & { name: string; coordinates: Position[] };

export type ItdpStation = ItdpItem & {
  name: string;
  /** nome do corredor, o mesmo de `ItdpLine.name` (pode haver mais de um trecho) */
  line: string;
  terminal: boolean;
  position: Position;
};

export type ItdpCity = {
  id: string;
  name: string;
  /** [oeste, sul, leste, norte] do que está em operação (ou de tudo, se nada está) */
  bounds: [number, number, number, number];
  lines: ItdpLine[];
  stations: ItdpStation[];
};

export type ItdpData = {
  schemaVersion: number;
  source: typeof SOURCE;
  cities: ItdpCity[];
};

export type ItdpFeature = {
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
};

function text(feature: ItdpFeature, key: string): string {
  const value = feature.properties[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`ITDP: feição sem "${key}"`);
  return value.trim();
}

function lookup<T>(table: Record<string, T>, feature: ItdpFeature, key: string): T {
  const value = text(feature, key);
  if (!Object.hasOwn(table, value)) throw new Error(`ITDP: "${key}" desconhecido: ${value}`);
  return table[value];
}

function item(feature: ItdpFeature): ItdpItem {
  const year = Number(feature.properties["Ano"]);
  return {
    mode: lookup<ItdpMode>(MODES, feature, "Modo"),
    status: lookup<ItdpStatus>(STATUSES, feature, "Situação"),
    // o ITDP usa 9999 para ano desconhecido
    year: year > 1800 && year < 9999 ? year : null,
  };
}

function coordinates<T>(feature: ItdpFeature, type: string): T {
  if (feature.geometry.type !== type) {
    throw new Error(`ITDP: geometria ${feature.geometry.type}, esperava ${type}`);
  }
  return feature.geometry.coordinates as T;
}

const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");

function bounds(city: ItdpCity): ItdpCity["bounds"] {
  const points = (operatingOnly: boolean) => {
    const keep = (i: ItdpItem) => !operatingOnly || i.status === "operating";
    return [
      ...city.lines.filter(keep).flatMap((l) => l.coordinates),
      ...city.stations.filter(keep).map((s) => s.position),
    ];
  };
  const operating = points(true);
  const all = operating.length ? operating : points(false);
  const lons = all.map((p) => p[0]);
  const lats = all.map((p) => p[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

export function buildItdp(lines: ItdpFeature[], stations: ItdpFeature[]): ItdpData {
  const gtfsNames = new Set(CITIES.map((c) => CITY_DEFINITIONS[c].itdpName));
  const found = new Set<string>();
  const cities = new Map<string, ItdpCity>();

  /** `undefined` para as cidades que têm GTFS */
  function cityOf(feature: ItdpFeature) {
    const name = text(feature, "Cidade_n");
    if (gtfsNames.has(name)) {
      found.add(name);
      return undefined;
    }
    let city = cities.get(name);
    if (!city) {
      city = { id: slug(name), name, bounds: [0, 0, 0, 0], lines: [], stations: [] };
      cities.set(name, city);
    }
    return city;
  }

  for (const f of lines) {
    const city = cityOf(f);
    if (!city) continue;
    // um corredor em várias partes vira um trecho por parte
    const parts =
      f.geometry.type === "MultiLineString"
        ? coordinates<Position[][]>(f, "MultiLineString")
        : [coordinates<Position[]>(f, "LineString")];
    for (const part of parts) {
      city.lines.push({ name: text(f, "Corredor"), ...item(f), coordinates: part });
    }
  }
  for (const f of stations) {
    cityOf(f)?.stations.push({
      name: text(f, "Estação"),
      line: text(f, "Corredor"),
      terminal: f.properties["Tipo"] === "Terminal",
      ...item(f),
      position: coordinates<Position>(f, "Point"),
    });
  }

  // um nome que sumiu (versão nova do ITDP) faria a cidade entrar aqui com outro nome
  const missing = [...gtfsNames].filter((n) => !found.has(n));
  if (missing.length) {
    throw new Error(`ITDP: cidades com GTFS não encontradas (revise itdpName): ${missing.join(", ")}`);
  }

  const sorted = [...cities.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  for (const city of sorted) city.bounds = bounds(city);
  return { schemaVersion: ITDP_SCHEMA_VERSION, source: SOURCE, cities: sorted };
}

export function loadItdp(dir: string): ItdpData {
  const read = (file: string): ItdpFeature[] =>
    JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).features;
  return buildItdp(read("trilhos.geojson"), read("estacoes.geojson"));
}

export function writeItdp(dir: string, outDir: string) {
  const data = loadItdp(dir);
  const file = path.join(outDir, "itdp.json");
  const json = JSON.stringify(data) + "\n";
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(file, json);
  return { file, bytes: Buffer.byteLength(json), cities: data.cities };
}
