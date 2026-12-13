// #176 Energize: +3 applies to sale price only; track drops by tokens sold (not +3 permanent).
import fs from 'fs';
import { test, expect } from './fixtures.js';
import { boot, watchErrors } from './helpers.js';

test.use({ viewport: { width: 430, height: 775 } });

const FIXTURE = 'tests/e2e/fixtures/issue-176-pre-convert.json';

test('Energize convert from reporter fixture: track 10 → 7, gain 36', async ({ page }) => {
  const errors = watchErrors(page);
  await boot(page);
  const text = fs.readFileSync(FIXTURE, 'utf8');
  const before = JSON.parse(text);
  const m0 = before.players.find((p) => p.name === 'Keith').mana;
  await page.evaluate(async (t) => {
    const r = await window.lwDebug._g.call('load', { text: t });
    if (!r.ok) throw new Error(r.error);
    window.lwDebug._g.setView(r.result);
  }, text);
  const r = await page.evaluate(async () => {
    const out = await window.lwDebug._g.call('act_convert', { reagent: 'Eye_of_Newt', n: 3, energize: true });
    if (out.view) window.lwDebug._g.setView(out.view);
    return out;
  });
  expect(r.ok, r.error || JSON.stringify(r)).toBe(true);
  const view = await page.evaluate(() => window.lwDebug.view());
  const k = view.players.find((p) => p.you);
  expect(view.board.tracks.Eye_of_Newt).toBe(7);
  expect(k.mana).toBe(m0 + 36);
  expect(errors.filter((e) => !e.includes('404'))).toEqual([]);
});

test('convert panel: non-energized price drop uses base track minus count', async ({ page }) => {
  const errors = watchErrors(page);
  await boot(page);
  await page.evaluate(async () => {
    const s = await (await fetch('engine/game/g8_state.json')).json();
    const k = s.players.find((p) => p.name === 'Keith');
    k.tok = ['Horn', 'Horn', 'Horn'];
    k.spells = [];
    s.tracks = { ...s.tracks, Horn: 10 };
    s.next = 'Keith';
    s.meta.web_pending = null;
    const out = await window.lwDebug._g.call('load', { text: JSON.stringify(s) });
    if (!out.ok) throw new Error(out.error);
    window.lwDebug._g.setView(out.result);
  });
  await page.getByTestId('token-Horn').tap();
  await expect(page.getByTestId('convert')).toBeVisible();
  await expect(page.getByTestId('convert-price-drop').locator('.log-value-number')).toHaveText('7');
  expect(errors.filter((e) => !e.includes('404'))).toEqual([]);
});