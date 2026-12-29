// node tests/run.js — everything the garden script promises, with Gemini and photo sites faked.
const make = require('./mock'); let bad = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { bad++; console.log('FAIL ' + m); } else if (process.argv.includes('-v')) console.log('ok   ' + m); };
const img = 'data:image/jpeg;base64,eA==', none = { rewriteIdentity: false, qty: '', container: '', zone: '', removeCatalogNumbers: [], summary: 's' };
const full = { englishName: 'New', thaiName: 'ไทย', phonetic: 'p', botanicalName: 'Jasminum sambac', scentProfile: 'sweet', visualIdentification: 'v2', sunlight: 'a', potting: 'b', watering: 'c', containerFromPhoto: 'Round pot', confidence: 'high', species: { fragranceFamily: '=EVIL()' }, stories: [{ title: 't', story: 's', sourceUrl: 'https://x' }] };
const file = (title, extra) => ({ title: 'File:' + title, imageinfo: [{ mime: 'image/jpeg', url: 'https://upload.wikimedia.org/' + encodeURIComponent(title), thumburl: 'https://thumb.wikimedia.org/' + encodeURIComponent(title) + '?utm=1', descriptionurl: 'https://commons/x', extmetadata: { Artist: { value: '<a>Ann</a>' }, LicenseShortName: { value: 'CC BY 4.0' } }, ...extra }] });
const pages = (...f) => ({ query: { pages: Object.fromEntries(f.map((x, i) => [i + 1, { ...x, index: i + 1 }])) } });
let e, r;

// ---- add a plant
e = make(); e.gemini = full; r = e.post({ action: 'addPlant', catalogId: '44', dataUrl: img, zone: 'Zone 3' });
ok(r.ok && e.row(44)[3] === 'New' && e.row(44)[2] === 'Pot' && e.row(44)[7] === 'Zone 3', 'add writes the row, pot and zone');
ok(r.newSpecies && r.stories === 1 && e.sheets.Stories.d[1][5] === 'https://x', 'add creates species and stories with source link');
ok(e.sheets.Species.d[4][2] === '=EVIL()' , 'formula-like AI text kept as plain text');
ok(e.sheets.Photos.d.length === 2, 'identify photo is not saved to the plant');
r = e.post({ action: 'addPlant', catalogId: '9', dataUrl: img }); ok(!r.ok && /already used/.test(r.error), 'taken number refused');
e = make({ props: { GEMINI_API_KEY: '' } }); ok(/set up/.test(e.post({ action: 'addPlant', catalogId: '50', dataUrl: img }).error), 'no key: clear message');

// ---- fix: details, identity, removal, photos
e = make(); e.gemini = { ...none, qty: '3', removeThisPlant: true, removeCatalogNumbers: ['3', '39', '40'] };
r = e.post({ action: 'fixPlant', plantId: '38', correction: 'this has 3 in this box, delete 39 and 40' });
ok(r.ok && e.row(38)[1] === '3' && !e.row(39) && !e.row(40) && e.row(3), '38 set to 3; 39 and 40 removed; 3 and 38 kept');
ok(e.sheets['Removed Plants'].d.length === 3 && e.sheets['Change Log'].d.length === 4, 'removals archived and logged');
ok(e.sheets.Photos.d[1][1] === '39 (removed DAY)' && e.sheets['Scent Journal'].d[1][1] === '39 (removed DAY)', 'old notes/photos relabelled so 39 can be reused');
e.gemini = { ...full, rewriteIdentity: true, botanicalName: 'Gardenia jasminoides', englishName: 'Cape Gardenia' };
r = e.post({ action: 'fixPlant', plantId: '38', correction: 'this is a cape gardenia', dataUrl: img });
ok(r.ok && e.row(38)[3] === 'Cape Gardenia' && e.row(38)[1] === '3' && e.row(38)[7] === 'Zone 2' && !r.newSpecies, 're-identify keeps qty and zone, reuses species');
ok(e.sheets.Photos.d.length === 2 && e.body.contents[0].parts.length === 2, 'fix photo reaches Gemini, not saved');
e = make(); e.gemini = { ...none, removePhotos: true, removeThisPlant: true };
r = e.post({ action: 'fixPlant', plantId: '39', correction: 'remove the photos' }); ok(r.photosRemoved === 1 && e.row(39) && !r.openPicker, 'remove the photos: photos go, plant stays');
r = e.post({ action: 'fixPlant', plantId: '39', correction: 'the photos look great' }); ok(!r.ok, 'praise changes nothing');
e = make({ props: { EDIT_PIN: '1' } }); ok(/PIN/.test(e.post({ action: 'fixPlant', plantId: '9', correction: 'x', pin: '2' }).error) && /PIN/.test(e.post({ action: 'setBloom', plantId: '9', url: 'NONE' }).error), 'PIN guards fixes and picture changes');

