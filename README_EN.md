# Breath of the Wild · Interactive Map

**[简体中文](README.md) | English**

An interactive map of *The Legend of Zelda: Breath of the Wild* (Simplified Chinese / English bilingual) — multi-layer markers, collection tracking, and real-time player navigation.

![Latest release](https://img.shields.io/github/v/release/yalincc/BOTWmap?style=flat-square)　![Online demo](https://img.shields.io/badge/Demo-botw.yalin.site-9a7b4f)

![Map interface](https://botw.yalin.site/media/readme-hero-en.jpg)

## Overview

Full bilingual UI & marker labels (Simplified Chinese / English). Toggle any combination of layers, track your collection progress, drop custom markers — and optionally watch your in-game position in real time with **xnavi**. It's a fully static page: no server, no install, just open and play.

## Quick Start

| Option | Action |
|---|---|
| **Online** | Open <https://botw.yalin.site/> |
| **Offline** | Open `app/index.html` in a browser — all tiles, icons and data are local, so it works without internet |

Progress, layer selections and custom markers are saved automatically in your browser's local storage, so nothing is lost when you close the tab.

## Real-Time Navigation (Optional)

Want to watch your character walk across the map in real time? Pair the map with **xnavi** — all-in-one for **Cemu, Ryujinx, Eden, and Savage Wind (PC)**:

| Live Tracking (Normal Mode) | Progress Overview (Advanced Settings) |
|---|---|
| ![xnavi Normal Mode](https://botw.yalin.site/media/xnavi-v4-screen1.png) | ![xnavi Progress Overview](https://botw.yalin.site/media/xnavi-v4-screen2.png) |

1. Launch your emulator or PC build and load your save.
2. Run `xnavi.exe` and hit "Start Locating."
3. Click "Open Map" or "Mini-Map" at the bottom-right to follow live in your browser or the native in-game overlay.
4. Phone/tablet follow (optional): download the all-in-one bundle `xnavi-vX.Y.Z-BOTWmap-package.zip` (includes the complete offline map) and scan the QR code in the GUI; see the README inside the package for details.

- Auto-detects all four platforms; reads memory only — no injection, no game modification
- Save sync: your progress refreshes on the map within 2 seconds of saving in-game, with built-in incremental updates for both xnavi and offline maps
- Download: [Releases](https://github.com/yalincc/BOTWmap/releases) (tags prefixed `xnavi-vX.Y.Z`)

## Features

| Feature | What You Get |
|---|---|
| Multi-layer display | Bilingual (ZH/EN) UI, combine any marker layers with quick select/clear; progressive color coding: Yellow (Normal) → Orange (DLC) → Red (Master), with an independent DLC Shrines toggle |
| HD tiles | 7 zoom levels load on demand; stays crisp down to 1:1 pixels; smooth pan & zoom |
| Voice navigation | Offline HD voice guidance with 3D altitude alerts and 2-stage relay routing for 97 Korok flower/race paths |
| In-game mini-map | Native always-on-top overlay via xnavi (square/circle, click-through hotkeys, full layer sync) |
| Marker details | Click any marker for its name, category, region, tower domain, in-game coordinates, and hints |
| Search | Chinese or English, by region or tower name; hit Enter to jump and zoom in |
| Collection tracking | Auto-computed completion for shrines, towers, divine beasts, Koroks, memories, chests, and quests; sync from your save file |
| Material tracker | 74 material types / 13,524 spawn points, with a dedicated tab and search |
| Camp farming | 555 Blood-Moon camps with dropped-weapon info — "where do I farm this weapon?" answered at a glance |
| Quest tracker | All 152 official quests across 4 tiers (Main / Side / Shrine / DLC); completion synced from save + manual fallback |
| Equipment compendium | 90 weapons + 31 armors with acquisition sources and map locations, each one locatable |
| Save editor | Browser-based save editing: rupees, hearts, stamina, Korok seeds, equipment durability & seals, material/meal counts; also Switch ↔ Wii U save conversion (beta). Runs fully offline — nothing uploaded, nothing written to disk |
| Handy tools | Distance measuring, custom markers, shareable links, coordinate readout, dragon flight paths |

## What's Inside

3,000+ markers in 28 categories: 137 shrines (incl. 16 DLC shrines), 15 towers, 4 divine beasts, 900 Korok seeds, 1,312 chests (1,167 Normal / 27 DLC / 118 Master Mode), 3,000+ enemies (incl. Master Mode tiers), 152 quests (incl. DLC), 121 equipment pieces, 74 materials / 13,524 spawn points, 555 camps, 3 dragon routes.

## Known Limitations

- Trial details are missing for some shrines (e.g. blessing shrines).
- Regions are approximated around official region centers; edge points may sit slightly off.
- A few rare items keep their English names (e.g. Master Mode exclusives).

## Version

Web app **v1.8.8** · xnavi (independent versioning) **v4.0.1** — see [Releases](https://github.com/yalincc/BOTWmap/releases) and [CHANGELOG.md](CHANGELOG.md).

## Disclaimer

Map data and assets are extracted from the game (romfs) and community sources. Game content © Nintendo. This project is for learning and communication purposes only and is not affiliated with Nintendo. Code is released under the MIT License — see [LICENSE](LICENSE).
