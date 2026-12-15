import { describe, expect, it } from "vitest";
import { convertItdpKml } from "./convert-itdp-kml.js";

const data = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([k, v]) => `<Data name="${k}">\n <value>${v}</value>\n </Data>`)
    .join("");
const line = (c: string) => `<LineString><coordinates>\n ${c}\n </coordinates></LineString>`;
const folder = (name: string, placemarks = "") => `<Folder><name>${name}</name>${placemarks}</Folder>`;

const kml = [
  folder(
    "Metro_Trem_Barca_Corredores",
    `<Placemark><name>1</name>${data({ Modo: "Trem", Ano: "1875.0", TMA_info: "<![CDATA[Distancia>5km]]>" })}<MultiGeometry>${line("-46.1234567,-23,0 -46.2,-23.1,0")}${line("-46.3,-23.2,0 -46.4,-23.3,0")}</MultiGeometry></Placemark>` +
      `<Placemark>${data({ Modo: "Barca" })}${line("0,0 1,1")}</Placemark>`,
  ),
  folder("VLT_Monotrilho_Corredores"),
  folder("Metro_Trem_Barca_Estações", `<Placemark>${data({ Modo: "Metrô" })}<Point><coordinates>-44,-19,0</coordinates></Point></Placemark>`),
  folder("VLT_Monotrilho_Estações"),
].join("");

describe("conversão do KML do ITDP", () => {
  const { trilhos, estacoes } = convertItdpKml(kml);

  it("mantém todas as partes de um corredor e descarta barca", () => {
    expect(trilhos).toEqual([
      {
        type: "Feature",
        geometry: {
          type: "MultiLineString",
          coordinates: [
            [[-46.12346, -23], [-46.2, -23.1]],
            [[-46.3, -23.2], [-46.4, -23.3]],
          ],
        },
        properties: { Modo: "Trem", Ano: 1875, TMA_info: "Distancia>5km" },
      },
    ]);
  });

  it("lê as estações como pontos", () => {
    expect(estacoes.map((e) => e.geometry)).toEqual([{ type: "Point", coordinates: [-44, -19] }]);
  });

  it("falha se uma pasta sumir", () => {
    expect(() => convertItdpKml(folder("Outra"))).toThrow(/não encontrada/);
  });
});
