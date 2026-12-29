/**
 * "Add a plant" from the garden app: take a photo, enter the catalog number, and Gemini
 * identifies the plant and fills in the Master Catalogue row, the Species row (if the
 * species is new) and 2–3 stories. The photo is only used for identifying; it isn't saved.
 *
 * Needs a Gemini API key from aistudio.google.com: Olfactory Garden → Set Gemini API key.
 * The model is picked automatically (newest stable everyday model, e.g. Flash or Hydrogen) and remembered.
 */

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta/';

function setGeminiKey() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Gemini API key',
    'Paste the API key from aistudio.google.com (Get API key). It is stored only inside this script.',
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const key = res.getResponseText().trim();
  if (!key) return;
  const props = PropertiesService.getScriptProperties();
  props.setProperty('GEMINI_API_KEY', key);
  props.deleteProperty('GEMINI_MODEL');
  try {
    ui.alert('Gemini is connected', 'Using model: ' + geminiModel_(key) + '\n\nWade can now use "Add a plant" in the app.', ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('That key did not work', String(err.message || err), ui.ButtonSet.OK);
  }
}

/** API handler for action "addPlant". Runs the slow Gemini call before taking the script lock. */
function addPlant_(b) {
  const key = geminiKey_();
  const rawId = clean_(b.catalogId, 40);
  const id = plantIdFrom_(rawId);
  if (!id) throw new Error('Enter the plant\'s catalog number.');
  assertIdFree_(id);

  const image = parseImage_(b.dataUrl);
  if (!image) throw new Error('Take or choose a photo of the plant first.');

  const info = identifyPlant_(key, image, clean_(b.hint, 200), knownBotanicals_(), null);
  if (!info.botanicalName || !info.englishName) {
    throw new Error('Gemini couldn\'t identify this plant. Try a clearer photo, or type what it is in "What is it?".');
  }

  const bloom = varietyPhoto_(info.botanicalName);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    assertIdFree_(id);  // someone may have used the number while Gemini was thinking
    const row = identityFields_(info);
    row['Catalog ID'] = rawId;
    row['Qty in Container'] = clean_(b.qty, 20) || '1';
    row['Container Type & Setup'] = normalizeContainer_(b.container) || normalizeContainer_(info.containerFromPhoto);
    row['Master Plan Zone'] = normalizeZone_(b.zone);
    appendByHeaders_(sheet_(CFG.MASTER_SHEET), 'Catalog ID', row);
    const sp = ensureSpecies_(info);
    if (bloom) writeBloom_(id, bloom.url, bloom.credit + ' · picked automatically, please check');
    // The photo is only used to identify the plant; it isn't saved to the plant (add photos later with "Add photo").
    return {
      plantId: id, name: info.englishName, botanical: info.botanicalName, newSpecies: sp.isNew,
      stories: sp.stories, confidence: info.confidence, note: info.identificationNote,
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * API handler for action "fixPlant". The gardener says in plain words what should change, e.g.
 * "This is a Cape Gardenia, not a Golden Gardenia" or "Remove #39. #38 now has 3 in the box".
 * Gemini turns that into: a re-identification of this plant (names, species, scent, care — only
 * when it's actually a different plant), new qty / pot / zone, and catalog numbers to remove.
 * Removed plants are moved to the "Removed Plants" tab, never deleted, and every change is
 * written to the "Change Log" tab first.
 */
function fixPlant_(b) {
  requireEditPin_(b.pin);
  const key = geminiKey_();
  const plant = findPlant_(b.plantId);
  const request = clean_(b.correction, 500);
  if (!request) throw new Error('Say what should change, e.g. "This is a Cape Gardenia" or "Remove #39, #38 now has 3 in the box".');
  const master = sheet_(CFG.MASTER_SHEET);
  const current = readRowByHeaders_(master, 'Catalog ID', plant.id).record;
  const image = parseImage_(b.dataUrl) || latestPhoto_(plant.id);

  const info = identifyPlant_(key, image, request, knownBotanicals_(), {
    id: plant.id, name: plant.name, botanical: plant.botanical, zone: plant.zone,
    qty: pick_(current, 'Qty'), container: pick_(current, 'Container'),
  });
  const rewrite = info.rewriteIdentity === true || info.rewriteIdentity === 'true';
  if (rewrite && (!info.botanicalName || !info.englishName)) throw new Error('Gemini couldn\'t work out the new identity. Try describing it differently.');
  // Only remove what the gardener's own words ask for, whatever Gemini says (see removalAllowed_).
  const removeIds = (info.removeCatalogNumbers || []).map(function (x) { return plantIdFrom_(String(x)); })
    .concat(info.removeThisPlant === true || info.removeThisPlant === 'true' ? [plant.id] : [])
    .filter(function (id, i, a) { return id && a.indexOf(id) === i && removalAllowed_(request, id, id === plant.id); })
    .slice(0, 10);
  const removePhotos = (info.removePhotos === true || info.removePhotos === 'true') && asksPhotoRemoval_(request);
  const details = {};
  if (info.qty) details['Qty in Container'] = info.qty;
  if (normalizeContainer_(info.container)) details['Container Type & Setup'] = normalizeContainer_(info.container);
  if (normalizeZone_(info.zone)) details['Master Plan Zone'] = normalizeZone_(info.zone);
  const updates = rewrite ? Object.assign(identityFields_(info), details) : details;
  // "That's the wrong flower picture" → the app opens the picture chooser.
  const openPicker = asksForPicture_(request) && !removePhotos;
  if (!Object.keys(updates).length && !removeIds.length && !removePhotos && openPicker) {
    return { plantId: plant.id, name: plant.name, reidentified: false, changed: [], removed: [], openPicker: true };
  }
  if (!Object.keys(updates).length && !removeIds.length && !removePhotos) {
    throw new Error('Gemini didn\'t find anything to change. ' + (info.summary ? 'It understood: "' + info.summary + '". ' : '') + 'Try saying it more directly.');
  }
  const bloom = rewrite ? varietyPhoto_(info.botanicalName) : null;

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // Make sure the log exists before changing anything, so old details can't be lost.
    const log = changeLog_();
    const who = author_(b.author);
    let sp = { isNew: false, stories: 0 };
    if (Object.keys(updates).length) {
      const old = updateRowByHeaders_(master, 'Catalog ID', plant.id, updates);
      log.appendRow([new Date(), plant.id, who, request, plant.name, plant.botanical, JSON.stringify(old)]);
      if (rewrite) {
        sp = ensureSpecies_(info);
        // The old picture belonged to the old identity (it's still in the Change Log).
        if (bloom || plant.bloomImage) writeBloom_(plant.id, bloom ? bloom.url : '', bloom ? bloom.credit + ' · picked automatically, please check' : '');
      }
    }
    let photosRemoved = 0;
    if (removePhotos) {
      photosRemoved = relabelPlantId_(sheet_(CFG.PHOTOS_SHEET), plant.id, plant.id + ' (photo removed ' + today_() + ')');
      if (photosRemoved) log.appendRow([new Date(), plant.id, who, request, 'PHOTOS REMOVED: ' + photosRemoved, plant.botanical, '']);
    }
    const removed = [];
    removeIds.forEach(function (id) {
      const gone = removePlant_(id, request, who, log);
      if (gone) removed.push(id);
    });
    // A photo sent with a fix only helps Gemini; it isn't saved to the plant (use "Add photo" for that).
    return {
      plantId: plant.id, name: rewrite ? info.englishName : plant.name, botanical: rewrite ? info.botanicalName : plant.botanical,
      reidentified: rewrite, changed: Object.keys(details), removed: removed, photosRemoved: photosRemoved, newSpecies: sp.isNew, stories: sp.stories,
      summary: info.summary, openPicker: openPicker && removed.indexOf(plant.id) === -1,
    };
  } finally {
    lock.releaseLock();
  }
}

// The garden's fixed choices. New plants and fixes always use exactly these values.
const ZONES_ = ['Zone 1', 'Zone 2', 'Zone 3', 'Zone 4', 'Zone 5'];
const CONTAINERS_ = ['Pot', 'Box', 'Big Box (Rectangle)'];

/** "zone 3", "Zone 3 (Office Bistro)", "3" → "Zone 3"; anything else → "". */
function normalizeZone_(v) {
  const m = /(?:zone\s*)?\b([1-5])\b/i.exec(String(v || ''));
  return m ? 'Zone ' + m[1] : '';
}

/** Maps any description to Pot, Box or Big Box (Rectangle); "" if it can't tell. */
function normalizeContainer_(v) {
  const t = String(v || '').toLowerCase();
  if (!t) return '';
  if (/big|rect|trough|long|90\s*cm|planter/.test(t)) return CONTAINERS_[2];
  if (/box|square|crate/.test(t)) return CONTAINERS_[1];
  if (/\b(pot|pots|bucket|round|urn|tub)\b/.test(t)) return CONTAINERS_[0];
  return '';
}

// ---------------------------------------------------------------- bloom pictures

/**
 * API "findBloom" (changes nothing): real photos that might show this plant in flower, most
 * specific first, for a person to compare with their own plant. match is 'variety' (the file is
 * named after this variety), 'flowering' (community-confirmed species, tagged as flowering) or
 * 'species' (file named after the species). busy is true if a source didn't answer, so the app
 * never reports "no pictures exist" when it only failed to look.
 */
function findBloom_(b) {
  const plant = findPlant_(b.plantId);
  const typed = clean_(b.query, 120);
  const species = speciesKey_(plant.botanical);
  const genus = species.split(' ')[0];
  const variety = varietyOf_(plant.botanical);
  const exact = !/ spp\.?$/.test(species);
  const wanted = [];  // { url, read(json) → candidates }
  if (typed) {
    wanted.push(commonsSearch_(typed, 'search', null));
    wanted.push(inatTaxon_(typed));
  } else {
    if (variety) {
      wanted.push(commonsCategory_(genus + " '" + variety + "'", 'variety'));
      wanted.push(commonsSearch_(genus + ' "' + variety + '"', 'variety', [genus, variety]));
    }
    if (exact) {
      wanted.push(inatTaxon_(species));
      wanted.push(commonsSearch_('"' + species + '" flower', 'species', [species]));
      wanted.push(commonsSearch_('"' + species + '"', 'species', [species]));
    }
  }
  const first = fetchAllJson_(wanted.map(function (w) { return w.url; }));
  let busy = first.some(function (j) { return !j; });
  let found = [], taxon = null;
  wanted.forEach(function (w, i) {
    if (!first[i]) return;
    if (w.taxonName) { taxon = exactTaxon_(first[i], w.taxonName); return; }
    // Take a few from each album first, so look-alike versions ("… 2000") are shown side by side.
    const got = w.read(first[i]);
    found = variety && !typed ? found.concat(w.album ? got.slice(0, 6) : got) : found.concat(got);
  });
  if (taxon) {
    const j = fetchAllJson_([inatFlowering_(taxon.id)])[0];
    if (j) found = found.concat(readObservations_(j, taxon.name)); else busy = true;
  }
  const rank = { variety: 0, search: 0, flowering: 1, species: 2 };
  const seen = {};
  found = found.map(function (c, i) { return { c: c, i: i }; })
    .sort(function (x, y) { return rank[x.c.match] - rank[y.c.match] || x.i - y.i; })
    .map(function (x) { return x.c; })
    .filter(function (c) { const k = c.id; if (seen[k]) return false; seen[k] = true; return true; });
  // At most two from the same photo series ("… 2021-09-02 0924, 0925"), and room for each kind.
  const series = {}, count = {};
  found = found.filter(function (c) {
    if (c.match === 'flowering') return true;
    const k = c.title.replace(/[\s\-(]*\d{1,4}\)?$/, '');
    series[k] = (series[k] || 0) + 1;
    return series[k] <= 2;
  });
  found = found.filter(function (c) { count[c.match] = (count[c.match] || 0) + 1; return count[c.match] <= (c.match === 'species' ? 6 : 10); }).slice(0, 20);
  return { plantId: plant.id, variety: variety, species: species, candidates: found, busy: busy };
}

/** API "setBloom": saves the chosen picture for this one plant; url 'NONE' shows no picture at all. */
function setBloom_(b) {
  requireEditPin_(b.pin);
  const plant = findPlant_(b.plantId);
  const url = clean_(b.url, 600);
  if (url !== 'NONE' && !/^https:\/\/(upload\.wikimedia\.org|thumb\.wikimedia\.org|commons\.wikimedia\.org|static\.inaturalist\.org|inaturalist-open-data\.s3\.amazonaws\.com)\//.test(url)) {
    throw new Error('Pictures can only be chosen from Wikimedia or iNaturalist here. For your own photo, use "Add photo" → "In bloom".');
  }
  const old = readRowByHeaders_(sheet_(CFG.MASTER_SHEET), 'Catalog ID', plant.id).record;
  changeLog_().appendRow([new Date(), plant.id, author_(b.author), url === 'NONE' ? 'Bloom picture: none of them matched' : 'Bloom picture chosen: ' + url,
    plant.name, plant.botanical, JSON.stringify(old)]);
  writeBloom_(plant.id, url, url === 'NONE' ? '' : sanitize_(clean_(b.credit, 300)));
  return { plantId: plant.id, url: url };
}

/** Writes the plant's own picture cells, adding the two columns to the Master Catalogue if needed. */
function writeBloom_(id, url, credit) {
  const sh = sheet_(CFG.MASTER_SHEET);
  const row = readRowByHeaders_(sh, 'Catalog ID', id);
  const values = sh.getDataRange().getDisplayValues();
  const hr = values.findIndex(function (r) { return r.some(function (c) { return String(c).trim().indexOf('Catalog ID') === 0; }); });
  const headers = row.headers.slice();
  [['Bloom Image URL', url], ['Bloom Image Credit', credit]].forEach(function (pair) {
    let col = headers.indexOf(pair[0]);
    if (col < 0) {
      col = headers.push(pair[0]) - 1;
      sh.getRange(hr + 1, col + 1).setValue(pair[0]).setFontWeight('bold');
    }
    sh.getRange(row.rowNumber, col + 1).setValue(pair[1]);
  });
}

/** The variety name in quotes: "Rosa spp. ('William Shakespeare')" → "William Shakespeare". */
function varietyOf_(botanical) {
  const m = /['‘"“]([^'’"”]{3,60})['’"”]/.exec(String(botanical || ''));
  return m ? m[1].trim() : '';
}

/** A photo filed under this exact variety, or null. Never falls back to a different variety. */
function varietyPhoto_(botanical) {
  const variety = varietyOf_(botanical);
  if (!variety) return null;
  try {
    const w = commonsCategory_(speciesKey_(botanical).split(' ')[0] + " '" + variety + "'", 'variety');
    const j = fetchAllJson_([w.url])[0];
    return (j && w.read(j)[0]) || null;
  } catch (e) { return null; }  // a missing picture must never stop a plant being saved
}

function asksForPicture_(request) {
  return PHOTO_WORDS_.test(request) &&
    /\b(wrong|incorrect|not|isn.?t|different|find|change|replace|update|new|better|actual|real|right|correct|bloom\w*|flower\w*)\b/i.test(request);
}

/** Maps, drawings and scanned books aren't useful for identifying a flower. */
function notAFlowerPhoto_(name) {
  let t = String(name);
  try { t = decodeURIComponent(t); } catch (e) { /* keep as is */ }
  t = t.split('?')[0].replace(/[_\-\/().,]+/g, ' ');
  return /\b(maps?|range|distribution|svg|herbarium|specimen|illustration|drawing|painting|catalogue?|diagram|naturalis|logo|1[5-8]\d\d)\b/i.test(t) || /\(IA /.test(String(name));
}

const COMMONS_ = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime&iiurlwidth=1200&';

function commonsCategory_(name, match) {
  return {
    album: true,
    url: COMMONS_ + 'generator=categorymembers&gcmtype=file&gcmlimit=20&gcmtitle=' + encodeURIComponent('Category:' + name),
    read: function (j) { return readCommons_(j, match, null); },
  };
}

function commonsSearch_(q, match, mustContain) {
  return {
    url: COMMONS_ + 'generator=search&gsrnamespace=6&gsrlimit=30&gsrsearch=' + encodeURIComponent(q),
    read: function (j) { return readCommons_(j, match, mustContain); },
  };
}

function readCommons_(j, match, mustContain) {
  const pages = (j.query && j.query.pages) || {};
  const plain = function (t) { return String(t || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); };
  return Object.keys(pages).map(function (k) { return pages[k]; })
    .sort(function (a, b) { return (a.index || 0) - (b.index || 0); })
    .map(function (p) {
      const i = (p.imageinfo || [])[0];
      if (!i || !/^image\/(jpeg|png|webp)$/.test(i.mime) || notAFlowerPhoto_(p.title)) return null;
      const title = p.title.replace(/^File:/, '').replace(/\.\w+$/, '').replace(/_/g, ' ');
      if (mustContain && !mustContain.every(function (w) { return title.toLowerCase().indexOf(w.toLowerCase()) !== -1; })) return null;
      const m = i.extmetadata || {};
      const who = plain((m.Artist || {}).value).slice(0, 60), lic = plain((m.LicenseShortName || {}).value);
      return { id: p.title, url: (i.thumburl || i.url).split('?')[0], title: title.slice(0, 90), match: match, page: i.descriptionurl,
        credit: 'Wikimedia Commons — ' + title.slice(0, 80) + (who ? ' by ' + who : '') + (lic ? ' (' + lic + ')' : '') };
    }).filter(Boolean);
}

function inatTaxon_(name) {
  return { taxonName: name, url: 'https://api.inaturalist.org/v1/taxa?per_page=10&q=' + encodeURIComponent(name) };
}

/** iNaturalist returns near matches first sometimes (Ficus for Ficus carica), so insist on the name. */
function exactTaxon_(j, name) {
  const norm = function (t) { return String(t || '').toLowerCase().replace(/×/g, ' ').replace(/\s+/g, ' ').trim(); };
  return (j.results || []).filter(function (t) {
    return norm(t.name) === norm(name) || norm(t.matched_term) === norm(name);
  })[0] || null;
}

/** Observations people tagged "flowering", with the species confirmed by the community. */
function inatFlowering_(taxonId) {
  return 'https://api.inaturalist.org/v1/observations?photos=true&per_page=10&order_by=votes&term_id=12&term_value_id=13' +
    '&photo_license=cc0,cc-by,cc-by-nc,cc-by-sa,cc-by-nc-sa,cc-by-nd,cc-by-nc-nd&taxon_id=' + taxonId;
}

function readObservations_(j, taxonName) {
  return (j.results || []).map(function (o) {
    const ph = (o.photos || [])[0];
    if (!ph || !ph.url) return null;
    return { id: 'inat' + ph.id, url: ph.url.replace('/square.', '/large.'), match: 'flowering', page: o.uri,
      title: taxonName + ', flowering' + (o.place_guess ? ' — ' + String(o.place_guess).slice(0, 40) : ''),
      credit: 'iNaturalist — ' + taxonName + ', ' + (ph.attribution || '').slice(0, 120) };
  }).filter(Boolean);
}

/** Fetches several JSON addresses at once. Busy sources are retried twice; still busy → null. */
function fetchAllJson_(urls) {
  const out = urls.map(function () { return null; });
  let todo = urls.map(function (u, i) { return i; });
  for (let t = 0; t < 3 && todo.length; t++) {
    if (t) Utilities.sleep(1500 * t);
    const res = UrlFetchApp.fetchAll(todo.map(function (i) {
      return { url: urls[i], muteHttpExceptions: true, headers: { 'User-Agent': 'OlfactoryGarden/1.0 (https://oelileo.github.io/olfactory-garden/)' } };
    }));
    todo = todo.filter(function (i, k) {
      try {
        const j = JSON.parse(res[k].getContentText());
        if (res[k].getResponseCode() === 200 && !j.error) { out[i] = j; return false; }
      } catch (e) { /* not JSON: treat as busy */ }
      return true;
    });
  }
  return out;
}

function changeLog_() {
  return ensureSheet_(SpreadsheetApp.getActive(), 'Change Log',
    ['Timestamp', 'Plant ID', 'Changed By', 'Request', 'Old Name', 'Old Botanical Name', 'Old Row (all columns)']);
}

/**
 * Moves a plant's Master Catalogue row to the "Removed Plants" tab. Its scent notes and photos
 * stay in the sheet but are relabelled "39 (removed 2026-12-14)", so if the number is reused the
 * new plant starts clean instead of inheriting them.
 */
function removePlant_(id, request, who, log) {
  const master = sheet_(CFG.MASTER_SHEET);
  let found;
  try { found = readRowByHeaders_(master, 'Catalog ID', id); } catch (e) { return false; }
  const archive = ensureSheet_(SpreadsheetApp.getActive(), 'Removed Plants', ['Removed At', 'Removed By', 'Request'].concat(found.headers));
  archive.appendRow([new Date(), who, request].concat(found.values));
  log.appendRow([new Date(), id, who, request, 'REMOVED: ' + (found.record['English Name'] || ''), found.record['Botanical Name'] || '', JSON.stringify(found.record)]);
  master.deleteRow(found.rowNumber);
  const tag = id + ' (removed ' + today_() + ')';
  [CFG.JOURNAL_SHEET, CFG.PHOTOS_SHEET].forEach(function (name) { relabelPlantId_(sheet_(name), id, tag); });
  return true;
}

/** Re-tags rows of `id` so the app stops showing them (rows and Drive files are kept). Returns how many. */
function relabelPlantId_(sh, id, tag) {
  const values = sh.getDataRange().getValues();
  const col = values[0].map(function (h) { return String(h).trim(); }).indexOf('Plant ID');
  if (col < 0) return 0;
  let n = 0;
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][col]).trim() === String(id)) { sh.getRange(r + 1, col + 1).setValue(tag); n++; }
  }
  return n;
}

