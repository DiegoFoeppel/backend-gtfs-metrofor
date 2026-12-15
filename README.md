Projeto gtfs metrofor. Criar API com os dados das linhas de metrô do Ceará.

[] Linhas, estações e horários planejados
[] Mapa do trajeto das linhas
[] Calcular tempo estimado de viagem
[] Buscar a estação mais próxima

<!-- [] Planejar rotas com baldeações -->

1 - pesquisar linhas, estações e lista de horários
2 - mapa do trajeto e das estações é de boa
3 - aqui dá uma quebrada maior
4 - da pra calcular distancia entre a loc e as estações, ou stops

## API para estimar a posição dos trens

- `GET /api/routes/:routeId/trips[?directionId=0]`: viagens de hoje, cada uma com
  `stopTimes` (`stopId`, `arrival`, `departure`) em ordem. Horários no fuso de Fortaleza.
- `GET /api/routes`: cada linha traz `stopCount`.
- `GET /api/stops/:stopId/timetables`: grupos trazem `routeId`; `?routeId=` filtra
  (útil em paradas compartilhadas, inclusive com `directionId`).
- Grade, próximas partidas e `GET /api/routes/:routeId/travel-time` só consideram os serviços
  do dia (`calendar`); `?date=AAAA-MM-DD` escolhe outro dia (padrão: hoje).

A posição é estimada pela grade programada: não reflete atrasos, e feriados
(`calendar_dates`) ainda não são considerados.

## Scripts de dados

```bash
# 1. baixa o feed do Metrofor (https://info.metrofor.ce.gov.br/gtfs_file) em data/gtfs_metrofor/
npm run download:gtfs

# 2. importa os .txt para o Postgres (--dry-run só simula)
npm run import:gtfs -- [--dir data/gtfs_metrofor] [--schema gtfs_metrofor] [--dry-run]

# 3. gera o SQLite que o app mobile embarca
npm run export:sqlite -- --out ../metrofor-gtfs/assets/metrofor.db

# tudo de uma vez: download + import + export
npm run update:data
```

O import substitui stops, trips, stop_times e calendar, e faz upsert das routes
mantendo o `city_id` (o GTFS não traz cidade). Tudo roda em uma transação.

## Testes

```bash
npm test          # unitários (banco mockado)
npm run test:db   # integração contra o Postgres real do .env
```

## Docker (VPS)

```bash
cp .env.example .env && nano .env     # defina POSTGRES_PASSWORD
docker compose up -d --build          # Postgres + API em 127.0.0.1:3001
docker compose logs -f api
docker compose down                   # mantém os dados (volume pgdata)
docker compose down -v                # apaga o banco
```

Dados (1ª vez e a cada atualização do feed), do PC via túnel SSH:

```powershell
ssh -L 5433:127.0.0.1:5433 usuario@vps          # deixe aberto
$env:DATABASE_URL="postgres://metrofor:SENHA@localhost:5433/metrofor"
npx drizzle-kit push --config src/drizzle.config.ts
npm run import:gtfs -- --dir data/gtfs_metrofor
```

## Recife (só no modo estático)

O recorte de metrô e VLT da CBTU fica em `data/gtfs_recife/`. Para atualizar a partir do feed completo do Grande Recife:

```bash
npm run cut:gtfs-recife -- --in <pasta do feed completo>
npm run export:static-json
```

## Cidades sem GTFS (ITDP)

`export:static-json` também gera `itdp.json`: linhas e estações, sem horários, das cidades que não têm feed, a partir do mapa de transporte de média e alta capacidade do [ITDP Brasil](https://itdpbrasil.org/infografico-transporte-de-media-e-alta-capacidade/) (MobiliDADOS 2025). As cidades com GTFS ficam de fora (`itdpName` em `src/static/cities.ts`).

`data/itdp/` traz o recorte de trem, metrô, VLT e monotrilho do KML, sem BRT nem barca. Para atualizar:

```bash
npm run convert:itdp -- --in <TMA_2025.kml>
npm run export:static-json
```

 As publicações do ITDP são CC BY-SA 3.0 BR; não encontramos licença declarada especificamente para os arquivos de dados.
