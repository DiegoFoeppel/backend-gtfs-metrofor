import { sql, type SQL } from "drizzle-orm";
import { db } from "./index.js";

// "HH:MM:SS" (aceita 24h+) -> minutos desde a meia-noite
export const minutesOfDay = (column: SQL) =>
  sql`(split_part(${column}, ':', 1)::int * 60 + split_part(${column}, ':', 2)::int)`;

// minuto atual em America/Fortaleza (independe do fuso do servidor/banco)
export const nowMinutesFortaleza = sql`(
  EXTRACT(HOUR FROM now() AT TIME ZONE 'America/Fortaleza')::int * 60 +
  EXTRACT(MINUTE FROM now() AT TIME ZONE 'America/Fortaleza')::int
)`;

export const getShape = async (routeId: string) =>
  db.execute(sql`
            SELECT jsonb_build_object(
        'features',
        jsonb_agg(
        to_jsonb(t) - 'wkb_geometry'||
        jsonb_build_object(
            'coordinates',
            (
            SELECT jsonb_agg(
                jsonb_build_object(
                'latitude', ST_Y(p.geom),
                'longitude', ST_X(p.geom)
                )
            )
            FROM ST_DumpPoints(ST_Transform(t.wkb_geometry, 4326)) AS p
            )
        )
        )
    )
    FROM gtfs_metrofor.linhas_metro t
    where route_id = ${routeId};
    `);

export const getDirections = async (routeId: string) => {
  const result = await db.execute(sql`
    SELECT DISTINCT direction_id AS "id", trip_headsign AS label
    FROM gtfs_metrofor.trips
    WHERE route_id = ${routeId}
    ORDER BY direction_id
  `);
  return result.rows;
};

// paradas de um sentido, usando a trip mais completa
export const getStops = async (routeId: string, directionId: number) => {
  const result = await db.execute(sql`
    WITH best_trip AS (
      SELECT t.trip_id
      FROM gtfs_metrofor.trips t
      JOIN gtfs_metrofor.stop_times st ON st.trip_id = t.trip_id
      WHERE t.route_id = ${routeId}
        AND t.direction_id = ${directionId}
      GROUP BY t.trip_id
      ORDER BY COUNT(*) DESC
      LIMIT 1
    )
    SELECT
      s.stop_id   AS "stopId",
      s.stop_name AS "stopName",
      s.stop_code AS "stopCode",
      s.stop_lat  AS "stopLat",
      s.stop_lon  AS "stopLon"
    FROM gtfs_metrofor.stop_times st
    JOIN gtfs_metrofor.stops s ON s.stop_id = st.stop_id
    WHERE st.trip_id = (SELECT trip_id FROM best_trip)
    ORDER BY st.stop_sequence
  `);
  return result.rows;
};

// export const getStops = async (routeId: string) => {
//   const [trip] = await db
//     .select()
//     .from(trips)
//     .where(eq(trips.routeId, routeId))
//     .limit(1);

//   console.log("trip", trip.directionId);

//   const stops = await db.execute(sql`SELECT
//         s.stop_id as "stopId",
//         s.stop_name as "stopName",
//         s.stop_code as "stopCode",
//         s.stop_lat as "stopLat",
//         s.stop_lon as "stopLon"
//         -- t.direction_id as "directionId"
//         FROM gtfs_metrofor.stop_times st
//         JOIN gtfs_metrofor.stops s
//         ON s.stop_id = st.stop_id
//         JOIN gtfs_metrofor.trips t
//         ON t.trip_id = st.trip_id
//         JOIN gtfs_metrofor.routes r
//         ON r.route_id = t.route_id
//         WHERE t.route_id = ${routeId}
//         AND t.trip_id = ${trip.tripId}
//         AND t.direction_id = '0'
//         ORDER BY st.stop_sequence;`);

//   return stops.rows;
// };

