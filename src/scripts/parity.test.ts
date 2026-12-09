import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { calendar } from "../db/schema/calendar.js";
import { routes } from "../db/schema/routes.js";
import { stops } from "../db/schema/stops.js";
import { stopTimes } from "../db/schema/stopsTimes.js";
import { trips } from "../db/schema/trips.js";
import { DDL, withDatabase } from "./parity.js";

describe("withDatabase", () => {
  it("troca só o banco, mantendo usuário, senha, host e porta", () => {
    expect(withDatabase("postgres://u:p%40ss@localhost:5432/meu_banco", "gtfs_parity_tmp")).toBe(
      "postgres://u:p%40ss@localhost:5432/gtfs_parity_tmp",
    );
  });
});

// o banco descartável precisa ter as mesmas colunas que a API consulta
describe("DDL do banco de paridade", () => {
  const tables = { routes, stops, trips, stop_times: stopTimes, calendar };

  it.each(Object.entries(tables))("%s tem todas as colunas do schema do Drizzle", (name, table) => {
    const start = DDL.indexOf(`CREATE TABLE gtfs_metrofor.${name}(`);
    const body = start < 0 ? undefined : DDL.slice(start, DDL.indexOf(");", start));
    expect(body, `tabela ${name} ausente no DDL`).toBeDefined();
    for (const col of Object.values(getTableColumns(table))) {
      // palavras do trecho (sem regex com barras): a coluna precisa aparecer como palavra inteira
      expect(body!.split(/[^a-z_0-9]+/i), `coluna ${name}.${col.name}`).toContain(col.name);
    }
  });
});
