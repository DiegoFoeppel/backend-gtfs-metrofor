// Compara as paradas do feed com os GeoJSON de referência (exportados do site do
// Metrofor / Google Maps, em data/reference/). Só relata: não altera nenhum dado.
import fs from "node:fs";
import path from "node:path";
import type { StaticCityData, StaticStop } from "./types.js";

export type ReferenceStation = { name: string; lat: number; lon: number };

/** Cada arquivo de referência cobre uma rota do feed. */
export const REFERENCE_FILES = [
  { file: "Linha Norte do VLT de Sobral.geojson", city: "sobral", routeId: "4" },
  { file: "Linha Sul do VLT de Sobral.geojson", city: "sobral", routeId: "5" },
  { file: "VLT do Cariri.geojson", city: "cariri", routeId: "6" },
] as const;

/** Distância (m) a partir da qual uma parada do feed é considerada fora do lugar. */
export const MAX_DISTANCE_M = 150;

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
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

/** Estações (Points) de um GeoJSON; ignora a linha. GeoJSON usa [lon, lat]. */
export function readReferenceStations(file: string): ReferenceStation[] {
  const geo = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  return (geo.features ?? [])
    .filter((f: any) => f.geometry?.type === "Point")
    .map((f: any) => ({
      name: String(f.properties?.Name ?? f.properties?.name ?? ""),
      lon: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
    }));
}

export type StationMatch = {
  reference: ReferenceStation;
  stop: StaticStop | null;
  distanceM: number | null;
  /** nomes iguais depois de normalizar */
  sameName: boolean;
};

export type ReferenceReport = {
  routeId: string;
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
export function compareRoute(
  data: StaticCityData,
  routeId: string,
  reference: ReferenceStation[],
  otherStations: ReferenceStation[] = [],
): ReferenceReport {
  const stopIds = new Set(
    data.trips.filter((t) => t.routeId === routeId).flatMap((t) => t.stopTimes.map((s) => s[0])),
  );
  const stops = data.stops.filter((s) => stopIds.has(s.stopId));

  const usedRef = new Set<ReferenceStation>();
  const usedStop = new Set<string>();
  const matched = new Map<ReferenceStation, StaticStop>();
  const pair = (r: ReferenceStation, s: StaticStop) => {
    usedRef.add(r);
    usedStop.add(s.stopId);
    matched.set(r, s);
  };

  const byName = (maxEdit: number) => {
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
      if (best) pair(r, best);
    }
  };
  byName(0);
  byName(2);

  const rest = reference
    .filter((r) => !usedRef.has(r))
    .flatMap((r) =>
      stops
        .filter((s) => !usedStop.has(s.stopId))
        .map((s) => ({ r, s, d: distanceMeters(r, { lat: s.stopLat, lon: s.stopLon }) })),
    )
    .sort((a, b) => a.d - b.d);
  for (const { r, s } of rest) {
    if (!usedRef.has(r) && !usedStop.has(s.stopId)) pair(r, s);
  }

  const matches: StationMatch[] = reference.map((r) => {
    const s = matched.get(r) ?? null;
    return {
      reference: r,
      stop: s,
      distanceM: s ? distanceMeters(r, { lat: s.stopLat, lon: s.stopLon }) : null,
      sameName: !!s && normalizeName(r.name) === normalizeName(s.stopName),
    };
  });

  const sharedWithOther = (s: StaticStop) =>
    otherStations.some((o) => editDistance(normalizeName(o.name), normalizeName(s.stopName)) <= 2);

  return {
    routeId,
    matches,
    missing: matches.filter((m) => !m.stop || m.distanceM! > MAX_DISTANCE_M).map((m) => m.reference),
    extra: stops.filter((s) => !usedStop.has(s.stopId) && !sharedWithOther(s)),
  };
}

export function compareAll(
  cities: Record<string, StaticCityData>,
  referenceDir: string,
): ReferenceReport[] {
  const loaded = REFERENCE_FILES.map((f) => ({
    ...f,
    stations: readReferenceStations(path.join(referenceDir, f.file)),
  }));
  return loaded.map(({ city, routeId, stations }) =>
    compareRoute(
      cities[city],
      routeId,
      stations,
      loaded.filter((o) => o.city === city && o.routeId !== routeId).flatMap((o) => o.stations),
    ),
  );
}

/** Texto do relatório; `problems` conta o que exige atenção (nomes diferentes não contam). */
export function formatReport(reports: ReferenceReport[]): { text: string; problems: number } {
  const lines: string[] = [];
  let problems = 0;
  for (const rep of reports) {
    lines.push(`\nRota ${rep.routeId}`);
    for (const m of rep.matches) {
      const far = m.stop && m.distanceM! > MAX_DISTANCE_M;
      const tag = !m.stop || far ? "ERRO" : m.sameName ? "ok  " : "nome";
      if (tag === "ERRO") problems++;
      const where = m.stop
        ? `${m.stop.stopId} "${m.stop.stopName}" a ${Math.round(m.distanceM!)} m`
        : "sem parada no feed";
      lines.push(`  [${tag}] ${m.reference.name}  ->  ${where}`);
    }
    for (const s of rep.extra) {
      problems++;
      lines.push(`  [ERRO] parada do feed sem estação na referência: ${s.stopId} "${s.stopName}"`);
    }
  }
  return { text: lines.join("\n"), problems };
}
