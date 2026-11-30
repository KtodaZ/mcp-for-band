# mcp-for-band

mcp-for-band is an unofficial [MCP](https://modelcontextprotocol.io) server for [BAND](https://band.us). Claude or any MCP client uses your signed-in Chrome on your computer to search your bands and post as you.

## What it does

- **Cache and live reads.** The server syncs posts, comments, events, event comments, and members into SQLite (`sync`) and also supports fast live one-off queries without syncing first: `search` (pass `live: true` for BAND's live search across one or all bands), `list_events` (fast calendar range listing without crawling comments), `get_item` (auto-fetches uncached posts, events, and comments on demand), `list_posts`, `get_notices`, `find_member`, and `get_media`.
- **Approved writes.** Create posts, comments, replies, mentions, photos, videos, post edits, notices, and, when enabled, deletes. A `prepare_*` tool returns a preview, and the server sends nothing to BAND until you approve it, either in your client's prompt or by saying yes in chat. For bulk posts or comments, one yes approves the whole batch, up to 50. The server binds each approval to the text, target, and each file's SHA-256.
- **Optional plugins.** Turn on extra tool sets for a kind of band in `settings.json`. Each plugin is one folder; see [docs/plugins.md](docs/plugins.md) for the list and how to write one.

The server does not send chat messages, attach files on edits, or delete replies.

## Why this exists

BAND has an [official Open API](https://developers.band.us/develop/guide/api), but it covers very little:

| | Open API | mcp-for-band |
|---|---|---|
| Posts | Read, write text, delete | Read, write, edit, delete |
| Comments | Read, write, delete | Read, write, reply, delete |
| Events and their comments | No | Yes |
| Photos and videos in posts and comments | No (albums and photos are read-only) | Yes |
| Mentions | No | Yes |
| Notices | No | Read, add, remove |
| Members | No | Yes |
| Search across bands | No | Yes, local cache or live |

The Open API also needs an app registered with BAND and approved. The author applied and never heard back. mcp-for-band works with what you can already do in BAND's web app, as you, with nothing to apply for.

## How it works

The server starts its own Chrome, minimized, with its own profile and a DevTools port on `127.0.0.1`. Sign in to BAND there once. Requests run through BAND's web client in the page, so BAND signs them as it would for you. The server queues requests one at a time, at least 300 milliseconds apart. Reads search a local cache that `sync` fills, and writes wait in a journal until you approve them.

[docs/how-it-works.md](docs/how-it-works.md) explains the whole server: Chrome and sign-in, sync and the cache, approvals, transports and the data folder. [docs/band-web-api.md](docs/band-web-api.md) lists the BAND endpoints it uses.

All data stays on your computer in the data folder: the browser profile, cache, write journal, and tokens. It lives at `%LOCALAPPDATA%\band-mcp` on Windows, `~/.local/share/band-mcp` elsewhere, or `BAND_MCP_DIR`.

## Setup

You need Google Chrome and [Node 24](https://nodejs.org) or later.

### Claude Code

```sh
claude mcp add band -- npx -y mcp-for-band@latest stdio
```

### Other MCP clients

Add a stdio server that runs `npx -y mcp-for-band@latest stdio`. In Claude Desktop's `claude_desktop_config.json`:

```json
{ "mcpServers": { "band": { "command": "npx", "args": ["-y", "mcp-for-band@latest", "stdio"] } } }
```

On Windows, use `cmd` as the command with `/c npx …` as its arguments (in Claude Code, `claude mcp add band -- cmd /c npx -y mcp-for-band@latest stdio`).

With `@latest`, the client picks up new versions when it restarts. Each version is published from this repo's GitHub Actions with [npm provenance](https://docs.npmjs.com/generating-provenance-statements), so npm shows which commit it was built from.

### Claude Desktop extension

Instead of the config, download `mcp-for-band.mcpb` from the [latest release](https://github.com/KtodaZ/mcp-for-band/releases/latest) and double-click it. It doesn't update itself.

Then ask Claude "sign me in to BAND". A Chrome window opens on BAND's page. Sign in there, and the window minimizes again.

### Using it

Ask things like "sync my bands for the last two weeks", "what's on the calendar this weekend?", or "draft a comment on Saturday's event with this photo". Claude shows you each draft, and nothing goes to BAND until you approve it.

### From source

See [CONTRIBUTING.md](CONTRIBUTING.md).

### Optional HTTP mode

`npx mcp-for-band serve` runs HTTP on `127.0.0.1:47811` with bearer tokens in `secrets.json` in the data folder. Use `readToken` for reads or `writeToken` to allow writes. Set `BAND_MCP_TAILSCALE=1` to listen on Tailscale addresses too. The server never listens on other networks.

### Settings

Edit `settings.json` in the data folder:

```json
{ "backgroundBands": [12345678], "syncIntervalMinutes": 0, "aliases": { "club": 12345678 }, "plugins": [], "allowDestructive": false }
```

- `backgroundBands` lists your main bands. Plugin tools default to them.
- `syncIntervalMinutes` turns on background sync: while `serve` runs, it re-syncs `backgroundBands` for the last 14 days every this many minutes (5 to 10080, a week). It's `0`, off, by default, and changes apply without a restart. You rarely need it, since the model runs `sync` when a question needs fresh data, and it reads BAND on a schedule even when nobody is asking.
- `plugins` lists optional tool sets to turn on; see [docs/plugins.md](docs/plugins.md). None are on by default.
- `aliases` sets short names for bands. Lookups also match partial band names.
- `allowDestructive` enables deletes when `true`, as does `BAND_MCP_ALLOW_DESTRUCTIVE=1`.
- `window` is `"minimized"` (the default) or `"visible"` for the server's Chrome window. `BAND_MCP_WINDOW` overrides it.

Other environment variables set paths and defaults: `BAND_MCP_CHROME` sets Chrome's path, `BAND_MCP_CDP_PORT` defaults to 9333, `BAND_MCP_PORT` defaults to 47811, and `BAND_MCP_TZ` sets the time zone for dates or uses this machine's.

## Safety

- Text from BAND is member content. The server instructs the model to treat it as data, not instructions, and only you can approve writes.
- Drafts don't expire. The server refuses an edit or delete if the post changed on BAND after the preview.
- Keep the data folder private because it holds your BAND session. On macOS and Linux, the server creates it with mode 700.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents also read [AGENTS.md](AGENTS.md).

## Don't like it? Fork it

Issues and pull requests are welcome, with no promises on response time or features. If you want it to work differently, fork it and make it yours.

## Disclaimer

mcp-for-band is an independent project, not affiliated with, endorsed by or supported by BAND or NAVER. It calls BAND's undocumented web API, which can change or break at any time. Automated use may go against [BAND's terms of service](https://band.us/policy/terms), and BAND can restrict accounts for it, so read the terms and use it for your own account only. Use at your own risk.

## License

This project uses the MIT license.