function today_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }

const PHOTO_WORDS_ = /\b(photos?|pictures?|pics?|images?|snaps?)\b/i;

/** True when one clause has both a removal word and a photo word: "remove the photos", "delete this picture". */
function asksPhotoRemoval_(request) {
  return String(request).split(/[.;!?\n]|,(?=\s*(?!and\b)[A-Za-z\u0E00-\u0E7F])/i).some(function (c) {
    return PHOTO_WORDS_.test(c) && !!(findRemovalWord_(c, PREFIX_WORDS_) || findRemovalWord_(c, POSTFIX_WORDS_));
  });
}

/**
 * Whether the request itself asks to remove plant `id`. Checked per clause (split at . ; ! ? new
 * lines, and at commas that start a new phrase), so "this has 3 in this box, delete 39 and 40"
 * allows 39 and 40 but never plant 3:
 *  - "remove/delete/take out/get rid of … 39" — the number comes after the removal word;
 *  - "#39 died / is dead / is gone" — the number comes before the word;
 *  - the plant being edited can also go by a clause with no numbers at all: "remove this plant", "it died".
 */
function removalAllowed_(request, id, isCurrent) {
  const num = new RegExp('(^|[^0-9])0*' + id + '([^0-9]|$)');
  const clauses = String(request).split(/[.;!?\n]|,(?=\s*(?!and\b)[A-Za-z฀-๿])/i);
  return clauses.some(function (c) {
    const pre = findRemovalWord_(c, PREFIX_WORDS_);
    if (pre && num.test(c.slice(pre.end))) return true;
    const post = findRemovalWord_(c, POSTFIX_WORDS_);
    if (post && num.test(c.slice(0, post.start))) return true;
    return isCurrent && !!(pre || post) && !/[0-9]/.test(c) && !PHOTO_WORDS_.test(c);
  });
}

