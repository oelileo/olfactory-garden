// node tests/live.js "Rosa spp. ('William Shakespeare')" — real picture search, writes nothing.
const make = require('./mock'), { execFileSync } = require('child_process');
const net = { fetchAll: (rs) => rs.map((r) => { let b = ''; try { b = execFileSync('curl', ['-s', '-m', '12', '-A', r.headers['User-Agent'], r.url], { maxBuffer: 1e8 }).toString(); } catch (e) { /* timeout */ } return { getResponseCode: () => 200, getContentText: () => b }; }) };
const e = make({ plants: [[1, 'x', process.argv[2]]], net });
const q = process.argv[3]; const r = e.X.findBloom_({ plantId: '1', query: q });
console.log(JSON.stringify({ for: process.argv[2], query: q, busy: r.busy, candidates: r.candidates.map((c) => ({ m: c.match, t: c.title, u: c.url })) }));
