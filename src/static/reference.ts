// Super check do feed contra os arquivos de referência (data/reference/*.geojson):
// estações (nome e posição) e traçado das linhas, exportados dos mapas oficiais.
// Só relata: não altera nenhum dado (a correção é feita por applyReference, em build.ts).
import fs from "node:fs";
import path from "node:path";
import type { City, StaticCityData, StaticStop } from "./types.js";

type Props = Record<string, unknown>;
export type LonLat = [number, number];

export type ReferenceStation = { name: string; lat: number; lon: number };

export type ReferenceSource = {
  city: City;
  /** reconhece o arquivo pelo nome (sem acento, minúsculo); o export do site muda "(3)", "(6)"... */
  matches: (normalizedFileName: string) => boolean;
  stationName?: (props: Props) => string;
  /** rotas atendidas pela estação */
  stationRoutes?: (props: Props) => string[];
  /** rota a que a linha pertence */
  lineRoute?: (props: Props) => string | null;
};

const str = (v: unknown) => String(v ?? "");
const onlyRoute = (routeId: string) => ({ stationRoutes: () => [routeId], lineRoute: () => routeId });

/** "SUL", "OESTE", "NORDESTE", "NORDESTE / RAMAL AEROPORT" → ids de rota do feed. */
export function fortalezaStationRoutes(linha: string): string[] {
  const out: string[] = [];
  for (const token of linha.toUpperCase().split("/").map((t) => t.trim())) {
    if (token === "SUL") out.push("1");
    else if (token === "OESTE") out.push("2");
    else if (token === "NORDESTE") out.push("3");
    else if (token.startsWith("RAMAL")) out.push("7");
  }
  return out;
}

// id_linha do arquivo de linhas → route_id do feed (o Ramal do Aeroporto é 4 lá e 7 aqui)
const FORTALEZA_LINE_ROUTE: Record<string, string> = { "1": "1", "2": "2", "3": "3", "4": "7" };

export const REFERENCE_SOURCES: ReferenceSource[] = [
  { city: "sobral", matches: (f) => f.startsWith("linha norte do vlt de sobral"), stationName: (p) => str(p.Name), ...onlyRoute("4") },
  { city: "sobral", matches: (f) => f.startsWith("linha sul do vlt de sobral"), stationName: (p) => str(p.Name), ...onlyRoute("5") },
  { city: "cariri", matches: (f) => f.startsWith("vlt do cariri"), stationName: (p) => str(p.Name), ...onlyRoute("6") },
  {
    city: "fortaleza",
    matches: (f) => f.startsWith("estacoes de metro"),
    stationName: (p) => str(p.estao),
    stationRoutes: (p) => fortalezaStationRoutes(str(p.linha)),
  },
  {
    city: "fortaleza",
    matches: (f) => f.startsWith("linhas de metro"),
    lineRoute: (p) => FORTALEZA_LINE_ROUTE[str(p.id_linha)] ?? null,
  },
];

/** Distância (m) a partir da qual uma parada do feed é considerada fora do lugar. */
export const MAX_DISTANCE_M = 150;
/** Distância máxima (m) de uma parada até o traçado da própria linha. */
export const MAX_LINE_DISTANCE_M = 100;
/** Tolerância (m) ao conferir a ordem das paradas ao longo da linha. */
const ORDER_TOLERANCE_M = 30;

/** minúsculas, sem acento, sem "Estação" nem "INTEGRAÇÃO", só letras/números. */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\bestacao\b/g, "")
    .replace(/\bintegracao\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Nome para exibir: sem "Estação" na frente e sem "- INTEGRAÇÃO" no fim. */
export function cleanStationName(name: string): string {
  return name
    .replace(/^esta[cç][aã]o\s+/i, "")
    .replace(/\s*-\s*integra[cç][aã]o\s*$/i, "")
    .trim();
}

export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Distância de edição entre dois textos (para nomes quase iguais: "Boulevar" x "Boulevard"). */
export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// ------------------------------------------------------------------ leitura

export type CityReference = {
  /** estações por rota */
  stations: Map<string, ReferenceStation[]>;
  /** traçado por rota, [lon, lat] */
  lines: Map<string, LonLat[]>;
};

const depth = (a: unknown): number => (Array.isArray(a) ? 1 + depth(a[0]) : 0);

/** Lê todos os .geojson reconhecidos em `dir`; cidades sem arquivo ficam de fora. */
export function loadReferences(dir: string): Partial<Record<City, CityReference>> {
  const out: Partial<Record<City, CityReference>> = {};
  if (!fs.existsSync(dir)) return out;

  for (const file of fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".geojson")).sort()) {
    const key = normalizeName(file.replace(/_/g, " "));
    const source = REFERENCE_SOURCES.find((s) => s.matches(key));
    if (!source) continue;

    const geo = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8").replace(/^﻿/, ""));
    const ref = (out[source.city] ??= { stations: new Map(), lines: new Map() });

    for (const f of geo.features ?? []) {
      const props: Props = f.properties ?? {};
      const g = f.geometry;
      if (g?.type === "Point" && source.stationRoutes && source.stationName) {
        const [lon, lat] = g.coordinates as number[];
        const name = source.stationName(props);
        for (const routeId of source.stationRoutes(props)) {
          const list = ref.stations.get(routeId) ?? [];
          list.push({ name, lat, lon });
          ref.stations.set(routeId, list);
        }
      } else if ((g?.type === "LineString" || g?.type === "MultiLineString") && source.lineRoute) {
        const routeId = source.lineRoute(props);
        if (!routeId) continue;
        // alguns traçados vêm como MultiLineString com coordenadas de LineString (profundidade 2)
        const pts = (depth(g.coordinates) >= 3 ? (g.coordinates as LonLat[][]).flat(1) : g.coordinates) as LonLat[];
        ref.lines.set(routeId, [...(ref.lines.get(routeId) ?? []), ...pts.map((c) => [c[0], c[1]] as LonLat)]);
      }
    }
  }
  return out;
}

