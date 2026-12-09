// Gera os JSON do modo estático (um por cidade) a partir do feed GTFS em disco.
// Uso: npm run export:static-json -- [--dir data/gtfs_metrofor] [--out ../frontend-gtfs-metrofor/public/data]
// Não usa banco. Formato em src/static/types.ts.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeStaticCities } from "../static/build.js";

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

// só roda quando chamado direto (não ao importar nos testes)
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = path.resolve(arg("dir", "data/gtfs_metrofor"));
  const out = path.resolve(arg("out", "../frontend-gtfs-metrofor/public/data"));
  const written = writeStaticCities(dir, out);
  console.log(`Gerado a partir de ${dir} -> ${out}`);
  console.table(written.map((w) => ({ arquivo: path.basename(w.file), kB: +(w.bytes / 1024).toFixed(1) })));
}
