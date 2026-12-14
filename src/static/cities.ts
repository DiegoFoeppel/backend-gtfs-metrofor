// Definição única das cidades do modo estático. O GTFS não traz cidade (no banco é a coluna
// `routes.city_id`), então cada uma declara aqui as suas rotas; rota nova no feed sem entrada
// faz o gerador falhar. O frontend tem a definição correspondente em `src/config/cities.ts`
// (mesmo nome e mesmo cityId), e `City` em types.ts precisa listar os mesmos nomes.
import type { City } from "./types.js";

export type CityDefinition = {
  /** mesmo `city_id` do banco/API */
  cityId: string;
  routeIds: readonly string[];
};

export const CITY_DEFINITIONS: Record<City, CityDefinition> = {
  fortaleza: { cityId: "1", routeIds: ["1", "2", "3", "7"] },
  sobral: { cityId: "2", routeIds: ["4", "5"] },
  cariri: { cityId: "3", routeIds: ["6"] },
};

export const CITIES = Object.keys(CITY_DEFINITIONS) as City[];

export const ROUTE_CITY: Record<string, City> = Object.fromEntries(
  CITIES.flatMap((city) => CITY_DEFINITIONS[city].routeIds.map((routeId) => [routeId, city])),
);
