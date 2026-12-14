import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cutFeed } from "./cut-gtfs-recife.js";
import { readCsv } from "./import-gtfs.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cut-"));
const input = path.join(root, "in");
const output = path.join(root, "out");
fs.mkdirSync(input);
const write = (file: string, text: string) => fs.writeFileSync(path.join(input, file), text);

// uma linha da CBTU e uma de ônibus
write("agency.txt", "agency_id,agency_name\nmetrorec,CBTU\nbus,Ônibus\n");
write("routes.txt", "route_id,agency_id,route_type\nM,metrorec,1\nB,bus,3\n");
write("trips.txt", "route_id,service_id,trip_id,shape_id\nM,wk,m1,sm\nB,sun,b1,sb\n");
write("stop_times.txt", "trip_id,stop_id,stop_sequence\nm1,A,1\nb1,Z,1\n");
write("stops.txt", "stop_id,stop_name,parent_station\nA,Alfa,P\nP,Terminal,\nZ,Ponto,\n");
write("calendar.txt", "service_id,monday\nwk,1\nsun,0\n");
write("calendar_dates.txt", "service_id,date,exception_type\nsun,20261208,1\n");
write("feed_info.txt", "feed_version\nv1\n");
write("shapes.txt", "shape_id,shape_pt_sequence\nsm,1\nsb,1\n");

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("cutFeed", () => {
  it("mantém só o que é da CBTU", async () => {
    await cutFeed(input, output);
    const col = (file: string, column: string) => readCsv(path.join(output, file)).map((r) => r[column]);

    expect(col("routes.txt", "route_id")).toEqual(["M"]);
    expect(col("trips.txt", "trip_id")).toEqual(["m1"]);
    expect(col("stop_times.txt", "stop_id")).toEqual(["A"]);
    expect(col("stops.txt", "stop_id")).toEqual(["A", "P"]); // inclui a estação-mãe
    expect(col("calendar.txt", "service_id")).toEqual(["wk"]);
    expect(col("shapes.txt", "shape_id")).toEqual(["sm"]);
    expect(fs.existsSync(path.join(output, "calendar_dates.txt"))).toBe(false); // sem exceções
  });
});
