// node --test: the session log holds no name. The page takes the wearer's name from its address (?name=) and logs that
// address, so the log takes the name out (shared/page-address.js, client/src/session-log.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { withoutName } from '../../shared/page-address.js';

test('the name is taken out of an address, and every other parameter stays as it was written', () => {
  assert.equal(withoutName('/?project=ab12&name=Someone&mode=visitor'), '/?project=ab12&mode=visitor');
  assert.equal(withoutName('/?name=Someone&focus=a%20b&trail'), '/?focus=a%20b&trail');
  assert.equal(withoutName('/index.html?name=Someone'), '/index.html');
  assert.equal(withoutName('https://host.example:5173/?lang=tr&name=Someone'), 'https://host.example:5173/?lang=tr');
});
test('also in another letter case, written with percent signs, given twice, empty, or with a value that cannot be decoded', () => {
  for (const q of ['NAME=Someone', 'Name=Someone', '%6Eame=Someone', 'n%41me=Someone', '+name=Someone', 'name=Some%20one', 'name=S%C3%B6meone', 'name=Someone%', 'name=Someone&name=Someone', 'name=a=Someone', 'name=a?Someone', 'name', 'name=']) {
    assert.equal(withoutName(`/?a=1&${q}&b=2`), '/?a=1&b=2', q);
  }
});
test('a name after a wrong sign goes too, with the part it stands in', () => {
  for (const q of ['x=1?name=Someone', 'x=1;name=Someone', 'amp;name=Someone', 'name%3DSomeone', 'x=1%26name%3DSomeone']) assert.equal(withoutName(`/?a=1&${q}&b=2`), '/?a=1&b=2', q);
});
test('a parameter that only looks like it stays, and so does an address without one', () => {
  for (const a of ['/?rename=1&names=2&project=name', '/?project=ab12&&x', '/', '/review.html', '']) assert.equal(withoutName(a), a);
});
test('the part after # is left out: it can hold anything', () => {
  assert.equal(withoutName('/?a=1#name=Someone'), '/?a=1'); assert.equal(withoutName('/#name=Someone'), '/');
});

// ---- the log itself, with the few things of a page that it uses ---------------------------------------------------

const heard = {}, search = '?project=ab12&name=Someone%20Real&mode=visitor';
const stand = { addEventListener: (kind, fn) => { heard[kind] = fn; }, location: { pathname: '/', search, href: `https://host.example/${search}` }, innerWidth: 800, innerHeight: 600 };
const had = Object.fromEntries(Object.keys(stand).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
before(() => { for (const [k, value] of Object.entries(stand)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); });
after(() => { for (const [k, d] of Object.entries(had)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });

test('what the page sends holds no name: not in its first line, and not in the source of an error in the page itself', async () => {
  const { createSessionLog } = await import('../../client/src/session-log.js');
  const sent = [];
  const log = createSessionLog({ fetchImpl: async (_url, o) => { sent.push(...JSON.parse(o.body).events); return { ok: true }; } });
  log.begin({ visitor: true });
  heard.error({ message: 'it broke', filename: stand.location.href, lineno: 7 });
  log.setProject('ab12'); await log.flush();
  assert.deepEqual(sent.map((e) => [e.kind, e.data.href ?? e.data.source]), [['session:start', '/?project=ab12&mode=visitor'], ['error', '?project=ab12&mode=visitor:7']]);
  assert.equal(sent[0].data.visitor, true);
  assert.doesNotMatch(JSON.stringify(sent), /Someone/);
});
