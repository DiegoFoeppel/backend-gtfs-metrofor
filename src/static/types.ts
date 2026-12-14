// Contrato do JSON do modo estático (um arquivo por cidade).
// CÓPIA de frontend-gtfs-metrofor/src/static/types.ts: os repos são separados,
// então qualquer mudança aqui precisa ser espelhada lá (e subir STATIC_SCHEMA_VERSION).
// Detalhes em frontend-gtfs-metrofor/docs/static-mode.md.

export const STATIC_SCHEMA_VERSION = 1;

export type City = "fortaleza" | "sobral" | "cariri" | "recife";

export type StaticRoute = {
  routeId: string;
  agencyId: string;
  cityId: string;
  routeShortName: string | null;
  routeLongName: string;
  routeDesc: string;
  routeType: number;
  routeUrl: string;
  routeColor: string;
  routeTextColor: string;
  stopCount: number;
};

export type StaticStop = {
  stopId: string;
  stopCode: string;
  stopName: string;
  stopLat: number;
  stopLon: number;
};

export type StaticService = {
  serviceId: string;
  /** Índice 0 = segunda … 6 = domingo (ISO). */
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
  startDate: string; // YYYY-MM-DD
  endDate: string;
};

/** [stopId, arrival, departure], "HH:MM:SS" (pode passar de 24h), nunca vazios. */
export type StaticStopTime = [stopId: string, arrival: string, departure: string];

export type StaticTrip = {
  tripId: string;
  routeId: string;
  directionId: number;
  headsign: string; // sem espaços nas pontas
  serviceId: string;
  stopTimes: StaticStopTime[]; // em ordem de stop_sequence
};

export type StaticFeedInfo = { version: string; startDate: string; endDate: string };

export type StaticCityData = {
  schemaVersion: typeof STATIC_SCHEMA_VERSION;
  city: City;
  cityId: string;
  feed: StaticFeedInfo;
  services: StaticService[];
  routes: StaticRoute[];
  stops: StaticStop[];
  trips: StaticTrip[];
};
