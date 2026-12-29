// Runs the real Apps Script files in Node against an in-memory spreadsheet.
const fs = require('fs'), vm = require('vm'), path = require('path');
const dir = path.join(__dirname, '..', 'apps_script');
const MASTER = ['Catalog ID / Tape #', 'Qty in Container', 'Container Type & Setup', 'English Name', 'Thai Name', 'Phonetic Pronunciation', 'Botanical Name', 'Master Plan Zone', 'Visual Identification', 'Scent / Flavor Profile', 'Sunlight Requirements ("Karee")', 'Potting & Soil ("Karee")', 'Watering, Pruning & Placement ("Karee")'];
const plant = (id, name, bot) => [String(id), '1', 'Pot', name, 'th', 'ph', bot, 'Zone 2', 'v', 's', 'SECRETCARE', 'y', 'z'];
class Sheet {
  constructor(d) { this.d = d || []; }
  getLastRow() { return this.d.length; }
  getLastColumn() { return Math.max(0, ...this.d.map((r) => r.length)); }
  getDataRange() { const w = this.getLastColumn(); const v = this.d.map((r) => Array.from({ length: w }, (_, i) => r[i] === undefined ? '' : r[i])); return { getValues: () => v, getDisplayValues: () => v.map((r) => r.map(String)) }; }
  getRange(r, c, nr = 1, nc = 1) {
    const s = this; const o = {
      setValues(v) { v.forEach((row, i) => { while (s.d.length < r + i) s.d.push([]); row.forEach((x, j) => { s.d[r - 1 + i][c - 1 + j] = typeof x === 'string' && x[0] === "'" ? x.slice(1) : x; }); }); return o; },
      setValue(v) { return o.setValues([[v]]); }, setFontWeight() { return o; },
      getValues: () => s.d.slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)),
    }; return o;
  }
  appendRow(v) { this.d.push(v.slice()); } setFrozenRows() {} deleteRow(n) { this.d.splice(n - 1, 1); }
}
module.exports = function make(opt = {}) {
  const env = { gemini: null, geminiCodes: [], calls: [], sleeps: [], json: opt.json || (() => ({})), body: null, props: { GEMINI_API_KEY: 'k', PHOTO_FOLDER_ID: 'F', ...(opt.props || {}) } };
  const S = env.sheets = {
    'Master Catalogue': new Sheet([MASTER.slice(), ...(opt.plants || [[9, 'Gardenia', 'Gardenia jasminoides'], [26, 'William Shakespeare Rose', "Rosa spp. ('William Shakespeare')"], [38, 'White Ginger Lily', 'Hedychium coronarium'], [39, 'White Ginger Lily', 'Hedychium coronarium'], [40, 'White Ginger Lily', 'Hedychium coronarium'], [3, 'Orange Jasmine', 'Murraya paniculata']]).map((p) => plant(...p))]),
    Species: new Sheet([['Species Key', 'Common Name', 'Fragrance Family', 'Scent Notes', 'Where the Scent Lives', 'Peak Scent Time', 'Bloom Season', 'Key Aroma Molecules', 'Perfumery Link', 'Safety Note', 'Bloom Image URL', 'Bloom Image Credit'], ['Gardenia jasminoides', 'Gardenia'], ['Rosa spp.', 'Rose'], ['Hedychium coronarium', 'Ginger']]),
    Stories: new Sheet([['Species Key', 'Title', 'Region / Culture', 'Story', 'Source', 'Added By', 'Timestamp']]),
    Photos: new Sheet([['Timestamp', 'Plant ID', 'Plant', 'Type', 'Caption', 'Author', 'Drive File ID', 'Image URL'], [new Date(), '39', 'x', 'Garden', '', 'W', 'OLD39', 'u']]),
    'Scent Journal': new Sheet([['Timestamp', 'Plant ID', 'Plant', 'Author', 'What I Smell', 'Intensity (1-5)', 'Bloom Stage', 'Scent Source', 'Entry ID'], [new Date(), '39', 'x', 'W', 'note', 3, '', '', 'e']]),
  };
  const resp = (code, o) => ({ getResponseCode: () => code, getContentText: () => typeof o === 'string' ? o : JSON.stringify(o) });
  const fetch = (url, o) => {
    env.calls.push(url);
    if (url.includes('models?')) return resp(200, { models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-pro'].map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) });
    if (url.includes(':generateContent')) { env.body = JSON.parse(o.payload); const c = env.geminiCodes.shift() || 200; return c === 200 ? resp(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(env.gemini) }] } }] }) : resp(c, { error: { message: 'G' + c } }); }
    return resp(200, env.json(url) || {});
  };
  const ctx = { console: { warn() {}, log: console.log },
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n) => S[n] || null, insertSheet: (n) => (S[n] = new Sheet()), getId: () => 'X' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => env.props[k] || null, setProperty: (k, v) => { env.props[k] = v; }, deleteProperty: (k) => { delete env.props[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }, Session: { getScriptTimeZone: () => 'Asia/Bangkok' },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
    Utilities: { getUuid: () => 'u', sleep: (ms) => env.sleeps.push(ms), formatDate: () => 'DAY', base64Decode: (s) => [...Buffer.from(s, 'base64')], base64Encode: (b) => Buffer.from(b).toString('base64'), newBlob: (b, m, n) => ({ n }) },
    DriveApp: { Access: {}, Permission: {}, getFolderById: () => ({ createFile: () => ({ getId: () => 'NEW', setSharing() {} }) }), getFileById: () => ({ getBlob: () => ({ getContentType: () => 'image/jpeg', getBytes: () => [1] }) }) },
    UrlFetchApp: opt.net || { fetch, fetchAll: (rs) => rs.map((r) => fetch(r.url, r)) } };
  vm.createContext(ctx);
  vm.runInContext(['Code.gs', 'Seed.gs', 'Gemini.gs'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n') +
    '\nthis.X={doGet,doPost,removalAllowed_,normalizeZone_,normalizeContainer_,notAFlowerPhoto_,varietyOf_,wikipediaImage_,findBloom_};', ctx);
  env.X = ctx.X;
  env.post = (b) => JSON.parse(ctx.X.doPost({ postData: { contents: JSON.stringify(b) } }).text);
  env.data = () => JSON.parse(ctx.X.doGet({ parameter: {} }).text);
  env.row = (id) => S['Master Catalogue'].d.find((r) => String(r[0]) === String(id));
  return env;
};