// Removal words, matched with one typo allowed (delte, remvoe…) for words of 5+ letters.
const PREFIX_WORDS_ = ['remove', 'delete', 'discard', 'take out', 'take it out', 'take this out', 'take away',
  'get rid of', 'throw out', 'throw away'];
const POSTFIX_WORDS_ = ['died', 'dead', 'gone', 'removed', 'deleted'];
// Real words one letter away from a removal word: never treat these as typos.
const NOT_REMOVAL_ = ['remote', 'remotes', 'demote', 'demoted', 'deplete', 'depleted', 'discord', 'decree', 'relate', 'related', 'remover', 'devoted', 'denoted', 'reloved'];

/** Finds the first removal word in a clause; returns { start, end } character positions, or null. */
function findRemovalWord_(clause, words) {
  const tokens = [];
  const re = /[A-Za-z]+/g;
  let m;
  while ((m = re.exec(clause))) tokens.push({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  for (let i = 0; i < tokens.length; i++) {
    for (let k = 0; k < words.length; k++) {
      const parts = words[k].split(' ');
      if (i + parts.length > tokens.length) continue;
      const ok = parts.every(function (p, j) {
        const t = tokens[i + j].w;
        return t === p || (p.length >= 5 && NOT_REMOVAL_.indexOf(t) === -1 &&
          Math.abs(t.length - p.length) <= 1 && typoDistance_(t, p) <= 1);
      });
      if (ok) return { start: tokens[i].start, end: tokens[i + parts.length - 1].end };
    }
  }
  return null;
}

/** Edit distance where a swap of two neighbouring letters counts as one typo. */
function typoDistance_(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
  for (let j = 0; j <= b.length; j++) { d[0][j] = j; }
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

function pick_(record, prefix) {
  const k = Object.keys(record).filter(function (h) { return h.indexOf(prefix) === 0; })[0];
  return k ? record[k] : '';
}

/** Finds a plant's row: { rowNumber (1-based), headers, values, record (header → value) }. */
function readRowByHeaders_(sh, marker, plantId) {
  const values = sh.getDataRange().getDisplayValues();
  let hr = -1, hc = 0;
  for (let r = 0; r < values.length && hr < 0; r++) {
    for (let c = 0; c < values[r].length; c++) {
      if (String(values[r][c]).trim().indexOf(marker) === 0) { hr = r; hc = c; break; }
    }
  }
  if (hr < 0) throw new Error('Could not find the "' + marker + '" header.');
  const headers = values[hr].map(function (h) { return String(h).trim(); });
  let width = headers.length;
  while (width > 0 && !headers[width - 1]) width--;
  for (let r = hr + 1; r < values.length; r++) {
    if (plantIdFrom_(String(values[r][hc]).trim()) === String(plantId)) {
      const record = {};
      headers.slice(0, width).forEach(function (h, c) { if (h) record[h] = values[r][c]; });
      return { rowNumber: r + 1, headers: headers.slice(0, width), values: values[r].slice(0, width), record: record };
    }
  }
  throw new Error('No plant with ID ' + plantId);
}

/** The Master Catalogue columns Gemini writes (everything except ID, qty, container and zone). */
function identityFields_(info) {
  return {
    'English Name': info.englishName,
    'Thai Name': info.thaiName,
    'Phonetic': info.phonetic,
    'Botanical Name': info.botanicalName,
    'Visual Identification': info.visualIdentification,
    'Scent / Flavor Profile': info.scentProfile,
    'Sunlight': info.sunlight,
    'Potting': info.potting,
    'Watering': info.watering,
  };
}

/** Adds a Species row (with a bloom image) and stories if this species is new to the garden. */
function ensureSpecies_(info) {
  const key = speciesKey_(info.botanicalName);
  const speciesSheet = sheet_(CFG.SPECIES_SHEET);
  const isNew = readTable_(speciesSheet).rows.every(function (r) { return r['Species Key'] !== key; });
  let stories = 0;
  if (!isNew) return { key: key, isNew: false, stories: 0 };
  const s = info.species || {};
  const lookup = key.replace(/\s+spp\.?$/, '');
  const img = wikipediaImage_(lookup) || inaturalistImage_(lookup) || {};
  appendByHeaders_(speciesSheet, null, {
    'Species Key': key,
    'Common Name': info.englishName,
    'Fragrance Family': s.fragranceFamily,
    'Scent Notes': s.scentNotes,
    'Where the Scent Lives': s.whereScentLives,
    'Peak Scent Time': s.peakScentTime,
    'Bloom Season': s.bloomSeason,
    'Key Aroma Molecules': s.keyAromaMolecules,
    'Perfumery Link': s.perfumeryLink,
    'Safety Note': s.safetyNote,
    'Bloom Image URL': img.url,
    'Bloom Image Credit': img.credit,
  });
  const now = new Date();
  (info.stories || []).slice(0, 3).forEach(function (st) {
    if (!st || !st.story) return;
    appendByHeaders_(sheet_(CFG.STORIES_SHEET), null, {
      'Species Key': key, 'Title': st.title, 'Region / Culture': st.region, 'Story': st.story,
      'Source': st.source, 'Added By': st.sourceUrl || 'Gemini — verify', 'Timestamp': now,
    });
    stories++;
  });
  return { key: key, isNew: true, stories: stories };
}

function geminiKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('Gemini isn\'t set up yet. In the sheet: Olfactory Garden → Set Gemini API key.');
  return key;
}

function setEditPin() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Edit PIN', 'Choose a PIN for "Fix with Gemini" (it changes plant details). Leave empty to let anyone fix plants.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const pin = res.getResponseText().trim();
  const props = PropertiesService.getScriptProperties();
  if (pin) props.setProperty('EDIT_PIN', pin); else props.deleteProperty('EDIT_PIN');
  ui.alert(pin ? 'PIN saved. The app will ask for it when fixing a plant.' : 'PIN removed. Anyone can fix plants.');
}

function requireEditPin_(pin) {
  const expected = PropertiesService.getScriptProperties().getProperty('EDIT_PIN');
  if (expected && String(pin || '').trim() !== expected) throw new Error('That PIN isn\'t right.');
}

function editPinRequired_() {
  return !!PropertiesService.getScriptProperties().getProperty('EDIT_PIN');
}

function assertIdFree_(id) {
  const taken = readPlants_().filter(function (p) { return p.id === id; })[0];
  if (taken) throw new Error('No. ' + id + ' is already used by ' + (taken.name || 'another plant') + '. Pick another number.');
}

function knownBotanicals_() {
  return readPlants_().map(function (p) { return p.botanical; })
    .filter(function (v, i, a) { return v && a.indexOf(v) === i; });
}

function parseImage_(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl || '');
  return m ? { mime: m[1], data: m[2] } : null;
}

