// Gera os JSON do modo estático (um por cidade) a partir do feed GTFS em disco.
// Uso: npm run export:static-json -- [--dir data/gtfs_metrofor] [--out ../frontend-gtfs-metrofor/public/data]
//                                    [--ref data/reference] [--no-reference]
// Não usa banco. Por padrão corrige nome e posição das paradas com os GeoJSON de referência
// (ver src/static/enrich.ts); --no-reference gera o feed puro. Formato em src/static/types.ts.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeStaticCities } from "../static/build.js";
import { loadReferences } from "../static/reference.js";

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

// só roda quando chamado direto (não ao importar nos testes)
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = path.resolve(arg("dir", "data/gtfs_metrofor"));
  const out = path.resolve(arg("out", "../frontend-gtfs-metrofor/public/data"));
  const ref = path.resolve(arg("ref", "data/reference"));
  const raw = process.argv.includes("--no-reference");

  const { written, corrections, issues } = writeStaticCities(dir, out, {
    references: raw ? undefined : loadReferences(ref),
  });
  console.log(`Gerado a partir de ${dir} -> ${out}${raw ? " (feed puro, sem referência)" : ""}`);
  console.table(written.map((w) => ({ arquivo: path.basename(w.file), kB: +(w.bytes / 1024).toFixed(1) })));

  if (!raw) {
    const relevant = corrections.filter((c) => c.renamed || c.movedM > 25);
    console.log(`\nReferência: ${corrections.length} paradas ajustadas (${relevant.length} com mudança de nome ou de mais de 25 m):`);
    for (const c of relevant) {
      const name = c.renamed ? `"${c.before.name}" -> "${c.after.name}"` : `"${c.after.name}"`;
      console.log(`  [${c.city}] parada ${c.stopId} ${name}  movida ${Math.round(c.movedM)} m (casou por ${c.by})`);
    }
    for (const i of issues) console.log(`  [aviso] [${i.city}] parada ${i.stopId}: ${i.message}`);
  }
}
