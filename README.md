# Bird ID Quiz

A free browser extension for practicing bird identification by sight and sound. It quizzes you with the
curated photos and recordings shown on each [eBird](https://ebird.org) species page (from the
[Macaulay Library](https://www.macaulaylibrary.org/) at the Cornell Lab of Ornithology).

- **Photo, sound, or mixed quizzes** with 3–6 answer choices; wrong answers can come from the same genus or family.
  Photo questions can show one photo or all of the species' photos to swipe through.
- **Harder: type the name** instead of picking it. Capitals, accents and hyphens don't matter, and a small typo
  is forgiven unless it is closer to another species in the list.
- **Listen and learn:** no quiz. It plays each species' recordings, then says its name out loud (in the chosen
  language) and moves on, like a playlist for the car. If you already know it, tap *Tell me now* to hear the name
  straight away. With Spanish names, choose a Latin American or a Spain voice (whichever the phone or computer has). Scientific names are read Latin-style by a Spanish voice when one is installed. *Recordings from → This area first* uses Macaulay Library recordings made in the list's region (closest
  first for a hotspot or place); a species with fewer than 3 there is searched in the larger regions up to the
  country, and only then are eBird's picks for the species used. Play the species from most to least common (eBird's
  bar-chart frequency for the region, hotspot or checklist) or in random order, all of them or just the top 10–100. The screen stays on, and car or headphone buttons skip and pause.
- **Liked recordings:** tap the ♡ on any recording to save it to your own playlist, then listen to it or take a quiz
  on just those recordings. Open them from the "♥ Liked" link at the top of the page.
- **Males, females, or both** in photos, and **songs, calls, or both** in recordings, labelled the way eBird
  labels them ("Female", "Dawn song", "Flight calls" …). Recordings come with a scrollable spectrogram.