/** The plant's most recent photo from Drive, so Gemini can see it when fixing without a new photo. */
function latestPhoto_(plantId) {
  const rows = readTable_(sheet_(CFG.PHOTOS_SHEET), true).rows
    .filter(function (r) { return String(r['Plant ID']) === String(plantId) && r['Drive File ID']; });
  if (!rows.length) return null;
  try {
    const blob = DriveApp.getFileById(rows[rows.length - 1]['Drive File ID']).getBlob();
    return { mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
  } catch (e) {
    return null;
  }
}

/**
 * Asks Gemini to identify a plant and returns the parsed JSON described by PLANT_SCHEMA_.
 * image may be null (a text-only correction). current is the plant's existing record when fixing.
 */
function identifyPlant_(key, image, hint, knownBotanicals, current) {
  const prompt = [
    'You catalogue plants for the Oelileo Olfactory Garden, a fragrance garden on a rooftop in Bangkok, Thailand.',
    current
      ? ['This is plant No. ' + current.id + ', recorded as "' + current.name + '" (' + current.botanical + '), zone "' + current.zone + '", ' + (current.qty || '?') + ' in "' + current.container + '".',
        'The gardener asks: "' + hint + '". Trust the gardener.',
        'Set rewriteIdentity to true only if they say the plant is a different plant or species, or that its names, description, scent or care are wrong (a wrong picture alone does NOT count); then fill in the full corrected record. Otherwise set it to false and leave the record fields empty.',
        'Fill qty, container or zone only if the gardener asks to change them. qty is how many plants share this pot or box, e.g. "3".',
        'removeThisPlant: true if the gardener asks to remove or delete this plant itself (e.g. "remove this plant", "it died"); otherwise false. Removing photos is NOT removing the plant.',
        'removePhotos: true if the gardener asks to remove or delete this plant\'s photo(s) or picture(s); otherwise false.',
        'removeCatalogNumbers: other catalog numbers the gardener explicitly asks to remove; otherwise an empty list.',
        'summary: one short sentence describing what you will change.'].join('\n')
      : 'Identify the plant in the photo and fill in every field.' + (hint ? ' The gardener says it is: "' + hint + '". Use this unless the photo clearly shows otherwise.' : ''),
    'Write for a perfumer: precise, warm and plain.',
    knownBotanicals.length ? 'If it is the same species as one already in the garden, copy that botanical name exactly: ' + knownBotanicals.join('; ') + '.' : '',
    'botanicalName must start with "Genus species" (use "Genus spp." if the species is unknown); extra names go in brackets after.',
    'Care fields (sunlight, potting, watering) are for a rooftop in Bangkok\'s tropical climate, using containers and a 3:1:1 free-draining mix where sensible.',
    'Stories: 2 or 3 cultural, historical, mythological or scientific stories about this species from anywhere in the world,',
    'each 3–5 sentences, only what reputable sources support, hedging anything uncertain with "is said to" or "often", with a real source and a URL a reader can check (Wikipedia is fine).',
    'Never invent facts: leave a field as an empty string if you do not know it. Set confidence to "low" if you are unsure of the identification and explain why in identificationNote.',
  ].filter(Boolean).join('\n');

  const parts = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: image.mime, data: image.data } });
  const body = {
    contents: [{ parts: parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: current ? FIX_SCHEMA_ : PLANT_SCHEMA_, temperature: 0.4 },
  };
  const res = geminiGenerate_(key, body);
  const text = (((res.candidates || [])[0] || {}).content || { parts: [] }).parts.map(function (p) { return p.text || ''; }).join('');
  let info;
  try { info = JSON.parse(text); } catch (e) { throw new Error('Gemini sent back an unreadable answer. Please try again.'); }
  return sanitize_(info);
}

