// Gera os JSON do modo estático (um por cidade) a partir dos feeds GTFS em disco.
// Uso: npm run export:static-json -- [--out ../frontend-gtfs-metrofor/public/data]
//        [--lines ../frontend-gtfs-metrofor/src/data] [--ref data/reference] [--no-reference]
// Não usa banco. Cada feed (e suas cidades) está em src/static/cities.ts. Por padrão corrige nome
// e posição das paradas com os GeoJSON de referência (ver src/static/enrich.ts); --no-reference
// gera o feed puro. Feeds com shapes.txt geram também o traçado das linhas (--lines).
// Formato em src/static/types.ts.
// Gera também itdp.json, com as cidades sem GTFS (ver src/static/itdp.ts; --itdp muda a origem).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeStaticCities } from "../static/build.js";
import { FEEDS, type FeedName } from "../static/cities.js";
import { writeItdp } from "../static/itdp.js";
import { loadReferences } from "../static/reference.js";
import { writeLines } from "../static/shapes.js";

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

// só roda quando chamado direto (não ao importar nos testes)
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = path.resolve(arg("out", "../frontend-gtfs-metrofor/public/data"));
  const linesOut = path.resolve(arg("lines", "../frontend-gtfs-metrofor/src/data"));
  const ref = path.resolve(arg("ref", "data/reference"));
  const raw = process.argv.includes("--no-reference");
  const references = raw ? undefined : loadReferences(ref);

  for (const feed of Object.keys(FEEDS) as FeedName[]) {
    const dir = path.resolve(FEEDS[feed]);
    const { written, corrections, issues, cities } = writeStaticCities(dir, out, { feed, references });
    if (fs.existsSync(path.join(dir, "shapes.txt"))) {
      fs.mkdirSync(linesOut, { recursive: true });
      for (const data of cities) written.push(writeLines(dir, data, linesOut));
    }
    console.log(`\nGerado a partir de ${dir}${raw ? " (feed puro, sem referência)" : ""}`);
    console.table(written.map((w) => ({ arquivo: path.basename(w.file), kB: +(w.bytes / 1024).toFixed(1) })));

    if (corrections.length) {
      const relevant = corrections.filter((c) => c.renamed || c.movedM > 25);
      console.log(`Referência: ${corrections.length} paradas ajustadas (${relevant.length} com mudança de nome ou de mais de 25 m):`);
      for (const c of relevant) {
        const name = c.renamed ? `"${c.before.name}" -> "${c.after.name}"` : `"${c.after.name}"`;
        console.log(`  [${c.city}] parada ${c.stopId} ${name}  movida ${Math.round(c.movedM)} m (casou por ${c.by})`);
      }
    }
    for (const i of issues) console.log(`  [aviso] [${i.city}] parada ${i.stopId}: ${i.message}`);
  }

  const itdp = writeItdp(path.resolve(arg("itdp", "data/itdp")), out);
  console.log(
    `\nITDP: ${itdp.cities.length} cidades sem GTFS em ${path.basename(itdp.file)} (${(itdp.bytes / 1024).toFixed(1)} kB)`,
  );
}
