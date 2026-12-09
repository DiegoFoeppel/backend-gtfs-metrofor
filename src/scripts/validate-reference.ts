// Super check: compara as paradas com os GeoJSON de referência (data/reference/):
// nome, posição, traçado da linha e ordem das paradas ao longo dela.
// Uso: npm run validate:reference -- [--dir data/gtfs_metrofor] [--ref data/reference] [--raw] [--strict]
// Mostra o feed BRUTO (diagnóstico: o que o feed tem de errado) e o RESULTADO FINAL, já com as
// correções do gerador (é o que vai para o JSON). Só relata; --strict sai com código 1 se o
// resultado final tiver divergência (para CI). --raw mostra só o feed bruto.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildStaticCities } from "../static/build.js";
import { compareAll, formatReport, loadReferences } from "../static/reference.js";

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = path.resolve(arg("dir", "data/gtfs_metrofor"));
  const references = loadReferences(path.resolve(arg("ref", "data/reference")));
  const rawOnly = process.argv.includes("--raw");

  const raw = formatReport(compareAll(buildStaticCities(dir), references));
  console.log("==================== FEED BRUTO (data/gtfs_metrofor) ====================");
  console.log(raw.text);
  console.log(`\n${raw.problems} divergência(s) no feed bruto.`);
  if (rawOnly) process.exit(0);

  const final = formatReport(compareAll(buildStaticCities(dir, { references }), references));
  console.log("\n==================== RESULTADO FINAL (o que vai para o JSON) ====================");
  console.log(final.text);
  console.log(
    final.problems
      ? `\n${final.problems} divergência(s) a revisar.`
      : "\nResultado final e referência batem (nomes marcados [nome] são só informativos).",
  );
  if (final.problems && process.argv.includes("--strict")) process.exit(1);
}