// ---- removal wording
[['delete 39 and 40, this has 3 in this box', '3', 0, 0], ['Remove #39. #38 now has 3', '39', 0, 1], ['Remove #39. #38 now has 3', '38', 1, 0], ['remove 39, 40 and 41', '41', 0, 1], ['#39 died', '39', 0, 1], ['remove this plant', '38', 1, 1], ['delte this box', '38', 1, 1], ['remvoe this', '38', 1, 1], ['it died', '38', 1, 1], ['move this to the remote corner', '38', 1, 0], ['the soil looks depleted', '38', 1, 0], ['this plant smells lovely', '38', 1, 0], ['remove the photos', '38', 1, 0]]
  .forEach(([t, id, cur, want]) => ok(e.X.removalAllowed_(t, id, !!cur) === !!want, `"${t}" → #${id} ${want ? 'removed' : 'kept'}`));
[['Zone 2 (Lounge)', 'Zone 2'], ['zone 7', ''], ['3', 'Zone 3']].forEach(([a, b]) => ok(e.X.normalizeZone_(a) === b, 'zone ' + a));
[['Rectangular trough', 'Big Box (Rectangle)'], ['12-inch square box', 'Box'], ['round white pot', 'Pot'], ['in the ground', '']].forEach(([a, b]) => ok(e.X.normalizeContainer_(a) === b, 'container ' + a));

// ---- Gemini busy / over quota
e = make({ props: { GEMINI_MODEL: 'gemini-4-neon' } }); e.gemini = { ...none, qty: '2' }; e.geminiCodes = [429];
r = e.post({ action: 'fixPlant', plantId: '9', correction: 'two here' }); ok(r.ok && e.props.GEMINI_MODEL === 'gemini-4-hydrogen', 'quota: switches model and remembers it');
e.geminiCodes = [503]; r = e.post({ action: 'fixPlant', plantId: '9', correction: 'two here' }); ok(r.ok && e.sleeps.includes(3000), 'busy: waits and retries');
e.geminiCodes = Array(20).fill(503); r = e.post({ action: 'fixPlant', plantId: '9', correction: 'two here' }); ok(!r.ok && /nothing was changed/.test(r.error), 'all busy: nothing changed');

