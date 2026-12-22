# Azorize

*Read · Learn · Create · Play.* Reading the card explains the card. (Azorize is a working name.)

**Layout:** the app opens on **Home**, which has a *Continue* card for your current project and one button per mode. Inside a mode, the pills on top switch sections and the bar at the bottom switches modes. Each mode has its own color on a black and gold theme:

| Mode | Sections |
|---|---|
| **Build** (blue) | AI deck builder, Deck list, Analysis |
| **Create** (red) | Art, Style, Frame, Single card, Convert |
| **Print** (white) | Print sheets, gold paper, PDF / MPC export |
| **Collection** (green) | What you own, what to buy, Google Drive link |
| **Judge** (gold) | Rules judge with camera and voice |

### Deck analysis (Build → Analysis)

Works for Commander, Brawl, Historic Brawl, Oathbreaker, Standard, Pioneer, Modern, Legacy, Vintage, Pauper and casual 60-card decks (it guesses the format; you can change it).

- **Free and instant** (from the Scryfall data already loaded): legality for the format, mana curve, color symbols vs. mana sources, card types, and card roles (ramp, draw, removal, wipes, protection, tutors, recursion). Tap a role to see the cards; remove or add cards to a role if the app read one wrong.
- **Where it’s weak and what it needs:** each count is checked against typical targets for the format, with a **Suggest cards** button that searches Scryfall for popular, legal cards in your colors (cards you own are marked).
- **Odds of drawing it:** a table of the chance to have lands, ramp, draw, removal, creatures and cheap spells by turns 1–6 (on the play or draw), a calculator for “at least N of a kind by turn T”, and opening-hand land odds. A **sample hand** with London mulligan.
- **Combos** from [Commander Spellbook](https://commanderspellbook.com): combos in the deck, combos one card away (with an *Add* button) and ones that need another color. *Ask the Judge* explains any combo step by step.
- **Win plan:** finds the deck’s finishers (combo wins, alternate wins, drain, overrun, big evasive threats, burn and creature pressure in 60-card decks) and says whether it has a clear win plan or plays like a fun / value deck.
- **Commander bracket estimate** using the Commander Format Panel rules of December 14, 2026 (Game Changer categories, two-card combos, mass land denial, extra-turn chains).
- **Cost and collection:** total price, most expensive cards, and what you still need from your collection.
- **AI deck review** (uses your chat AI): strengths, weak spots, win plan and ranked swaps, with a budget, a goal and “prefer cards I own”. **Apply these swaps** shows the changes first, then updates the deck list.

Combos need the Android app or the Docker server (route `/api/spellbook/find-my-combos`); browsers on their own can’t reach Commander Spellbook.

### Projects, clearing and printing converted cards

- A project saves the deck, art, card images, converted cards, style, frames, **the AI builder chat and the deck analysis** (format, role fixes, combos, the AI review and its options). After **Save**, choose *Keep working on it* or *Start a new project*, which clears every page.
- Every page has a **Clear this page** button (trash icon in the header): AI builder chat, deck list, analysis, art, style, frame, single card, convert, print options, collection, judge chat and console. Each one says what it clears and asks first.
- **Print → Cards from**: tick any of *Deck list*, *Converted cards* (each card's processed image, or the upscaled scan) and *My images*. Exports are named after the project.
- **Print → My images**: add your own card images and they print exactly as they are, with no frame, text, AI or clean-up (not even the gold-paper knockout). Card-shaped images go into the PDF untouched; others are trimmed, padded with white or stretched to card shape, as you choose. Set copies per image. **Add frame & text** instead uses the picture as that card's art (type the card name), puts the card in the deck list and prints it with the frame and rules text. My images are saved with the project; the same file isn't added twice.

### Where generated art lives, and getting originals back

Generated art is stored **without text** (the frame and text are drawn on top when a card is shown or printed). Inside the app it lives in the app's private storage: up to 4 versions per card face, plus the **first art the card ever had**, which is kept even after more rerolls or edits.

- **Automatic files** (Settings → Export & files, on by default): every new image is also saved as a JPG, named like `Sol Ring - reroll 2026-12-21 14-05-12.jpg`. Android: *Documents › Azorize › Art › <project name>*. Web: the folder you pick (Chrome or Edge on a computer).
- If the deck list is empty, the **Art** page shows the art still stored in the app, with **Put the cards back in the list** and **Save all images**. Clearing the list or starting a new project never deletes art; only deleting art does.
- In the card viewer: **Restore original** and **Save art (no text)**. In Art: **Save all art (no text)** makes one ZIP with every version and the original.

### Console and bug reports

The **Console** (terminal icon next to the gear) shows what the app did recently: every AI request and what came back (text, image size, tokens, finish reason, errors), other network calls, retries and app errors. A red badge counts new errors. **Copy bug report** copies a report with the app build, settings summary and log; **Save as file** saves it. API keys, tokens and image data are removed before anything is logged.

**Storage browser** (Console → *App storage* and *Files*):

- *App storage* shows what the app keeps inside itself, grouped with sizes: card art (every version and the original), real card images, saved projects, converted cards, the collection, settings and lists. Tap an item to preview it, save a copy or delete it. API keys are always hidden.
- *Files* is a file manager for the save folder: on Android *Documents › Azorize* (art, PDFs, zips, bug reports); on the web, the folder chosen in Settings (Chrome or Edge on a computer). Open folders, preview images and text, share (Android) or download a copy, and delete files or folders.

### Art generation reliability

AI requests time out after 150 s instead of hanging. Busy or rate-limited replies (429, 500–504, "overloaded", time-outs) are retried up to 3 times with back-off (using Google's suggested delay when given); if a card still fails it goes back in line and new cards pause for 60 s. Only a bad key, billing or a daily-quota error stops the whole queue. The Art status shows how many are generating and waiting, and roughly how long is left.

### Clearing art and cards

In **Create → Art**: the ✕ on a card deletes its art or removes it from the list; **Select cards** works on several at once; **Clear…** deletes all art, clears the list, or both.

### Convert: duplicates

With **Skip duplicate cards** on (default), the same file picked twice and the same card repeated in a scan are skipped. After reading, **Remove repeats** removes cards matched to a name that's already in the list (for the same card scanned in different files).

Settings (gear icon) holds the API keys and the *Advanced mode* switch. On Android, Back goes to the previous section, then Home, then leaves the app.


Turn a Moxfield decklist into a print-ready deck of alt-art **playtest proxies**:

1. **Deck:** paste or upload a Moxfield `.txt` export. Every card's name, mana cost, type line, rules text, P/T, loyalty and defense comes from **Scryfall**. Misspelled names get fuzzy-matched and flagged, and unknown names are listed so you can fix them.
2. **Style:** lock one style reference image and add optional style notes.
3. **Art:** the image AI you pick paints a vertical 3:4 illustration for every face, matching your reference. You can reroll any card, add direction for that card, step back through its last 4 versions, or upload your own art.
   - **Find art for this card** (in each card's view): browse every unique printing on **Scryfall** or community images from an **MPC Autofill** server. Pick *Use this whole card* to print that image, or *Use its art in my frame* (Scryfall art crops).
   - **Check card text:** sends cards that print from an image to the Convert tab, which compares their text with Scryfall. Fix any differences with *Patch text*, then *Add to deck*.
4. **Frame:** restyle every card at once, with a live preview on any card in your deck.
   - **13 presets** (original designs inspired by different eras and moods, not copies of official frames): Full art, Classic window, Old school, Gilded, Gothic, Borderless, Minimal, Parchment, Storybook, Ink sketch, Neon, Stained glass, Modern clean.
   - **Layout & border:** full art, classic window or minimal; solid, card-tinted or two-color gradient border; width; grain, stone or linen texture; outline color and width.
   - **Bars:** flat, gradient, glass or metallic, plus color, opacity, height and roundness.
   - **Name & type line:** font, color, size, letter spacing, alignment, ALL CAPS, and shadow, glow or outline effects; a separate type line font, size and color.
   - **Text box & rules text:** color, opacity, single or double edge, paper texture, roundness, padding and height; font, color, size, line and paragraph spacing, alignment, reminder italics and flavor text.
   - **Mana & P/T:** symbol size and shadow, plus P/T box and text colors.
   - **Art framing:** zoom and focal point.
   - **Your presets:** save, import or export them as JSON. **Your fonts:** upload any .ttf, .otf or .woff font you own.
5. **Print & export:** pick a print preset and build the PDF. Back pages are mirrored for long-edge duplex printing. Double-faced cards get their real back face, and every other card gets a card back (a default design or your own image).
   - **Presets:** Letter or A4 3×3, Letter with 1 mm bleed and cut lines, cutting machine with gaps, Legal 3×4, A3 4×4, fronts only. Your last settings are kept automatically.
   - **Advanced:** page size (or custom) and orientation, columns and rows, card size, size correction for printers that scale, margin, bleed width and fill (mirrored edge, stretched edge or black), gaps, corner marks or full cut lines with color and width, back shift, and PNG or JPEG quality. Save your own presets, and import or export them as JSON.
   - **Card images with bleed (ZIP):** one PNG per card, ready for Proxxied or a print shop.
   - **MPC Autofill order (ZIP):** `order.xml` plus your card images with ⅛ inch bleed. Unzip it, run the MPC Autofill desktop tool in that folder and pick the order. It uploads your images to MakePlayingCards, with no Google Drive needed.

**My collection & what to buy (Deck tab):** import your collection's CSV export from ManaBox, Moxfield, Archidekt or Mythic Tools (or open or share the file into the app, or paste a list). The app shows how many of the deck's cards you own and what you still need, with prices for the cheapest printing on Scryfall (TCGplayer market) and Card Kingdom's cheapest in-stock copy, plus a buy list to copy and a TCGplayer mass-entry link. Each card's view has *Copies I already own* to correct the count by hand. On the Print tab, *Proxies → Only cards I don't own* prints just the missing copies (*Proxy every card* is the default). Card Kingdom prices need the Android app or the Docker server, because browsers can't read Card Kingdom's price list. None of these services offers a sign-in for other apps, so the connection works through their export files.

**Keep the collection updated from Google Drive:** save your ManaBox *Export → CSV* to Google Drive, share it as *Anyone with the link*, and paste the link under *Keep it updated from Google Drive*. The app downloads it again once a day (when you open it) and keeps the last good copy if a download fails. Update the file in Drive with *Manage versions → Upload new version* so the link stays the same. Google Sheets links work too. Works in the Android app, or in the web version with the Docker server (route `/api/collection-link`, Google hosts only). ManaBox's own `.backup` files are encrypted, so they can't be read; use the CSV export.

**AI tab:**
- **Deck builder:** chat with a Magic deck-building AI, focused on Commander. When it gives a decklist, *Put this deck in my build* fills the Deck tab, checks it with Scryfall, and reports the Commander rules: 100 cards, singleton, color identity, banned or not legal. You can ask it to fix what's flagged.
- **Rules judge:** add the cards involved by name or by photo (the AI reads the card titles), describe the situation, and get a ruling with Comprehensive Rules numbers. Each card's exact Oracle text and its official Scryfall rulings are sent along. Follow-up questions keep the conversation.
- **Voice:** tap 🎤 to speak (the Android app uses the phone's speech recognition; in a browser, Chrome's). Turn on *Read answers aloud*, or *Hands-free* to keep talking back and forth.
- **Choosing the model:** ⚙ Settings → *Chat AI*. Gemini 3.8 Flash is the default; Gemini 4 Argon is better for hard rulings. OpenAI or OpenRouter models work too. With Gemini, *Look things up online* uses Google Search grounding for new cards and current ban lists. It's an AI helper, not an official judge.

**Single card maker (Card tab):** make one card. Write your own (name, cost, type, rules, flavor, P/T, loyalty) or load a real card's text from Scryfall and change it. Upload art or have the AI paint it from a description, optionally matching your style reference, then edit it. Pick a frame preset, download a 300 DPI PNG, or add copies to your deck. Maker cards stay in the deck when you re-check the decklist, and they're saved with projects.

**Reskin names:** give any card a reskin name, in its card view or in the card maker (each face of a double-faced card separately). It shows in the name bar, the real card name stays in small type under it, and the rules text uses the new name. Both are optional in the Frame tab.

**Text effects:** the card name, type line, rules text and P/T each have their own effect (none, drop shadow, glow, outline, or outline + shadow), effect color and width (0–20 px).

**Frame extras:** type line above the text box or at the bottom of the card, no text box (text on the art), a tall left-side text box for Sagas and Classes, loyalty badges for planeswalker abilities (plus a Planeswalker preset), and sliders for mana-cost and rules-text symbol size. *Changes apply to: Only this card* (Frame tab, or *Tweak this card's frame* in a card's view) gives a single card face its own settings on top of the all-cards frame. Fonts include 24 open-license families, among them lookalikes for classic card text (Crimson Text, Spectral) and titles (Spectral SC, Goudy 1911); you can also upload your own font files.

**Printing extras:** copies of a card use each of its art versions before repeating one (switch off for selected art only). *Cards to print* can be all, only double-faced or only single-faced cards. Backs can flip on the long or short edge, and a double-faced card can have its faces swapped for printing. Tap any preview to see it full size.

**Gold / colored paper:** Print tab → *Gold / colored paper*. Pick a color (or tap it on the card preview) and every pixel close to it prints as white, with no ink, so metallic or colored paper shows through. Sliders set how close a color must be, the soft edge, and how many lighter or darker shades count. It can apply to the whole card or only the art, and optionally the backs. A preview shows the card on your paper color. It's image processing only, with no AI cost. Try it with *Test sheet (first page)*.

**Projects:** *Save* / *Save as…* on the Deck tab keeps the decklist, every art version, card images, converted cards, style reference and frame settings under a name. *Projects* lists them with Open, Export (a `.altart.json` file for another device) and Delete, plus Import.

**Edit art without rerolling:** in a card's view, *Edit this art* sends the current illustration with an instruction ("make the sky stormier") so only that changes. *Edit all cards* applies the same edit to every card with art (half-price batch if it's on). Each edit is a new version, so ‹ goes back.

**New project:** the *New project* button (Deck tab, or ⚙ Settings) clears the decklist, art, card images, converted cards and style reference. Settings, keys, frame and print presets, fonts and card back are kept.

**Simple and Advanced:** the app starts in Simple mode, with automatic settings and a few basic choices on every tab. Switch on **Advanced** (top right) to see every fine-tuning control.

All rules text is typeset by the app from Scryfall data. The AI never writes text into the art, so cards don't come out with typos.

Cards use an original frame marked "Playtest proxy · not for sale". They're for casual and playtest use, not for sale or for passing off as real cards.

## Convert existing card sheets

The **Convert** tab turns PDF pages or images of cards (from Gemini, MPCFill or elsewhere) back into individual print-ready cards:

1. **Split:** it auto-detects the card grid (cards that touch, gaps, crop marks) and keeps each card's full border, even white borders on a white page, by solving the true card size and gap from the layout. You can set rows, columns, MPC/⅛″ bleed trim, edge adjustment and PDF render quality; changing a setting re-splits instantly.
2. **Upscale:** each card is resized to 63×88 mm at 300 DPI with sharpening.
3. **Read & match:** OCR runs on the device (Tesseract, bundled for offline use). Cards are matched on Scryfall by name, and the text-match score lists any words that differ. Unmatched names autocomplete from Scryfall.
4. **Choose per card:**
   - **Reading the card:** the app reads only the name bar, type line and text box (not the art, mana symbols or the copyright line), and drops words it isn't sure of. The compare view shows what it read under Name, Type and Rules text, next to Scryfall's text. A card naming itself ("two counters on Ygra") counts the same as "this creature" / "this card", since newer printings word it that way.
   - **Patch text (keep original frame)** keeps the card image exactly as it is (border, frame, art, mana and set symbols, P/T) and replaces only the name, type line and rules text with Scryfall's exact text. By default each area is blanked out in the card's own color and the new text is set in crisp black (or white on dark boxes), as large as reads well, centered and wrapped around the P/T box, with Scryfall's mana symbols. *Fill the text box* makes it as big as fits; *Keep original texture* (Advanced) keeps the box's texture instead of blanking it. Patch text never switches a card to Rebuild. The app re-reads only the patched areas: a card that reads right gets **Patched N%**, one that needs a look gets **Patched — check**, and if no text box is found the original is kept and marked **Text box not found**. In the card's compare view you can see the detected areas and move their edges with sliders (or tap Auto-detect).
   - **Text to write:** edit the name, type line, rules and flavor text a card gets (mana as `{2}{G}`, `{T}`), turn reminder and flavor text on or off, or reset to Scryfall.
   - **Font, size and text box:** pick the name, type and rules fonts (including your uploaded fonts), sizes, line spacing, alignment and text color; rules text can shrink to fit or **fill the text box**. The box background can keep its original texture or be filled with the card's color or a color you pick.
   - **My style:** *Save as my style* stores those choices; *Use my style on all cards* applies them everywhere. With **Auto-apply my patch style** on (Convert tab), every patched card uses it unless you changed that card by hand. The Convert tab also has switches to write or leave out reminder and flavor text on all patched cards. It's free and offline, and it's the default for cards whose text doesn't match.
   - **Rebuild with Scryfall text** keeps the card's art and re-typesets it in your Frame style with exact Scryfall text. This is the default whenever the text doesn't fully match.
   - **Keep original** prints the upscaled card as is.
   - **AI fix text** asks your image AI to redraw the card with the correct text, then re-checks it.
   - **Fix in Gemini app** (free with a Gemini subscription) sends the card and a ready-made prompt with Scryfall's exact text to the Gemini app through the share sheet; the prompt is also copied. Bring the result back by sharing the image from Gemini to **Alt-Art Studio** (Android), or with **Load fixed image** or **Paste image**. The app upscales it, re-reads it and shows the new text score.
5. **Ignore options:** *Ignore flavor text* and *Ignore reminder text (in parentheses)* are on by default, so a card that leaves out keyword explanations still counts as matching. Turn them off to score that text too.
6. **Compare:** tap any card to open it full size, with the text read from the card next to Scryfall's text. Words on Scryfall but not on the card are highlighted yellow; words on the card but not on Scryfall are struck through in red. You can fix the name, switch the output and art area, and step through cards from here.
7. **Process, then Export:** **Process** reads anything not yet read, runs any AI fixes and builds every finished card. **Export** saves them as individual card images, one ZIP or a print PDF, wherever ⚙ Settings › *Export & files* says.
8. **Match frame:** tap it on any converted card, or use *Match a card image…* on the Frame tab. It measures the card's border width and color, frame body, name/type bars, text box, outline and text colors, then saves them as a Frame preset, so rebuilt cards keep the original's look. Fonts aren't detected; pick the closest one on the Frame tab.
9. **Use them:** add them to your deck for the duplex Print PDF, or download a ZIP of individual 300 DPI card images.

Every exported card carries a small "playtest proxy · not for sale" mark.

## Ways to run it

| | Where the Gemini key lives | How |
|---|---|---|
| **Docker (recommended)** | On the server only | `cp .env.example .env`, add your key(s), then `docker compose up -d` and open `http://localhost:8080` |
| **Android APK** | The server (set its URL in ⚙), or your own key on the phone | Download `alt-art-studio.apk` from the **latest** release |
| **GitHub Pages web app** | Your own key, stored only in your browser | `https://<user>.github.io/mtg-alt-art-studio/` |
| **Local dev** | Either | `npm install`, then `npm run dev` (proxies `/api` to `npm run server`) |

### Docker server

```bash
cp .env.example .env          # set any of GEMINI_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY (+ optional STUDIO_TOKEN)
docker compose up -d --build  # or: docker run -p 8080:8080 -e GEMINI_API_KEY=... ghcr.io/purpleninjaradish/mtg-alt-art-studio
```

The container serves the app and proxies image requests (`/api/gemini/<model>`, `/api/openai/images/*`, `/api/openrouter/images`) using whichever keys you set. Set `MPC_SERVER` to an MPC Autofill backend (for example your own copy) to search it from the web version, and the container also fetches Scryfall and Google Drive card images for the browser (`/api/img`, limited to those hosts). The Android app can reach both directly: enter the MPC Autofill address in ⚙ Settings. It's rate-limited (`RATE_PER_MIN`, default 30). If you open the server to other devices, set `STUDIO_TOKEN` and enter the same code in the app under ⚙ → *Server access code*.

To use it from the APK, enter the server's LAN address in ⚙ → *Studio server URL*, e.g. `http://192.168.1.20:8080`.

### Image AI options (Style tab)

| Option | How you connect | Models |
|---|---|---|
| **Google Gemini** | Gemini API key, or the Docker server | Nano Banana 2.1 / 2 / 2 Lite / Pro |
| **OpenRouter** | **Sign in with OpenRouter** (Google, GitHub or email). No key to copy. | Live list: Nano Banana, GPT Image, FLUX, Seedream… |
| **OpenAI** | OpenAI API key, or the Docker server | GPT Image (`gpt-image-2` by default; type any model id) |

How OpenRouter sign-in works: on the web app you sign in and come straight back already connected. In the Android app, OpenRouter opens in your browser and shows a code; paste it into the app. Images are billed to your OpenRouter credits.

Google and OpenAI don't let outside apps use a Gemini or ChatGPT *subscription*, so those two need an API key (or the server).

### Gemini models

You can pick the model on the Style tab. The default is Nano Banana 2.1 (`gemini-nano-banana-2.1`); the others are Nano Banana 2 (`gemini-3.1-flash-image`), 2 Lite (`gemini-3.1-flash-lite-image`) and Pro (`gemini-3-pro-image`). Image generation needs a Gemini API key with billing enabled.

## Keeping AI costs down

⚙ Settings › **AI spending** tracks this month's estimated spend against a budget ($10 by default, matching Google AI Pro's monthly Cloud credit) and blocks runs that would go over it. Bigger runs show an estimate first.

- **1K images and minimal thinking** by default. The app upscales to 300 DPI itself, so larger AI images only add cost.
- **Half-price batch** (Gemini Batch API) for *Generate missing art* and AI fixes. Results arrive in minutes to hours; jobs are saved and picked up again whenever the app is open. The Docker server proxies batch jobs too.
- **The AI fix agent** re-reads every fixed card. If the text isn't right, it retries with the exact words that were wrong (up to 2 retries), then falls back to free Patch text.

## Share to Alt-Art Studio (Android)

From any app, tap **Share** (or **Open with** in a file manager) and pick **Alt-Art Studio**:

- **Decklists** (.txt, .csv or plain text from Moxfield, ManaBox, Archidekt, Deckbox, TCGplayer, Dragon Shield…) go to the **Deck** list and are checked on Scryfall right away. CSV exports keep set codes and collector numbers. If you already have a deck list, the app asks whether to replace it or add to it.
- **PDFs and images** open in **Convert** and are split into cards automatically.
- **An image while a card is waiting on Gemini** is attached to that card as its fix. If more than one is waiting, the app asks which card, or whether to split it as a new sheet instead.

On a computer you can drag and drop the same files onto the web app.

## Where exported files go

Set this in ⚙ Settings › **Export & files**, which shows the exact location and a list of recent exports.

- **Android app:** saves to **Internal storage › Documents › AltArtStudio** by default; open it with the Files app. You can also have the share sheet open after saving, or use the share sheet only. Each Convert export gets its own dated subfolder.
- **Web app:** saves to your browser's Downloads folder or, in Chrome/Edge on a computer, to a folder you choose.

## Printing tips

- Print at **100% / Actual size**, two-sided, **flip on long edge**.
- Run **Test sheet (first page)** first. If the backs come out shifted, measure the offset and set *Back shift X/Y*.
- Sleeve each proxy in front of a bulk common if you want real card feel.

## Builds (GitHub Actions)

- `android.yml`: builds the APK on every push to `main` and attaches it to the `latest` release. It is signed with a fixed key (`android/app/alt-art-studio-debug.keystore`), so each new APK installs over the previous one.
- `pages.yml`: publishes the web app to GitHub Pages. If the first run fails, set **Settings → Pages → Source: GitHub Actions** and re-run it.
- `docker.yml`: pushes `ghcr.io/<owner>/mtg-alt-art-studio:latest` for amd64 and arm64.

## Credits

Mana symbols are Scryfall's own symbol images ([symbology API](https://scryfall.com/docs/api/card-symbols)), downloaded once and kept on the device. As an offline fallback (Frame tab → *Mana symbols*), glyphs from the [Mana](https://github.com/andrewgioia/mana) project by Andrew Gioia are bundled (font: SIL OFL 1.1, code: MIT).

Art search uses the public APIs of Scryfall and [MPC Autofill](https://github.com/chilli-axe/mpc-autofill); orders follow the MPC Autofill desktop tool's XML format. No code from Card Conjurer, MPC Autofill or Proxxied is included.


Card data comes from [Scryfall](https://scryfall.com) and is cached for 24 hours, following Scryfall's API guidelines. This project isn't affiliated with Scryfall, Google or Wizards of the Coast. Magic: The Gathering is a trademark of Wizards of the Coast.
