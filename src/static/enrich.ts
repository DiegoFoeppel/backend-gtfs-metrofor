// Enriquece o feed com os arquivos de referência (data/reference/*.geojson): em vez de
// corrigir paradas à mão no banco a cada reimportação, o gerador faz isso sozinho.
//
// Regras (por rota, parada do feed ↔ estação da referência, casadas como em compareStations):
// - coordenada: vem da referência (os pontos oficiais ficam sobre o traçado). Se o casamento foi
//   só pela "mais próxima", só aplica até NEAREST_MAX_M, para não mover uma parada pela estação errada;
// - nome: vem da referência (grafia do site; o feed tem erros como "Boulevar", "Raquel", "Cohab Iii").
//   Fortaleza vem em MAIÚSCULAS e é convertida para Título (de/da/do em minúscula). O sufixo de
//   desambiguação do feed ("Parangaba - Ne") é mantido, em maiúsculas. NAME_OVERRIDES corrige
//   erros da própria referência, conferidos no site oficial;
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

/** Erros de digitação da referência (chave: nome normalizado dela) → nome certo. */
export const NAME_OVERRIDES: Record<string, string> = {
  "alto da brasil": "Alto da Brasília", // site oficial: https://www.ce.gov.br/metrofor/vlt-sobral/
  "pontes viera": "Pontes Vieira", // Av. Pontes Vieira; não consta no site oficial
};

const LOWER_WORDS = new Set(["de", "da", "do", "das", "dos", "e"]);

/** "SÃO JOÃO DO TAUAPE" → "São João do Tauape"; nomes que já estão em caixa mista ficam como estão. */
export function toDisplayName(name: string): string {
  const cleaned = cleanStationName(name);
  const override = NAME_OVERRIDES[normalizeName(cleaned)];
  if (override) return override;
  if (cleaned !== cleaned.toUpperCase()) return cleaned;
  return cleaned
    .toLocaleLowerCase("pt-BR")
    .split(" ")
    .map((w, i) => (i > 0 && LOWER_WORDS.has(w) ? w : w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1)))
    .join(" ");
}

/** Mantém o sufixo de desambiguação do feed: "Parangaba - Ne" → " - NE". */
function feedSuffix(stopName: string): string {
  const i = stopName.indexOf(" - ");
  return i > -1 ? " - " + stopName.slice(i + 3).toUpperCase() : "";
}

/** Diferenças que o feed não traz e que estavam corrigidas à mão no banco. */
export const ROUTE_OVERRIDES: Record<
  string,
  Partial<Pick<StaticRoute, "routeType" | "routeLongName" | "routeDesc" | "routeColor" | "routeTextColor">>
> = {
  "1": { routeType: 1 }, // Linha Sul é metrô (o feed diz 0)
  // Recife: o feed não traz cores e o nome longo é o par de terminais (que o app mostra à parte)
  METRO_CENTRO1: recife("Linha Centro - Camaragibe", "Recife - Camaragibe", "d62828"),
  METRO_CENTRO2: recife("Linha Centro - Jaboatão", "Recife - Jaboatão", "e8760c"),
  METRO_SUL: recife("Linha Sul", "Recife - Cajueiro Seco", "7b2cbf"),
  VLT_CABO: recife("VLT Cabo", "Cabo - Cajueiro Seco", "1d70b8"),
  VLT_CURADO: recife("VLT Curado", "Curado - Cajueiro Seco", "2f9e4f"),
};

function recife(routeLongName: string, routeDesc: string, routeColor: string) {
  return { routeLongName, routeDesc, routeColor, routeTextColor: "FFFFFF" };
}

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

        const after = {
          name: toDisplayName(m.reference.name) + feedSuffix(stop.stopName),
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
