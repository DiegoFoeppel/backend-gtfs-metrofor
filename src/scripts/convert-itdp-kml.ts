// Converte o KML do mapa de TMA do ITDP nos GeoJSON de data/itdp/ (só trem, metrô, VLT e
// monotrilho). Uso: npm run convert:itdp -- --in <TMA_2025.kml> [--out data/itdp]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ItdpFeature } from "../static/itdp.js";

const MODES = new Set(["Metrô", "Trem", "VLT", "Monotrilho"]); // sem BRT e sem barca
const LINE_FOLDERS = ["Metro_Trem_Barca_Corredores", "VLT_Monotrilho_Corredores"];
const STATION_FOLDERS = ["Metro_Trem_Barca_Estações", "VLT_Monotrilho_Estações"];

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** Valor de texto do KML: dentro de CDATA é literal; fora, vem com entidades. */
const decode = (text: string) =>
  text.startsWith("<![CDATA[")
    ? text.slice("<![CDATA[".length, -"]]>".length)
    : text.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ENTITIES[e]);

const round = (n: number) => Math.round(n * 1e5) / 1e5;

const points = (coordinates: string) =>
  coordinates
    .trim()
    .split(/\s+/)
    .map((tuple) => tuple.split(",").slice(0, 2).map((n) => round(Number(n))));

/** Um corredor pode vir em várias partes (MultiGeometry): todas são mantidas. */
function geometry(placemark: string): ItdpFeature["geometry"] {
  const parts = [...placemark.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/g)].map((m) =>
    points(m[1]),
  );
  if (!parts.length) throw new Error("ITDP: placemark sem coordenadas");
  if (placemark.includes("<Point>")) return { type: "Point", coordinates: parts[0][0] };
  return parts.length === 1
    ? { type: "LineString", coordinates: parts[0] }
    : { type: "MultiLineString", coordinates: parts };
}

function properties(placemark: string) {
  const result: Record<string, unknown> = {};
  for (const [, key, value] of placemark.matchAll(
    /<Data name="([^"]*)">\s*(?:<value>([\s\S]*?)<\/value>|<value\/>)\s*<\/Data>/g,
  )) {
    if (value === undefined || key === "descrição") continue;
    const text = decode(value);
    result[key] = key === "Ano" && Number.isFinite(Number(text)) ? Math.trunc(Number(text)) : text;
  }
  return result;
}

export function convertItdpKml(kml: string) {
  const folders = new Map(
    kml
      .split("<Folder>")
      .slice(1)
      .map((folder) => [folder.match(/<name>([^<]*)<\/name>/)?.[1] ?? "", folder]),
  );
  const features = (names: string[]) =>
    names.flatMap((name) => {
      const folder = folders.get(name);
      if (!folder) throw new Error(`ITDP: pasta "${name}" não encontrada no KML`);
      return folder
        .split(/<Placemark[\s>]/)
        .slice(1)
        .flatMap((placemark) => {
          const props = properties(placemark);
          if (!MODES.has(String(props["Modo"]))) return [];
          return [{ type: "Feature", geometry: geometry(placemark), properties: props }];
        });
    });
  return { trilhos: features(LINE_FOLDERS), estacoes: features(STATION_FOLDERS) };
}

// só roda quando chamado direto (não ao importar nos testes)
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name: string, fallback?: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
  };
  const input = arg("in");
  if (!input) throw new Error("Informe o KML: npm run convert:itdp -- --in <TMA_2025.kml>");
  const out = path.resolve(arg("out", "data/itdp")!);
  fs.mkdirSync(out, { recursive: true });
  for (const [name, features] of Object.entries(convertItdpKml(fs.readFileSync(input, "utf8")))) {
    fs.writeFileSync(
      path.join(out, `${name}.geojson`),
      JSON.stringify({ type: "FeatureCollection", features }),
    );
    console.log(`${name}: ${features.length} feições`);
  }
}
