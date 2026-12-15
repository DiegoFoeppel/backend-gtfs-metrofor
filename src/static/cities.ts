// Definição única das cidades do modo estático. O GTFS não traz cidade (no banco é a coluna
// `routes.city_id`), então cada uma declara aqui o feed e as suas rotas; rota nova no feed sem
// entrada faz o gerador falhar. O frontend tem a definição correspondente em `src/config/cities.ts`
// (mesmo nome e mesmo cityId), e `City` em types.ts precisa listar os mesmos nomes.
import type { City } from "./types.js";

/** Pasta de cada feed GTFS. */
export const FEEDS = {
  metrofor: "data/gtfs_metrofor",
  /** recorte feito por `npm run cut:gtfs-recife` */
  recife: "data/gtfs_recife",
} as const;

export type FeedName = keyof typeof FEEDS;

export type CityDefinition = {
  /** mesmo `city_id` do banco/API (Recife só existe no modo estático) */
  cityId: string;
  feed: FeedName;
  /** `Cidade_n` da cidade nos dados do ITDP, que a deixam de fora (ver itdp.ts) */
  itdpName: string;
  routeIds: readonly string[];
  /** ajuste do nome das paradas que o feed traz (sem referência para corrigir) */
  stopName?: (name: string) => string;
};

export const CITY_DEFINITIONS: Record<City, CityDefinition> = {
  fortaleza: { cityId: "1", feed: "metrofor", itdpName: "Fortaleza", routeIds: ["1", "2", "3", "7"] },
  sobral: { cityId: "2", feed: "metrofor", itdpName: "Sobral", routeIds: ["4", "5"] },
  cariri: { cityId: "3", feed: "metrofor", itdpName: "Juazeiro do Norte", routeIds: ["6"] },
  recife: {
    cityId: "4",
    feed: "recife",
    itdpName: "Recife",
    routeIds: ["METRO_CENTRO1", "METRO_CENTRO2", "METRO_SUL", "VLT_CABO", "VLT_CURADO"],
    stopName: (name) => name.replace(/^Estação\s+/i, ""),
  },
};

export const CITIES = Object.keys(CITY_DEFINITIONS) as City[];

export const citiesOfFeed = (feed: FeedName) => CITIES.filter((c) => CITY_DEFINITIONS[c].feed === feed);

export const ROUTE_CITY: Record<string, City> = Object.fromEntries(
  CITIES.flatMap((city) => CITY_DEFINITIONS[city].routeIds.map((routeId) => [routeId, city])),
);
