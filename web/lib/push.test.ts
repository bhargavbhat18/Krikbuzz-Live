import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isIosDevice, isStandaloneDisplay, urlBase64ToUint8Array } from './push.ts';

test('isIosDevice detects iPhone, iPad, and iPod only', () => {
  assert.equal(
    isIosDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'),
    true,
  );
  assert.equal(isIosDevice('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), true);
  assert.equal(isIosDevice('Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)'), true);
  assert.equal(isIosDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120.0'), false);
  assert.equal(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15'), false);
});

test('isStandaloneDisplay detects navigator.standalone and display-mode media query', () => {
  assert.equal(isStandaloneDisplay(undefined), false);
  assert.equal(isStandaloneDisplay({ navigator: { standalone: true } }), true);
  assert.equal(
    isStandaloneDisplay({ matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }) }),
    true,
  );
  assert.equal(
    isStandaloneDisplay({
      navigator: { standalone: false },
      matchMedia: () => ({ matches: false }),
    }),
    false,
  );
});

test('urlBase64ToUint8Array converts unpadded URL-safe base64 to exact bytes', () => {
  // "Hello?" in standard base64 is "SGVsbG8/", URL-safe unpadded is "SGVsbG8_"
  const bytes = urlBase64ToUint8Array('SGVsbG8_');
  assert.deepEqual([...bytes], [...new TextEncoder().encode('Hello?')]);
});
