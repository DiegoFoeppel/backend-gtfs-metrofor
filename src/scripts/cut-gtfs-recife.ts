// Recorta o feed do Grande Recife (~250 MB, quase todo de ônibus) só com o que é da CBTU
// (metrô e VLT). O feed completo não é versionado; o recorte (data/gtfs_recife/) é.
// Uso: npm run cut:gtfs-recife -- --in <pasta do feed completo> [--out data/gtfs_recife]
// stop_times.txt e shapes.txt são lidos em fluxo (não cabem bem na memória).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "csv-parse";
import { stringify } from "csv-stringify/sync";
import { readCsv } from "./import-gtfs.js";

const AGENCY_ID = "metrorec";

type Row = Record<string, string>;

async function filterStream(file: string, keep: (row: Row) => boolean): Promise<Row[]> {
  const out: Row[] = [];
  const parser = fs.createReadStream(file).pipe(parse({ columns: true, bom: true, skip_empty_lines: true }));
  for await (const row of parser as AsyncIterable<Row>) if (keep(row)) out.push(row);
  return out;
}

export async function cutFeed(inDir: string, outDir: string) {
  const read = (file: string) => readCsv(path.join(inDir, file));
  const has = (file: string) => fs.existsSync(path.join(inDir, file));

  const agency = read("agency.txt").filter((r) => r.agency_id === AGENCY_ID);
  const routes = read("routes.txt").filter((r) => r.agency_id === AGENCY_ID);
  if (!routes.length) throw new Error(`Nenhuma rota da agência "${AGENCY_ID}" em ${inDir}`);
  const routeIds = new Set(routes.map((r) => r.route_id));

  const trips = read("trips.txt").filter((r) => routeIds.has(r.route_id));
  const tripIds = new Set(trips.map((r) => r.trip_id));
  const serviceIds = new Set(trips.map((r) => r.service_id));
  const shapeIds = new Set(trips.map((r) => r.shape_id).filter(Boolean));

  const stopTimes = await filterStream(path.join(inDir, "stop_times.txt"), (r) => tripIds.has(r.trip_id));
  const stopIds = new Set(stopTimes.map((r) => r.stop_id));
  const allStops = read("stops.txt");
  for (const s of allStops) if (stopIds.has(s.stop_id) && s.parent_station) stopIds.add(s.parent_station);

  const files: Record<string, Row[]> = {
    "agency.txt": agency,
    "routes.txt": routes,
    "trips.txt": trips,
    "stop_times.txt": stopTimes,
    "stops.txt": allStops.filter((r) => stopIds.has(r.stop_id)),
    "calendar.txt": read("calendar.txt").filter((r) => serviceIds.has(r.service_id)),
    "feed_info.txt": read("feed_info.txt"),
  };
  if (has("calendar_dates.txt")) {
    files["calendar_dates.txt"] = read("calendar_dates.txt").filter((r) => serviceIds.has(r.service_id));
  }
  if (has("shapes.txt")) {
    files["shapes.txt"] = await filterStream(path.join(inDir, "shapes.txt"), (r) => shapeIds.has(r.shape_id));
  }

  fs.mkdirSync(outDir, { recursive: true });
  return Object.entries(files).map(([file, rows]) => {
    const target = path.join(outDir, file);
    // sem linhas (ex.: calendar_dates sem exceções) o arquivo sai só quando há cabeçalho
    if (rows.length) fs.writeFileSync(target, stringify(rows, { header: true }));
    else fs.rmSync(target, { force: true });
    return { arquivo: file, linhas: rows.length };
  });
}

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const input = arg("in", "");
  if (!input) throw new Error("Informe a pasta do feed completo: --in <pasta>");
  console.table(await cutFeed(path.resolve(input), path.resolve(arg("out", "data/gtfs_recife"))));
}