// ---- bloom pictures
const rose = (u) => u.includes('categorymembers') ? pages(file("Rosa 'William Shakespeare' 1.jpg"), file('Rosa catalogue (IA rose1951).jpg')) : u.includes('generator=search') ? pages(file('Portrait of William Shakespeare.jpg'), file("Rosa 'William Shakespeare 2000'.jpg")) : {};
e = make({ json: rose }); r = e.post({ action: 'findBloom', plantId: '26' });
ok(r.ok && r.candidates.length === 2 && r.candidates.every((c) => c.match === 'variety' && /Rosa/.test(c.title)), 'variety search: roses only, no playwright portraits or scanned books');
ok(!e.calls.some((u) => u.includes('inaturalist')), 'an unnamed species (Rosa spp.) is not padded out with random roses');
const pick = r.candidates[0]; r = e.post({ action: 'setBloom', plantId: '26', url: pick.url, credit: pick.credit, author: 'Wade' });
const D = e.data(); const p26 = D.plants.find((p) => p.id === '26');
ok(r.ok && p26.bloomImage === pick.url && /Ann \(CC BY 4.0\)/.test(p26.bloomCredit) && !D.plants.find((p) => p.id === '9').bloomImage, 'picture and credit saved for this plant only');
ok(!JSON.stringify(D).includes('SECRETCARE'), 'care columns still never leave the sheet');
ok(e.sheets['Change Log'].d.some((x) => /Bloom picture chosen/.test(x[3])), 'choice is logged');
e.post({ action: 'setBloom', plantId: '26', url: 'NONE' }); ok(e.data().plants.find((p) => p.id === '26').bloomImage === 'NONE', '"none of these" is remembered');
ok(!e.post({ action: 'setBloom', plantId: '26', url: 'https://evil.example/x.jpg' }).ok, 'other websites refused');
const taxa = { results: [{ id: 1, name: 'Hedychium' }, { id: 7, name: 'Hedychium coronarium' }] };
const lily = (u) => u.includes('/taxa') ? taxa : u.includes('/observations') ? (u.includes('taxon_id=7') && u.includes('term_value_id=13') ? { results: [{ photos: [{ id: 5, url: 'https://static.inaturalist.org/photos/5/square.jpg', attribution: '(c) B' }], place_guess: 'Cuba' }] } : { results: [] }) : pages(file('Hedychium coronarium leaf.jpg'), file('Range map Hedychium coronarium.jpg'));
e = make({ json: lily }); r = e.post({ action: 'findBloom', plantId: '38' });
ok(r.candidates[0].match === 'flowering' && r.candidates[0].url.endsWith('/large.jpg') && r.candidates.length === 2, 'species: confirmed flowering photos first, exact species, no maps');
const many = (u) => u.includes('categorymembers') ? pages(...[1, 2, 3, 4, 5].map((i) => file('Rosa William Shakespeare 2021-09-02 092' + i + '.jpg'))) : pages(file("Rosa 'William Shakespeare 2000' close.jpg"));
r = make({ json: many }).post({ action: 'findBloom', plantId: '26' }); ok(r.candidates.length === 3 && /2000/.test(r.candidates[2].title), 'one day’s photo series is capped so other versions show');
r = make({ json: many, plants: [[43, 'Coral rose', 'Rosa spp. (Floribunda — Coral-Scarlet)']] }).post({ action: 'findBloom', plantId: '43' }); ok(r.ok && !r.candidates.length && !r.variety, 'no variety name: offers nothing rather than a random rose');
let tries = 0; e = make({ json: (u) => u.includes('generator=') && tries++ < 2 ? { error: { code: 'cirrussearch-too-busy-error' } } : lily(u) });
r = e.post({ action: 'findBloom', plantId: '38' }); ok(!r.busy && r.candidates.length === 2, 'busy photo site is retried');
e = make({ json: (u) => u.includes('generator=') ? { error: { code: 'x' } } : lily(u) }); r = e.post({ action: 'findBloom', plantId: '38' });
ok(r.busy && r.candidates.length === 1, 'still busy: says so instead of claiming nothing exists');
e = make({ json: rose }); e.gemini = none; r = e.post({ action: 'fixPlant', plantId: '26', correction: 'this is the wrong picture of the flower in bloom' });
ok(r.ok && r.openPicker && !r.reidentified && e.row(26)[3] === 'William Shakespeare Rose', '"wrong picture" opens the chooser and changes nothing else');
e.gemini = { ...full, rewriteIdentity: true, botanicalName: "Rosa spp. ('William Shakespeare')" }; e.post({ action: 'fixPlant', plantId: '9', correction: 'this is a William Shakespeare rose' });
ok(/picked automatically, please check/.test(e.data().plants.find((p) => p.id === '9').bloomCredit), 'new variety gets its own picture, marked to check');
e.gemini = { ...full, rewriteIdentity: true, botanicalName: 'Gardenia jasminoides' }; e.post({ action: 'fixPlant', plantId: '9', correction: 'no, a gardenia' });
ok(!e.data().plants.find((p) => p.id === '9').bloomImage, 'changing identity clears the old plant’s picture');
ok(!e.X.notAFlowerPhoto_('Osmanthus_fragrans_(orange_flowers).jpg') && e.X.notAFlowerPhoto_('Range_map_for_X.png') && e.X.notAFlowerPhoto_('Ficus_carica_L%2C_1771.jpg'), '"orange" is not a "range" map; maps and old plates are skipped');
console.log((n - bad) + '/' + n + ' passed'); process.exitCode = bad ? 1 : 0;