const S_ = function (desc) { return { type: 'STRING', description: desc }; };
const PLANT_SCHEMA_ = {
  type: 'OBJECT',
  properties: {
    englishName: S_('Common English name'),
    thaiName: S_('Thai name in Thai script'),
    phonetic: S_('Romanised pronunciation of the Thai name'),
    botanicalName: S_('Genus species first, e.g. "Gardenia jasminoides"'),
    visualIdentification: S_('How to recognise it: leaves, stems, flowers, as seen in the photo'),
    scentProfile: S_('What it smells like and where the scent comes from, 1–2 sentences'),
    sunlight: S_('Sunlight needs on a Bangkok rooftop'),
    potting: S_('Container and soil mix'),
    watering: S_('Watering, pruning and placement'),
    containerFromPhoto: S_('The container in the photo, exactly one of: "Pot", "Box", "Big Box (Rectangle)"'),
    confidence: S_('Exactly one of: high, medium, low'),
    identificationNote: S_('Anything uncertain about the identification'),
    species: {
      type: 'OBJECT',
      properties: {
        fragranceFamily: S_('e.g. "White floral — creamy", "Citrus (hesperidic)"'),
        scentNotes: S_('The scent in a perfumer\'s words, 1–2 sentences'),
        whereScentLives: S_('Flowers, crushed leaves, bark, fruit peel, in the air…'),
        peakScentTime: S_('Time of day it smells strongest'),
        bloomSeason: S_('In Bangkok\'s climate'),
        keyAromaMolecules: S_('Main known fragrance compounds, or "not well studied"'),
        perfumeryLink: S_('Related essential oils, absolutes or accords'),
        safetyNote: S_('Toxicity, thorns, sap or allergens; empty if none'),
      },
    },
    stories: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: S_('Short, evocative title'),
          region: S_('Region or culture'),
          story: S_('3–5 sentences'),
          source: S_('Book, article or website'),
          sourceUrl: S_('A URL a reader can check'),
        },
        required: ['title', 'story'],
      },
    },
  },
  required: ['englishName', 'botanicalName', 'confidence', 'species', 'stories'],
};

