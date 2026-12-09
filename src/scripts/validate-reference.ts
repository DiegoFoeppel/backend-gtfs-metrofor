// Super check: compara as paradas do feed com os GeoJSON de referência (data/reference/):
// nome, posição, traçado da linha e ordem das paradas ao longo dela.
// Uso: npm run validate:reference -- [--dir data/gtfs_metrofor] [--ref data/reference] [--strict]
// Só relata; com --strict sai com código 1 se houver divergência (para CI).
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
  const ref = path.resolve(arg("ref", "data/reference"));
  const { text, problems } = formatReport(compareAll(buildStaticCities(dir), loadReferences(ref)));
  console.log(text);
  console.log(
    problems
      ? `\n${problems} divergência(s) a revisar.`
      : "\nFeed e referência batem (nomes marcados [nome] são só informativos).",
  );
  if (problems && process.argv.includes("--strict")) process.exit(1);
}
