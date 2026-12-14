/**
 * "Add a plant" from the garden app: take a photo, enter the catalog number, and Gemini
 * identifies the plant and fills in the Master Catalogue row, the Species row (if the
 * species is new) and 2–3 stories. The photo is saved as the plant's garden photo.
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
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('Gemini isn\'t set up yet. In the sheet: Olfactory Garden → Set Gemini API key.');

  const rawId = clean_(b.catalogId, 40);
  const id = plantIdFrom_(rawId);
  if (!id) throw new Error('Enter the plant\'s catalog number.');
  assertIdFree_(id);

  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(b.dataUrl || '');
  if (!m) throw new Error('Take or choose a photo of the plant first.');

  const known = readPlants_().map(function (p) { return p.botanical; })
    .filter(function (v, i, a) { return v && a.indexOf(v) === i; });
  const info = identifyPlant_(key, m[1], m[2], clean_(b.hint, 200), known);
  if (!info.botanicalName || !info.englishName) {
    throw new Error('Gemini couldn\'t identify this plant. Try a clearer photo, or type what it is in "What is it?".');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    assertIdFree_(id);  // someone may have used the number while Gemini was thinking
    appendByHeaders_(sheet_(CFG.MASTER_SHEET), 'Catalog ID', {
      'Catalog ID': rawId,
      'Qty in Container': clean_(b.qty, 20) || '1',
      'Container Type & Setup': clean_(b.container, 200) || info.containerFromPhoto,
      'English Name': info.englishName,
      'Thai Name': info.thaiName,
      'Phonetic': info.phonetic,
      'Botanical Name': info.botanicalName,
      'Master Plan Zone': clean_(b.zone, 200),
      'Visual Identification': info.visualIdentification,
      'Scent / Flavor Profile': info.scentProfile,
      'Sunlight': info.sunlight,
      'Potting': info.potting,
      'Watering': info.watering,
    });

    const key2 = speciesKey_(info.botanicalName);
    const speciesSheet = sheet_(CFG.SPECIES_SHEET);
    const isNewSpecies = readTable_(speciesSheet).rows.every(function (r) { return r['Species Key'] !== key2; });
    let storyCount = 0;
    if (isNewSpecies) {
      const s = info.species || {};
      const img = wikipediaImage_(key2.replace(/\s+spp\.?$/, '')) || inaturalistImage_(key2.replace(/\s+spp\.?$/, '')) || {};
      appendByHeaders_(speciesSheet, null, {
        'Species Key': key2,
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
          'Species Key': key2, 'Title': st.title, 'Region / Culture': st.region, 'Story': st.story,
          'Source': st.source, 'Added By': st.sourceUrl || 'Gemini — verify', 'Timestamp': now,
        });
        storyCount++;
      });
    }

    addPhoto_({ plantId: id, type: 'Garden', dataUrl: b.dataUrl, caption: 'Added with Gemini', author: b.author });
    return {
      plantId: id, name: info.englishName, botanical: info.botanicalName, newSpecies: isNewSpecies,
      stories: storyCount, confidence: info.confidence, note: info.identificationNote,
    };
  } finally {
    lock.releaseLock();
  }
}

function assertIdFree_(id) {
  const taken = readPlants_().filter(function (p) { return p.id === id; })[0];
  if (taken) throw new Error('No. ' + id + ' is already used by ' + (taken.name || 'another plant') + '. Pick another number.');
}

/** Asks Gemini to identify the photo; returns the parsed JSON object described by PLANT_SCHEMA_. */
function identifyPlant_(key, mime, base64, hint, knownBotanicals) {
  const prompt = [
    'You catalogue plants for the Oelileo Olfactory Garden, a fragrance garden on a rooftop in Bangkok, Thailand.',
    'Identify the plant in the photo and fill in every field. Write for a perfumer: precise, warm and plain.',
    hint ? 'The gardener says it is: "' + hint + '". Use this unless the photo clearly shows otherwise.' : '',
    knownBotanicals.length ? 'If it is the same species as one already in the garden, copy that botanical name exactly: ' + knownBotanicals.join('; ') + '.' : '',
    'botanicalName must start with "Genus species" (use "Genus spp." if the species is unknown); extra names go in brackets after.',
    'Care fields (sunlight, potting, watering) are for a rooftop in Bangkok\'s tropical climate, using containers and a 3:1:1 free-draining mix where sensible.',
    'Stories: 2 or 3 cultural, historical, mythological or scientific stories about this species from anywhere in the world,',
    'each 3–5 sentences, only what reputable sources support, hedging anything uncertain with "is said to" or "often", with a real source and a URL a reader can check (Wikipedia is fine).',
    'Never invent facts: leave a field as an empty string if you do not know it. Set confidence to "low" if you are unsure of the identification and explain why in identificationNote.',
  ].filter(Boolean).join('\n');

  const body = {
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: PLANT_SCHEMA_, temperature: 0.4 },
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
    containerFromPhoto: S_('The container visible in the photo, e.g. "Round white pot (about 14 inch)"'),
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

/** Calls generateContent, re-picking the model once if the remembered one has been retired. */
function geminiGenerate_(key, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = geminiModel_(key);
    const res = UrlFetchApp.fetch(GEMINI_API + 'models/' + model + ':generateContent', {
      method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
      payload: JSON.stringify(body), muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 200) return JSON.parse(res.getContentText());
    if (code === 404 && attempt === 0) { PropertiesService.getScriptProperties().deleteProperty('GEMINI_MODEL'); continue; }
    if (code === 429) throw new Error('Gemini\'s free limit is used up for now. Try again in a little while.');
    let msg = 'Gemini error ' + code;
    try { msg += ': ' + JSON.parse(res.getContentText()).error.message; } catch (e) { /* keep code only */ }
    throw new Error(msg);
  }
  throw new Error('Gemini could not be reached.');
}

/** The remembered model, or the newest stable Gemini "flash" model this key can use. */
function geminiModel_(key) {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('GEMINI_MODEL');
  if (saved) return saved;
  const res = UrlFetchApp.fetch(GEMINI_API + 'models?pageSize=200', { headers: { 'x-goog-api-key': key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    let msg = 'Could not list Gemini models (' + res.getResponseCode() + ')';
    try { msg += ': ' + JSON.parse(res.getContentText()).error.message; } catch (e) { /* keep code only */ }
    throw new Error(msg);
  }
  // Model names change over time (e.g. gemini-2.5-flash, gemini-4-hydrogen), so rank what the key
  // can use instead of matching one name: newest version first, preferring the fast everyday tier
  // over pro/ultra and stable over preview; skip image, audio, live and embedding models.
  const models = (JSON.parse(res.getContentText()).models || [])
    .filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1; })
    .map(function (m) { return m.name.replace(/^models\//, ''); })
    .filter(function (n) { return /^gemini-\d/.test(n) && !/image|tts|live|audio|embed|exp|robotics|computer-use|nano/.test(n); });
  const version = function (n) { return parseFloat((/^gemini-([\d.]+)/.exec(n) || [0, 0])[1]); };
  const tier = function (n) { return /pro|ultra|deep-think/.test(n) ? 0 : /lite/.test(n) ? 1 : 2; };
  const stable = function (n) { return /preview/.test(n) ? 0 : 1; };
  models.sort(function (a, b) { return version(b) - version(a) || tier(b) - tier(a) || stable(b) - stable(a) || a.length - b.length; });
  if (!models.length) throw new Error('No suitable Gemini model is available for this key.');
  props.setProperty('GEMINI_MODEL', models[0]);
  return models[0];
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
