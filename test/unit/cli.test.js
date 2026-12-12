import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, atOrWorse, check, clean } from '../../cli/index.js';

const T = '0x378A50eaC56f45Fb74e4cE7F1962dbCA33515c14';
const P = '0xfed6a0bfe2390b71837220ce02cf736852aa1b3c37513f27c4c10f51e0f34b79';

test('cli: parses addresses, pool ids and links', () => {
  assert.equal(parseTarget(T), T);
  assert.equal(parseTarget(` ${P} `), P);
  assert.equal(parseTarget(`https://www.geckoterminal.com/robinhood/pools/${P}`), P);
  assert.equal(parseTarget(`https://robinhoodchain.blockscout.com/token/${T}`), T);
  assert.throws(() => parseTarget('hello'));
});

test('cli: grade threshold, "?" always fails', () => {
  assert.equal(atOrWorse('F', 'D'), true);
  assert.equal(atOrWorse('D', 'D'), true);
  assert.equal(atOrWorse('C', 'D'), false);
  assert.equal(atOrWorse('?', 'F'), true);
  assert.throws(() => atOrWorse('A', 'Z'));
});

test('cli: sends only the parsed target to the chosen API and surfaces API errors', async () => {
  let seen;
  const ok = async (url) => { seen = url; return { ok: true, json: async () => ({ grade: { letter: 'A' } }) }; };
  const r = await check(`see https://x.y/${T}?a=1`, { api: 'https://api.test/', fetchImpl: ok });
  assert.equal(r.grade.letter, 'A');
  assert.equal(seen, `https://api.test/api/scan?q=${T}`);
  const bad = async () => ({ ok: false, status: 429, json: async () => ({ error: 'Slow down' }) });
  await assert.rejects(check(T, { fetchImpl: bad }), /Slow down/);
});

test('cli: token names cannot inject terminal escapes or bidi tricks', () => {
  assert.equal(clean('SAFE\u001b[2J\u001b]0;pwned\u0007'), 'SAFE[2J]0;pwned');
  assert.equal(clean('abc\u202Edcba\u2066x\u2069'), 'abcdcbax');
  assert.equal(clean(null), '');
});
