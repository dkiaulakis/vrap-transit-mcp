import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndexNowPayload, normalizeIndexNowKey, pingIndexNow } from './indexNowService.js';

const SYNTH_KEY = 'a'.repeat(32);

test('buildIndexNowPayload validates key and filters foreign hosts', () => {
  assert.equal(normalizeIndexNowKey('bad/key'), '');
  const payload = buildIndexNowPayload({
    baseUrl: 'https://vrap.mpro.site',
    key: SYNTH_KEY,
    urlList: ['/lt/', 'https://vrap.mpro.site/en/', 'https://evil.example/phish'],
  });
  assert.equal(payload.host, 'vrap.mpro.site');
  assert.equal(payload.keyLocation, `https://vrap.mpro.site/${SYNTH_KEY}.txt`);
  assert.deepEqual(payload.urlList, ['https://vrap.mpro.site/lt/', 'https://vrap.mpro.site/en/']);
});

test('pingIndexNow posts JSON payload and reports HTTP 202 ok', async () => {
  let calledUrl = '';
  let calledBody = null;
  const res = await pingIndexNow({
    baseUrl: 'https://vrap.mpro.site',
    key: SYNTH_KEY,
    urls: ['/lt/', '/lt/alerts'],
    fetchImpl: async (url, init) => {
      calledUrl = url;
      calledBody = JSON.parse(init.body);
      return { status: 202 };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 202);
  assert.equal(calledUrl, 'https://api.indexnow.org/indexnow');
  assert.equal(calledBody.urlList.length, 2);
});
