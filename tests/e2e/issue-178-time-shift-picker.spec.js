// Issue #178: Time Shift (Enchantment) deck picker shows remaining deck counts,
// face-up market cards (tappable to enlarge via shared expandCard), and Remove N buttons.
import { test, expect } from './fixtures.js';
import { watchErrors, view, untilMyAction } from './helpers.js';

test.use({ viewport: { width: 430, height: 775 }, deviceScaleFactor: 3 });

async function setupTimeShiftState(page, overrides = {}) {
  await page.goto('/');
  await page.waitForFunction(() => window.lwDebug && window.lwDebug.ready(), null, { timeout: 60_000 });

  await page.evaluate(async (ov) => {
    const r = await fetch('engine/game/g8_state.json');
    const s = await r.json();
    const k = s.players.find((p) => p.name === 'Keith');
    k.tok = ['Foxglove', 'Mandrake', 'Mandrake'];
    k.mana = 30;

    s.wiz_face = ov.wiz_face !== undefined ? ov.wiz_face : [
      'assets/Wizard_Ignus_Fulgorus.jpg',
      'assets/Wizard_Lacerta_Arborus.jpg',
    ];
    s.wiz_list = s.wiz_list.slice(0, ov.wiz_left ?? 12);
    s.wiz_deck = s.wiz_list.length;

    s.tower_face = ov.tower_face !== undefined ? ov.tower_face : 'assets/Tower_T2_Azure_Tower.jpg';
    s.tow_list = s.tow_list.slice(0, ov.tow_left ?? 4);
    s.tower_deck = s.tow_list.length;

    s.fam_face = ov.fam_face !== undefined ? ov.fam_face : [
      'assets/Familiar_10_Corvum.jpg',
      'assets/Familiar_15_Vulpes.jpg',
    ];
    s.fam_list = s.fam_list.slice(0, ov.fam_left ?? 3);
    s.fam_deck = s.fam_list.length;

    // Put Time Shift in slot 0; researching it refills slot 0 from spell_list[0], leaving 27 in spell_list.
    const restSpells = s.spell_list.filter((p) => !String(p).includes('Time_Shift'));
    s.spell_face = [
      'assets/Spell_Time_Shift.jpg',
      'assets/Spell_Bloom.jpg',
      'assets/Spell_Charm.jpg',
      'assets/Spell_Scry_Tower.jpg',
    ];
    s.spell_list = ['assets/Spell_Haste.jpg', ...restSpells.slice(0, ov.spell_left ?? 27)];
    s.spell_deck = s.spell_list.length;

    s.next = 'Keith';
    s.meta = s.meta || {};
    s.meta.web_pending = null;
    s.meta.pending = null;

    const out = await window.lwDebug._g.call('load', { text: JSON.stringify(s) });
    if (!out.ok) throw new Error(out.error);
    window.lwDebug._g.setView(out.result);
  }, overrides);

  await untilMyAction(page, async () => {});
  await page.getByTestId('slot-spell_0').tap();
  await page.getByTestId('research-cast').tap();
  await expect(page.getByTestId('effect')).toBeVisible();
}