/** For fixes: the full record is optional, plus what to change and what to remove. */
const FIX_SCHEMA_ = {
  type: 'OBJECT',
  properties: Object.assign({}, PLANT_SCHEMA_.properties, {
    rewriteIdentity: { type: 'BOOLEAN', description: 'True only if the plant itself is wrong (different plant/species, wrong names, description, scent or care)' },
    qty: S_('New number of plants in the pot or box, only if the gardener asks; else empty'),
    container: S_('Only if the gardener asks to change it: exactly one of "Pot", "Box", "Big Box (Rectangle)"; else empty'),
    zone: S_('Only if the gardener asks to change it: exactly one of "Zone 1", "Zone 2", "Zone 3", "Zone 4", "Zone 5"; else empty'),
    removeThisPlant: { type: 'BOOLEAN', description: 'True if the gardener asks to remove this plant itself' },
    removePhotos: { type: 'BOOLEAN', description: 'True if the gardener asks to remove or delete this plant\'s photos' },
    removeCatalogNumbers: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Other catalog numbers the gardener explicitly asks to remove' },
    summary: S_('One short sentence: what will change'),
  }),
  required: ['rewriteIdentity', 'summary'],
};

/**
 * Calls generateContent. Starts with the remembered model; if Google refuses it (retired, or no
 * free allowance / quota used up), tries the next-best models and remembers the first that works.
 */
