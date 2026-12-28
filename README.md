<p align="center"><img src="web/public/logo.svg" width="110" alt=""></p>
<h1 align="center">yyzdrasil</h1>
<p align="center">Automatic music aggregator and downloader, powered by Soulseek</p>

Find an album, artist or song and press Download. yyzdrasil finds the best copy on Soulseek, tags it, names it properly and puts it in your music folder, ready for your Jellyfin server.

![The Discover page](docs/discover.png)

- **One button.** It skips incomplete, mislabeled and low quality copies, and moves on by itself when someone goes offline or sends a broken file.
- **Or pick by hand.** See every source with its quality, size, queue and problems, like interactive search in Radarr and Sonarr.
- **Proper tags.** Titles, track numbers, cover art and IDs from MusicBrainz.
- **User management.** Jellyfin sign-in, separate accounts, or both. Requests can wait for your approval.
- **Media management.** Delete songs and albums from the webui, with an optional recycle folder.

![Choosing a source by hand](docs/sources.png)

## Install

You need a Soulseek account and Docker. Soulseek is a free and decentrailized network. Two containers run side by side: yyzdrasil, and [slskd](https://github.com/slskd/slskd), the Soulseek client yyzdrasil controls.

```sh
mkdir yyzdrasil && cd yyzdrasil
curl -LO https://raw.githubusercontent.com/yyzerdd/yyzdrasil/main/docker-compose.yml
curl -L -o .env https://raw.githubusercontent.com/yyzerdd/yyzdrasil/main/.env.example
mkdir -p config/yyzdrasil config/slskd downloads
nano .env                 # fill it in
docker compose up -d
```

Open `http://your-server:5056` and create the admin account.

**TrueNAS:** paste [`examples/truenas.yaml`](examples/truenas.yaml) into Apps, Discover Apps, Install via YAML. The notes at the top indicate what to change.

**Update:** `docker compose pull && docker compose up -d`

### Image tags

| Tag | What it is |
| --- | --- |
| `latest` | The newest release |
| `1.1.0`, `1.1` | A fixed version |

## Information

- **Ports.** 5030 is the default port for slskd.
- **MusicBrainz** allows one request a second, so a page can take a few seconds the first time. After that it is cached.
- **Backup.** Everything yyzdrasil knows is in its `/data` folder. It includes password hashes and API keys, so keep it private.

## Settings from the environment

Connection settings can be given in the compose file or on the page. The compose file wins, and the page then shows them as fixed.

| Variable | Default | What it does |
| --- | --- | --- |
| `SLSKD_URL` | | Address of slskd |
| `SLSKD_API_KEY` | | slskd API key, at least 16 characters, with the `readwrite` role |
| `SLSKD_DOWNLOADS_PATH` | | slskd's downloads folder, as yyzdrasil sees it |
| `MUSIC_PATH` | | Music folder, as yyzdrasil sees it |
| `JELLYFIN_URL` | | Jellyfin's Address |
| `JELLYFIN_API_KEY` | | Used to import users and to start library scans |
| `PORT` | `5056` | Web page port |
| `HOST` | `0.0.0.0` | Address to listen on |
| `DATA_DIR` | `/data` | Database and cover cache (`./data` outside Docker) |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from a reverse proxy |
| `MUSICBRAINZ_URL` | `https://musicbrainz.org` | Can be set to a mirror, if rate limits are too much |
| `CONTACT` | this repository | Sent to MusicBrainz with each request, as they ask developers to do |

## Without Docker

Install [Node.js 24](https://nodejs.org) and [slskd](https://github.com/slskd/slskd/releases) 0.26 or newer. In `slskd.yml`, set your Soulseek login, a downloads folder and an API key:

```yaml
soulseek:
  username: your-soulseek-name
  password: your-soulseek-password
directories:
  downloads: /path/to/downloads
web:
  authentication:
    api_keys:
      yyzdrasil:
        key: make-up-at-least-16-characters
        role: readwrite
        cidr: 0.0.0.0/0,::/0
```

Then:

```sh
git clone https://github.com/yyzerdd/yyzdrasil.git && cd yyzdrasil
npm install && npm run build && npm start
```

## Development environment

```sh
npm run dev         # server, restarts on changes
npm run dev:web     # web page with live reload, on http://localhost:5173
npm run typecheck && npm test
docker build -t yyzdrasil .
```

`server/matcher.ts` scores Soulseek results, `server/jobs.ts` runs downloads, `server/importer.ts` tags and files them, and `web/src/styles.css` holds the whole look.

To release, change the version in `package.json`, then push a matching tag such as `v1.1.0`. GitHub Actions builds and publishes the image.

## Thanks

[slskd](https://github.com/slskd/slskd), [MusicBrainz](https://musicbrainz.org), [ListenBrainz](https://listenbrainz.org), [Cover Art Archive](https://coverartarchive.org), This project is not affiliated with any tools or organizations.

[MIT license](LICENSE)
