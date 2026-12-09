// Enriquece o feed com os arquivos de referência (data/reference/*.geojson): em vez de
// corrigir paradas à mão no banco a cada reimportação, o gerador faz isso sozinho.
//
// Regras (por rota, parada do feed ↔ estação da referência, casadas como em compareStations):
// - coordenada: vem da referência (os pontos oficiais ficam sobre o traçado). Se o casamento foi
//   só pela "mais próxima", só aplica até NEAREST_MAX_M, para não mover uma parada pela estação errada;
// - nome: só a CAPITALIZAÇÃO/acentos, e só quando o nome é o mesmo depois de normalizar e a referência
//   está em caixa mista ("Cohab Iii" → "Cohab III"). Nomes que realmente diferem ("Boulevar" x
//   "Boulevard") ficam como no feed e aparecem no relatório do validate:reference;
// - parada usada por mais de uma rota: vale a primeira correção; uma segunda, diferente, é registrada.
import {
  cleanStationName,
  compareStations,
  distanceMeters,
  normalizeName,
  type CityReference,
} from "./reference.js";
import type { City, StaticCityData, StaticRoute, StaticStop } from "./types.js";

/** Até onde (m) uma parada casada só por proximidade pode ser movida. */
export const NEAREST_MAX_M = 300;

/** Diferenças que o feed não traz e que estavam corrigidas à mão no banco. */
export const ROUTE_OVERRIDES: Record<string, Partial<Pick<StaticRoute, "routeType">>> = {
  "1": { routeType: 1 }, // Linha Sul é metrô (o feed diz 0)
};

export type StopCorrection = {
  city: City;
  routeId: string;
  stopId: string;
  by: "name" | "similar" | "nearest";
  before: { name: string; lat: number; lon: number };
  after: { name: string; lat: number; lon: number };
  /** quanto a parada andou, em metros */
  movedM: number;
  renamed: boolean;
};

export type EnrichIssue = { city: City; routeId: string; stopId: string; message: string };

const hasLowercase = (s: string) => s !== s.toUpperCase();

export function applyReference(
  cities: Record<City, StaticCityData>,
  references: Partial<Record<City, CityReference>>,
): { corrections: StopCorrection[]; issues: EnrichIssue[] } {
  const corrections: StopCorrection[] = [];
  const issues: EnrichIssue[] = [];

  for (const city of Object.keys(cities) as City[]) {
    const ref = references[city];
    if (!ref) continue;
    const data = cities[city];
    const done = new Map<string, StopCorrection>();

    for (const route of data.routes) {
      const stations = ref.stations.get(route.routeId);
      if (!stations) continue;

      const ids = new Set(
        data.trips.filter((t) => t.routeId === route.routeId).flatMap((t) => t.stopTimes.map((s) => s[0])),
      );
      const stops = data.stops.filter((s) => ids.has(s.stopId));
      const others = [...ref.stations.entries()].filter(([id]) => id !== route.routeId).flatMap(([, l]) => l);

      for (const m of compareStations(stops, stations, others).matches) {
        if (!m.stop || !m.by) continue;
        const stop: StaticStop = m.stop;

        if (m.by === "nearest" && m.distanceM! > NEAREST_MAX_M) {
          issues.push({
            city, routeId: route.routeId, stopId: stop.stopId,
            message: `"${stop.stopName}" casou com "${m.reference.name}" só por proximidade, a ${Math.round(m.distanceM!)} m: não corrigida`,
          });
          continue;
        }

        const cleaned = cleanStationName(m.reference.name);
        const rename = m.sameName && hasLowercase(cleaned) && normalizeName(cleaned) === normalizeName(stop.stopName);
        const after = {
          name: rename ? cleaned : stop.stopName,
          lat: m.reference.lat,
          lon: m.reference.lon,
        };

        const previous = done.get(stop.stopId);
        if (previous) {
          const gap = distanceMeters({ lat: previous.after.lat, lon: previous.after.lon }, after);
          if (gap > 5) {
            issues.push({
              city, routeId: route.routeId, stopId: stop.stopId,
              message: `"${stop.stopName}" já corrigida por outra rota; a referência desta difere em ${Math.round(gap)} m (mantida a primeira)`,
            });
          }
          continue;
        }

        const before = { name: stop.stopName, lat: stop.stopLat, lon: stop.stopLon };
        const correction: StopCorrection = {
          city, routeId: route.routeId, stopId: stop.stopId, by: m.by, before, after,
          movedM: distanceMeters(before, after),
          renamed: after.name !== before.name,
        };
        stop.stopName = after.name;
        stop.stopLat = after.lat;
        stop.stopLon = after.lon;
        done.set(stop.stopId, correction);
        corrections.push(correction);
      }
    }
  }
  return { corrections, issues };
}