// ----------------------------------------------------------------- estações

export type StationMatch = {
  reference: ReferenceStation;
  stop: StaticStop | null;
  distanceM: number | null;
  /** como casou: mesmo nome, nome quase igual ou só a parada mais próxima */
  by: "name" | "similar" | "nearest" | null;
  /** nomes iguais depois de normalizar */
  sameName: boolean;
};

export type StationReport = {
  matches: StationMatch[];
  /** estações da referência sem parada do feed por perto */
  missing: ReferenceStation[];
  /** paradas da rota no feed que nenhuma estação da referência reivindicou */
  extra: StaticStop[];
};

/**
 * Casa cada estação de referência com uma parada da rota, nesta ordem:
 * 1) mesmo nome normalizado; 2) nome quase igual (distância de edição <= 2);
 * 3) a parada livre mais próxima. Casar primeiro por nome faz o relatório dizer
 * "a parada X está a Y m do lugar oficial" mesmo quando X está bem longe.
 *
 * `otherStations`: estações de referência de outras linhas da mesma cidade. Uma
 * parada compartilhada (ex.: Campo dos Velhos, em Sobral) não é "sobra" por estar lá.
 */
export function compareStations(
  stops: StaticStop[],
  reference: ReferenceStation[],
  otherStations: ReferenceStation[] = [],
): StationReport {
  const usedRef = new Set<ReferenceStation>();
  const usedStop = new Set<string>();
  const matched = new Map<ReferenceStation, { stop: StaticStop; by: "name" | "similar" | "nearest" }>();
  const pair = (r: ReferenceStation, s: StaticStop, by: "name" | "similar" | "nearest") => {
    usedRef.add(r);
    usedStop.add(s.stopId);
    matched.set(r, { stop: s, by });
  };

  const byName = (maxEdit: number, by: "name" | "similar") => {
    for (const r of reference) {
      if (usedRef.has(r)) continue;
      const n = normalizeName(r.name);
      let best: StaticStop | null = null;
      let bestEdit = Infinity;
      for (const s of stops) {
        if (usedStop.has(s.stopId)) continue;
        const e = editDistance(n, normalizeName(s.stopName));
        if (e <= maxEdit && e < bestEdit) [best, bestEdit] = [s, e];
      }
      if (best) pair(r, best, by);
    }
  };
  byName(0, "name");
  byName(2, "similar");

  const rest = reference
    .filter((r) => !usedRef.has(r))
    .flatMap((r) =>
      stops
        .filter((s) => !usedStop.has(s.stopId))
        .map((s) => ({ r, s, d: distanceMeters(r, { lat: s.stopLat, lon: s.stopLon }) })),
    )
    .sort((a, b) => a.d - b.d);
  for (const { r, s } of rest) {
    if (!usedRef.has(r) && !usedStop.has(s.stopId)) pair(r, s, "nearest");
  }

  const matches: StationMatch[] = reference.map((r) => {
    const m = matched.get(r);
    return {
      reference: r,
      stop: m?.stop ?? null,
      distanceM: m ? distanceMeters(r, { lat: m.stop.stopLat, lon: m.stop.stopLon }) : null,
      by: m?.by ?? null,
      sameName: !!m && normalizeName(r.name) === normalizeName(m.stop.stopName),
    };
  });

  const sharedWithOther = (s: StaticStop) =>
    otherStations.some((o) => editDistance(normalizeName(o.name), normalizeName(s.stopName)) <= 2);

  return {
    matches,
    missing: matches.filter((m) => !m.stop || m.distanceM! > MAX_DISTANCE_M).map((m) => m.reference),
    extra: stops.filter((s) => !usedStop.has(s.stopId) && !sharedWithOther(s)),
  };
}

// ------------------------------------------------------------------- linhas