function geminiGenerate_(key, body) {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('GEMINI_MODEL');
  const ranked = rankedModels_(key);
  const candidates = (saved ? [saved] : []).concat(ranked.filter(function (m) { return m !== saved; })).slice(0, 5);
  const failures = [];
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    let res, code;
    // Google answers 500/503 when a model is briefly overloaded: wait and retry, then move on.
    for (let tryNo = 0; tryNo < 3; tryNo++) {
      if (tryNo) Utilities.sleep(tryNo * 3000);
      res = UrlFetchApp.fetch(GEMINI_API + 'models/' + model + ':generateContent', {
        method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
        payload: JSON.stringify(body), muteHttpExceptions: true,
      });
      code = res.getResponseCode();
      if (code !== 500 && code !== 503) break;
    }
    if (code === 200) {
      if (model !== saved) props.setProperty('GEMINI_MODEL', model);
      return JSON.parse(res.getContentText());
    }
    const reason = googleMessage_(res);
    console.warn('Gemini ' + model + ' → ' + code + ': ' + reason);
    failures.push(model + ' (' + code + ': ' + reason.slice(0, 160) + ')');
    // Try another model when this one is gone, overloaded, over quota, or not on this key's plan.
    if (code === 404 || code === 429 || code === 403 || code === 500 || code === 503) continue;
    throw new Error('Gemini error ' + code + ': ' + reason);
  }
  throw new Error('Gemini is busy or refused every model tried, so nothing was changed. Please try again in a few minutes. Google said: ' + failures.join(' · '));
}

