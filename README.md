# MTG Alt-Art Deck Studio

Turn a Moxfield decklist into a print-ready deck of alt-art **playtest proxies**:

1. **Deck:** paste or upload a Moxfield `.txt` export. Every card's name, mana cost, type line, rules text, P/T, loyalty and defense comes from **Scryfall**. Misspelled names get fuzzy-matched and flagged, and unknown names are listed so you can fix them.
2. **Style:** lock one style reference image and add optional style notes.
3. **Art:** **Nano Banana** (Gemini image models) paints a vertical 3:4 illustration for every face, matching your reference. You can reroll any card, add direction for that card, step back through its last 4 versions, or upload your own art.
4. **Print:** a US Letter PDF holding 3×3 cards at 63×88 mm with 300 DPI renders and corner crop marks. Back pages are mirrored for long-edge duplex printing. Double-faced cards get their real back face, and every other card gets a card back (a default design or your own image).

All rules text is typeset by the app from Scryfall data. The AI never writes text into the art, so cards don't come out with typos.

Cards use an original frame marked "Playtest proxy · not for sale". They're for casual and playtest use, not for sale or for passing off as real cards.

## Ways to run it

| | Where the Gemini key lives | How |
|---|---|---|
| **Docker (recommended)** | On the server only | `cp .env.example .env`, add your key, then `docker compose up -d` and open `http://localhost:8080` |
| **Android APK** | The server (set its URL in ⚙), or your own key on the phone | Download `alt-art-studio.apk` from the **latest** release |
| **GitHub Pages web app** | Your own key, stored only in your browser | `https://<user>.github.io/mtg-alt-art-studio/` |
| **Local dev** | Either | `npm install`, then `npm run dev` (proxies `/api` to `npm run server`) |

### Docker server

```bash
cp .env.example .env          # set GEMINI_API_KEY (and optionally STUDIO_TOKEN)
docker compose up -d --build  # or: docker run -p 8080:8080 -e GEMINI_API_KEY=... ghcr.io/purpleninjaradish/mtg-alt-art-studio
```

The container serves the app and a single proxy route, `POST /api/gemini/<model>`, which only allows Gemini image models and is rate-limited (`RATE_PER_MIN`, default 30). If you open the server to other devices, set `STUDIO_TOKEN` and enter the same code in the app under ⚙ → *Server access code*.

To use it from the APK, enter the server's LAN address in ⚙ → *Studio server URL*, e.g. `http://192.168.1.20:8080`.

### Models

You can pick the model on the Style tab. The default is Nano Banana 2.1 (`gemini-nano-banana-2.1`); the others are Nano Banana 2 (`gemini-3.1-flash-image`), 2 Lite (`gemini-3.1-flash-lite-image`) and Pro (`gemini-3-pro-image`). Image generation needs a Gemini API key with billing enabled.

## Printing tips

- Print at **100% / Actual size**, two-sided, **flip on long edge**.
- Run **Test sheet (first 9)** first. If the backs come out shifted, measure the offset and set *Back shift X/Y*.
- Sleeve each proxy in front of a bulk common if you want real card feel.

## Builds (GitHub Actions)

- `android.yml`: builds the debug-signed APK on every push to `main` and attaches it to the `latest` release.
- `pages.yml`: publishes the web app to GitHub Pages. If the first run fails, set **Settings → Pages → Source: GitHub Actions** and re-run it.
- `docker.yml`: pushes `ghcr.io/<owner>/mtg-alt-art-studio:latest` for amd64 and arm64.

## Credits

Card data comes from [Scryfall](https://scryfall.com) and is cached for 24 hours, following Scryfall's API guidelines. This project isn't affiliated with Scryfall, Google or Wizards of the Coast. Magic: The Gathering is a trademark of Wizards of the Coast.