- **Choose what to study:** an eBird region, hotspot or checklist (or several), a place name or coordinates (birds reported nearby,
  or a nearby hotspot's list), or your own list of species. Then narrow it down by family or single species.
- After each answer, **More info** opens eBird's identification text for the species.
- **Names in several languages:** English, Spanish from Spain, or the Spanish names of a Latin American country (Argentina, Chile, Costa Rica, Cuba, Ecuador, México, Panamá, Perú, Puerto Rico, Dominican Republic, Uruguay, Venezuela; birds a country's list doesn't name get the Spain name), Brazilian Portuguese, French and German.
- Species you miss come up more often, and you can practise just the ones you missed.

## Where it works
| Device | Browser |
|---|---|
| Computer (Windows, Mac, Linux) | Chrome, Edge, Brave, or Firefox |
| Android phone or tablet | Firefox Nightly only (Chrome for Android doesn't support extensions) |
| iPhone / iPad | Not supported (iOS browsers can't install this kind of extension) |

## Download
Get the files from the latest [release](../../releases/latest) (they are also in the [`dist/`](dist) folder):

| Where | File |
|---|---|
| Android phone or tablet (Firefox Nightly) | `bird_id_quiz-x.y.z.xpi` |
| Computer, Chrome / Edge / Brave | `bird_id_quiz-x.y.z.zip`: unzip it, then *Load unpacked* |
| Computer, Firefox | `bird_id_quiz-x.y.z.xpi`, as a temporary add-on |
| iPhone / iPad | Not supported |

Don't use GitHub's green **Code → Download ZIP** for Android: it puts the files inside an extra folder,
which Firefox won't accept. Step-by-step instructions follow.

## Install on a computer (Chrome, Edge, Brave)
1. **Download** `bird_id_quiz-x.y.z.zip` from the latest [release](../../releases/latest) and unzip it into a
   folder you'll keep.
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
4. Pin **Bird ID Quiz** from the puzzle-piece menu, then click its icon to open the quiz.

To update later, download the new version, replace the folder's contents, and click the reload arrow
on the extension's card in `chrome://extensions`.

## Install on a computer (Firefox)
Open `about:debugging` → **This Firefox** → **Load Temporary Add-on…** → pick `bird_id_quiz-x.y.z.xpi`
(or `manifest.json` in an unzipped copy).
Firefox removes temporary add-ons when it closes. For a permanent install, the add-on has to be signed by
Mozilla (free, and it can stay unlisted): see [Firefox Extension Workshop](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/).

## Install on Android (Firefox Nightly)
Firefox Nightly can install unsigned extensions:
1. On the phone, download `bird_id_quiz-x.y.z.xpi` from the latest [release](../../releases/latest).
2. Install **Firefox Nightly** from the Play Store.
3. Type `about:config` in the address bar, find `xpinstall.signatures.required`, and set it to **false**.
4. Settings → About Firefox Nightly → tap the logo 5 times. Back in Settings, tap **Install extension from file**
   and pick the `.xpi` you downloaded.
5. Open ⋮ → Extensions → **Bird ID Quiz**. If the quiz shows **Allow access**, tap it.

## Use
1. Open [ebird.org](https://ebird.org) once in the same browser, so its bot check has passed.
2. Pick the species to study:
   - **Region or hotspot:** a region code (`CR`, `CR-SJ`, `US-NY-061` …), a hotspot id (`L1468729`), or a checklist
     id (`S415794936`) or link, as in eBird's URLs. Separate several with commas to combine them, for example all the
     checklists from a trip.
   - **My eBird lists:** opens eBird in a normal tab. Open any of your checklists, your life or year list, or a
     hotspot or region bird list, and tap **Use this list in Bird ID Quiz** in the bar at the top of the page.
   - **Near a place:** a place name, coordinates such as `10.30, -84.81`, or your location. Choose birds
     reported within 2–50 km in the last 30 days, or the all-time list of a nearby hotspot. This needs a free
     eBird API key from [ebird.org/api/keygen](https://ebird.org/api/keygen), pasted once into the quiz.
     The key is stored only in your browser and sent only to eBird.
   - **Type the species:** eBird species codes, species-page links, or exact English or scientific names.
3. By default, birds eBird marks as escaped from captivity (and provisional introductions) are left out; untick
   *Only wild birds* to include them. Choose whether to include migrants, leave them out (year-round birds only) or study only
   migrants: from eBird's weekly bar charts, a bird absent or scarce in the area for 6 weeks or more in a row
   counts as a migrant or seasonal visitor; species too rare to tell count as year-round. Optionally leave out rare species (using eBird's bar-chart frequency: drop rarities, keep only common species, or
   the 50–200 most common), narrow the list by family or species, choose the quiz type and language, and start.

Keys: `1`–`6` answer · `Enter` next · `Space` play/pause · `R` replay the sound · `←` `→` other photos.
In *Listen and learn*: `Space` pause · `Enter` tell me now · `←` `→` previous / next bird · `L` like · `Esc` stop.

## How it works
- ebird.org is behind a bot check, so an ordinary website can't read it. The extension reads eBird pages with
  **your own browser session**: first with a direct request, then from inside an open ebird.org tab, and as a last
  resort by loading the page in a background tab the extension opens itself. It never navigates your own tabs.
- Photos and recordings load from the Macaulay Library's servers. Names, families and translations come from the
  public eBird taxonomy API. Place names are looked up with OpenStreetMap (Nominatim).
- Everything (settings, progress, cached media lists, your API key) stays in your browser's extension storage.
  Nothing is sent anywhere else.

## Files
- `manifest.json`: extension manifest (Manifest V3; works in Chrome and Firefox)
- `background.js`: opens the quiz when you click the icon, and receives lists picked on eBird
- `picker.js`: the "Use this list" bar on eBird pages, shown only while you're picking a list
- `ebird.js`: reads eBird pages and the eBird API, and parses the embedded `photoAssetsJson` / `audioAssetsJson`
- `quiz.html`, `quiz.css`, `quiz.js`: the quiz
- `build.sh`: builds the installable `.zip` and `.xpi` into `dist/` (needs Node.js)
- `dist/`: the built packages

## Media rights
This project is not affiliated with or endorsed by eBird or the Cornell Lab of Ornithology. The photos and
recordings belong to their contributors and are licensed through the Macaulay Library; they are not part of
this repository. The quiz credits each item's author and links to its Macaulay Library page. Use it for personal
study, and check the Cornell Lab's terms of use before redistributing it more widely.
