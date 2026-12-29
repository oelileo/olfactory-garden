# Olfactory Garden app

A phone-first app for the rooftop garden. Scan a plant's QR label to:

- **read** its names (English / Thai / phonetic / botanical), scent profile, best time to smell it, aroma molecules, perfumery link, stories from around the world, and every past scent note
- **see** it two ways: *In our garden* (your latest photo of where it lives) and *In bloom* (your own bloom photo, or a reference image from Wikipedia / iNaturalist)
- **add** a scent note (date and time are stamped automatically), a photo, or a story

```
QR label ──► GitHub Pages (index.html, app.js) ──► Apps Script web app ──► Google Sheet + Drive photo folder
                     static, no data                   open, add-only         the single source of truth
```

## How the sheet is organised

Wade's **Master Catalogue** tab is unchanged. The app only reads it. The script adds four tabs:

| Tab | One row per | Who fills it |
|---|---|---|
| **Species** | botanical species (e.g. all 4 Night-Blooming Jasmines share one row) | Seeded by the script; edit freely |
| **Scent Journal** | scent note: Timestamp, Plant ID, Author, What I Smell, Intensity, Bloom Stage, Source | The app |
| **Photos** | uploaded photo (file saved in the *Olfactory Garden Photos* Drive folder next to the sheet) | The app |
| **Stories** | story, attached to a species | Seeded + the app |

What the app **never shows**: Qty, Container, Sunlight, Potting & Soil, Watering/Pruning, and the Box Tracker tab. Those stay in the sheet for Lalo and Wade. To show more columns, add them to `PUBLIC_FIELDS` in `apps_script/Code.gs`.

**Plant IDs** come from the *Catalog ID / Tape #* column. `021 (Box 21)` becomes ID `21`. QR codes point at `…/#/p/<ID>`, so don't renumber a plant once its label is printed. New plants just need a new number.

Seeded species details and stories are marked *Seed — verify*. They're a starting point: check them and edit them in the sheet.

## One-time setup (about 10 minutes)

1. **Add the script.** Open the Master Plant sheet → *Extensions → Apps Script*. Create three files and paste in the contents of `apps_script/Code.gs`, `apps_script/Seed.gs` and `apps_script/appsscript.json`. To see the manifest file, turn on *Project Settings → Show "appsscript.json"*. Save.
2. **Run setup.** Reload the sheet. A new **Olfactory Garden** menu appears. Run *1. Set up / sync app tabs* and approve the permissions it asks for (Sheets, Drive, fetching bloom images).
3. **Deploy the API.** In Apps Script: *Deploy → New deployment → Web app*.
   - *Execute as:* **Me**
   - *Who has access:* **Anyone**. This lets anyone who scans a label read the garden and add notes, photos or stories, with no sign-in or passcode. Nothing can be edited or deleted through the app.
   - Copy the URL that ends in `/exec`.
4. **Point the app at it.** Paste that URL into `apiUrl` in `config.js`.
5. **Host it.** This repo is served by GitHub Pages (*Settings → Pages → Deploy from a branch → main / (root)*) at https://oelileo.github.io/olfactory-garden/. Every push to `main` updates the live app within a minute or two. Open the site and add it to your home screen.
6. **Print labels.** In the app, tap **QR labels → Print labels**. Laminate them or use outdoor label stock.

After later script edits, go to *Deploy → Manage deployments → Edit → Version: New version*. This keeps the same URL.

## Adding plants from a phone (Gemini)

In the app, tap **+ Add a plant**, take a photo, check the catalog number (the next free one is filled in), pick the zone and tap **Identify & add**. Gemini identifies the plant and the script writes:

- a **Master Catalogue** row (names, botanical name, visual ID, scent, care; the pot is described from the photo unless you type it),
- a **Species** row and 2–3 **Stories** if the species is new (Added By holds each story's source link).

The photo is only used to identify the plant and isn't saved to it; add photos afterwards with **Add photo**.

A number that's already taken is refused, and nothing is written if Gemini can't identify the plant. AI-written details should be checked in the sheet.

**One-time setup:** create a key at aistudio.google.com (**Get API key**), then in the sheet run **Olfactory Garden → Set Gemini API key** and paste it. The script picks the newest stable Gemini *flash* model and remembers it; if Google retires that model it picks again automatically. Leave billing off on the key's Google Cloud project, so the free tier's limits apply and nothing can be charged.

## Fixing a plant with Gemini

At the bottom of any plant page, tap **Fix with Gemini** and say what's wrong (e.g. "This is a Cape Gardenia (Gardenia jasminoides), not a Golden Gardenia"), optionally with a new photo. Gemini rewrites that plant's names, Thai name, pronunciation, botanical name, description, scent and care. The catalog number, quantity, pot and zone are kept. If the corrected species is new to the garden, its Species row, bloom image and stories are added too.

It also handles everyday changes in plain words, e.g. "Remove #39. #38 now has 3 in the box": it updates quantity, pot or zone without rewriting the plant's other details, and removes only plant numbers actually typed in the request. Removed plants are moved to the **Removed Plants** tab (their notes and photos stay), never deleted.

Before anything changes, the old row is copied to the **Change Log** tab, so any fix can be undone by hand. To stop visitors from changing plants, set a PIN with **Olfactory Garden → Set edit PIN**; the app then asks for it. Leaving it empty lets anyone fix plants.

## Day-to-day

- **New plant:** Wade adds a row to Master Catalogue, then you run *Set up / sync app tabs* again. That creates its Species row and fetches a bloom image. Re-running is safe: it only fills empty cells.
- **Better bloom image:** paste any image URL into *Species → Bloom Image URL*. Or upload your own photo as *In bloom* in the app, which always wins over the online one.

## Flower pictures

Each plant can have its own bloom picture (*Bloom Image URL* / *Bloom Image Credit*, added at the end of the Master Catalogue). Without one, the species picture is shown, with a warning when the plant is a named variety. **Wrong flower picture? Choose another** on the plant page (or telling Fix with Gemini that the picture is wrong) lists real photos: files named after the variety on Wikimedia, community-confirmed *flowering* photos on iNaturalist, then other photos of the species. A person picks the match, or "None of these" to show no picture. Your own **Add photo → In bloom** always wins.

## Tests

`node tests/run.js` checks the script against a fake sheet, Gemini and photo sites. `node tests/live.js "Rosa spp. ('William Shakespeare')"` runs a real picture search and writes nothing.

## Publishing app changes

After editing `app.js`, `styles.css` or `config.js`, run `./bump-version.sh` before pushing. It stamps a new version, and phones that already have the app open reload into it automatically (home-screen apps otherwise keep an old copy for days).

## Local testing

```bash
python3 -m http.server 8766
```
Open `http://localhost:8766/?demo`. This needs `demo.json`, a gitignored fixture. Writes in demo mode stay in memory.

## Image credits

- `images/niam-hom-leaf.jpg`: cropped from "Saplings of Niamhom (Strobilanthes tonkinensis)" by Susawaengsup, Jaradrattanapaiboon et al., [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Saplings_of_Niamhom_(Strobilanthes_tonkinensis).png), CC BY 4.0.
- Bloom images linked from the Species tab carry their own credit in the *Bloom Image Credit* column.