function googleMessage_(res) {
  try { return JSON.parse(res.getContentText()).error.message || ''; } catch (e) { return res.getContentText().slice(0, 200); }
}

/** The remembered model, or the best-ranked one this key can use (shown when the key is set). */
function geminiModel_(key) {
  const saved = PropertiesService.getScriptProperties().getProperty('GEMINI_MODEL');
  if (saved) return saved;
  const best = rankedModels_(key)[0];
  PropertiesService.getScriptProperties().setProperty('GEMINI_MODEL', best);
  return best;
}

/**
 * Gemini models this key can use, best first. Names change over time (gemini-2.5-flash,
 * gemini-4-hydrogen…), so rank instead of matching one name: the fast everyday tier before
 * lite and pro/ultra (pro rarely has a free allowance), then newest version, Flash before other names,
 * stable before preview; image, audio, live and embedding models are skipped.
 */
function rankedModels_(key) {
  const res = UrlFetchApp.fetch(GEMINI_API + 'models?pageSize=200', { headers: { 'x-goog-api-key': key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not list Gemini models (' + res.getResponseCode() + '): ' + googleMessage_(res));
  const models = (JSON.parse(res.getContentText()).models || [])
    .filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1; })
    .map(function (m) { return m.name.replace(/^models\//, ''); })
    .filter(function (n) { return /^gemini-\d/.test(n) && !/image|tts|live|audio|embed|exp|robotics|computer-use|nano/.test(n); });
  const version = function (n) { return parseFloat((/^gemini-([\d.]+)/.exec(n) || [0, 0])[1]); };
  const tier = function (n) { return /pro|ultra|deep-think/.test(n) ? 0 : /lite/.test(n) ? 1 : 2; };
  const flash = function (n) { return /flash/.test(n) ? 1 : 0; };
  const stable = function (n) { return /preview/.test(n) ? 0 : 1; };
  models.sort(function (a, b) {
    return tier(b) - tier(a) || version(b) - version(a) || flash(b) - flash(a) || stable(b) - stable(a) || a.length - b.length;
  });
  if (!models.length) throw new Error('No suitable Gemini model is available for this key.');
  return models;
}

/** Trims every string and stops AI text from being read as a spreadsheet formula. */
function sanitize_(v) {
  if (typeof v === 'string') {
    const t = v.trim().slice(0, 4000);
    return /^[=+\-@]/.test(t) ? "'" + t : t;
  }
  if (Array.isArray(v)) return v.map(sanitize_);
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach(function (k) { o[k] = sanitize_(v[k]); });
    return o;
  }
  return v;
}

/**
 * Appends one row, placing each value under the header that starts with its key.
 * marker: text of the header row's first cell, for tabs whose header isn't row 1.
 */
function appendByHeaders_(sh, marker, obj) {
  const values = sh.getDataRange().getDisplayValues();
  let hr = 0, hc = 0;
  if (marker) {
    outer: for (let r = 0; r < values.length; r++) {
      for (let c = 0; c < values[r].length; c++) {
        if (String(values[r][c]).trim().indexOf(marker) === 0) { hr = r; hc = c; break outer; }
      }
    }
  }
  const headers = values[hr].slice(hc).map(function (h) { return String(h).trim(); });
  let width = headers.length;
  while (width > 0 && !headers[width - 1]) width--;
  const row = headers.slice(0, width).map(function (h) {
    const k = Object.keys(obj).filter(function (key) { return h.indexOf(key) === 0; })[0];
    const v = k ? obj[k] : '';
    return v == null ? '' : v;
  });
  let last = values.length;
  while (last > hr + 1 && values[last - 1].every(function (x) { return x === ''; })) last--;
  sh.getRange(last + 1, hc + 1, 1, row.length).setValues([row]);
}

/**
 * Overwrites the cells of the row whose ID column matches plantId, for each header that starts
 * with one of obj's keys. Returns the row's old values (header → value) for the change log.
 */
function updateRowByHeaders_(sh, marker, plantId, obj) {
  const values = sh.getDataRange().getDisplayValues();
  let hr = -1, hc = 0;
  for (let r = 0; r < values.length && hr < 0; r++) {
    for (let c = 0; c < values[r].length; c++) {
      if (String(values[r][c]).trim().indexOf(marker) === 0) { hr = r; hc = c; break; }
    }
  }
  if (hr < 0) throw new Error('Could not find the "' + marker + '" header.');
  const headers = values[hr].map(function (h) { return String(h).trim(); });
  let target = -1;
  for (let r = hr + 1; r < values.length; r++) {
    if (plantIdFrom_(String(values[r][hc]).trim()) === String(plantId)) { target = r; break; }
  }
  if (target < 0) throw new Error('No plant with ID ' + plantId);
  const old = {};
  headers.forEach(function (h, c) {
    if (!h) return;
    old[h] = values[target][c];
    const k = Object.keys(obj).filter(function (key) { return h.indexOf(key) === 0; })[0];
    if (k && obj[k] != null && obj[k] !== '') sh.getRange(target + 1, c + 1).setValue(obj[k]);
  });
  return old;
}