/** Distância (m) de um ponto até a linha e posição (m desde o início da linha) do ponto mais próximo. */
export function projectOnLine(p: LonLat, line: LonLat[]): { distanceM: number; alongM: number } {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const k = Math.cos(rad(p[1]));
  const xy = (c: LonLat): [number, number] => [rad(c[0]) * k * R, rad(c[1]) * R];
  const [px, py] = xy(p);
  let best = Infinity;
  let bestAlong = 0;
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = xy(line[i]);
    const [bx, by] = xy(line[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) {
      best = d;
      bestAlong = acc + t * Math.sqrt(len2);
    }
    acc += Math.sqrt(len2);
  }
  return { distanceM: best, alongM: bestAlong };
}

export type LineIssue = { stop: StaticStop; kind: "far" | "order"; distanceM: number };

/**
 * Confere as paradas de uma rota (na ordem da viagem mais completa do sentido 0)
 * contra o traçado: cada uma deve estar perto da linha e a sequência deve andar
 * num só sentido ao longo dela.
 */
export function checkAgainstLine(data: StaticCityData, routeId: string, line: LonLat[]): LineIssue[] {
  const best = data.trips
    .filter((t) => t.routeId === routeId && t.directionId === 0)
    .sort((a, b) => b.stopTimes.length - a.stopTimes.length)[0];
  if (!best) return [];

  const byId = new Map(data.stops.map((s) => [s.stopId, s]));
  const points = best.stopTimes.map(([stopId]) => {
    const stop = byId.get(stopId)!;
    return { stop, ...projectOnLine([stop.stopLon, stop.stopLat], line) };
  });

  const issues: LineIssue[] = [];
  const dir = Math.sign(points[points.length - 1].alongM - points[0].alongM) || 1;
  points.forEach((p, i) => {
    if (p.distanceM > MAX_LINE_DISTANCE_M) issues.push({ stop: p.stop, kind: "far", distanceM: p.distanceM });
    else if (i > 0 && (p.alongM - points[i - 1].alongM) * dir < -ORDER_TOLERANCE_M) {
      issues.push({ stop: p.stop, kind: "order", distanceM: p.distanceM });
    }
  });
  return issues;
}

// ---------------------------------------------------------------- relatório

export type RouteReport = {
  city: City;
  routeId: string;
  routeName: string;
  stations: StationReport | null; // null = sem estações de referência para a rota
  lineIssues: LineIssue[] | null; // null = sem traçado de referência
};

export function compareAll(
  cities: Record<City, StaticCityData>,
  references: Partial<Record<City, CityReference>>,
): RouteReport[] {
  const reports: RouteReport[] = [];
  for (const city of Object.keys(cities) as City[]) {
    const data = cities[city];
    const ref = references[city];
    for (const route of data.routes) {
      const stationsRef = ref?.stations.get(route.routeId);
      const line = ref?.lines.get(route.routeId);
      const stopIds = new Set(
        data.trips.filter((t) => t.routeId === route.routeId).flatMap((t) => t.stopTimes.map((s) => s[0])),
      );
      const stops = data.stops.filter((s) => stopIds.has(s.stopId));
      const others = ref
        ? [...ref.stations.entries()].filter(([id]) => id !== route.routeId).flatMap(([, list]) => list)
        : [];
      reports.push({
        city,
        routeId: route.routeId,
        routeName: route.routeLongName,
        stations: stationsRef ? compareStations(stops, stationsRef, others) : null,
        lineIssues: line ? checkAgainstLine(data, route.routeId, line) : null,
      });
    }
  }
  return reports;
}

/** Texto do relatório; `problems` conta o que exige atenção (nomes diferentes não contam). */
export function formatReport(reports: RouteReport[]): { text: string; problems: number } {
  const lines: string[] = [];
  let problems = 0;
  for (const rep of reports) {
    lines.push(`\n[${rep.city}] Rota ${rep.routeId} ${rep.routeName}`);
    if (!rep.stations) lines.push("  (sem estações de referência)");
    else {
      for (const m of rep.stations.matches) {
        const far = m.stop && m.distanceM! > MAX_DISTANCE_M;
        const tag = !m.stop || far ? "ERRO" : m.sameName ? "ok  " : "nome";
        if (tag === "ERRO") problems++;
        const where = m.stop
          ? `${m.stop.stopId} "${m.stop.stopName}" a ${Math.round(m.distanceM!)} m`
          : "sem parada no feed";
        lines.push(`  [${tag}] ${m.reference.name}  ->  ${where}`);
      }
      for (const s of rep.stations.extra) {
        problems++;
        lines.push(`  [ERRO] parada do feed sem estação na referência: ${s.stopId} "${s.stopName}"`);
      }
    }
    if (!rep.lineIssues) lines.push("  (sem traçado de referência)");
    else {
      for (const i of rep.lineIssues) {
        problems++;
        const what = i.kind === "far" ? `a ${Math.round(i.distanceM)} m da linha` : "fora de ordem ao longo da linha";
        lines.push(`  [ERRO] traçado: parada ${i.stop.stopId} "${i.stop.stopName}" ${what}`);
      }
      if (!rep.lineIssues.length) lines.push("  [ok  ] todas as paradas sobre a linha e em ordem");
    }
  }
  return { text: lines.join("\n"), problems };
}
