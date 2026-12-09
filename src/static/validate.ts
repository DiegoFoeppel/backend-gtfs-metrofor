// CÓPIA de frontend-gtfs-metrofor/src/static/validate.ts (repos separados: manter em sincronia).
import { STATIC_SCHEMA_VERSION, type StaticCityData } from "./types.js";

const TIME = /^\d{2,}:[0-5]\d:[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Confere a integridade de um `StaticCityData`: devolve a lista de problemas
 * (vazia = ok). Serve para testes, para o gerador e para validar o que o
 * navegador baixar.
 */
export function validateStaticCityData(data: StaticCityData): string[] {
  const errors: string[] = [];

  if (data.schemaVersion !== STATIC_SCHEMA_VERSION) {
    errors.push(`schemaVersion ${data.schemaVersion} != ${STATIC_SCHEMA_VERSION}`);
  }

  const routeIds = new Set(data.routes.map((r) => r.routeId));
  const stopIds = new Set(data.stops.map((s) => s.stopId));
  const serviceIds = new Set(data.services.map((s) => s.serviceId));

  const dup = (label: string, ids: string[]) => {
    if (new Set(ids).size !== ids.length) errors.push(`${label} duplicado(s)`);
  };
  dup("routeId", data.routes.map((r) => r.routeId));
  dup("stopId", data.stops.map((s) => s.stopId));
  dup("tripId", data.trips.map((t) => t.tripId));

  for (const r of data.routes) {
    if (r.cityId !== data.cityId) {
      errors.push(`rota ${r.routeId}: cityId ${r.cityId} != ${data.cityId}`);
    }
  }

  for (const s of data.services) {
    if (!DATE.test(s.startDate) || !DATE.test(s.endDate)) {
      errors.push(`service ${s.serviceId}: data fora de YYYY-MM-DD`);
    }
  }

  const usedStops = new Set<string>();
  for (const t of data.trips) {
    const where = `viagem ${t.tripId}`;
    if (!routeIds.has(t.routeId)) errors.push(`${where}: rota ${t.routeId} inexistente`);
    if (!serviceIds.has(t.serviceId)) errors.push(`${where}: service ${t.serviceId} inexistente`);
    if (t.headsign !== t.headsign.trim()) errors.push(`${where}: headsign com espaços nas pontas`);
    if (t.stopTimes.length < 2) errors.push(`${where}: menos de 2 paradas`);

    let prev = -1;
    for (const [stopId, arrival, departure] of t.stopTimes) {
      usedStops.add(stopId);
      if (!stopIds.has(stopId)) errors.push(`${where}: parada ${stopId} inexistente`);
      if (!TIME.test(arrival) || !TIME.test(departure)) {
        errors.push(`${where}: horário inválido em ${stopId} (${arrival} / ${departure})`);
        continue;
      }
      const secs = toSeconds(departure);
      if (secs < prev) errors.push(`${where}: horários fora de ordem em ${stopId}`);
      prev = secs;
    }
  }

  for (const id of stopIds) {
    if (!usedStops.has(id)) errors.push(`parada ${id} sem nenhuma viagem`);
  }

  return errors;
}

function toSeconds(time: string): number {
  const [h, m, s] = time.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}
