// Traçado das linhas a partir do shapes.txt do feed, no formato GeoJSON que o frontend desenha
// (`src/data/<cidade>-lines.json`). Usa o shape do sentido 0 (o mais frequente) de cada rota.
import fs from "node:fs";
import path from "node:path";
import { readCsv } from "../scripts/import-gtfs.js";
import type { StaticCityData } from "./types.js";

export function buildLines(dir: string, data: StaticCityData) {
  const shapeByTrip = new Map(readCsv(path.join(dir, "trips.txt")).map((t) => [t.trip_id, t.shape_id]));
  const points = new Map<string, { seq: number; point: [number, number] }[]>();
  for (const r of readCsv(path.join(dir, "shapes.txt"))) {
    const list = points.get(r.shape_id) ?? [];
    // 6 casas (~10 cm) bastam
    const round = (v: string) => Math.round(Number(v) * 1e6) / 1e6;
    list.push({ seq: Number(r.shape_pt_sequence), point: [round(r.shape_pt_lon), round(r.shape_pt_lat)] });
    points.set(r.shape_id, list);
  }

  const features = data.routes.map((route) => {
    const count = new Map<string, number>();
    for (const t of data.trips) {
      if (t.routeId !== route.routeId || t.directionId !== 0) continue;
      const shape = shapeByTrip.get(t.tripId);
      if (shape) count.set(shape, (count.get(shape) ?? 0) + 1);
    }
    const [shapeId] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
    const line = points.get(shapeId ?? "");
    if (!line) throw new Error(`Rota ${route.routeId}: sem traçado em shapes.txt`);
    return {
      type: "Feature",
      id: route.routeId,
      properties: { name: route.routeLongName, routeId: route.routeId },
      geometry: {
        type: "LineString",
        coordinates: line.sort((a, b) => a.seq - b.seq).map((p) => p.point),
      },
    };
  });

  return { type: "FeatureCollection", features };
}

export function writeLines(dir: string, data: StaticCityData, outDir: string) {
  const file = path.join(outDir, `${data.city}-lines.json`);
  const { features } = buildLines(dir, data);
  const text = `{"type":"FeatureCollection","features":[\n${features.map((f) => JSON.stringify(f)).join(",\n")}\n]}\n`;
  fs.writeFileSync(file, text);
  return { file, bytes: Buffer.byteLength(text) };
}