test('Time Shift picker: deck counts, face-up cards, expand preview, and remove choice', async ({ page }) => {
  const errors = watchErrors(page);
  await setupTimeShiftState(page);

  const effect = page.getByTestId('effect');
  await expect(effect).toHaveClass(/time-shift-effect/);
  await expect(page.getByTestId('time-shift-head')).toContainText('Time Shift (Enchantment)');

  // Verify remaining counts, Remove N buttons, and face-up card images for all 4 decks.
  const expected = [
    { deck: 'wizards', left: '12', rm: 'Remove 5', faces: 2 },
    { deck: 'towers', left: '4', rm: 'Remove 4', faces: 1 },
    { deck: 'familiars', left: '3', rm: 'Remove 3', faces: 2 },
    { deck: 'spells', left: '27', rm: 'Remove 5', faces: 4 },
  ];

  for (const row of expected) {
    await expect(page.getByTestId(`deck-${row.deck}-left`)).toHaveText(row.left);
    await expect(page.getByTestId(`deck-${row.deck}`)).toHaveText(row.rm);
    const faceImgs = page.locator(`[data-testid="ts-faces-${row.deck}"] img`);
    await expect(faceImgs).toHaveCount(row.faces);
    for (let i = 0; i < row.faces; i++) {
      const ok = await faceImgs.nth(i).evaluate((img) => img.complete && img.naturalWidth > 0);
      expect(ok, `${row.deck} face image ${i} loaded`).toBe(true);
    }
  }

  // Verify no horizontal overflow and no overlapping elements at 430x775.
  const layout = await page.evaluate(() => {
    const ov = document.querySelector('[data-testid="effect"]');
    const overflow = ov.scrollWidth > ov.clientWidth + 1;
    const overlaps = [];
    const overlap = (a, b) => !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
    for (const row of ov.querySelectorAll('.ts-row')) {
      const deck = row.querySelector('.ts-deck').getBoundingClientRect();
      const name = row.querySelector('.ts-name').getBoundingClientRect();
      const btn = row.querySelector('.ts-go').getBoundingClientRect();
      const faces = row.querySelector('.ts-faces').getBoundingClientRect();
      if (overlap(deck, name)) overlaps.push(`${row.dataset.testid}: deck/name`);
      if (overlap(name, btn)) overlaps.push(`${row.dataset.testid}: name/btn`);
      if (overlap(btn, faces)) overlaps.push(`${row.dataset.testid}: btn/faces`);
      if (row.getBoundingClientRect().right > window.innerWidth + 1) overlaps.push(`${row.dataset.testid}: clipped right`);
    }
    return { overflow, overlaps };
  });
  expect(layout.overflow, 'no horizontal overflow').toBe(false);
  expect(layout.overlaps, 'no overlapping or clipped elements').toEqual([]);
  await expect(page.locator('[data-testid="scroll-hint"]:not(.off)')).toHaveCount(0);

  if (process.env.CAPTURE_TIME_SHIFT_SHOTS) {
    await page.waitForFunction(() => document.querySelectorAll('.fly').length === 0, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
    await page.screenshot({ path: '/workspace/lw178/live-time-shift.png' });
  }

  // Tap a face-up card -> shared expandCard opens on top without committing Time Shift.
  await page.getByTestId('ts-face-wizards-0').tap();
  const expanded = page.locator('[data-testid=expanded]:not(.out)');
  await expect(expanded).toBeVisible();
  await expect(expanded.locator('[data-testid=expanded-card][data-index="0"] [data-testid=expanded-img]')).toBeVisible();
  await expect(effect).toBeVisible();

  if (process.env.CAPTURE_TIME_SHIFT_SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: '/workspace/lw178/live-time-shift-expand.png' });
  }

  // Close enlarged card -> Time Shift picker is still open and pending.
  await expanded.getByTestId('ov-close').tap();
  await expect(page.locator('[data-testid=expanded]:not(.out)')).toHaveCount(0);
  await expect(effect).toBeVisible();
  const pendingBefore = await view(page);
  expect(pendingBefore.pending?.kind).toBe('time_shift');
  expect(pendingBefore.board.tower_deck).toBe(4);

  // Tap Remove 4 on Towers -> removes 4 from face-down tower deck while keeping face-up tower intact.
  await page.getByTestId('deck-towers').tap();
  await expect(page.getByTestId('time-shift-title')).toBeVisible();
  await page.getByTestId('time-shift-done').tap();
  await expect(page.locator('[data-testid=expanded]:not(.out)')).toHaveCount(0);

  const after = await view(page);
  expect(after.board.tower_deck).toBe(0);
  expect(after.board.tower_face).toBe('Tower_T2_Azure_Tower');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Time Shift picker: empty face-up slot shows placeholder and empty deck is hidden', async ({ page }) => {
  const errors = watchErrors(page);
  await setupTimeShiftState(page, { tower_face: null, tow_left: 2, fam_left: 0 });

  await expect(page.getByTestId('ts-row-familiars')).toHaveCount(0);
  await expect(page.getByTestId('ts-row-towers')).toBeVisible();
  await expect(page.getByTestId('deck-towers-left')).toHaveText('2');
  await expect(page.getByTestId('deck-towers')).toHaveText('Remove 2');
  await expect(page.getByTestId('ts-face-towers-empty')).toHaveText('None');

  expect(errors, errors.join('\n')).toEqual([]);
});
