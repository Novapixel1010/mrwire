# mrwire

Mr.wire is a self-hosted editor for US residential (120V) wiring diagrams: breaker feed, switches, receptacles, recessed lights and the Aqara Dual Relay Module T2. It checks the wiring as you draw, and exports SVG and PNG.

It is a drafting aid. Verify any circuit against the NEC, local code and the device manual before you build it.

## Run

```bash
docker compose up --build -d
```

Open http://localhost:8080. Diagrams are stored in the `sqlite_data` volume. There is no login, so keep it on a network you trust.

## Use

- **Wire:** drag from one terminal to another, or click each in turn. Green targets fit, amber ones are allowed but look wrong.
- **Splice:** drop a wire on another wire, or use the Wire nut tool (`J`). Click a splice to select it, then drag to move it.
- **Reshape:** drag any wire segment. *Auto-route* in the inspector undoes that.
- **Edit text:** double-click the title, subtitle, notes, legend rows, names or labels.
- **View:** drag the background to pan, scroll to zoom, `F` to fit, `G` for the grid. Shift-drag selects an area.
- **Export:** saves the current view, or the whole sheet, as SVG or PNG.
- Also: `Ctrl+Z` / `Ctrl+Shift+Z`, `Ctrl+D` duplicate, `Ctrl+S` save, arrow keys nudge, `Delete`.

## Develop

Needs Go 1.22+ and Node 22+ (Node 20 is enough to build, but not to run the frontend tests).

```bash
cd backend && DB_PATH=./dev.db go run .
```

```bash
cd frontend && npm install && npm run dev
```

Vite proxies `/api` to port 8080. `npm run build` writes the bundle to `backend/static`, which the Go binary embeds.

```bash
(cd backend && go test ./...) && (cd frontend && npm test)
```

| Variable | Default | |
| --- | --- | --- |
| `DB_PATH` | `/data/diagrams.db` | SQLite file |
| `PORT` | `8080` | Listen port |

## API

`GET /api/diagrams`, `POST /api/diagrams`, `GET|PUT|DELETE /api/diagrams/{id}`, `GET /api/health`.

`canvas_json` is a JSON object in requests and responses. Types are in `frontend/src/types.ts`. An example diagram (`backend/seed.json`) is added whenever the server starts with an empty database.