// "HH:MM:SS" (aceita 24h+) -> segundos desde a meia-noite
const secondsOfDay = (column: SQL) =>
  sql`(split_part(${column}, ':', 1)::int * 3600 + split_part(${column}, ':', 2)::int * 60 + split_part(${column}, ':', 3)::int)`;

// "YYYY-MM-DD" que existe no calendário (rejeita 2026-02-30, por exemplo)
export const isIsoDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
};

// o serviço da viagem `t` roda na data? (null = hoje em Fortaleza)
// calendar_dates (feriados) não é importado, então não entra no filtro.
export const runsOn = (date: string | null) => {
  const day = sql`COALESCE(${date}::date, (now() AT TIME ZONE 'America/Fortaleza')::date)`;
  return sql`EXISTS (
    SELECT 1 FROM gtfs_metrofor.calendar c
    WHERE c.service_id = t.service_id
      AND ${day} BETWEEN c.start_date AND c.end_date
      AND (ARRAY[c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday, c.sunday])
          [EXTRACT(ISODOW FROM ${day})::int] = 1
  )`;
};

// viagens de hoje (calendar, fuso de Fortaleza) com o horário em cada parada.
export const getTrips = async (routeId: string, directionId: number | null) => {
  const result = await db.execute(sql`
    SELECT
      t.trip_id AS "tripId",
      t.direction_id AS "directionId",
      TRIM(t.trip_headsign) AS headsign,
      json_agg(
        json_build_object(
          'stopId', st.stop_id,
          'arrival', LEFT(COALESCE(st.arrival_time, st.departure_time), 5),
          'departure', LEFT(COALESCE(st.departure_time, st.arrival_time), 5)
        ) ORDER BY st.stop_sequence
      ) AS "stopTimes"
    FROM gtfs_metrofor.trips t
    JOIN gtfs_metrofor.stop_times st ON st.trip_id = t.trip_id
    WHERE t.route_id = ${routeId}
      AND (${directionId}::int IS NULL OR t.direction_id = ${directionId}::int)
      AND ${runsOn(null)}
    GROUP BY t.trip_id, t.direction_id, t.trip_headsign
    ORDER BY t.direction_id, MIN(st.departure_time)
  `);
  return result.rows;
};

// tempo de viagem direto (sem baldeação) entre duas paradas de uma linha:
// chegada em `to` menos saída de `from`, na mesma viagem, com `to` depois de `from`.
// Só entram as viagens que rodam em `date` (null = hoje).
export const getTravelTime = async (
  routeId: string,
  fromStopId: string,
  toStopId: string,
  directionId: number | null,
  date: string | null = null,
) => {
  const result = await db.execute(sql`
    WITH durations AS (
      SELECT
        ${secondsOfDay(sql`COALESCE(b.arrival_time, b.departure_time)`)}
        - ${secondsOfDay(sql`COALESCE(a.departure_time, a.arrival_time)`)} AS seconds
      FROM gtfs_metrofor.trips t
      JOIN gtfs_metrofor.stop_times a
        ON a.trip_id = t.trip_id AND a.stop_id = ${fromStopId}
      JOIN gtfs_metrofor.stop_times b
        ON b.trip_id = t.trip_id AND b.stop_id = ${toStopId}
       AND b.stop_sequence > a.stop_sequence
      WHERE t.route_id = ${routeId}
        AND (${directionId}::int IS NULL OR t.direction_id = ${directionId}::int)
        AND ${runsOn(date)}
    )
    SELECT
      COUNT(*)::int AS trips,
      ROUND(MIN(seconds) / 60.0)::int AS "minMinutes",
      ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) / 60.0)::int AS minutes,
      ROUND(MAX(seconds) / 60.0)::int AS "maxMinutes"
    FROM durations
  `);
  return result.rows[0] as {
    trips: number;
    minMinutes: number | null;
    minutes: number | null;
    maxMinutes: number | null;
  };
};
