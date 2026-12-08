import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('frontend serves CSS and JavaScript as external assets', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/assets/styles.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/assets/app.js', import.meta.url), 'utf8');
  assert.match(html, /href="\/assets\/styles\.css"/);
  assert.match(html, /src="https:\/\/static\.line-scdn\.net\/liff\/edge\/2\/sdk\.js"/);
  assert.match(html, /src="\/assets\/app\.js"/);
  assert.doesNotMatch(html, /id="newAccLineId"/);
  assert.doesNotMatch(html, /id="selfRegFriendCheck"/);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /<script\s+type="module">/i);
  assert.ok(css.length > 1000);
  assert.ok(js.length > 1000);
});
