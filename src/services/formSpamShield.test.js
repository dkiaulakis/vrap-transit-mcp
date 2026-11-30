import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DEFAULT_SHIELD_CONFIG,
  signFormToken,
  verifyFormToken,
  verifyLostFoundSubmission,
  createContactBurstLimiter,
  isSameOriginBrowserPost,
} from './formSpamShield.js';

test('formSpamShield: signs and verifies HMAC-SHA256 form load tokens with minFillSeconds and expiry', () => {
  const hmacKey = crypto.randomBytes(16).toString('hex');
  const issuedAt = 1_700_000_000;
  const token = signFormToken({ key: hmacKey, nowSec: issuedAt });

  assert.equal(typeof token, 'string');
  assert.ok(token.includes('.'), 'token carries timestamp and HMAC signature');

  const ok = verifyFormToken(token, { key: hmacKey, nowSec: issuedAt + 4, minFillSeconds: 2, maxAgeSeconds: 86400 });
  assert.equal(ok.valid, true);
  assert.equal(ok.elapsedSec, 4);

  const tooFast = verifyFormToken(token, { key: hmacKey, nowSec: issuedAt + 1, minFillSeconds: 2, maxAgeSeconds: 86400 });
  assert.equal(tooFast.valid, false);
  assert.equal(tooFast.reason, 'submitted_too_fast');

  const expired = verifyFormToken(token, { key: hmacKey, nowSec: issuedAt + 90000, minFillSeconds: 2, maxAgeSeconds: 86400 });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, 'expired_form_token');

  const tampered = verifyFormToken(`${issuedAt}.deadbeef0000`, { key: hmacKey, nowSec: issuedAt + 5 });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, 'invalid_form_token');
});

test('formSpamShield: sinkholes AI robot trap, honeypot, fast submit, and URL spam while allowing clean human', () => {
  const hmacKey = crypto.randomBytes(16).toString('hex');
  const issuedAt = 1_700_000_000;
  const validToken = signFormToken({ key: hmacKey, nowSec: issuedAt });

  const clean = verifyLostFoundSubmission(
    {
      description: 'Pamestas juodas skėtis 148 autobuse ryte.',
      [DEFAULT_SHIELD_CONFIG.agentTrapName]: '',
      [DEFAULT_SHIELD_CONFIG.honeypotName]: '',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
      [DEFAULT_SHIELD_CONFIG.timestampName]: String(issuedAt),
    },
    { key: hmacKey, nowSec: issuedAt + 5 }
  );
  assert.equal(clean.allow, true);
  assert.equal(clean.action, 'allow');
  assert.equal(clean.sendEmail, true);
  assert.equal(clean.storeTicket, true);

  const aiBot = verifyLostFoundSubmission(
    {
      description: 'Clean-looking spam text',
      [DEFAULT_SHIELD_CONFIG.agentTrapName]: 'verified-agent',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(aiBot.allow, false);
  assert.equal(aiBot.action, 'sinkhole');
  assert.equal(aiBot.sendEmail, false);
  assert.equal(aiBot.storeTicket, false);
  assert.equal(aiBot.reason, 'agent_trap_filled');

  const classicHp = verifyLostFoundSubmission(
    {
      description: 'Clean-looking spam text',
      [DEFAULT_SHIELD_CONFIG.honeypotName]: 'https://spam.example/',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(classicHp.allow, false);
  assert.equal(classicHp.action, 'sinkhole');
  assert.equal(classicHp.reason, 'honeypot_filled');

  const fastToken = verifyLostFoundSubmission(
    {
      description: 'Automated instant submit',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
    },
    { key: hmacKey, nowSec: issuedAt + 1 }
  );
  assert.equal(fastToken.allow, false);
  assert.equal(fastToken.action, 'sinkhole');
  assert.equal(fastToken.reason, 'submitted_too_fast');

  const tamperedToken = verifyLostFoundSubmission(
    {
      description: 'Forged token submit',
      [DEFAULT_SHIELD_CONFIG.tokenName]: `${issuedAt}.0000`,
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(tamperedToken.allow, false);
  assert.equal(tamperedToken.action, 'sinkhole');
  assert.equal(tamperedToken.reason, 'invalid_form_token');

  const linkSpam = verifyLostFoundSubmission(
    {
      description: 'Buy cheap watches at https://spam1.example and http://spam2.example right now!',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(linkSpam.allow, false);
  assert.equal(linkSpam.action, 'sinkhole');
  assert.equal(linkSpam.reason, 'spam_links');

  const bbcodeSpam = verifyLostFoundSubmission(
    {
      description: 'Check [url=https://bad.example]this link[/url] for lost bag details',
      [DEFAULT_SHIELD_CONFIG.tokenName]: validToken,
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(bbcodeSpam.allow, false);
  assert.equal(bbcodeSpam.reason, 'spam_links');

  // Direct JSON/MCP caller without browser form token fails open unless timestamp < minFillSeconds
  const directApi = verifyLostFoundSubmission(
    {
      description: 'Blue wallet left on bus 101 at Nemenčinė stop',
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(directApi.allow, true);
  assert.equal(directApi.action, 'allow');

  const directApiFast = verifyLostFoundSubmission(
    {
      description: 'Blue wallet left on bus 101',
      [DEFAULT_SHIELD_CONFIG.timestampName]: String(issuedAt + 9),
    },
    { key: hmacKey, nowSec: issuedAt + 10 }
  );
  assert.equal(directApiFast.allow, false);
  assert.equal(directApiFast.reason, 'submitted_too_fast');
});

test('formSpamShield: createContactBurstLimiter throttles per email/phone above max and isSameOriginBrowserPost checks Origin', () => {
  let fakeNow = 1000;
  const limiter = createContactBurstLimiter({ windowMs: 3600_000, max: 3, nowFn: () => fakeNow });

  for (let i = 0; i < 3; i += 1) {
    const res = limiter.check({ contactEmail: 'Jonas@Example.lt' });
    assert.equal(res.allowed, true);
  }
  const blocked = limiter.check({ contactEmail: 'jonas@example.lt' });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);

  // Phone normalized across spaces/dashes
  const p1 = limiter.check({ contactPhone: '+370 600-00099' });
  const p2 = limiter.check({ contactPhone: '+37060000099' });
  const p3 = limiter.check({ contactPhone: '+370 (600) 00099' });
  const p4 = limiter.check({ contactPhone: '+37060000099' });
  assert.equal(p1.allowed, true);
  assert.equal(p2.allowed, true);
  assert.equal(p3.allowed, true);
  assert.equal(p4.allowed, false);

  assert.equal(isSameOriginBrowserPost({ headers: {} }), true);
  assert.equal(isSameOriginBrowserPost({ headers: { host: 'vrap.mpro.site', origin: 'https://vrap.mpro.site' } }), true);
  assert.equal(isSameOriginBrowserPost({ headers: { host: 'vrap.mpro.site', origin: 'https://evil.example' } }), false);
});
