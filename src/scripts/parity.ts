// Paridade API x modo estático, num banco DESCARTÁVEL (o seu banco não é tocado).
//
// Cria o banco `gtfs_parity_tmp` no mesmo servidor do DATABASE_URL, importa os .txt de
// data/gtfs_metrofor nele, sobe a API na porta 3002 e roda `npm run test:parity` do
// frontend contra ela. No fim apaga o banco. Assim API e JSON saem do MESMO feed e só a
// lógica (SQL x TS) é comparada, sem ruído de correções manuais ou de um banco desatualizado.
//
// O banco recebe as mesmas correções do gerador (referência em data/reference + overrides de rota).
// Uso: npm run parity [-- --dir data/gtfs_metrofor] [--ref data/reference] [--frontend ../frontend-gtfs-metrofor] [--port 3002] [--serve]
//   --serve: só sobe a API (Ctrl+C encerra e apaga o banco), sem rodar os testes.
import "dotenv/config";
import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { importGtfs } from "./import-gtfs.js";
import { buildStaticCitiesDetailed } from "../static/build.js";
import { CITY_DEFINITIONS, ROUTE_CITY } from "../static/cities.js";
import { loadReferences } from "../static/reference.js";

const TMP_DB = "gtfs_parity_tmp";
const SCHEMA = "gtfs_metrofor"; // as consultas da API usam este nome fixo

// espelha src/db/schema/*.ts
export const DDL = `
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.routes(route_id varchar(50) PRIMARY KEY, agency_id varchar(50), city_id varchar(50), route_short_name varchar(50), route_long_name text, route_desc text, route_type smallint NOT NULL, route_url text, route_color varchar(6), route_text_color varchar(6));
CREATE TABLE ${SCHEMA}.stops(stop_id varchar(50) PRIMARY KEY, stop_code varchar(50), stop_name text, stop_desc text, stop_lat double precision, stop_lon double precision, zone_id varchar(50), stop_url text, location_type smallint DEFAULT 0, parent_station varchar(50), stop_timezone text, wheelchair_boarding smallint DEFAULT 0);
CREATE TABLE ${SCHEMA}.trips(route_id varchar(50), service_id varchar(50), trip_id varchar(100) PRIMARY KEY, trip_headsign text, trip_short_name varchar(100), direction_id smallint, block_id varchar(50), shape_id varchar(100), wheelchair_accessible smallint DEFAULT 0);
CREATE TABLE ${SCHEMA}.stop_times(trip_id varchar(100) NOT NULL, arrival_time text, departure_time text, stop_id varchar(50) NOT NULL, stop_sequence integer NOT NULL, stop_headsign text, pickup_type smallint DEFAULT 0, drop_off_type smallint DEFAULT 0, timepoint integer, shape_dist_traveled numeric(12,4), PRIMARY KEY(trip_id, stop_sequence));
CREATE TABLE ${SCHEMA}.calendar(service_id varchar(50) PRIMARY KEY, monday smallint NOT NULL, tuesday smallint NOT NULL, wednesday smallint NOT NULL, thursday smallint NOT NULL, friday smallint NOT NULL, saturday smallint NOT NULL, sunday smallint NOT NULL, start_date date NOT NULL, end_date date NOT NULL);
`;

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

/** Mesmo servidor/credenciais do DATABASE_URL, outro banco. */
export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function setUpDatabase(baseUrl: string, dir: string, refDir: string) {
  if (new URL(baseUrl).pathname.slice(1) === TMP_DB) {
    throw new Error(`DATABASE_URL já aponta para ${TMP_DB}; use o URL do seu banco normal.`);
  }
  const admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`); // sobra de execução interrompida
    await admin.query(`CREATE DATABASE ${TMP_DB}`);
  } finally {
    await admin.end();
  }

  const client = new pg.Client({ connectionString: withDatabase(baseUrl, TMP_DB) });
  await client.connect();
  try {
    await client.query(DDL);
    const result = await importGtfs(client, dir, SCHEMA);
    // GTFS não traz a cidade: mesmo mapa que o gerador dos JSON usa
    for (const [routeId, city] of Object.entries(ROUTE_CITY)) {
      await client.query(`UPDATE ${SCHEMA}.routes SET city_id = $1 WHERE route_id = $2`, [CITY_DEFINITIONS[city].cityId, routeId]);
    }
    // mesmas correções que o gerador aplica (referência + overrides): API e JSON saem dos mesmos dados
    const { cities } = buildStaticCitiesDetailed(dir, { references: loadReferences(refDir) });
    for (const data of Object.values(cities)) {
      for (const s of data.stops) {
        await client.query(
          `UPDATE ${SCHEMA}.stops SET stop_name = $1, stop_lat = $2, stop_lon = $3 WHERE stop_id = $4`,
          [s.stopName, s.stopLat, s.stopLon, s.stopId],
        );
      }
      for (const r of data.routes) {
        await client.query(`UPDATE ${SCHEMA}.routes SET route_type = $1 WHERE route_id = $2`, [r.routeType, r.routeId]);
      }
    }
    console.log("Banco descartável pronto:", JSON.stringify(result));
  } finally {
    await client.end();
  }
}

async function dropDatabase(baseUrl: string) {
  const admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
    console.log(`Banco descartável ${TMP_DB} removido.`);
  } finally {
    await admin.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error("DATABASE_URL ausente (.env)");
  const dir = path.resolve(arg("dir", "data/gtfs_metrofor"));
  const refDir = path.resolve(arg("ref", "data/reference"));
  const frontend = path.resolve(arg("frontend", "../frontend-gtfs-metrofor"));
  const port = Number(arg("port", "3002"));
  const serveOnly = process.argv.includes("--serve");

  let server: import("node:http").Server | undefined;
  let closePool: (() => Promise<void>) | undefined;
  let exitCode = 0;
  const cleanup = async () => {
    server?.close();
    // fechar o pool antes: o DROP ... FORCE derruba conexões ociosas e o pool reclamaria
    await closePool?.().catch(() => {});
    await dropDatabase(baseUrl).catch((e) => console.error("Falha ao remover o banco descartável:", e.message));
  };
  process.once("SIGINT", () => cleanup().finally(() => process.exit(130)));

  try {
    await setUpDatabase(baseUrl, dir, refDir);

    // a API lê DATABASE_URL ao ser importada: só importar DEPOIS de apontar para o banco descartável
    process.env.DATABASE_URL = withDatabase(baseUrl, TMP_DB);
    const { app } = await import("../server.js");
    const { db } = await import("../db/index.js");
    closePool = () => db.$client.end();
    server = app.listen(port);
    await new Promise((resolve) => server!.once("listening", resolve));
    console.log(`API de paridade em http://localhost:${port} (banco ${TMP_DB})`);

    if (serveOnly) {
      console.log("Ctrl+C encerra e apaga o banco.");
      await new Promise(() => {}); // fica no ar
    } else {
      exitCode = await new Promise<number>((resolve) => {
        const child = spawn("npm run test:parity", {
          cwd: frontend,
          shell: true,
          stdio: "inherit",
          env: { ...process.env, VITE_PARITY_API_URL: `http://localhost:${port}` },
        });
        child.on("exit", (code) => resolve(code ?? 1));
      });
    }
  } catch (e) {
    console.error(e);
    exitCode = 1;
  } finally {
    await cleanup();
  }
  process.exit(exitCode);
}
