import { h, art, reagentIcon, schoolIcon, nice, REAGENTS, counts, avatar, tokenChip, costIcons, sleep, appendNodes, replaceChildren } from './dom.js';
import { versionLabel } from './version.js';
import * as Store from './store.js';
import { achievementTile, achievementBadge, achievementTitle, achievementFromText, SPELL_SCROLL_ICON } from './achievements.js';
import { REAGENT_ICON_POS } from './reagent-icon-positions.js';
import * as GA from './gather-anim.js';
import { deckTile } from './board.js';
import * as Peek from './peek.js';
import * as ActionFeedback from './action-feedback.js';

const DIFF_LABELS = { easy: 'Apprentice', normal: 'Adept', hard: 'Archmage', master: 'Grand Sorcerer' };

function diffBadge(level) {
  if (!level) return null;
  return h('span', { class: `diff-badge ${level}`, 'data-testid': `diff-badge-${level}` }, DIFF_LABELS[level] || level);
}

// ------------------------------------------------------------------ overlay plumbing
export function openOverlay(cls, { onScrim = null, testid = null, root = document.getElementById('overlays') } = {}) {
  const el = h('div', { class: `overlay ${cls}`, 'data-testid': testid || `ov-${cls.split(' ')[0]}` });
  let closed = false;
  const ov = {
    el,
    close() {
      if (closed) return; closed = true;
      el.classList.add('out'); setTimeout(() => el.remove(), 180);
    },
    get closed() { return closed; },
  };
  if (onScrim) el.addEventListener('click', (e) => { if (e.target === el) onScrim(ov); });
  root.appendChild(el);
  scrollHint(el, root);
  return ov;
}

// "More below" pill whenever an overlay's content runs past the visible area; tapping it scrolls down.
function scrollHint(el, root) {
  const hint = h('button', { class: 'scroll-hint off', 'data-testid': 'scroll-hint', 'aria-label': 'More below', onclick: (e) => { e.stopPropagation(); el.scrollBy({ top: el.clientHeight * 0.7, behavior: 'smooth' }); } }, '⌄');
  root.appendChild(hint);
  const update = () => {
    if (!el.isConnected || el.classList.contains('out')) { hint.remove(); mo.disconnect(); return; }
    const spacer = parseFloat(getComputedStyle(el, '::after').height) || 0;   // the bottom clearance is not content
    hint.classList.toggle('off', el.scrollTop > 40 || el.scrollTop + el.clientHeight >= el.scrollHeight - spacer - 24);
  };
  const mo = new MutationObserver(() => requestAnimationFrame(update));
  mo.observe(el, { childList: true, subtree: true });
  new MutationObserver(update).observe(root, { childList: true });
  el.addEventListener('scroll', update, { passive: true });
  el.addEventListener('load', update, true);
  el.addEventListener('animationend', update, true);           // entrance animations inflate scrollHeight while they run
  el.addEventListener('transitionend', update, true);
  window.addEventListener('resize', update);
  requestAnimationFrame(update);
}
export function closeAll() {
  ActionFeedback.cancelAnySummonIntroPulse();
  document.querySelectorAll('#overlays .overlay').forEach((o) => o.remove());
}

/** Remove swipe/enlarge card overlays (not other flows). */
export function closeExpandOverlays() {
  if (Peek.isOpen()) return;   // an AI step waits for the inventory to close and clears them then
  document.querySelectorAll('[data-testid="expanded"]').forEach((el) => el.remove());
}

/** Close expand before settle/AI so the enlarge sheet does not sit above banners. */
export async function commitFromExpand(g, overlay, run) {
  const r = await run();
  if (!r) return;
  overlay.close();
  await g.afterAction();
  return true;
}

function closeBtn(fn, testid = 'ov-close') { return h('button', { class: 'ov-close', 'aria-label': 'Close', 'data-testid': testid, onclick: (e) => { e.stopPropagation(); fn(); } }, '×'); }
const wait = () => { let res; const p = new Promise((r) => { res = r; }); return [p, res]; };

// Card art flying from one place to another (auction win, loot to the mat, builds).
export function fly(src, from, toEl, { w = 54, hgt = 76 } = {}) {
  if (!from || !toEl) return Promise.resolve();
  const to = toEl.getBoundingClientRect();
  const img = h('img', { class: 'fly', src, alt: '', style: { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` } });
  appendNodes(document.body, img);
  requestAnimationFrame(() => requestAnimationFrame(() => Object.assign(img.style, {
    left: `${to.left + to.width / 2 - w / 2}px`, top: `${to.top + to.height / 2 - hgt / 2}px`, width: `${w}px`, height: `${hgt}px`, opacity: '0.15', transform: 'rotate(-8deg)',
  })));
  return new Promise((resolve) => setTimeout(() => { img.remove(); resolve(); }, 820));
}
const dockTarget = () => document.querySelector('[data-testid=my-vp]');
const slotRectOf = (key) => { const el = document.querySelector(`#board [data-key="${key}"]`); return el ? el.getBoundingClientRect() : null; };

// ------------------------------------------------------------------ card text (carddb only)
export function cardInfo(g, key) {
  const c = g.cards[key] || {};
  const meta = [];
  let towerCost = null;
  if (c.deck === 'Achievement') {
    meta.push(h('span', {}, `${c.vp ?? 10} VP when claimed`), achievementBadge(c));
  } else if (c.school) meta.push(logSchoolChip(c.school));
  if (c.deck === 'Spell') {
    meta.push(h('span', {}, c.duration === '1x' ? 'One-time (1x)' : 'Ongoing'));
    const rg = Object.entries(c.cost?.reagents || {});
    const spellCost = rg.flatMap(([r, n]) => n === 'X' ? [r] : Array.from({ length: n }, () => r));
    meta.push(h('span', { class: 'card-cost-row' },
      logValueChip({ kind: 'mana', value: c.cost?.mana ?? 5 }),
      h('span', { class: 'card-cost-reagents' }, ...groupReagents(spellCost).map(({ reagent: r, count }) => logReagentChip(r, { count })))));
  } else if (c.deck === 'Tower') {
    // Face-up tower: the engine's cost for this player (Perfect Reagent / Inexpensive applied), cause line first.
    // When a Build button is showing it already carries the cost, so the panel shows only the cause.
    const tc = g.v?.tower_cost?.tower === key ? g.v.tower_cost : null;
    const buildShown = g.v?.legal?.build?.tower === key;
    meta.push(h('span', {}, `Tier ${c.cost?.tier}`));
    const why = [tc?.perfect_reagent ? 'Perfect Reagent: 1 fewer reagent' : null, tc?.inexpensive ? 'Inexpensive: 1 fewer Gold' : null].filter(Boolean);
    const rN = tc ? tc.n : c.cost?.reagent_count; const gN = tc ? tc.gold : c.cost?.gold; const rg = tc?.reagent || c.cost?.reagent;
    towerCost = h('div', { class: 'ci-tower-cost', 'data-testid': 'tower-cost' },
      ...why.map((t) => h('div', { class: 'ci-tower-why' }, t)),
      buildShown ? null : h('div', { class: 'card-cost-row' },
        h('span', {}, 'Cost'), logReagentChip(rg, { count: rN, showCount: true }), h('span', {}, 'or'), logValueChip({ kind: 'gold', value: gN })));
  } else if (c.deck === 'Familiar') {
    meta.push(logValueChip({ kind: 'mana', value: c.cost?.mana }));
  }
  let text;
  if (c.deck === 'Achievement') text = c.effect || '';
  else if (c.deck === 'Familiar' && c.effect) {
    // Trigger | effect grid, same structure as the printed card. The school
    // crest stands alone here because the school chip sits in the row above.
    const rows = c.effect.split('||').map((part) => {
      const [trigger, ...rest] = part.split(' | ');
      const effect = rest.join(' | ').trim();
      const cell = h('div', { class: 'ci-fx-effect' });
      const collect = effect.match(/^Collect\s+(\d+)\s+(.+?)\s*(&.*)?$/);
      const dungeon = effect.match(/^(\d+)\s+Gold\s+\/\s+([A-Za-z-]+)\s+Card$/i);
      if (collect) {
        appendNodes(cell, logReagentChip(collect[2].trim().replaceAll(' ', '_'), { count: Number(collect[1]) }),
          collect[3] ? h('span', { class: 'ci-fx-text' }, collect[3].trim()) : null);
      } else if (dungeon) {
        appendNodes(cell, logValueChip({ kind: 'gold', value: Number(dungeon[1]) }),
          h('span', { class: 'ci-fx-text' }, 'per'),
          h('span', { class: 'ci-fx-crest', title: dungeon[2], 'aria-label': dungeon[2] }, h('img', { src: schoolIcon(dungeon[2]), alt: '' })),
          h('span', { class: 'ci-fx-text' }, 'card'));
      } else appendNodes(cell, h('span', { class: 'ci-fx-text' }, effect));
      return [h('div', { class: 'ci-fx-trigger' }, trigger.trim()), cell];
    });
    text = h('div', { class: 'ci-fx-grid', 'data-testid': 'familiar-effects' }, ...rows.flat());
  }
  else if (c.deck === 'Reagent') text = [h('div', {}, 'Gather: ', ...costIcons(c.gather_icons || [])), h('div', {}, 'Increase Value: ', ...costIcons(c.increase_icons || []))];
  else text = c.effect || '';
  return h('div', { class: 'cardinfo', 'data-testid': 'card-info' },
    h('div', { class: 'ci-name' }, c.deck === 'Achievement' ? achievementTitle(c) : (c.deck === 'Familiar' ? (c.name || c.display || key) : (c.display || c.name || key))),
    meta.length ? h('div', { class: 'ci-meta' }, meta) : null,
    towerCost,
    text ? h('div', { class: 'ci-text', 'data-testid': 'card-text' }, text) : null);
}

const TIME_SHIFT_DECKS = {
  wizards: { label: 'Wizards', deckKey: 'wiz_deck', faceKey: 'wiz_face', cls: '' },
  towers: { label: 'Towers', deckKey: 'tower_deck', faceKey: 'tower_face', cls: '' },
  familiars: { label: 'Familiars', deckKey: 'fam_deck', faceKey: 'fam_face', cls: '' },
  spells: { label: 'Spells', deckKey: 'spell_deck', faceKey: 'spell_face', cls: 'spells' },
};
const TIME_SHIFT_DECK_LABEL = { wizards: 'Wizards', towers: 'Towers', familiars: 'Familiars', spells: 'Spells' };

// Shared horizontal carousel gesture. Pointer Events are primary on iOS; the
// touch fallback also supports element-dispatched WebKit TouchEvents.
export function attachSwipe(el, { onBegin = null, onDrag = null, onSwipe, onCancel = null, threshold = 50 } = {}) {
  let startX = 0; let startY = 0; let currentX = 0; let currentY = 0;
  let active = false; let moved = false; let horizontal = false; let touchId = null;
  let pointerId = null; let touchActive = false;
  // iOS WebKit can emit PointerEvents and TouchEvents for the same finger. On
  // touch-capable devices use the non-passive TouchEvent path so horizontal
  // intent can call preventDefault before the sheet starts scrolling. Keep
  // PointerEvents for mouse/pen input on desktop.
  const touchPrimary = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const start = (x, y) => {
    if (onBegin?.(x, y) === false) return false;
    startX = x; startY = y; currentX = x; currentY = y;
    active = true; moved = false; horizontal = false; return true;
  };
  const move = (x, y, e = null) => {
    if (!active) return;
    const dx = x - startX; const dy = y - startY;
    if (!horizontal && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) horizontal = true;
    if (horizontal && e?.cancelable) e.preventDefault();
    if (!moved && !horizontal && Math.abs(dy) > 10) { active = false; onCancel?.(); return; }
    moved = true; currentX = x; currentY = y; onDrag?.(dx, dy);
  };
  const end = (cancelled = false) => {
    if (!active) return;
    active = false;
    const dx = currentX - startX; const dy = Math.abs(currentY - startY);
    if ((cancelled && horizontal && Math.abs(dx) > threshold) || (!cancelled && moved && Math.abs(dx) > threshold && Math.abs(dx) > dy)) onSwipe?.(dx);
    else onCancel?.();
    touchId = null; pointerId = null;
  };
  const point = (list) => [...list].find((t) => touchId === null || t.identifier === touchId);
  if (!touchPrimary) {
    el.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || touchActive || !start(e.clientX, e.clientY)) return;
      pointerId = e.pointerId; el.setPointerCapture?.(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === pointerId) move(e.clientX, e.clientY, e); });
    el.addEventListener('pointerup', (e) => { if (e.pointerId === pointerId) end(); });
    el.addEventListener('pointercancel', (e) => { if (e.pointerId === pointerId) end(true); });
  }
  el.addEventListener('touchstart', (e) => {
    if (pointerId !== null || active) return;
    const t = e.changedTouches[0]; if (!t || !start(t.clientX, t.clientY)) return;
    touchId = t.identifier; touchActive = true;
  }, { passive: false });
  el.addEventListener('touchmove', (e) => {
    const t = point(e.touches); if (t) move(t.clientX, t.clientY, e);
  }, { passive: false });
  el.addEventListener('touchend', (e) => {
    const t = point(e.changedTouches); if (t) { currentX = t.clientX; currentY = t.clientY; end(); touchActive = false; }
  }, { passive: false });
  el.addEventListener('touchcancel', () => { end(true); touchActive = false; }, { passive: false });
  el.addEventListener('mousedown', (e) => { if (!touchPrimary && !('PointerEvent' in window)) { start(e.clientX, e.clientY); e.preventDefault(); } });
  el.addEventListener('mousemove', (e) => { if (!touchPrimary && !('PointerEvent' in window) && active) { move(e.clientX, e.clientY, e); } });
  el.addEventListener('mouseup', () => { if (!touchPrimary && !('PointerEvent' in window)) end(); });
}

export function expandCard(g, key, {
  actions = [], extra = null, group = null, groupIndex = 0, title = null, titleTestid = null,
  subtitle = null, actionPrompt = null, actionLayout = 'actions', compactTiles = false, costInfo = null,
  actionFrame = null, hideCardInfo = false, summonIntroPulse = false,
  testid = 'expanded', closeTestid = 'ov-close', root = undefined,
} = {}) {
  // group: array of card keys for swipeable navigation, groupIndex: current card index in group
  const cards = (group && group.length ? group : [key]).filter(Boolean);
  const resolvedIdx = Number.isFinite(groupIndex) && groupIndex >= 0 ? groupIndex : cards.indexOf(key);
  let currentIndex = Math.min(Math.max(0, resolvedIdx < 0 ? 0 : resolvedIdx), cards.length - 1);
  
  const ov = openOverlay('expand', { onScrim: (o) => o.close(), testid, root });
  const closeOverlay = ov.close.bind(ov);
  ov.close = () => {
    if (summonIntroPulse) ActionFeedback.cancelSummonIntroPulse(ov.el);
    closeOverlay();
  };
  if (root) ov.el.dataset.peekChild = '';
  if (actionLayout === 'tiles') ov.el.classList.add('tiles');
  
  // Container for all card frames (for swipe animation)
  const cardTrack = h('div', { class: 'card-track', 'data-testid': 'card-track' });
  const cardinfoContainer = h('div', { class: 'cardinfo-container', 'data-testid': 'cardinfo-container' });
  const actionsContainer = h('div', { class: `actions-container ${actionLayout === 'tiles' ? 'familiar-action-grid' : ''} ${actionFrame || ''}`, 'data-testid': 'expanded-actions' });
  const costContainer = h('div', { class: 'familiar-summon-cost', 'data-testid': 'summon-cost' });
  const scrollInner = h('div', { class: 'expand-inner', 'data-testid': 'expand-inner' });
  
  // Position indicator (dots or "2 / 4")
  const indicator = cards.length > 1 ? h('div', { class: 'card-indicator', 'data-testid': 'card-indicator' }, 
    cards.length <= 5 
      ? cards.map((_, i) => h('span', { class: i === currentIndex ? 'dot active' : 'dot', 'data-index': i }))
      : h('span', { class: 'counter' }, `${currentIndex + 1} / ${cards.length}`)
  ) : null;
  
  // Arrow buttons for desktop (only if multiple cards)
  const prevBtn = cards.length > 1 ? h('button', { 
    class: 'nav-arrow prev', 
    'aria-label': 'Previous card', 
    'data-testid': 'nav-prev',
    onclick: (e) => { e.stopPropagation(); if (currentIndex > 0) navigateTo(currentIndex - 1); }
  }, '‹') : null;
  
  const nextBtn = cards.length > 1 ? h('button', { 
    class: 'nav-arrow next', 
    'aria-label': 'Next card', 
    'data-testid': 'nav-next',
    onclick: (e) => { e.stopPropagation(); if (currentIndex < cards.length - 1) navigateTo(currentIndex + 1); }
  }, '›') : null;
  
  function renderCard(idx) {
    const k = cards[idx];
    const isAch = k.startsWith('Achievement:');
    if (isAch) {
      return h('div', {
        class: 'big-frame big-frame-ach',
        'data-testid': 'expanded-card',
        'data-index': idx,
      }, achievementTile(g.cards[k] || {}, { size: 'zoom' }));
    }
    return h('div', {
      class: 'big-frame',
      'data-testid': 'expanded-card',
      'data-index': idx,
    }, h('img', { class: 'big', src: art(k), alt: k, draggable: 'false', 'data-testid': 'expanded-img' }));
  }
  
  function updateContent(idx, animate = true) {
    const k = cards[idx];
    
    // Update card track
    cardTrack.innerHTML = '';
    // Render current card and neighbors for smooth transitions
    const start = Math.max(0, idx - 1);
    const end = Math.min(cards.length, idx + 2);
    for (let i = start; i < end; i++) {
      const frame = renderCard(i);
      if (frame) {
        frame.style.transform = `translateX(${(i - idx) * 100}%)`;
        frame.style.transition = animate ? 'transform 0.3s cubic-bezier(0.4, 0.0, 0.2, 1)' : 'none';
        cardTrack.appendChild(frame);
      }
    }
    
    // Update info
    // Reagent cards are visual reference cards rather than action/info panels.
    // Keep the shared expand carousel (track, dots, arrows and swipe) but omit
    // the legacy Gather/Increase Value panel so the card remains centered on
    // short phone viewports. Other card decks retain their existing details.
    const isReagent = g.cards[k]?.deck === 'Reagent';
    cardinfoContainer.hidden = hideCardInfo || isReagent;
    replaceChildren(cardinfoContainer, isReagent ? null : cardInfo(g, k));
    if (actionLayout === 'tiles' && costInfo) {
      const info = typeof costInfo === 'function' ? costInfo(k, idx) : costInfo;
      if (info) {
        const remaining = Number(info.remaining);
        replaceChildren(costContainer,
          h('span', { class: 'familiar-summon-mana', 'aria-hidden': 'true' }, info.cost),
          h('span', { class: 'familiar-summon-cost-copy' },
            h('span', { class: 'familiar-summon-cost-label' }, 'Summon for'),
            logValueChip({ kind: 'mana', value: info.cost }),
            h('span'),
            h('span', { class: 'familiar-summon-cost-label' }, 'You have'),
            logValueChip({ kind: 'mana', value: info.mana }),
            h('span', { class: `familiar-summon-cost-detail ${info.affordable ? '' : 'unaffordable'}` },
              info.affordable
                ? [h('span', { class: 'familiar-summon-separator' }, '·'), logValueChip({ kind: 'mana', value: remaining }), 'left after']
                : [h('span', { class: 'familiar-summon-separator' }, '·'), 'not enough mana'])));
        costContainer.hidden = false;
      } else {
        costContainer.hidden = true;
      }
    }

    const actBtn = (a) => {
      const sub = a.sub == null ? null : (Array.isArray(a.sub) ? h('span', { class: 'sub' }, ...a.sub) : h('span', { class: 'sub' }, a.sub));
      if (actionLayout === 'tiles') {
        return h('button', {
          class: `familiar-action-tile ${a.disabled ? 'disabled' : ''}`, disabled: a.disabled || null, 'data-testid': a.testid,
          onclick: async (e) => { e.stopPropagation(); g.sfx(a.use === 'score' ? 'coin' : 'select'); const keep = await a.onClick(ov); if (!keep) ov.close(); },
        }, h('span', { class: 'familiar-action-icon' }, familiarActionIcon(a.use, a.reagent)),
        h('span', { class: 'familiar-action-copy' }, h('span', { class: 'familiar-action-title' }, a.label),
          h('span', { class: 'familiar-action-detail' }, a.detail ?? sub),
          a.note ? h('span', { class: 'familiar-action-note' }, a.note) : null));
      }
      return h('button', {
        class: `act ${a.cls || ''}`, disabled: a.disabled || null, 'data-testid': a.testid,
        onclick: async (e) => { e.stopPropagation(); g.sfx('tap'); const keep = await a.onClick(ov); if (!keep) ov.close(); },
      }, h('span', {}, a.label), sub);
    };

    // Update actions (function form refreshes per swipe target)
    const acts = typeof actions === 'function' ? actions(k, idx) : actions;
    replaceChildren(actionsContainer);
    if (acts?.length) {
      if (actionLayout === 'tiles') {
        replaceChildren(actionsContainer, ...acts.map(actBtn));
      } else {
        const row = h('div', { class: 'actions' });
        acts.forEach((a) => appendNodes(row, actBtn(a)));
        replaceChildren(actionsContainer, row);
      }
    }
    
    // Update indicator
    if (indicator) {
      if (cards.length <= 5) {
        indicator.querySelectorAll('.dot').forEach((dot, i) => {
          dot.classList.toggle('active', i === idx);
        });
      } else {
        indicator.querySelector('.counter').textContent = `${idx + 1} / ${cards.length}`;
      }
    }
    
    // Update arrow visibility
    if (prevBtn) prevBtn.style.opacity = idx > 0 ? '1' : '0.3';
    if (nextBtn) nextBtn.style.opacity = idx < cards.length - 1 ? '1' : '0.3';
  }
  
  function navigateTo(newIndex, animate = true) {
    if (newIndex < 0 || newIndex >= cards.length || newIndex === currentIndex) return;
    if (summonIntroPulse && ov.el.dataset.summonPulse === 'active') {
      ActionFeedback.cancelSummonIntroPulse(ov.el);
    }
    g.sfx('tap');
    currentIndex = newIndex;
    updateContent(currentIndex, animate);
  }
  
  // Swipe gesture handling
  if (cards.length > 1) {
    attachSwipe(cardTrack, {
      onDrag: (deltaX) => {
      const frames = cardTrack.querySelectorAll('.big-frame');
      const activeFrame = Array.from(frames).find(f => parseInt(f.dataset.index) === currentIndex);
      if (activeFrame) {
        let translateX = deltaX;
        if ((currentIndex === 0 && deltaX > 0) || (currentIndex === cards.length - 1 && deltaX < 0)) {
          translateX = deltaX * 0.3; // reduced movement at bounds
        }
        activeFrame.style.transition = 'none';
        activeFrame.style.transform = `translateX(${translateX}px)`;
      }
      },
      onSwipe: (deltaX) => {
        const next = deltaX > 0 ? currentIndex - 1 : currentIndex + 1;
        if (next < 0 || next >= cards.length) updateContent(currentIndex);
        else navigateTo(next);
      },
      onCancel: () => updateContent(currentIndex),
    });
    
    // Keyboard navigation
    const keyHandler = (e) => {
      if (e.key === 'ArrowLeft' && currentIndex > 0) {
        e.preventDefault();
        navigateTo(currentIndex - 1);
      } else if (e.key === 'ArrowRight' && currentIndex < cards.length - 1) {
        e.preventDefault();
        navigateTo(currentIndex + 1);
      }
    };
    ov.el.addEventListener('keydown', keyHandler);
    ov.el.tabIndex = 0;
    ov.el.focus();
  }
  
  const titleEl = title ? h('div', { class: `ov-title ${actionLayout === 'tiles' ? 'phase-title' : ''}`, 'data-testid': titleTestid || 'expand-title' }, title) : null;
  const subtitleEl = subtitle ? h('div', { class: 'ov-sub familiar-action-subtitle' }, subtitle) : null;
  const promptEl = actionPrompt ? h('div', { class: 'familiar-action-pick' }, actionPrompt) : null;
  if (actionLayout === 'tiles') {
    appendNodes(scrollInner, cardTrack, indicator,
      compactTiles ? null : titleEl, compactTiles ? null : subtitleEl,
      costInfo ? costContainer : null, promptEl, actionsContainer);
  } else {
    appendNodes(scrollInner, titleEl, subtitleEl, cardTrack, indicator, promptEl, actionsContainer, cardinfoContainer);
  }
  appendNodes(ov.el, closeBtn(() => ov.close(), closeTestid), prevBtn, nextBtn, scrollInner);

  // Initial render
  updateContent(currentIndex, false);

  if (extra) appendNodes(ov.el, extra);

  if (summonIntroPulse && actionLayout === 'tiles' && !GA.reducedMotion()) {
    const pulseTargets = [actionsContainer, costContainer, promptEl].filter(Boolean);
    pulseTargets.forEach((el) => el.classList.add('summon-pulse-pending'));
    requestAnimationFrame(() => {
      void ActionFeedback.runSummonIntroPulse(ov.el, currentIndex, (key) => g.cards[key]?.school);
    });
  }

  return ov;
}

// ------------------------------------------------------------------ player mats overlay
function pairUp(g, wizards, towers) {
  const sc = (k) => g.cards[k]?.school;
  const usedT = new Set(); const cols = [];
  wizards.forEach((w) => {
    const j = towers.findIndex((t, i) => !usedT.has(i) && sc(t) && sc(t) === sc(w));
    if (j >= 0) { usedT.add(j); cols.push([w, towers[j], true]); } else cols.push([w, null, false]);
  });
  let free = towers.map((t, i) => i).filter((i) => !usedT.has(i));
  cols.forEach((c) => { if (!c[1] && free.length) { c[1] = towers[free.shift()]; } });
  free.forEach((i) => cols.push([null, towers[i], false]));
  return cols;
}

// `peek`: the card sits on the inventory sheet (peek layer), so its enlarged view opens there too, on top of it.
function mini(g, key, { cls = '', badge = null, testid = null, group = null, groupIndex = 0, handGather = false, peek = false } = {}) {
  if (!key) return h('div', { class: 'mcard back', 'data-testid': testid }, 'LW');
  const cardSchool = g.cards[key]?.school || '';
  return h('div', { class: `mcard ${cls}`, 'data-testid': testid, 'data-card-key': key, 'data-card-school': cardSchool, onclick: (e) => { 
    e.stopPropagation(); 
    g.sfx('tap');
    if (peek) { expandCard(g, key, { group, groupIndex, root: document.getElementById('peek-layer') }); return; }
    const youTurn = g.v.next === g.me && !g.v.game_over;
    const legal = !!(g.v.legal.gather || {})[key];
    if (handGather && youTurn && legal && !g.busyFlow()) gatherFlow(g, key);
    else expandCard(g, key, { group, groupIndex });
  } },
    h('img', { src: art(key), alt: key }), badge ? h('div', { class: 'badge' }, badge) : null);
}

// "Anguis Magicus ×3, Draco Mortemus": the exact cards on a mat, so a screenshot shows what the engine holds.
function cardList(g, keys) {
  if (!keys.length) return 'none';
  const n = new Map(); keys.forEach((k) => n.set(k, (n.get(k) || 0) + 1));
  return [...n].map(([k, c]) => `${g.cards[k]?.name || k}${c > 1 ? ` ×${c}` : ''}`).join(', ');
}

const SHIELD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 4.5 5.5v6c0 4.6 3.2 8.4 7.5 10 4.3-1.6 7.5-5.4 7.5-10v-6z" fill="currentColor"/></svg>';
const hasShield = (q) => (q.spells || []).some((sp) => sp.cast && /Spell_Spell_Shield/.test(sp.key || sp.img || ''));

export function openMats(g) {
  const ov = openOverlay('mats', { onScrim: (o) => o.close(), testid: 'mats' });
  matSheet(g, ov.el, closeBtn(() => ov.close()));
  return ov;
}

/** The players sheet for the eye button: opponents first, no other player's gold, shield state, nothing to tap but close. */
export function openInventory(g, close) {
  const root = document.getElementById('peek-layer');
  const ov = openOverlay('mats inventory', { onScrim: () => close(), testid: 'inventory', root });
  const draw = () => matSheet(g, ov.el, closeBtn(() => close(), 'inventory-close'), { inventory: true });
  draw();
  const closeWithCards = () => { root.querySelectorAll('.overlay[data-peek-child]').forEach((o) => o.remove()); ov.close(); };
  return { el: ov.el, close: closeWithCards, refresh: () => { const top = ov.el.scrollTop; draw(); ov.el.scrollTop = top; } };
}

// ------------------------------------------------------------------ turn steps card (the ? button)
// Steps in rules order (engine/LizardWizard-Rulebook-na.txt "Actions", "Casting Spells", "Storage limit",
// "Achievements"); which actions are open and their cheapest costs come from the engine's legal list.
const OVERLAY_ACTION = { gather: 'gather', 'summon-use': 'summon', 'summon-gather-flow': 'summon', dungeon: 'summon', 'new-research': 'summon',
  arena: 'recruit', convert: 'convert', convert1: 'convert' };

function turnStage(g) {
  const v = g.v;
  if (v.game_over) return { step: 0 };
  const arena = [...document.querySelectorAll('#overlays .overlay.arena:not(.out)')].pop();
  if (arena || v.auction) return (arena ? arena.dataset.starter : v.auction.starter) === g.me ? { step: 1, action: 'recruit' } : { step: 0 };
  if (v.next !== g.me) return { step: 0 };
  for (const ov of [...document.querySelectorAll('#overlays .overlay:not(.out)')].reverse()) {
    const id = ov.dataset.testid; const d = ov.dataset;
    const action = OVERLAY_ACTION[id]
      || (ov.querySelector('[data-testid=research-only], [data-testid=research-cast]') ? 'research' : null)
      || (ov.querySelector('[data-testid^=build-]') ? 'build' : null);
    if (d.turnStep === 'putback') return { step: 3, action, over: Number(d.stepOver) || 0 };
    if (d.turnStep === 'cast') return { step: 2, action, castable: (d.stepCastable || '').split(',').filter(Boolean), multi: d.stepMulti === '1' };
    if (id === 'effect' || id === 'rise-use' || id === 'rise-gather-flow') return { step: 2 };
    if (action) return { step: 1, action };
  }
  return { step: 1, again: !!(v.bonus || v.again) };
}

export function openTurnHelper(g, close) {
  const root = document.getElementById('peek-layer');
  const ov = openOverlay('helper', { onScrim: () => close(), testid: 'turn-helper', root });
  const draw = () => replaceChildren(ov.el, closeBtn(() => close(), 'helper-close'), turnCard(g, turnStage(g)));
  draw();
  return { el: ov.el, close: ov.close, refresh: () => { const top = ov.el.scrollTop; draw(); ov.el.scrollTop = top; } };
}

function turnCard(g, stage) {
  const v = g.v; const L = v.legal || {}; const me = g.me_();
  const icon = (src, cls = 'th-ic') => h('img', { class: cls, src, alt: '' });
  const scroll = () => h('span', { class: 'th-ic', html: SPELL_SCROLL_ICON });
  const handCard = () => (me.hand[0] ? icon(art(me.hand[0]), 'th-ic card') : icon('art/icons/mana-orb.webp'));
  const row = (ic, label, on, cost = null, { pick = false, testid = null } = {}) => h('div', { class: `th-row ${on ? '' : 'off'} ${pick ? 'pick' : ''}`, 'data-testid': testid, 'data-off': on ? null : '' },
    ic, h('span', { class: 'th-name' }, label), cost ? h('span', { class: 'th-cost' }, cost) : h('span'));
  const minOf = (xs) => (xs.length ? Math.min(...xs) : null);
  const tower = g.cards[v.board?.tower_face]?.cost;
  const famCost = minOf(Object.values(L.summon || {}).map((d) => d.cost)) ?? minOf((v.board?.fam_face || []).filter(Boolean).map((k) => g.cards[k]?.cost?.mana).filter((x) => x != null));
  const resCost = minOf(Object.values(L.research || {}).map((d) => d.mana));
  const act = stage.action || null;
  const actions = [
    ['gather', handCard(), 'Gather reagents', Object.keys(L.gather || {}).length > 0, null],
    ['convert', icon('art/icons/mana-orb.webp'), 'Convert reagents to mana', Object.keys(L.convert || {}).length > 0 || !!L.convert1, null],
    ['recruit', icon('art/icons/achievement-wizard.webp'), 'Recruit a wizard', (L.recruit || []).length > 0, h('span', {}, 'duel')],
    ['research', scroll(), 'Research a spell', Object.keys(L.research || {}).length > 0, resCost != null ? logValueChip({ kind: 'mana', value: resCost }) : null],
    ['build', icon('art/icons/achievement-tower.webp'), 'Build a tower', !!L.build,
      tower ? [tower.gold != null ? logValueChip({ kind: 'gold', value: tower.gold }) : null, tower.reagent ? [h('span', {}, 'or'), logReagentChip(tower.reagent, { count: tower.reagent_count, showCount: true })] : null] : null],
    ['summon', icon('art/icons/achievement-familiar.webp'), 'Summon a familiar', Object.keys(L.summon || {}).length > 0, famCost != null ? logValueChip({ kind: 'mana', value: famCost }) : null],
  ].map(([k, ic, label, on, cost]) => row(ic, label, act ? k === act : on, cost, { pick: k === act, testid: `th-act-${k}` }));
  const step = (n, title, kids) => h('div', { class: `th-step ${stage.step === n ? 'cur' : ''}`, 'data-testid': `th-step-${n}` }, h('span', { class: 'th-num' }, String(n)),
    h('div', {}, h('div', { class: 'th-t' }, title, stage.step === n ? h('span', { class: 'now' }, 'now') : null), kids));
  const cost = (k) => {
    const c = g.cards[k]?.cost || {};
    if (c.variable) return [logReagentChip('Eye_of_Newt'), h('span', {}, 'X')];
    return Object.entries(c.reagents || {}).map(([r, n]) => logReagentChip(r, { count: n, showCount: true }));
  };
  const castRows = stage.step === 2 && stage.castable
    ? [h('div', { class: 'th-sub' }, stage.multi ? 'Familiar gather: any spells' : 'After a gather: 1 spell'),
      ...me.spells.filter((s) => s.key && !s.cast).map((s) => {
        const info = g.cards[s.key] || {};
        return row(icon(art(s.key), 'th-ic card'), [info.name || nice(s.key), info.school ? h('img', { class: 'school', src: schoolIcon(info.school), alt: info.school }) : null],
          stage.castable.includes(s.key), cost(s.key), { testid: `th-spell-${s.key}` });
      })]
    : [row(handCard(), 'After a gather', true, h('span', {}, '1 spell')),
      row(scroll(), 'After research', true, h('span', {}, 'that spell')),
      row(icon('art/icons/achievement-familiar.webp'), 'Familiar gather', true, h('span', {}, 'any spells'))];
  const stored = `Storage ${me.tok.length}/${me.cap}`;
  return h('div', { class: 'th-card', 'data-testid': 'turn-card', 'data-step': String(stage.step) },
    h('div', { class: 'th-h' }, 'Your turn'),
    stage.step === 0 && !v.game_over ? h('div', { class: 'th-who', 'data-testid': 'th-who' }, `${v.next} is playing`) : null,
    step(1, stage.again ? 'One more action' : 'Pick one action', h('div', { class: 'th-rows' }, actions)),
    step(2, 'Cast spells', h('div', { class: 'th-rows' }, castRows)),
    step(3, 'Put back over storage', h('div', { class: 'th-sub' }, stage.step === 3 ? `${stored}, put back ${stage.over}` : stored)),
    step(4, 'Claim achievements', h('div', { class: 'th-sub' }, 'At turn end, 10 VP each')),
    h('div', { class: `th-foot ${stage.again ? 'cur' : ''}` }, icon('art/icons/achievement-wizard.webp', ''), stage.again ? 'Duel lost: take one more action' : 'Lose a duel you started: act again'));
}

// The inventory reads: "10 VP" for a pair and "Gather 5" for a gather with two wizard bonuses (no plus signs).
function matSheet(g, el, close, { inventory = false } = {}) {
  replaceChildren(el, close);
  const v = g.v;
  const order = [...v.players].sort((a, b) => (inventory ? a.you - b.you : b.you - a.you) || v.seat_order.indexOf(a.name) - v.seat_order.indexOf(b.name));
  const id = (name) => (inventory ? `inv-${name}` : name);
  if (!inventory) console.info('[mats]', order.map((p) => `${p.name}: wizards [${p.wizards.join(', ')}] towers [${p.towers.join(', ')}]`).join(' | '));
  for (const p of order) {
    const tag = p.you ? 'You' : inventory ? null : (p.human ? 'Human' : `AI${p.profile ? ' · ' + p.profile : ''}`);
    const shielded = hasShield(p);
    const tok = counts(p.tok);
    const pairs = pairUp(g, p.wizards, p.towers);
    // Every card on this player's mat swipes through all of them, in the order they are shown.
    const all = []; const card = (k) => (k ? all.push(k) - 1 : -1);
    const tap = (k, o = {}) => mini(g, k, { ...o, group: all, groupIndex: card(k), peek: inventory });
    const achKey = (a) => (g.cards[`Achievement:${a}`] ? `Achievement:${a}` : null);
    appendNodes(el, h('div', { class: `mat ${p.you ? 'you' : ''}`, 'data-testid': `mat-${id(p.name)}` },
      h('div', { class: 'mat-head' }, avatar(p.name, 30), h('span', { class: 'mat-name' }, p.name), !p.you && p.level ? diffBadge(p.level) : null, tag ? h('span', { class: `mat-tag ${p.you ? 'you' : ''}` }, tag) : null,
        h('span', { class: 'stat vp mat-vp' }, `${p.vp} VP`)),
      h('div', { class: 'mat-row' },
        h('span', { class: 'stat mana' }, h('span', { class: 'orb' }), p.mana === null ? '?' : p.mana),
        inventory ? h('span', { class: `shield-state ${shielded ? '' : 'off'}`, 'data-testid': `shield-${p.name}`, html: `${SHIELD_ICON}${shielded ? 'Shielded' : 'No shield'}` }) : null,
        inventory && !p.you ? null : h('span', { class: 'stat gold', 'data-testid': p.you ? 'inv-my-gold' : null }, h('span', { class: 'orb' }), p.gold === null ? '?' : p.gold),
        h('span', { class: `stat store ${p.tok.length >= p.cap ? 'full' : ''}` }, `Reagents ${p.tok.length}/${p.cap}`),
        h('span', { class: 'stat store' }, inventory ? `Gather ${3 + p.bonus.length}` : `Gather 3${p.bonus.length ? ' +' + p.bonus.length : ''}`, ...p.bonus.map((r) => h('img', { src: reagentIcon(r), alt: '', style: { width: '18px' } })))),
      h('div', { class: 'mat-row' }, tok.size ? [...tok].map(([r, n]) => tokenChip(r, n)) : h('span', { class: 'none' }, 'No reagent tokens')),
      h('div', { class: 'mat-label' }, p.you ? 'Reagent cards in hand' : `Reagent cards in hand: ${p.hand_count}`),
      p.you ? h('div', { class: 'mat-row mat-hand' }, p.hand.map((k) => tap(k, { handGather: !inventory && g.v.next === g.me && !g.v.game_over }))) : null,
      h('div', { class: 'mat-label' }, `Wizards & Towers (${p.wizards.length}/${p.towers.length})`),
      h('div', { class: 'mat-row' }, pairs.length ? pairs.map(([w, t, m]) => h('div', { class: `pair ${m ? 'match' : ''}` },
        h('span', { class: 'pts' }, inventory ? `${m ? 10 : w && t ? 5 : 1} VP` : m ? '+10' : (w && t ? '+5' : '+1')),
        w ? tap(w) : h('div', { class: 'mcard empty' }, 'no wizard'),
        t ? tap(t) : h('div', { class: 'mcard empty' }, 'no tower'))) : h('span', { class: 'none' }, 'None yet')),
      h('div', { class: 'mat-cardlist', 'data-testid': `mat-cards-${id(p.name)}`, 'data-wizards': p.wizards.join(','), 'data-towers': p.towers.join(',') },
        `Wizards: ${cardList(g, p.wizards)} · Towers: ${cardList(g, p.towers)}`),
      h('div', { class: 'mat-label' }, `Spells & Familiars (${p.spells.length + p.familiars.length})`),
      h('div', { class: 'mat-row' }, (p.spells.length + p.familiars.length) ? [
        ...p.spells.map((s) => (s.key ? tap(s.key, { cls: s.cast ? '' : 'uncast', badge: s.cast ? null : 'uncast' }) : mini(g, null))),
        ...p.familiars.map((f) => tap(f)),
      ] : h('span', { class: 'none' }, 'None yet')),
      (p.treasures.length || p.achievements.length) ? h('div', { class: 'mat-label' }, 'Items & Achievements') : null,
      (p.treasures.length || p.achievements.length) ? h('div', { class: 'mat-row' },
        ...p.treasures.map((tr) => tap(tr.key)),
        ...p.achievements.map((a) => {
          const k = achKey(a); const i = card(k);
          return h('span', { class: 'ach-chip', 'data-testid': k ? `ach-${a}` : null, onclick: k ? (e) => {
            e.stopPropagation(); g.sfx('tap');
            expandCard(g, k, { group: all, groupIndex: i, root: inventory ? document.getElementById('peek-layer') : undefined });
          } : null }, achievementTile(achievementFromText(g.cards, a), { size: 'chip' }));
        })) : null,
    ));
  }
}

// ------------------------------------------------------------------ log drawer
const DOT = { Keith: '#6ff0d0', Newt: '#c49bff', LizWiz: '#ffb46b' };

export function logReagentChip(r, { bonus = false, count = 1, track = null, showCount = false } = {}) {
  const label = nice(r);
  const suffix = track ? `▲+${track}` : (count >= 2 || showCount ? `×${count}` : '');
  return h('span', {
    class: `log-reagent-chip ${track ? 'log-track-chip' : ''}`,
    title: suffix ? `${label} ${suffix}` : label,
    'aria-label': suffix ? `${label} ${suffix}` : label,
  }, h('img', { src: reagentIcon(r), alt: label }),
    suffix ? h('span', { class: 'log-reagent-count' }, suffix) : null);
}

export function groupReagents(reagents = [], bonus = []) {
  reagents = Array.isArray(reagents) ? reagents : [];
  bonus = Array.isArray(bonus) ? bonus : [];
  const grouped = new Map();
  const bonusSet = new Set(bonus);
  for (const reagent of [...reagents, ...bonus]) grouped.set(reagent, (grouped.get(reagent) || 0) + 1);
  return [...grouped.entries()].map(([reagent, count]) => ({ reagent, count, bonus: bonusSet.has(reagent) }));
}

function actionChipRow(reagentChips, trailingChip = null) {
  const kids = [h('span', { class: 'action-chip-reagents' }, ...reagentChips)];
  if (trailingChip) kids.push(trailingChip);
  return h('span', { class: 'action-chip-row' }, ...kids);
}

function logReagentRow(reagents, bonus = []) {
  return h('div', { class: 'log-reagent-row' },
    ...groupReagents(reagents, bonus).map(({ reagent: r, count, bonus: isBonus }) => logReagentChip(r, { bonus: isBonus, count })));
}

function logTracksRow(tracks) {
  const countsByReagent = new Map();
  (tracks || []).forEach((r) => countsByReagent.set(r, (countsByReagent.get(r) || 0) + 1));
  return h('div', { class: 'log-track-row' },
    h('span', { class: 'log-track-label' }, 'TRACKS UP'),
    h('div', { class: 'log-reagent-row' },
      ...countsByReagent.keys().map((r) => logReagentChip(r, { track: countsByReagent.get(r), count: countsByReagent.get(r) }))));
}

function logSchoolChip(school, tier = null) {
  const label = tier ? `T${tier} ${school}` : school;
  const crest = ['Wild', 'Arch-Mage'].includes(school) ? null : h('img', { src: schoolIcon(school), alt: school });
  return h('span', { class: `log-school-chip ${crest ? '' : 'plain'}`, title: label, 'aria-label': label }, crest, label);
}

export function logValueChip({ kind, value }) {
  const label = `${value} ${kind}`;
  return h('span', { class: `log-value-chip ${kind}`, title: label, 'aria-label': label },
    h('span', { class: 'log-value-number' }, String(Math.abs(value))),
    h('span', { class: `log-value-orb ${kind}`, 'aria-hidden': 'true' }));
}

function logInlineReagents(text, reagents, bonus = [], school = null, tier = null, values = [], options = {}) {
  const schoolList = options.schools || (school ? [school] : []);
  const schoolNodes = schoolList.map((name) => logSchoolChip(name, name === school ? tier : null));
  const reagentNode = reagents?.length ? logReagentRow(reagents, bonus) : null;
  const valueNodes = (Array.isArray(values) ? values : []).map(logValueChip);
  if (options.schoolAfterCard && schoolNodes.length >= 2) {
    const split = text.split(' free with ');
    if (split.length === 2) {
      return h('div', { class: 'log-inline' },
        h('span', { class: 'log-inline-text' }, split[0]), schoolNodes[0],
        h('span', { class: 'log-inline-text' }, ` free with ${split[1]}`), schoolNodes[1],
        reagentNode, ...valueNodes);
    }
  }
  if (options.summonGather) {
    return h('div', { class: 'log-inline' },
      h('span', { class: 'log-inline-text' }, text), ...schoolNodes,
      valueNodes.length ? h('span', { class: 'log-inline-separator' }, ' paying ') : null,
      ...valueNodes,
      reagentNode ? h('span', { class: 'log-inline-separator' }, ' gathered ') : null, reagentNode);
  }
  return h('div', { class: 'log-inline' },
    options.schoolBeforePaying && text.endsWith(' paying')
      ? [h('span', { class: 'log-inline-text' }, text.slice(0, -7)), ...schoolNodes, ' paying ']
      : [h('span', { class: 'log-inline-text' }, text), ...schoolNodes],
    reagentNode,
    options.valueLead && valueNodes.length ? h('span', { class: 'log-inline-separator' }, options.valueLead) : null,
    ...valueNodes);
}

function chronicleText(e) {
  let text = e.text;
  const schools = e.schools || (e.school ? [e.school] : []);
  for (const school of schools) {
    if (e.tier && school === e.school) {
      text = text.replace(new RegExp(`\\s+T${e.tier}\\s+\\(${school}\\)`, 'g'), '');
    }
    text = text.replace(new RegExp(`\\s+\\(${school}\\)`, 'g'), '');
  }
  if (e.tier) text = text.replace(new RegExp(`\\s+T${e.tier}(?=\\s|$)`), '');
  if (e.values?.length) {
    text = text
      .replace(/\s+for\s+\d+\s+mana\b/g, '')
      .replace(/\s+into\s+\d+\s+Gold\b/g, '')
      .replace(/:\s*[+-]\d+\s+(?:mana|Gold)(?:\s+total)?/g, '')
      .replace(/\s*\(?[+\u2212-]\d+\s+(?:mana|Gold)(?:\s+total)?\)?/gi, '')
      .replace(/\s+\(\+[0-9]+\s+mana\s+total\)/g, '');
  }
  if (e.act === 'build' && e.reagents?.length) return text.replace(/\s+paying.*$/, ' paying');
  if ((e.act === 'cast' || e.act === 'research') && e.reagents?.length) return text.replace(/\s+\([^()]*\)$/, '');
  return text;
}

function spellKeyOf(x) {
  if (!x) return '';
  return String(x).replace(/\.jpg$/i, '');
}

function familiarEnabledSpellKeys(e) {
  if (!e || (e.act !== 'summon' && e.act !== 'rise')) return [];
  for (const list of [e.cast, e.fam_casts, e.casts]) if (Array.isArray(list) && list.length) return list.map(spellKeyOf);
  return (e.cards || []).map(spellKeyOf).filter((k) => k.startsWith('Spell_'));
}

function foldFamiliarCasts(entries) {
  const absorbed = new Set();
  const folded = new Map();
  const enabledBy = (cast, fam) => (
    fam.r === cast.r
    && (fam.who || fam.won) === (cast.who || cast.won)
    && familiarEnabledSpellKeys(fam).includes(spellKeyOf(cast.cast || cast.spell))
  );
  // The engine logs a familiar's cast after its summon/rise. Older saves logged it before, so look ahead too.
  const find = (i, step) => {
    for (let j = i + step; j >= 0 && j < entries.length; j += step) {
      const f = entries[j];
      if (f.r !== entries[i].r || f.act === 'turn') return -1;
      if (enabledBy(entries[i], f)) return j;
    }
    return -1;
  };
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.act !== 'cast') continue;
    let hit = find(i, -1);
    if (hit < 0) hit = find(i, 1);
    if (hit >= 0) {
      absorbed.add(i);
      const list = folded.get(hit) || [];
      list.push(e);
      folded.set(hit, list);
    }
  }
  return { absorbed, folded };
}

// A '+mana' bonus another card pays out (Mana Fountain, Mana Leak, Energy Circle) belongs to the move that caused it.
const TRIGGER_PARENTS = new Set(['build', 'auction', 'summon']);
function foldTriggers(entries) {
  const absorbed = new Set();
  const folded = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.act !== 'trigger' || !e.by) continue;
    for (let j = i - 1; j >= 0; j--) {
      const f = entries[j];
      if (f.r !== e.r || f.act === 'turn') break;
      if (TRIGGER_PARENTS.has(f.act) && (f.who || f.won) === e.by) {
        absorbed.add(i); folded.set(j, [...(folded.get(j) || []), e]); break;
      }
    }
  }
  return { absorbed, folded };
}

// One list for the AI banners: casts folded into their summon/rise, bonuses folded into their cause.
export function foldTurnMoves(entries) {
  const casts = foldFamiliarCasts(entries);
  const trig = foldTriggers(entries);
  return entries.map((e, i) => ({ ...e, _casts: casts.folded.get(i) || [], _triggers: trig.folded.get(i) || [] }))
    .filter((e, i) => !casts.absorbed.has(i) && !trig.absorbed.has(i));
}

function logTriggerLine(t) {
  return h('div', { class: 'log-inline log-inline-and-cast', 'data-testid': 'log-trigger' },
    h('span', { class: 'log-inline-text' }, `${t.who} gets`),
    logValueChip({ kind: 'mana', value: t.gain || 0 }),
    h('span', { class: 'log-inline-text' }, `from ${t.from || 'a spell'}`));
}

// Achievement shown as its condition: [reagent] ×7, or 5 [school], or 5 Wizards.
function achChips(tile) {
  const s = String(tile || '');
  let m = s.match(/^x(\d+)\s+(.+)$/i);
  if (m) return [logReagentChip(m[2].replace(/ /g, '_'), { count: Number(m[1]) })];
  m = s.match(/^(\d+)\s+(.+?) cards$/);
  if (m) return [h('span', { class: 'log-inline-text' }, m[1]), logSchoolChip(m[2])];
  return [h('span', { class: 'log-inline-text' }, s)];
}

function logAchievementLine(g, e) {
  return h('div', { class: 'log-inline', 'data-testid': 'log-achievement' },
    h('span', { class: 'log-inline-text' }, `${e.who} claimed an achievement`),
    ...achChips(e.ach),
    h('span', { class: 'log-inline-text' }, `for ${e.vp || 10} VP`));
}

function logAndCastLine(g, c) {
  const key = c.cast || spellKeyOf(c.spell);
  const info = g.cards[key] || {};
  let name = info.display || String(c.spell || 'a spell').replace(/^Spell_/, '').replace(/\.jpg$/i, '').replace(/_/g, ' ');
  for (const school of (c.schools || (c.school ? [c.school] : []))) {
    name = name.replace(new RegExp('\\s+\\(' + school + '\\)', 'g'), '');
  }
  const reagents = c.reagents || [];
  return h('div', { class: 'log-inline log-inline-and-cast' },
    h('span', { class: 'log-inline-text' }, `and cast ${name}`),
    c.school ? logSchoolChip(c.school, c.tier || null) : null,
    reagents.length ? h('span', { class: 'log-inline-separator' }, ' paying ') : null,
    reagents.length ? logReagentRow(reagents, []) : null);
}

function logCastPanel(g, key) {
  if (!key || !g.cards[key]) return null;
  return h('div', { class: 'log-cast', 'data-testid': 'log-cast' },
    h('img', { src: art(key), alt: key, onclick: () => expandCard(g, key) }),
    h('div', {}, h('div', { class: 'lc-name' }, g.cards[key].display), h('div', { class: 'lc-text' }, g.cards[key].effect)));
}

export async function openLog(g) {
  const ov = openOverlay('drawer', { onScrim: (o) => o.close(), testid: 'log' });
  const list = h('div', { class: 'log-list', 'data-testid': 'log-list' }, h('div', { class: 'none' }, 'Reading the chronicle…'));
  appendNodes(ov.el, h('div', { class: 'drawer-panel' }, h('div', { class: 'drawer-head' }, h('span', { class: 'ttl' }, 'Chronicle'), closeBtn(() => ov.close(), 'log-close')), list));
  const r = await g.call('full_log');
  list.innerHTML = '';
  const entries = r.result || [];
  const { absorbed, folded } = foldFamiliarCasts(entries);
  const trig = foldTriggers(entries);
  let round = null;
  entries.forEach((e, i) => {
    if (e.act === 'turn') return;
    if (absorbed.has(i) || trig.absorbed.has(i)) return;
    if (e.r !== round) { round = e.r; appendNodes(list, h('div', { class: 'log-round' }, e.r ? `Round ${e.r}` : 'Setup')); }
    const extraCasts = folded.get(i) || [];
    const castKeys = [];
    const seenCast = new Set();
    const addCastKey = (k) => {
      const sk = spellKeyOf(k);
      if (!sk || seenCast.has(sk) || !g.cards[sk]) return;
      seenCast.add(sk);
      castKeys.push(sk);
    };
    extraCasts.forEach((c) => addCastKey(c.cast || c.spell));
    if (!extraCasts.length) [].concat(e.cast || []).forEach(addCastKey);
    const thumbs = (e.cards || []).filter((k) => k && g.cards[k] && !seenCast.has(spellKeyOf(k)));
    const castBlock = castKeys.length ? h('div', { class: 'log-cast-list' }, ...castKeys.map((k) => logCastPanel(g, k))) : null;
    const gatherBlock = e.act === 'gather' && e.gather ? h('div', { class: 'log-gather-details' },
      logInlineReagents(`${e.who} gathered`, e.gather.reagents, e.gather.bonus, e.school, e.tier, e.values), logTracksRow(e.gather.tracks)) : null;
    const inlineReagents = !gatherBlock && (e.reagents?.length || e.school || e.schools?.length)
      ? logInlineReagents(chronicleText(e), e.reagents, [], e.school, e.tier, e.values, {
        schoolBeforePaying: e.act === 'build',
        summonGather: (e.act === 'summon' || e.act === 'rise') && e.use === 'gather',
        valueLead: (e.act === 'convert' || e.act === 'convert1') ? ' for ' : null,
        schools: e.schools,
        schoolAfterCard: e.act === 'creation',
      })
      : null;
    const inlineValues = !gatherBlock && !inlineReagents && e.values?.length
      ? logInlineReagents(chronicleText(e), [], [], e.school, e.tier, e.values)
      : null;
    const andCastLines = [...extraCasts.map((c) => logAndCastLine(g, c)), ...(trig.folded.get(i) || []).map(logTriggerLine)];
    const achLine = e.act === 'achievement' && e.ach ? logAchievementLine(g, e) : null;
    appendNodes(list, h('div', { class: 'log-item', 'data-testid': 'log-item' },
      h('span', { class: 'dot', style: { background: DOT[e.who] || '#9aa6cc' } }),
      h('div', { style: { flex: 1 } }, gatherBlock, achLine || inlineReagents || inlineValues || (!gatherBlock ? h('div', {}, chronicleText(e)) : null),
        ...andCastLines,
        thumbs.length ? h('div', { class: 'thumbs' }, thumbs.slice(0, 8).map((k) => h('img', { src: art(k), alt: k, onclick: () => expandCard(g, k) }))) : null,
        castBlock)));
  });
  list.scrollTop = list.scrollHeight;
  return ov;
}

// ------------------------------------------------------------------ shared pickers
// The turn steps card reads which step an overlay is on from these marks (see turnStage).
function markStep(host, step, data = {}) {
  const ov = host.closest('.overlay'); if (!ov) return;
  ov.dataset.turnStep = step;
  for (const [k, v] of Object.entries(data)) ov.dataset[`step${k[0].toUpperCase()}${k.slice(1)}`] = v;
}

function putbackPicker(g, host, pool, over) {
  const [p, done] = wait();
  markStep(host, 'putback', { over });
  const sel = new Set();
  const counter = h('span', { class: 'pill', 'data-testid': 'putback-count' }, `0 / ${over}`);
  const grid = h('div', { class: 'chips', 'data-testid': 'putback-pool' });
  pool.forEach((r, i) => {
    const b = h('button', { class: 'tokbtn', 'data-testid': `putback-${i}`, 'data-reagent': r, 'aria-label': nice(r) }, h('img', { src: reagentIcon(r), alt: nice(r) }));
    b.onclick = () => {
      if (sel.has(i)) { sel.delete(i); b.classList.remove('on'); g.sfx('unselect'); }
      else if (sel.size < over) { sel.add(i); b.classList.add('on'); g.sfx('select'); }
      counter.textContent = `${sel.size} / ${over}`;
      if (sel.size === over) setTimeout(() => done([...sel].map((j) => pool[j])), 220);
    };
    appendNodes(grid, b);
  });
  appendNodes(host, h('div', { class: 'phase-title' }, 'Storage full — put back reagents'),
    h('div', { class: 'counter' }, 'Put back', counter), grid);
  return p;
}

function castPicker(g, host, castable, { multi = false, title = 'Cast a spell with this gather?' } = {}) {
  const [p, done] = wait();
  markStep(host, 'cast', { castable: castable.map((c) => c.key).join(','), multi: multi ? '1' : '' });
  const chosen = new Set();
  appendNodes(host, h('div', { class: 'phase-title' }, title));
  const row = h('div', { class: 'cast-row' });
  for (const c of castable) {
    const info = g.cards[c.key] || {};
    const el = h('button', { class: 'castopt', 'data-testid': `cast-${c.key}` },
      h('img', { src: art(c.key), alt: c.key }), h('div', { class: 'co-name' }, info.display || c.key), h('div', { class: 'co-text' }, info.effect || ''),
      c.cost?.length ? h('div', { class: 'co-cost' }, costIcons(c.cost)) : null);
    el.onclick = () => {
      if (!multi) { g.sfx('cast'); done({ cast: c }); return; }
      if (chosen.has(c.key)) { chosen.delete(c.key); el.classList.remove('on'); } else { chosen.add(c.key); el.classList.add('on'); }
      done({ toggle: c.key, chosen: [...chosen] });
    };
    appendNodes(row, el);
  }
  appendNodes(host, row);
  appendNodes(host, h('div', { class: 'actions' }, h('button', { class: 'act secondary', 'data-testid': 'skip-cast', onclick: () => done({ skip: true }) }, multi ? 'Done casting' : 'Skip cast')));
  return p;
}

export function xTargetPicker(g, host, maxX, title = 'Invisibility Potion') {
  const [p, done] = wait();
  markStep(host, 'cast', { castable: 'Spell_Invisibility_Potion', multi: '' });
  let x = 1;
  const val = h('span', { class: 'val' }, '1');
  const opp = g.v.players.filter((q) => !q.you);
  const chips = opp.map((q) => {
    const shielded = hasShield(q);
    const c = h('button', { class: `chip x-target-chip ${shielded ? 'shielded' : ''}`, disabled: shielded || null, 'data-testid': `x-target-${q.name}` },
      h('span', { class: 'x-target-who' }, avatar(q.name, 30), q.name),
      shielded ? h('span', { class: 'target-shield-badge', 'data-testid': `x-shielded-${q.name}` }, h('span', { class: 'target-shield-icon', 'aria-hidden': 'true' }), 'Shielded') : null);
    c.onclick = () => { g.sfx('select'); done({ x, target: q.name }); };
    return c;
  });
  appendNodes(host, h('div', { class: 'x-target-frame', 'data-testid': 'x-target-frame' },
    h('div', { class: 'phase-title x-target-title' }, `${title}: pay X`, h('img', { class: 'x-target-eye', src: reagentIcon('Eye_of_Newt'), alt: 'Eye of Newt', 'data-testid': 'x-target-eye' })),
    h('div', { class: 'stepper x-target-stepper' }, h('button', { onclick: () => { x = Math.max(1, x - 1); val.textContent = x; } }, '−'), val, h('button', { onclick: () => { x = Math.min(maxX, x + 1); val.textContent = x; } }, '+')),
    h('div', { class: 'chips x-target-chips' }, chips)));
  return p;
}

// ------------------------------------------------------------------ gather: keep taps -> cast -> put-back -> commit
// Tap rings sit on each icon's measured centre on that card's art (REAGENT_ICON_POS). The cards are scans laid out by
// hand, so a fixed layout per icon count is off by up to a ring's quarter; it stays only as a fallback.
const HOT = {
  3: [[0.19, 0.5], [0.5, 0.5], [0.81, 0.5]],
  4: [[0.27, 0.3], [0.73, 0.3], [0.27, 0.72], [0.73, 0.72]],
  5: [[0.19, 0.3], [0.5, 0.3], [0.81, 0.3], [0.33, 0.74], [0.67, 0.74]],
};
const HALF = { gather: [0.125, 0.485], increase: [0.565, 0.965] };

export async function gatherFlow(g, cid) {
  const L = g.v.legal.gather[cid];
  const ov = openOverlay('gather', { testid: 'gather' });
  let side = 'gather'; const sel = new Set(); let bloom = null; let busy = false;
  const icons = (sd) => (sd === 'gather' ? L.offers : L.raises);
  const need = (sd) => (sd === 'gather' ? L.keep : L.reversed_keep);
  const body = h('div', { class: 'gather-body' });
  appendNodes(ov.el, closeBtn(() => ov.close(), 'gather-cancel'), body);

  const renderKeep = () => {
    body.innerHTML = '';
    const wrap = h('div', { class: 'gcard-wrap', 'data-testid': 'gather-card' }, h('img', { class: 'gcard', src: art(cid), alt: cid }));
    for (const sd of ['gather', 'increase']) {
      const ic = icons(sd); const pos = HOT[ic.length] || HOT[3]; const [y0, y1] = HALF[sd];
      const measured = REAGENT_ICON_POS[cid]?.[sd];
      const live = sd === 'gather' || L.miracle;
      if (!live) continue;
      ic.forEach((r, i) => {
        const [x, y] = measured?.length === ic.length ? measured[i] : [pos[i][0], y0 + pos[i][1] * (y1 - y0)];
        const on = side === sd && sel.has(i);
        appendNodes(wrap, h('button', {
          class: `hot ${on ? 'on' : 'live'}`, 'data-testid': `hot-${sd}-${i}`, 'data-reagent': r, 'aria-label': nice(r),
          style: { left: `${x * 100}%`, top: `${y * 100}%` },
          onclick: () => tapIcon(sd, i),
        }));
      });
    }
    if (L.miracle) appendNodes(wrap, h('span', { class: 'half-tag', style: { top: '50.2%', background: 'rgba(90,162,255,.85)' } }, 'Miracle: may gather this side'));
    appendNodes(body, wrap);
    appendNodes(body, h('div', { class: 'counter' }, 'Keep', h('span', { class: 'pill', 'data-testid': 'keep-counter' }, `${sel.size} / ${need(side)}`)));
    if (L.bonus.length) appendNodes(body, h('div', { class: 'chips' }, L.bonus.map((r) => h('span', { class: 'chip static' }, h('img', { src: reagentIcon(r), alt: '' }), '+1 wizard bonus'))));
    if (L.bloom) {
      appendNodes(body, h('div', { class: 'phase-title', style: { fontSize: '15px' } }, 'Bloom: +1 any reagent'),
        h('div', { class: 'chips' }, REAGENTS.map((r) => h('button', {
          class: `chip ${bloom === r ? 'on' : ''}`, 'data-testid': `bloom-${r}`,
          onclick: () => { bloom = r; g.sfx('select'); renderKeep(); maybeDone(); },
        }, h('img', { src: reagentIcon(r), alt: nice(r) })))));
    }
  };
  const tapIcon = (sd, i) => {
    if (busy) return;
    if (sd !== side) { side = sd; sel.clear(); }
    if (sel.has(i)) { sel.delete(i); g.sfx('unselect'); }
    else if (sel.size < need(side)) { sel.add(i); g.sfx('select'); }
    renderKeep(); maybeDone();
  };
  const maybeDone = () => {
    if (sel.size === need(side) && (!L.bloom || bloom)) { busy = true; setTimeout(() => Peek.idle().then(proceed).catch((e) => { g.toast(String(e)); ov.close(); }), 260); }
  };
  const proceed = async () => {
    const keep = [...sel].sort((a, b) => a - b).map((i) => icons(side)[i]);
    const miracle = side === 'increase';
    const base = { card: cid, keep, bloom, miracle };
    const pr = await g.call('gather_preview', base);
    if (!pr.ok) { g.toast(pr.error); busy = false; sel.clear(); renderKeep(); return; }
    let pv = pr.result; let cast = null; let x = null; let target = null;
    if (pv.castable.length) {
      body.innerHTML = '';
      appendNodes(body, h('img', { class: 'mini-card', src: art(cid), alt: '' }),
        h('div', { class: 'chips' }, [...pv.got, ...pv.bonus].map((r) => h('span', { class: 'chip static glow' }, h('img', { src: reagentIcon(r), alt: '' }), nice(r)))));
      const ch = await castPicker(g, body, pv.castable);
      if (ch.cast) {
        cast = ch.cast.key;
        if (ch.cast.x !== undefined && ch.cast.x !== null) {
          body.innerHTML = ''; const xt = await xTargetPicker(g, body, ch.cast.x); x = xt.x; target = xt.target;
        }
        const p2 = await g.call('gather_preview', { ...base, cast, x });
        if (!p2.ok) { g.toast(p2.error); ov.close(); return; }
        pv = p2.result;
      }
    }
    let discard = null;
    if (pv.over > 0) {
      body.innerHTML = '';
      appendNodes(body, h('img', { class: 'mini-card', src: art(cid), alt: '' }));
      discard = await putbackPicker(g, body, pv.pool, pv.over);
    }
    const r = await g.act('act_gather', { ...base, cast, x, target, discard }, { sound: 'gather' });
    ov.close();
    if (r) { if (cast) g.sfx('cast'); g.afterAction(); }
  };
  renderKeep();
  return ov;
}

// ------------------------------------------------------------------ summon / research / build / recruit / convert
export function summonFlow(g, fk, { group = null, groupIndex = 0 } = {}) {
  const L = (g.v.legal.summon || {})[fk];
  if (!L) return;
  const familiarGroup = group && group.length ? group : [fk];
  const peekInventoryOpen = document.querySelector('#peek-layer .overlay.inventory:not(.out)');
  expandCard(g, fk, {
    group: familiarGroup,
    groupIndex,
    actionLayout: 'tiles',
    compactTiles: true,
    summonIntroPulse: g.v.next === g.me,
    actionPrompt: 'THEN PICK ONE',
    costInfo: (currentFamiliar) => {
      const current = (g.v.legal.summon || {})[currentFamiliar];
      const mana = g.v.players.find((p) => p.you)?.mana ?? 0;
      if (!current || current.cost == null) return null;
      return { cost: current.cost, mana, remaining: mana - current.cost, affordable: mana >= current.cost };
    },
    testid: 'summon-use',
    closeTestid: 'summon-cancel',
    root: peekInventoryOpen ? document.getElementById('peek-layer') : undefined,
    actions: (currentFamiliar) => {
      const current = (g.v.legal.summon || {})[currentFamiliar] || {};
      const available = new Set(current.uses || []);
      const action = (use, label, detail, reason = `${label} unavailable`) => ({
        use, label, detail: available.has(use) ? detail : reason, disabled: !available.has(use), reagent: current.reagent,
        note: use === 'score' && current.powerful_helper ? 'Powerful Helper' : null,
        testid: `summon-${use}`, onClick: async (overlay) => {
          overlay.close();
          if (!available.has(use)) return null;
          if (use === 'gather') return summonGather(g, currentFamiliar);
          const from = slotRectOf(currentFamiliar);
          const goldBefore = use === 'score' ? g.me_()?.gold : null;
          const scoreGold = use === 'score' ? (current.score_gold || 0) + (current.powerful_helper || 0) : 0;
          const school = g.cards[currentFamiliar]?.school;
          const r = await g.act('act_summon', { familiar: currentFamiliar, use }, { sound: use === 'score' ? 'coin' : 'select' });
          if (r) {
            const hit = (r.entries || []).find((e) => e.act === 'summon' && e.feedback);
            if (hit?.feedback) g.toast(hit.feedback);
            if (use === 'score' && goldBefore != null) {
              const gained = Math.max(0, (g.me_()?.gold ?? goldBefore) - goldBefore);
              ActionFeedback.runScoreFamiliarFeedback(g, { school, gold: gained || scoreGold, fromHuman: true });
            }
            await fly(art(currentFamiliar), from, dockTarget());
            await g.afterAction();
          }
          return r;
        },
      });
      return [
        action('score', 'Score', `+${(current.score_gold || 0) + (current.powerful_helper || 0)} Gold`),
        action('gather', 'Gather', current.collect ? `${current.collect} ${nice(current.reagent)}` : 'Gather unavailable'),
        action('dungeon', 'Dungeon', 'draw for treasure'),
        action('research', 'Research', 'reveal spells'),
      ];
    },
  });
}

// Gather from a familiar (Summon, Rise, Scry Familiar): the engine previews the tokens collected and the spells
// they can pay for (summon_gather_preview), the player may cast any of them, puts back over-storage tokens, and
// `commit(casts, discard)` performs the action. Returns the action's result, or undefined when cancelled.
async function familiarGather(g, fk, testid, commit) {
  const ov = openOverlay('gather', { testid });
  const body = h('div', { class: 'gather-body' });
  let cancelled = false;
  appendNodes(ov.el, closeBtn(() => { cancelled = true; ov.close(); }, 'gather-cancel'), body);
  let casts = [];
  for (;;) {
    const pr = await g.call('summon_gather_preview', { familiar: fk, casts });
    if (!pr.ok) { g.toast(pr.error); ov.close(); return undefined; }
    const pv = pr.result;
    if (!pv.castable.length && !casts.length) break;
    body.innerHTML = '';
    appendNodes(body, h('img', { class: 'mini-card', src: art(fk), alt: '' }), h('div', { class: 'chips' }, pv.got.map((r) => h('span', { class: 'chip static glow' }, h('img', { src: reagentIcon(r), alt: '' }), nice(r)))));
    const all = [...casts.map((k) => ({ key: k, cost: [] })), ...pv.castable];
    const pick = castPicker(g, body, all, { multi: true, title: 'Cast any of your spells' });
    body.querySelectorAll('.castopt').forEach((el, i) => { if (i < casts.length) el.classList.add('on'); });
    const ch = await pick;
    if (cancelled) return undefined;
    if (ch.skip) break;
    casts = ch.chosen;
  }
  const pr = await g.call('summon_gather_preview', { familiar: fk, casts });
  let discard = null;
  if (pr.ok && pr.result.over > 0) { body.innerHTML = ''; discard = await putbackPicker(g, body, pr.result.pool, pr.result.over); }
  if (cancelled) return undefined;
  const r = await commit(casts, discard);
  ov.close();
  if (r && casts.length) g.sfx('cast');
  return r;
}

async function summonGather(g, fk) {
  const r = await familiarGather(g, fk, 'summon-gather-flow',
    (casts, discard) => g.act('act_summon', { familiar: fk, use: 'gather', casts, discard }, { sound: 'gather' }));
  if (r) g.afterAction();
}

export function researchFlow(g, sk, { group = null, groupIndex = 0 } = {}) {
  const spellGroup = (group && group.length ? group : (g.v.board.spell_face || []).filter(Boolean));
  const resolvedIdx = Number.isFinite(groupIndex) && groupIndex >= 0 ? groupIndex : spellGroup.indexOf(sk);
  const startIdx = resolvedIdx < 0 ? 0 : resolvedIdx;
  expandCard(g, sk, {
    group: spellGroup,
    groupIndex: startIdx,
    actionFrame: 'research-action-frame',
    hideCardInfo: true,
    actions: (k) => {
      const L = (g.v.legal.research || {})[k];
      if (!L) return [];
      const cost = Object.entries(g.cards[k]?.cost?.reagents || {}).flatMap(([r, n]) => (n === 'X' ? [r] : Array.from({ length: n }, () => r)));
      return [
        { label: 'Research', sub: logValueChip({ kind: 'mana', value: L.mana }), testid: 'research-only', onClick: (overlay) => commitFromExpand(g, overlay, async () => {
          const from = slotRectOf(k);
          const r = await g.act('act_research', { spell: k, cast: false }, { sound: 'select' });
          if (r) fly(art(k), from, dockTarget());
          return r;
        }) },
        { label: 'Research & Cast', sub: actionChipRow(
          groupReagents(cost).map(({ reagent: r, count }) => logReagentChip(r, { count })),
          logValueChip({ kind: 'mana', value: L.mana })), testid: 'research-cast', disabled: !L.castable, onClick: async (overlay) => {
          let x = null, target = null;
          if (L.x) {
            overlay.el.innerHTML = ''; overlay.el.classList.add('gather');
            const eyes = g.me_().tok.filter((t) => t === 'Eye_of_Newt').length;
            const xt = await xTargetPicker(g, overlay.el, eyes, g.cards[k]?.name || 'Invisibility Potion'); x = xt.x; target = xt.target;
          }
          return commitFromExpand(g, overlay, async () => {
            const from = slotRectOf(k);
            const r = await g.act('act_research', { spell: k, cast: true, x, target }, { sound: 'cast' });
            if (r) fly(art(k), from, dockTarget());
            return r;
          });
        } },
      ];
    },
  });
}

export function buildFlow(g, towerKey = null, { group = null, groupIndex = 0 } = {}) {
  const B = g.v.legal.build;
  const tower = towerKey || B?.tower || g.v.board.tower_face;
  const towerGroup = (group && group.length ? group : [g.v.board.tower_face].filter(Boolean));
  const resolvedIdx = Number.isFinite(groupIndex) && groupIndex >= 0 ? groupIndex : towerGroup.indexOf(tower);
  const startIdx = resolvedIdx < 0 ? 0 : resolvedIdx;
  const ov = expandCard(g, tower, {
    group: towerGroup,
    groupIndex: startIdx,
    actions: (k) => {
      const buildLegal = g.v.legal.build;
      if (!buildLegal || buildLegal.tower !== k) return [];
      const build = (pay) => (overlay) => commitFromExpand(g, overlay, async () => {
        const from = slotRectOf(k);
        const r = await g.act('act_build', { pay }, { sound: 'build' });
        if (r) fly(art(k), from, dockTarget());
        return r;
      });
      return [
        buildLegal.reagent ? { label: 'Build with reagents', sub: actionChipRow(
          groupReagents(Array.from({ length: buildLegal.reagent.n }, () => buildLegal.reagent.reagent))
            .map(({ reagent: r, count }) => logReagentChip(r, { count, showCount: true }))),
          testid: 'build-reagent', onClick: build('reagent') } : null,
        buildLegal.gold ? { label: 'Build with Gold', sub: logValueChip({ kind: 'gold', value: buildLegal.gold.n }), testid: 'build-gold', onClick: build('gold') } : null,
      ].filter(Boolean);
    },
  });
  ov.el.classList.add('build-expand');
}

// A draw deck enlarged: its tile over a stack of card edges that thins as the deck runs down, and the count.
export function deckView(g, slot) {
  const n = g.v.board[slot] ?? 0;
  const ov = openOverlay('deck-view', { onScrim: (o) => o.close(), testid: 'deck-view' });
  const stack = h('div', { class: `dv-stack ${n ? '' : 'empty'}`, 'data-testid': 'deck-view-stack' });
  for (let i = Math.min(6, Math.ceil(n / 6)); i >= 1; i--) appendNodes(stack, h('div', { class: 'dv-edge', style: { transform: `translate(${i * 3}px, ${i * 3}px)` } }));
  appendNodes(stack, deckTile(slot, n));
  stack.lastChild.classList.add('dv-art');
  if (!n) appendNodes(stack, h('div', { class: 'dv-empty' }));
  appendNodes(ov.el, closeBtn(() => ov.close(), 'deck-view-close'), stack,
    h('div', { class: 'dv-count', 'data-testid': 'deck-view-count' },
      h('span', { class: 'n', 'data-testid': 'deck-view-n' }, String(n)), h('span', { class: 'l' }, n === 1 ? 'card' : 'cards')));
  return ov;
}

export function divinationFlow(g) {
  expandCard(g, 'Spell_Divination', { actions: [
    { label: 'Enter the Dungeon', sub: 'Divination', testid: 'divination-enter', onClick: (overlay) => commitFromExpand(g, overlay, () => g.act('act_divination', {}, { sound: 'select' })) },
  ] });
}

export function convertSheet(g, reagent) {
  const L = g.v.legal;
  const c = L.convert[reagent]; let n = c.n;
  const energize = L.energize;
  const transformOn = !!L.transform;
  const adept = !!L.adept_conversion;
  const otherTypes = REAGENTS.filter((r) => r !== reagent && L.convert[r]);
  let r2 = ''; let n2 = 1;
  const transforms = [];
  const xSel = new Set();
  const virtualTok = () => {
    const t = [...g.me_().tok];
    for (const tr of transforms) {
      for (const r of tr.from) {
        const i = t.indexOf(r);
        if (i >= 0) t.splice(i, 1);
      }
      t.push(tr.to);
    }
    return t;
  };
  const countTok = (r) => virtualTok().filter((x) => x === r).length;
  const ov = openOverlay('sheet', { onScrim: (o) => o.close(), testid: 'convert' });
  const val = h('span', { class: 'val', 'data-testid': 'convert-n' }, String(n));
  const val2 = h('span', { class: 'val', 'data-testid': 'convert-n2' }, '1');
  const gain = h('div', { class: 'gain' });
  const gain2 = h('div', { class: 'gain', 'data-testid': 'convert-gain2' });
  const result = h('div', { class: 'convert-result-wrap', 'data-testid': 'convert-total' });
  const secondRow = h('div', { class: 'stepper adept-stepper', style: { display: 'none' }, 'data-testid': 'convert-stepper2' });
  const xQueued = h('div', { class: 'transform-queue', 'data-testid': 'transform-queue' });
  const xPick = h('div', { class: 'transform-pick' });
  const xCount = h('span', { class: 'transform-count', 'data-testid': 'transform-count' }, '0/2');
  const xPreview = h('div', { class: 'transform-preview', 'data-testid': 'transform-preview' });
  const xAdd = h('button', { class: 'act transform-go', disabled: true, 'data-testid': 'transform-add' }, 'Transform');
  const trackOf = (r) => (g.v.board.tracks[r] ?? 0);
  const priceOf = (r) => (L.convert[r]?.value ?? trackOf(r));
  const mana = (value) => logValueChip({ kind: 'mana', value });
  const reagentCount = (r, count) => logReagentChip(r, { count });
  // Transform targets: compact icon + mana chips, nothing picked until tapped.
  let xTargetValue = '';
  const xTarget = h('div', { class: 'transform-targets' }, ...REAGENTS.map((r) => h('button', {
    class: 'transform-target', type: 'button', 'data-testid': `transform-target-${r}`, 'aria-pressed': 'false',
    'aria-label': `${nice(r)} ${trackOf(r)} mana`,
    onclick: () => {
      xTargetValue = xTargetValue === r ? '' : r;
      xTarget.querySelectorAll('.transform-target').forEach((b) => {
        const on = b.dataset.testid === `transform-target-${xTargetValue}`;
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderTransformPreview(); g.sfx(xTargetValue ? 'select' : 'unselect');
    },
  }, h('img', { src: reagentIcon(r), alt: '' }), mana(trackOf(r)))));
  const rebuildSecondStepper = () => {
    secondRow.style.display = r2 ? 'flex' : 'none';
    secondRow.innerHTML = '';
    if (!r2) return;
    const c2 = L.convert[r2];
    n2 = Math.min(countTok(r2), Math.max(1, n2));
    appendNodes(secondRow, 
      h('button', { 'data-testid': 'convert-minus2', onclick: () => { n2 = Math.max(1, n2 - 1); upd(); g.sfx('tap'); } }, '−'), val2,
      h('button', { 'data-testid': 'convert-plus2', onclick: () => { n2 = Math.min(countTok(r2), n2 + 1); upd(); g.sfx('tap'); } }, '+'),
    );
  };
  // "[a][b] → [c]" grouped as icon ×N, then the mana it changes: "4 (mana) → 5 (mana)".
  const transformLine = (from, to) => h('span', { class: 'transform-line', 'aria-label': `${from.map(nice).join(' + ')} → ${nice(to)}` },
    ...groupReagents(from).map(({ reagent: r, count }) => logReagentChip(r, { count })),
    h('span', { class: 'transform-arrow' }, '→'), logReagentChip(to));
  const renderTransformPreview = () => {
    const vt = virtualTok();
    const fr = [...xSel].sort((a, b) => a - b).map((i) => vt[i]);
    xCount.textContent = `${xSel.size}/2`;
    xAdd.disabled = !(xSel.size === 2 && xTargetValue);
    replaceChildren(xPreview, fr.length === 2 && xTargetValue
      ? [transformLine(fr, xTargetValue), h('span', { class: 'transform-mana' },
        mana(fr.reduce((t, r) => t + trackOf(r), 0)), h('span', { class: 'transform-arrow' }, '→'), mana(trackOf(xTargetValue)))]
      : null);
  };
  const renderTransformPick = () => {
    if (!transformOn) return;
    xPick.innerHTML = '';
    const made = transforms.length;
    virtualTok().forEach((r, i, all) => {
      const b = h('button', {
        class: `tokbtn ${xSel.has(i) ? 'on' : ''} ${i >= all.length - made ? 'made' : ''}`,
        'data-testid': `transform-pick-${i}`, 'aria-pressed': xSel.has(i) ? 'true' : 'false',
      }, h('img', { src: reagentIcon(r), alt: nice(r) }));
      b.onclick = () => {
        if (xSel.has(i)) { xSel.delete(i); g.sfx('unselect'); }
        else if (xSel.size < 2) { xSel.add(i); g.sfx('select'); }
        renderTransformPick();
      };
      appendNodes(xPick, b);
    });
    renderTransformPreview();
  };
  const renderTransformQueue = () => {
    xQueued.innerHTML = '';
    transforms.forEach((tr, i) => {
      appendNodes(xQueued, h('span', { class: 'transform-done', 'data-testid': `transform-done-${i}` },
        transformLine(tr.from, tr.to),
        h('button', { class: 'transform-undo', 'aria-label': 'Undo', 'data-testid': `transform-undo-${i}`, onclick: () => {
          const t = transforms.splice(i, 1)[0]; if (t.to === reagent) n = Math.max(1, n - 1); xSel.clear();
          renderTransformQueue(); renderTransformPick(); upd(); g.sfx('tap');
        } }, '↩')));
    });
  };
  xAdd.onclick = () => {
    if (xSel.size !== 2 || !xTargetValue) return;
    const vt = virtualTok();
    const fr = [...xSel].sort((a, b) => a - b).map((i) => vt[i]);
    transforms.push({ from: fr, to: xTargetValue });
    if (xTargetValue === reagent) n += 1;   // a new token of the type being sold joins the sale
    xSel.clear();
    xTargetValue = '';
    xTarget.querySelectorAll('.transform-target').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
    renderTransformQueue();
    renderTransformPick();
    n = Math.min(n, countTok(reagent));
    if (adept && r2) n2 = Math.min(n2, countTok(r2));
    upd();
    g.sfx('coin');
  };

  const upd = () => {
    const held = countTok(reagent);
    n = Math.min(n, held || 1);
    const base = c.value;
    const v = Math.min(12, base + (energize ? 3 : 0));
    const endTrack = Math.max(1, base - n);
    val.textContent = n;
    gain.innerHTML = '';
    if (energize) {
      const capped = base + 3 > 12;
      appendNodes(gain,
        h('div', { class: 'ov-sub energize-track', 'data-testid': 'convert-energize-note' },
          h('b', {}, `${nice(reagent)} track ${base} + 3 Energize = ${v}${capped ? ' (capped at 12)' : ''}`)),
        h('div', { class: 'convert-formula', 'data-testid': 'convert-gain-math' },
          reagentCount(reagent, n), h('span', { class: 'convert-op' }, '×'), mana(v)));
    } else {
      appendNodes(gain,
        h('div', { class: 'convert-formula', 'data-testid': 'convert-gain-math' },
          reagentCount(reagent, n), h('span', { class: 'convert-op' }, '×'), mana(v), h('span', { class: 'convert-price-each' }, 'each')),
        h('div', { class: 'convert-price-note', 'data-testid': 'convert-price-drop' },
          h('span', {}, 'Price drops to'), mana(endTrack), h('span', {}, 'each')));
    }
    if (adept && r2) {
      const c2 = L.convert[r2] || { n: countTok(r2), value: trackOf(r2) };
      n2 = Math.min(Math.max(1, n2), countTok(r2));
      val2.textContent = String(n2);
    } else {
      val2.textContent = '1';
      n2 = 1;
    }
    replaceChildren(result, convertResult(n * v + (adept && r2 ? n2 * (L.convert[r2]?.value ?? trackOf(r2)) : 0)));
  };
  const type2Pick = h('div', { class: 'reagent-choice-group', 'data-testid': 'convert-adept-type2' });
  const renderType2Choices = () => {
    type2Pick.innerHTML = '';
    appendNodes(type2Pick, ...otherTypes.map((r) => {
      const b = h('button', {
        class: `reagent-choice reagent-choice-${String(r).toLowerCase().replaceAll('_', '-')} ${r2 === r ? 'on' : ''}`,
        type: 'button',
        'data-testid': `convert-adept-type2-${r}`,
        'aria-pressed': r2 === r ? 'true' : 'false',
        onclick: () => {
          r2 = r2 === r ? '' : r;
          b.parentElement.querySelectorAll('.reagent-choice').forEach((el) => {
            const selected = el.dataset.testid === `convert-adept-type2-${r2}`;
            el.classList.toggle('on', selected);
            el.setAttribute('aria-pressed', selected ? 'true' : 'false');
          });
          rebuildSecondStepper();
          upd();
          g.sfx(r2 ? 'tap' : 'unselect');
        },
      },
      h('span', { class: 'reagent-choice-medallion' },
        h('img', { src: reagentIcon(r), alt: '' }),
        h('span', { class: 'reagent-choice-count', 'data-testid': `convert-count-${r}` }, `×${countTok(r)}`)),
      h('span', { class: 'reagent-choice-price', 'aria-label': `${nice(r)} ${priceOf(r)} mana each` }, mana(priceOf(r)), 'each'));
      return b;
    }));
  };
  if (adept) {
    renderType2Choices();
  }
  const onGo = async () => {
    const args = adept && r2
      ? { reagent, n, energize, reagent2: r2, n2, ...(transforms.length ? { transforms } : {}) }
      : { reagent, n, energize, ...(transforms.length ? { transforms } : {}) };
    const r = await g.act('act_convert', args, { sound: 'coin' }); ov.close(); if (r) g.afterAction();
  };
  const panel = h('div', { class: 'sheet-panel' },
    h('img', { class: 'big-icon', src: reagentIcon(reagent), alt: '' }),
    h('div', { class: 'phase-title' }, `Convert ${nice(reagent)}`),
    transformOn ? h('details', { class: 'transform-block', 'data-testid': 'convert-transform' },
      h('summary', { class: 'transform-toggle', 'data-testid': 'transform-toggle' },
        h('span', {}, 'Transform first?'), h('span', { class: 'transform-ratio' }, '2:1'), h('span', { class: 'transform-chev', 'aria-hidden': 'true' }, '⌄')),
      h('div', { class: 'transform-body' },
        h('div', { class: 'transform-step' },
          h('div', { class: 'transform-label' }, h('span', {}, 'Pick 2'), xCount),
          xPick),
        h('div', { class: 'transform-step' },
          h('div', { class: 'transform-label' }, h('span', {}, 'Into')),
          xTarget),
        xPreview,
        xAdd,
        xQueued)) : null,
    transformOn ? h('div', { class: 'convert-divider', 'aria-hidden': 'true' }) : null,
    h('div', { class: 'stepper' }, h('button', { 'data-testid': 'convert-minus', onclick: () => { n = Math.max(1, n - 1); upd(); g.sfx('tap'); } }, '−'), val,
      h('button', { 'data-testid': 'convert-plus', onclick: () => { n = Math.min(countTok(reagent), n + 1); upd(); g.sfx('tap'); } }, '+')),
    gain,
    adept ? h('div', { class: 'adept-second' },
      h('div', { class: 'adept-second-label' }, 'Also sell a second type ', h('span', {}, '(optional)')),
      type2Pick,
      secondRow) : null,
    adept ? gain2 : null,
    result,
    h('div', { class: 'actions' }, h('button', { class: 'act', 'data-testid': 'convert-go', onclick: onGo }, 'Convert')),
    L.convert1 ? h('button', { class: 'linkish', 'data-testid': 'convert-mixed', onclick: () => { ov.close(); convertMixed(g); } },
      'Sell a mix of reagents at ', logValueChip({ kind: 'mana', value: 1 }), ' each') : null);
  appendNodes(ov.el, panel);
  if (adept) rebuildSecondStepper();
  if (transformOn) { renderTransformPick(); renderTransformQueue(); }
  upd();
}

// The payout of a trade, shown big: "You get 21 (mana)". Shared by every convert sheet.
function convertResult(total) {
  return h('div', { class: `convert-result ${total ? '' : 'empty'}`, 'data-testid': 'convert-result', 'aria-label': `You get ${total} mana` },
    h('span', { class: 'convert-result-label' }, 'You get'),
    h('span', { class: 'convert-result-value' },
      h('span', { class: 'convert-result-num' }, String(total)),
      h('span', { class: 'log-value-orb mana convert-result-orb', 'aria-hidden': 'true' })));
}

function convertMixed(g) {
  const me = g.me_(); const sel = new Set();
  const ov = openOverlay('sheet', { onScrim: (o) => o.close(), testid: 'convert1' });
  const go = h('button', { class: 'act', disabled: true, 'data-testid': 'convert1-go' }, 'Sell');
  const result = h('div', { class: 'convert-result-wrap', 'data-testid': 'convert1-total' }, convertResult(0));
  const grid = h('div', { class: 'chips' }, me.tok.map((r, i) => {
    const b = h('button', { class: 'tokbtn', 'data-testid': `mix-${i}` }, h('img', { src: reagentIcon(r), alt: nice(r) }));
    b.onclick = () => {
      if (sel.has(i)) sel.delete(i); else sel.add(i);
      b.classList.toggle('on', sel.has(i));
      go.disabled = !sel.size;
      replaceChildren(result, convertResult(sel.size));
    };
    return b;
  }));
  go.onclick = async () => { const r = await g.act('act_convert1', { reagents: [...sel].map((i) => me.tok[i]) }, { sound: 'coin' }); ov.close(); if (r) g.afterAction(); };
  appendNodes(ov.el, h('div', { class: 'sheet-panel convert-mixed-panel' },
    h('div', { class: 'phase-title convert-mixed-title' }, 'Sell any mix at ', logValueChip({ kind: 'mana', value: 1 }), ' each'),
    grid, result, h('div', { class: 'actions' }, go)));
}

export function announceSpellEffectResults(g, entries) {
  for (const e of entries || []) {
    if (e.feedback) g.toast(e.feedback);
    if (e.who === g.me && [e.cast, ...(e.casts || [])].some((c) => String(c || '').includes('Crystal_Ball'))) crystalBallCast();
  }
}

// Crystal Ball: a glass ball with swirling mist fades in over the board, holds about 1 s and fades out. Visual only.
const CB_MIST = '<svg class="cb-mist" viewBox="0 0 180 180" aria-hidden="true"><defs><filter id="cb-b" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4"/></filter><filter id="cb-b2"><feGaussianBlur stdDeviation="9"/></filter></defs><ellipse cx="92" cy="104" rx="62" ry="34" fill="rgba(170,140,255,.45)" filter="url(#cb-b2)"/><g fill="none" stroke-linecap="round" filter="url(#cb-b)"><path d="M34 108 C46 70 104 58 128 80 C150 100 128 132 96 128 C72 125 68 104 88 98 C102 94 112 104 104 112" stroke="rgba(226,210,255,.85)" stroke-width="9"/><path d="M150 74 C140 46 96 38 70 54 C50 66 48 88 62 96" stroke="rgba(150,226,255,.6)" stroke-width="7"/><path d="M44 132 C70 152 120 150 142 126" stroke="rgba(255,228,180,.45)" stroke-width="6"/></g></svg>';
const CB_STAND = '<svg class="cb-stand" viewBox="0 0 132 62" aria-hidden="true"><defs><linearGradient id="cb-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe7a3"/><stop offset=".45" stop-color="#d6b45a"/><stop offset="1" stop-color="#7a5a1e"/></linearGradient></defs><path d="M30 4 C44 14 88 14 102 4 L96 22 C86 30 46 30 36 22 Z" fill="url(#cb-g)" stroke="#5a3f12" stroke-width="1.2"/><path d="M40 26 L92 26 L104 44 C90 50 42 50 28 44 Z" fill="url(#cb-g)" stroke="#5a3f12" stroke-width="1.2"/><ellipse cx="66" cy="50" rx="56" ry="9" fill="url(#cb-g)" stroke="#5a3f12" stroke-width="1.2"/><ellipse cx="66" cy="48" rx="40" ry="4" fill="rgba(255,240,200,.45)"/></svg>';
export function crystalBallCast() {
  if (GA.reducedMotion()) return null;
  const stage = document.getElementById('stage')?.getBoundingClientRect();
  const el = h('div', { class: 'cb-veil', 'data-testid': 'crystal-ball-cast', 'aria-hidden': 'true' },
    h('div', { class: 'cb-wrap', html: `<div class="cb-halo"></div>${CB_STAND}<div class="cb-ball">${CB_MIST}<div class="cb-glint"></div><div class="cb-glint2"></div></div>` }));
  el.style.setProperty('--cy', `${Math.round(stage ? stage.top + stage.height / 2 : innerHeight / 2)}px`);
  document.body.appendChild(el);
  const done = () => el.remove();
  el.addEventListener('animationend', (e) => { if (e.target === el) done(); });
  setTimeout(done, 2200);
  return el;
}

export function showTimeShiftRemoved(g, entry) {
  const keys = entry.cards || [];
  if (!keys.length) return Promise.resolve();
  return new Promise((resolve) => {
    expandCard(g, keys[0], {
      group: keys,
      groupIndex: 0,
      title: 'Time Shift: removed from play',
      titleTestid: 'time-shift-title',
      actions: [{ label: 'Done', testid: 'time-shift-done', onClick: async () => { resolve(); } }],
    });
  });
}

// ------------------------------------------------------------------ pending steps: spell effects, New Research, dungeon
export async function effectChooser(g) {
  closeAll(); // e.g. Research & Cast leaves expand open while settle runs; don't block the target picker underneath
  const pd = g.v.pending; const k = pd.spell; const info = g.cards[k] || {};
  const ov = openOverlay('gather', { testid: 'effect' });
  const [p, done] = wait();
  const opts = pd.options;
  const grid = h('div', { class: 'opt-grid', 'data-testid': 'effect-options' });
  const pick = (choice) => () => { g.sfx('select'); done(choice); };
  const kind = pd.kind;
  if (kind !== 'transmute') {
    appendNodes(ov.el, h('div', { class: 'chooser-head' }, h('img', { src: art(k), alt: k, onclick: () => expandCard(g, k) }),
      h('div', {}, h('div', { class: 'phase-title' }, info.display), h('div', { class: 'ov-sub' }, info.effect))));
  }
  const playerData = (name) => g.v.players.find((p) => p.name === name);
  if (['flame_bolt', 'disintegrate', 'earthquake', 'charm', 'creation', 'demonic_possession'].includes(kind)) {
    const byP = {};
    for (const o of opts) (byP[o.player || 'Available'] ||= []).push(o);
    for (const [pl, os] of Object.entries(byP)) {
      const pData = pl !== 'Available' ? playerData(pl) : null;
      const labelContent = pData ? [pl, ' ', h('span', { class: 'stat mana mini', 'data-testid': `${pl}-mana` }, h('span', { class: 'orb' }), pData.mana === null ? '?' : pData.mana), h('span', { class: 'stat vp mini', 'data-testid': `${pl}-vp` }, `${pData.vp} VP`)] : pl;
      appendNodes(grid, h('div', { class: 'group-label' }, labelContent));
      const cardLabel = (o) => g.cards[o.card]?.display || g.cards[o.card]?.name || nice(o.card);
      os.forEach((o) => appendNodes(grid, h('button', { class: 'opt-card', 'data-testid': `target-${pl}-${o.card}`, onclick: pick(o) }, h('img', { src: art(o.card), alt: o.card }), h('span', { class: 'oc-label' }, cardLabel(o)))));
    }
  } else if (kind === 'mana_drain' || kind === 'obscure') {
    appendNodes(grid, ...opts.map((o) => {
      const pData = playerData(o.player);
      return h('button', { class: 'chip player-chip', 'data-testid': `target-${o.player}`, onclick: pick(o) },
        avatar(o.player, 30),
        h('div', { class: 'chip-col' },
          h('div', { class: 'chip-name' }, o.player),
          h('div', { class: 'chip-stats' },
            h('span', { class: 'stat mana mini', 'data-testid': `${o.player}-mana` }, h('span', { class: 'orb' }), pData?.mana === null ? '?' : pData?.mana ?? '?'),
            h('span', { class: 'stat vp mini', 'data-testid': `${o.player}-vp` }, `${pData?.vp ?? '?'} VP`))));
    }));
  } else if (kind === 'wand_tax') {
    ov.el.querySelector('.chooser-head')?.remove();
    ov.el.classList.add('wand-tax-effect');
    appendNodes(grid, ...opts.map((o) => h('button', { class: 'chip', 'data-testid': `school-${o.school}`, onclick: pick(o) },
      h('img', { src: schoolIcon(o.school), alt: '' }), o.school, logValueChip({ kind: 'gold', value: o.gold }))));
  } else if (kind === 'time_shift') {
    ov.el.querySelector('.chooser-head')?.remove();
    ov.el.classList.add('time-shift-effect');
    const school = info.school || 'Enchantment';
    appendNodes(ov.el,
      h('div', { class: 'ts-head', 'data-testid': 'time-shift-head' },
        h('img', { src: art(k), alt: info.display || k, onclick: () => expandCard(g, k) }),
        h('div', { class: 'ts-head-text' },
          h('div', { class: 'ts-title' },
            info.display || 'Time Shift (Enchantment)',
            h('img', { src: `art/icons/schools_ui/school_${school}.png`, alt: school })),
          h('div', { class: 'ts-eff' }, info.effect || 'Remove (out of play) the top 5 cards of any deck'))));
    grid.className = 'ts-list';
    const board = g.v.board || {};
    appendNodes(grid, ...opts.map((o) => {
      const meta = TIME_SHIFT_DECKS[o.deck] || { label: nice(o.deck), deckKey: '', faceKey: '', cls: '' };
      const left = meta.deckKey && board[meta.deckKey] !== undefined ? board[meta.deckKey] : o.n;
      const rawFace = meta.faceKey ? board[meta.faceKey] : null;
      const faces = (Array.isArray(rawFace) ? rawFace : [rawFace]).filter(Boolean);
      const faceNodes = faces.length
        ? faces.map((fk, idx) => h('button', {
            type: 'button',
            class: 'ts-face-btn',
            'data-testid': `ts-face-${o.deck}-${idx}`,
            'aria-label': `Inspect ${g.cards[fk]?.display || nice(fk)}`,
            onclick: (e) => {
              e.stopPropagation();
              expandCard(g, fk, { group: faces, groupIndex: idx });
            },
          }, h('img', { src: art(fk), alt: g.cards[fk]?.display || nice(fk) })))
        : [h('span', { class: 'ts-none', 'data-testid': `ts-face-${o.deck}-empty` }, 'None')];
      return h('div', { class: 'ts-row', 'data-testid': `ts-row-${o.deck}` },
        h('div', { class: `ts-deck ${meta.cls}`.trim(), 'data-testid': `ts-deck-${o.deck}` },
          h('div', { class: 'mono' }, 'LW'),
          h('div', { class: 'n', 'data-testid': `deck-${o.deck}-left` }, String(left)),
          h('div', { class: 'l' }, 'left')),
        h('div', { class: 'ts-main' },
          h('div', { class: 'ts-top' },
            h('div', { class: 'ts-name' }, meta.label),
            h('button', { type: 'button', class: 'ts-go', 'data-testid': `deck-${o.deck}`, onclick: pick(o) }, `Remove ${o.n}`)),
          h('div', { class: 'ts-faces', 'data-testid': `ts-faces-${o.deck}` },
            h('span', { class: 'ts-fl' }, 'Face up'),
            ...faceNodes)));
    }));
  } else if (kind === 'scry') {
    appendNodes(grid, ...opts.map((o) => h('button', { class: 'opt-card wide', 'data-testid': `scry-${o.card}`, onclick: pick(o) }, h('img', { src: art(o.card), alt: o.card }), h('span', { class: 'oc-text' }, g.cards[o.card]?.display || o.card))));
  } else if (kind === 'swapo') {
    const theirs = [...new Map(opts.map((o) => [`${o.player}|${o.card}`, o])).values()];
    appendNodes(grid, h('div', { class: 'group-label' }, 'Take one of theirs'));
    theirs.forEach((o) => appendNodes(grid, h('button', { class: 'opt-card', 'data-testid': `swapo-their-${o.card}`, onclick: () => {
      grid.innerHTML = ''; appendNodes(grid, h('div', { class: 'group-label' }, 'Give one of yours'));
      opts.filter((x) => x.player === o.player && x.card === o.card).forEach((x) => appendNodes(grid, h('button', { class: 'opt-card', 'data-testid': `swapo-mine-${x.mine}`, onclick: pick(x) }, h('img', { src: art(x.mine), alt: x.mine }))));
    } }, h('img', { src: art(o.card), alt: o.card }), h('span', { class: 'oc-label' }, o.player))));
  } else if (kind === 'transmute') {
    const tok = opts[0].tok; const sel = new Set();
    const go = h('button', { class: 'act', disabled: true, 'data-testid': 'transmute-go' }, 'Transmute');
    const goldBefore = g.me_().gold ?? 0;
    const goldOrb = () => h('span', { class: 'log-value-orb gold', 'aria-hidden': 'true' });
    const flask = h('span', { class: 'transmute-flask', 'aria-hidden': 'true' });
    flask.innerHTML = '<svg viewBox="0 0 24 32"><path d="M9 2h6v3h-1v6.2c4 1.4 7 5.1 7 9.6C21 26.4 16.9 30 12 30S3 26.4 3 20.8c0-4.5 3-8.2 7-9.6V5H9z" fill="none" stroke="#f2d98e" stroke-width="1.8" stroke-linejoin="round"/><path d="M4.6 21h14.8c-.2 4.4-3.5 7.4-7.4 7.4S4.8 25.4 4.6 21z" fill="#e0a92e"/></svg>';
    const tradeCount = h('span', { class: 'transmute-num' }, '×0');
    const tradeGold = h('span', { class: 'transmute-num' }, '0');
    const goldAfter = h('span', { class: 'transmute-num' }, String(goldBefore));
    const summary = h('div', { class: 'transmute-summary', 'data-testid': 'transmute-summary' },
      h('div', { class: 'transmute-trade' }, h('b', {}, 'Transmute'),
        h('span', { class: 'transmute-values' }, flask, tradeCount, h('span', { class: 'transmute-arrow' }, '→'), tradeGold, goldOrb())),
      h('div', { class: 'transmute-gold' }, h('b', {}, 'Your gold'),
        h('span', { class: 'transmute-values' }, h('span', { class: 'transmute-num' }, String(goldBefore)), goldOrb(), h('span', { class: 'transmute-arrow' }, '→'), goldAfter, goldOrb())));
    const updateSummary = () => {
      const gain = Math.floor(sel.size / 2);
      tradeCount.textContent = `×${sel.size}`;
      tradeGold.textContent = String(gain);
      goldAfter.textContent = String(goldBefore + gain);
    };
    appendNodes(grid, ...tok.map((r, i) => { const b = h('button', { class: 'tokbtn', 'data-testid': `transmute-${i}` }, h('img', { src: reagentIcon(r), alt: '' })); b.onclick = () => { if (sel.has(i)) { sel.delete(i); b.classList.remove('on'); } else { sel.add(i); b.classList.add('on'); } updateSummary(); go.disabled = sel.size < 2 || sel.size % 2; go.textContent = 'Transmute'; }; return b; }), summary);
    appendNodes(grid, h('div', { class: 'actions' }, go));
    grid.classList.add('transmute-frame');
    go.onclick = () => done({ reagents: [...sel].map((i) => tok[i]) });
  } else if (kind === 'evolve' || kind === 'rise') {
    appendNodes(grid, ...opts.map((o) => h('button', { class: 'opt-card', 'data-testid': `${kind}-${o.familiar}`, onclick: pick(o) }, h('img', { src: art(o.familiar), alt: o.familiar }), h('span', { class: 'oc-label' }, o.school))));
  }
  appendNodes(ov.el, grid);
  const choice = await p;
  const r = await g.act('resolve_effect', { choice }, { sound: 'cast' });
  ov.close();
  if (!r) return null;
  announceSpellEffectResults(g, r?.entries);
  const ts = (r?.entries || []).find((e) => e.act === 'time_shift');
  if (ts) {
    const deckName = TIME_SHIFT_DECK_LABEL[ts.deck] || nice(ts.deck);
    g.toast(`${deckName} deck: ${ts.remaining} cards left`);
    await showTimeShiftRemoved(g, ts);
  }
  return r;
}

// A familiar's New Research shows the four new spells in the same carousel as the Research action (expandCard,
// research-action-frame, no card-info panel), with one free "Research" button per spell.
// A familiar's New Research: the four new spells side by side (2x2), the first selected; tap a card to select it,
// then one free Research button takes it.
export function newResearchChooser(g) {
  const pd = g.v.pending;
  return new Promise((resolve) => {
    let result = null; let sel = pd.four[0];
    const ov = openOverlay('nr-pick', { testid: 'new-research' });
    const cards = pd.four.map((k) => h('button', {
      class: 'nr-card', 'data-testid': `nrcard-${k}`, 'aria-label': g.cards[k]?.display || k,
      onclick: () => { sel = k; mark(); g.sfx('tap'); },
    }, h('img', { src: art(k), alt: '' })));
    const mark = () => cards.forEach((b, i) => { const on = pd.four[i] === sel; b.classList.toggle('sel', on); b.setAttribute('aria-pressed', String(on)); });
    const take = h('button', { class: 'act', 'data-testid': 'nr-take', onclick: async () => {
      take.disabled = true;
      result = await g.act('choose_new_research', { spell: sel }, { sound: 'select' });
      take.disabled = false;
      if (result) ov.close();
    } }, 'Research');
    mark();
    appendNodes(ov.el, closeBtn(() => ov.close(), 'nr-close'), h('div', { class: 'nr-grid', 'data-testid': 'nr-grid' }, cards),
      h('div', { class: 'nr-frame research-action-frame' }, h('div', { class: 'actions' }, take)));
    const close = ov.close.bind(ov);
    ov.close = (...args) => { close(...args); resolve(result); };
  });
}

function familiarActionIcon(use, reagent) {
  if (use === 'score') return h('span', { class: 'familiar-action-gold-orb', 'aria-hidden': 'true' });
  if (use === 'gather') return h('img', { src: reagentIcon(reagent), alt: '' });
  if (use === 'dungeon') return h('img', { src: 'art/icons/familiar-action-dungeon.webp', alt: '' });
  return h('span', { class: 'familiar-action-scroll', html: SPELL_SCROLL_ICON, 'aria-hidden': 'true' });
}

export async function riseUseChooser(g) {
  const pd = g.v.pending;
  return new Promise((resolve) => {
    const action = (use, label, detail) => ({
      use, label, detail, reagent: pd.reagent, testid: `rise-${use}`,
      onClick: async (overlay) => {
        overlay.close();
        if (use === 'gather') return resolve(await riseGather(g, pd));
        const r = await g.act('rise_use', { use }, { sound: use === 'score' ? 'coin' : 'select' });
        if (use === 'dungeon' && r) await dungeonFlow(g);
        if (use === 'research' && r) await newResearchChooser(g);
        resolve(r);
        return r;
      },
    });
    expandCard(g, pd.familiar, {
      title: pd.title || 'Rise',
      subtitle: pd.subtitle || 'Use this familiar',
      actionPrompt: 'Pick one action',
      actionLayout: 'tiles',
      testid: 'rise-use',
      actions: [
        action('score', 'Score', `+${pd.score_gold} Gold`),
        action('gather', 'Gather', `${pd.collect} ${nice(pd.reagent)}`),
        action('dungeon', 'Dungeon', 'draw until treasure'),
        action('research', 'Research', 'reveal spells'),
      ],
    });
  });
}

// Rise and Scry Familiar gather: the same flow as a summon's gather, committed with rise_use.
function riseGather(g, pd) {
  return familiarGather(g, pd.familiar, 'rise-gather-flow',
    (casts, discard) => g.act('rise_use', { use: 'gather', casts, discard }, { sound: 'gather' }));
}

// Scry Dungeon result, shown before play moves on: the spell, the kept gold cards in draw order (each with its gold),
// the player's gold before -> after, then the kept items. Continue or a tap outside closes it; tapping a card opens
// the card viewer. Afterwards the gold cards fly to the dock's gold.
const scryKept = (g, e) => (e.kept || (e.cards || []).map((k) => ({ card: k, gold: g.cards[k]?.gold ?? null })));
export const scryGold = (g, e) => scryKept(g, e).reduce((n, c) => n + (c.gold || 0), 0);

export function scryDungeonPanel(g, e) {
  const kept = scryKept(g, e);
  const gold = kept.filter((c) => c.gold != null);
  const items = kept.filter((c) => c.gold == null);
  const total = scryGold(g, e);
  const after = e.gold_before != null ? e.gold_before + total : g.me_().gold;
  const before = after - total;
  return new Promise((resolve) => {
    let goldEls = [];
    const ov = openOverlay('scry-result', { onScrim: (o) => o.close(), testid: 'scry-dungeon-result' });
    const card = (k) => h('button', { class: 'sd-card', 'data-testid': `sd-card-${k}`, onclick: (ev) => { ev.stopPropagation(); expandCard(g, k); } },
      h('img', { src: art(k), alt: g.cards[k]?.display || k }));
    const goldRow = h('div', { class: 'sd-row sd-gold', 'data-testid': 'sd-gold' }, gold.map((c) => {
      const el = h('div', { class: 'sd-cell' }, card(c.card), logValueChip({ kind: 'gold', value: c.gold }));
      goldEls.push(el.querySelector('img')); return el;
    }));
    const close = ov.close.bind(ov);
    ov.close = (...args) => {
      const from = goldEls.map((img) => img.getBoundingClientRect()); const dock = document.querySelector('[data-testid=my-gold]');
      close(...args);
      g.sfx('coin');
      Promise.all(from.map((r, i) => fly(art(gold[i].card), r, dock, { w: 22, hgt: 32 }))).then(() => {
        g.landPanel();
        const chip = document.querySelector('[data-testid=my-gold]');
        if (!chip || !total) return;
        chip.classList.add('sd-pulse');
        setTimeout(() => chip.classList.remove('sd-pulse'), 1300);
      });
      resolve();
    };
    const effect = total
      ? [h('span', { class: 'sd-before' }, logValueChip({ kind: 'gold', value: before })), h('span', { class: 'sd-arrow' }, '→'), logValueChip({ kind: 'gold', value: after })]
      : [logValueChip({ kind: 'gold', value: 0 })];
    appendNodes(ov.el, h('div', { class: 'dungeon-result-panel sd-panel', 'data-testid': 'sd-panel', onclick: (ev) => ev.stopPropagation() },
      h('div', { class: 'sd-head' }, h('img', { class: 'sd-spell', src: art('Spell_Scry_Dungeon'), alt: '' }), h('div', { class: 'ov-title' }, 'Scry Dungeon')),
      gold.length ? goldRow : null,
      h('div', { class: 'dungeon-result-line sd-effect', 'data-testid': 'sd-effect' }, ...effect),
      items.length ? h('div', { class: 'sd-divider' }) : null,
      items.length ? h('div', { class: 'sd-row sd-items', 'data-testid': 'sd-items' }, items.map((c) => h('div', { class: 'sd-cell' }, card(c.card)))) : null,
      h('div', { class: 'actions' }, h('button', { class: 'act', 'data-testid': 'sd-continue', onclick: () => ov.close() }, 'Continue'))));
  });
}

export function renderDungeonResult(ov, was) {
  const kept = was.drawn_cards.filter((c) => c.type === 'Treasure');
  const cardGold = kept.reduce((s, c) => s + (c.gold || 0), 0);
  const bonus = was.bonus_gold || 0;
  const items = kept.filter((c) => c.subtype !== 'Gold' && !c.gold).map((c) => c.name || c.title).filter(Boolean);
  ov.el.innerHTML = '';
  const loot = h('div', { class: 'drawn dungeon-loot' }, was.kept.map((k) => h('div', { class: 'dc new' }, h('img', { src: art(k), alt: k }))));
  appendNodes(ov.el, h('div', { class: 'dungeon-result-panel', 'data-testid': 'dungeon-result-panel' },
    h('div', { class: 'ov-title' }, 'The Dungeon'),
    h('div', { class: 'result good dungeon-result-line', 'data-testid': 'dungeon-result' },
      'Collected', logValueChip({ kind: 'gold', value: cardGold }), ...items.map((name) => `+ ${name}`)),
    bonus ? h('div', { class: 'dungeon-result-bonus', 'data-testid': 'dungeon-bonus' }, 'Spell bonus', logValueChip({ kind: 'gold', value: bonus })) : null,
    loot));
  return loot;
}

function dungeonDoorLeaf(side) {
  return h('div', { class: `dungeon-door-leaf dungeon-door-${side}` },
    h('div', { class: 'dungeon-door-face' },
      h('span', { class: 'dungeon-door-band dungeon-door-band-top', 'aria-hidden': 'true' }),
      h('span', { class: 'dungeon-door-band dungeon-door-band-bot', 'aria-hidden': 'true' }),
      h('span', { class: 'dungeon-door-ring', 'aria-hidden': 'true' })));
}

function playDungeonEntryDoors(overlayEl, onOpen) {
  if (!overlayEl?.isConnected) return;
  if (document.querySelector('[data-testid="dungeon-entry-doors"]')) return;
  const doors = h('div', { class: 'dungeon-doors', 'data-testid': 'dungeon-entry-doors', 'data-door-phase': 'closed' });
  appendNodes(doors, dungeonDoorLeaf('left'), dungeonDoorLeaf('right'));
  document.body.appendChild(doors);
  const mountT = performance.now();
  doors.dataset.t0 = String(mountT);
  void doors.offsetWidth;
  doors.classList.add('animated');
  let openingMarked = false;
  const markOpening = () => {
    if (openingMarked || !doors.isConnected) return;
    openingMarked = true;
    doors.dataset.doorPhase = 'opening';
    doors.setAttribute('data-door-phase', 'opening');
    doors.dataset.opened = '1';
    doors.classList.add('opening');
    doors.style.pointerEvents = 'none';
    onOpen?.();
  };
  doors.querySelectorAll('.dungeon-door-leaf').forEach((leaf) => {
    leaf.addEventListener('animationstart', (e) => {
      if (String(e.animationName || '').includes('dungeonDoor')) markOpening();
    });
  });
  const openAt = mountT + 350;
  const pumpOpen = () => {
    if (openingMarked || !doors.isConnected) return;
    if (performance.now() >= openAt) markOpening();
    else requestAnimationFrame(pumpOpen);
  };
  requestAnimationFrame(pumpOpen);
  setTimeout(markOpening, 352);
  let ended = 0;
  let done = false;
  const cleanup = () => {
    if (done || !doors.isConnected) return;
    const paused = [...doors.querySelectorAll('.dungeon-door-leaf')].some((leaf) => leaf.getAnimations().some((a) => a.playState === 'paused'));
    if (paused) return;
    if (performance.now() - mountT < 1200) return;
    done = true;
    doors.remove();
  };
  doors.addEventListener('animationend', (e) => {
    if (!e.target.classList?.contains('dungeon-door-leaf') || !String(e.animationName || '').includes('dungeonDoor')) return;
    ended += 1;
    if (ended >= 2) cleanup();
  });
  setTimeout(cleanup, 2000);
}

export async function dungeonFlow(g) {
  const ov = openOverlay('dungeon', { testid: 'dungeon' });
  let shown = 0;
  let entryDoorsPlayed = false;
  for (;;) {
    const pd = g.v.pending;
    if (!pd || pd.type !== 'dungeon') break;
    ov.el.innerHTML = '';
    const [p, done] = wait();
    const pips = Array.from({ length: pd.limit }, (_, i) => h('span', { class: `hitpip ${i < pd.hits ? 'hit' : ''}` }, i < pd.hits ? '✸' : ''));
    const deck = h('div', { class: `deck dungeon ddeck ${pd.done ? '' : 'live'}`, 'data-testid': 'dungeon-deck' }, h('div', { class: 'mono' }, 'LW'), h('div', { class: 'dname' }, 'Dungeon'), h('div', { class: 'dcount' }, `${Math.max(0, pd.deck - pd.draws)} cards`));
    if (!pd.done) deck.onclick = () => done('flip');
    const prevShown = shown;
    const row = h('div', { class: 'drawn', 'data-testid': 'dungeon-drawn' }, pd.drawn.map((k, i) => {
      const meta = pd.drawn_cards[i];
      const isMonster = meta.type !== 'Treasure';
      const treasureSparkle = !GA.reducedMotion() && i === pd.drawn.length - 1 && i >= prevShown && meta.type === 'Treasure';
      return h('div', {
        class: `dc ${i >= prevShown ? 'new' : ''} ${isMonster ? 'monster' : ''} ${treasureSparkle ? 'treasure-sparkle' : ''}`,
        onclick: () => expandCard(g, k),
      },
      h('img', { src: art(k), alt: k }),
      treasureSparkle ? h('span', { class: 'treasure-spark s1', 'aria-hidden': 'true' }) : null,
      treasureSparkle ? h('span', { class: 'treasure-spark s2', 'aria-hidden': 'true' }) : null);
    }));
    shown = pd.drawn.length;
    appendNodes(ov.el, h('div', { class: 'ov-title' }, 'The Dungeon'),
      h('div', { class: 'hits', 'data-testid': 'dungeon-hits' }, 'Hits', ...pips, h('span', {}, `${pd.hits} / ${pd.limit}`)),
      deck, row);
    if (!entryDoorsPlayed && pd.draws === 0 && !GA.reducedMotion()) {
      entryDoorsPlayed = true;
      playDungeonEntryDoors(ov.el, () => g.sfx('door'));
    }
    const acts = h('div', { class: 'actions' });
    if (pd.done) {
      appendNodes(ov.el, h('div', { class: `result ${pd.success ? 'good' : 'bad'}` }, pd.success ? 'The dungeon is exhausted' : 'Defeated! You keep nothing'));
      appendNodes(acts, h('button', { class: 'act', 'data-testid': 'dungeon-continue', onclick: () => done('stop') }, 'Continue'));
    } else if (pd.draws >= 1) {
      appendNodes(acts, h('button', { class: 'act', 'data-testid': 'dungeon-stop', onclick: () => done('stop') }, 'Stop & collect'));
    } else {
      appendNodes(acts, h('div', { class: 'ov-sub' }, 'Tap the deck to flip the first card'));
      appendNodes(acts, h('button', { class: 'act secondary', 'data-testid': 'dungeon-leave', onclick: () => done('leave') }, 'Leave'));
    }
    appendNodes(ov.el, acts);
    const a = await p;
    if (a === 'flip') {
      g.sfx('flip');
      const r = await g.act('dungeon_flip', {});
      const nd = r?.view?.pending;
      if (nd) {
        const last = nd.drawn_cards[nd.drawn_cards.length - 1];
        if (nd.hits > pd.hits) setTimeout(() => g.sfx('hit'), 250);
        else if (last?.type === 'Treasure') setTimeout(() => g.sfx('treasure'), 250);
      }
    } else if (a === 'leave') {
      await g.act('dungeon_cancel', {});
      break;
    } else {
      const was = pd;
      const r = await g.act('dungeon_stop', {}, { sound: 'door-close' });
      if (r && was.success) {
        renderDungeonResult(ov, was);
        await sleep(350);
        g.sfx('coin');
        await sleep(1250);
      }
      break;
    }
  }
  ov.close();
}

// ------------------------------------------------------------------ bidding arena
function seatPos(i, n) {
  // Keith (index 0 of the rotated order) on the left, then clockwise over the top to the right.
  const a = Math.PI + (n === 1 ? 0 : (i * Math.PI) / (n - 1));
  return [50 + 39 * Math.cos(a), 50 + 38 * Math.sin(a)];
}

export async function arena(g, { mode, wizard = null }) {
  const me = g.me;
  const ov = openOverlay('arena', { testid: 'arena' });
  ov.el.dataset.starter = mode === 'open' ? me : (g.v.auction?.starter || '');
  const order0 = g.v.seat_order; const k = order0.indexOf(me);
  const ring = [...order0.slice(k), ...order0.slice(0, k)];
  const card = wizard || g.v.auction.card;
  const seats = {}; const bids = {};
  const ringEl = h('div', { class: 'arena-ring' });
  const high = h('div', { class: 'high', 'data-testid': 'arena-high' }, '');
  appendNodes(ringEl, h('div', { class: 'arena-center' }, h('div', { class: 'card-frame', 'data-testid': 'arena-card' }, h('img', { src: art(card), alt: card, onclick: () => expandCard(g, card) })),
    h('div', { class: 'ov-sub', style: { margin: 0, fontSize: '13px' } }, g.cards[card]?.display), high));
  ring.forEach((n, i) => {
    const [x, y] = seatPos(i, ring.length);
    const b = h('div', { class: 'bid', 'data-testid': `bid-${n}` }, '–');
    const pd = g.v.players.find((p) => p.name === n);
    const s = h('div', { class: 'seat', 'data-testid': `seat-${n}`, style: { left: `${x}%`, top: y < 50 ? `max(48px, ${y}%)` : `${y}%` } }, avatar(n, 44),
      h('div', { class: 'sname' }, n, pd && !pd.you && pd.level ? diffBadge(pd.level) : null), b);
    seats[n] = s; bids[n] = b; appendNodes(ringEl, s);
  });
  const bar = h('div', { class: 'bidbar', 'data-testid': 'bidbar' });
  const msg = h('div', { class: 'winner-banner' });
  appendNodes(ov.el, h('div', { class: 'ov-title' }, 'Wizard Auction'), ringEl, msg, bar);

  let shown = 0; let leader = null; let hi = 0;
  const showBid = async (who, val, fast) => {
    Object.values(seats).forEach((s) => s.classList.remove('active'));
    seats[who]?.classList.add('active');
    const b = bids[who]; if (!b) return;
    if (val === 'pass') { b.textContent = 'Pass'; seats[who].classList.add('passed'); g.sfx('pass'); }
    else { b.textContent = val; leader = who; hi = val; g.sfx('bid'); }
    Object.values(seats).forEach((s) => s.classList.remove('leader'));
    if (leader) seats[leader].classList.add('leader');
    if (leader) replaceChildren(high, 'High bid ', logValueChip({ kind: 'mana', value: hi }), ` · ${leader === me ? 'You' : leader}`);
    else high.textContent = 'No bids yet';
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    await Peek.pausableSleep(fast ? 120 : 650);
  };
  const playTail = async (tail, fast = false) => { for (; shown < tail.length; shown++) await showBid(tail[shown][0], tail[shown][1], fast || g.skip); };

  const controls = (min, max, opening, lead = null) => {
    const [p, resolve] = wait();
    const done = (x) => { bar.querySelectorAll('button, input').forEach((b) => { b.disabled = true; }); resolve(x); };
    bar.innerHTML = '';
    if (max < min) {
      appendNodes(bar, h('div', { class: 'ov-sub' }, `You have ${max} mana — you cannot beat ${min - 1}`), h('div', { class: 'bidbtns' }, h('button', { class: 'act secondary', 'data-testid': 'bid-pass', onclick: () => done({ pass: true }) }, 'Pass')));
      return p;
    }
    let val = min;
    const clamp = (x) => Math.min(max, Math.max(min, Math.round(+x) || min));
    const out = h('div', { class: 'bidval', 'data-testid': 'bid-value', 'data-min': min, 'data-max': max }, String(val), h('small', {}, ` / ${max} mana`));
    const bidBtn = h('button', { class: 'act', 'data-testid': 'bid-go', onclick: () => { val = clamp(val); done({ bid: val }); } }, opening ? 'Open bid' : 'Bid');
    const passBtn = h('button', { class: 'act secondary', 'data-testid': opening ? 'bid-cancel' : 'bid-pass', onclick: () => done(opening ? { cancel: true } : { pass: true }) }, opening ? 'Cancel' : 'Pass');
    const orb = () => h('span', { class: 'log-value-orb mana', 'aria-hidden': 'true' });
    const yourBid = h('span', { class: 'bid-summary-num' }, `${val}/${max}`);
    const bidSummary = h('div', { class: 'bid-summary', 'data-testid': 'bid-summary' },
      opening ? null : h('div', { class: 'bid-summary-row' }, h('b', {}, 'High bid'), h('span', { class: 'bid-summary-num' }, String(Math.max(0, min - 1))), orb(), h('span', { class: 'bid-summary-who' }, lead || '')),
      h('div', { class: 'bid-summary-row' }, h('b', {}, 'Your bid'), yourBid, orb(), h('span', { class: 'bid-summary-who' })));
    if (min === max) {
      // A range input with min == max is degenerate (iOS Safari lets the thumb report values outside it): offer the one bid.
      out.firstChild.textContent = String(val);
      appendNodes(bar, bidSummary, h('div', { class: 'ov-sub', style: { margin: 0 } }, `${val} is all your mana`), h('div', { class: 'bidbtns' }, passBtn, bidBtn));
      return p;
    }
    const sl = h('input', { type: 'range', class: 'slider', min, max, value: val, step: 1, 'data-testid': 'bid-slider' });
    const show = () => { sl.value = val; out.firstChild.textContent = String(val); yourBid.textContent = `${val}/${max}`; };
    sl.oninput = () => { val = clamp(sl.value); show(); };
    const step = (d) => () => { val = clamp(val + d); show(); g.sfx('tap'); };
    appendNodes(bar, bidSummary, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
      h('button', { class: 'tb-btn', 'data-testid': 'bid-minus', onclick: step(-1) }, '−'), sl, h('button', { class: 'tb-btn', 'data-testid': 'bid-plus', onclick: step(1) }, '+')),
      h('div', { class: 'bidbtns' }, passBtn, bidBtn));
    return p;
  };

  const finish = async () => {
    bar.innerHTML = '';
    const lg = await g.call('full_log');
    const e = [...(lg.result || [])].reverse().find((x) => (x.act === 'auction' || x.act === 'auction_nobid') && (x.cards || []).includes(card));
    if (e && e.bids) await playTail(e.bids);
    if (e && e.act === 'auction') {
      const w = e.who;
      Object.values(seats).forEach((s) => s.classList.remove('active'));
      seats[w]?.classList.add('winner');
      const ci = ringEl.querySelector('.arena-center img');
      if (ci && seats[w]) fly(art(card), ci.getBoundingClientRect(), seats[w].querySelector('.avatar'), { w: 40, hgt: 56 });
      replaceChildren(msg, `${w === me ? 'You win' : w + ' wins'} ${g.cards[card]?.name || ''} for `, logValueChip({ kind: 'mana', value: e.price }));
      appendNodes(bar, h('div', { class: 'auction-settled', 'data-testid': 'auction-settled' }, 'Auction settled'));
      msg.setAttribute('data-testid', 'arena-winner');
      g.sfx(w === me ? 'win' : 'coin');
    } else msg.textContent = 'Nobody bid';
    await Peek.pausableSleep(g.skip ? 300 : 1500);
  };

  try {
    if (mode === 'open') {
      high.textContent = 'Open the bidding';
      const mana = g.me_().mana;
      const c = await controls(1, mana, true);
      if (c.cancel) { ov.close(); return null; }
      const r = await g.act('act_recruit', { wizard: card, opening: c.bid }, { sound: 'bid' });
      if (!r) { ov.close(); return null; }
    }
    // This arena shows one auction. The engine can resolve it and start another one (e.g. the AI that lost takes another
    // action) inside the same call; then this arena shows the result and settle() opens a fresh arena for the new auction.
    let ident = null; let lastTail = [];
    for (;;) {
      const a = g.v.auction;
      if (!a) { await finish(); break; }
      const sig = `${a.card}|${a.starter}|${JSON.stringify(a.tail[0])}`;
      const extends_ = lastTail.every((x, i) => JSON.stringify(a.tail[i]) === JSON.stringify(x));
      if (ident === null && a.card === card) ident = sig;
      if (sig !== ident || !extends_) { await finish(); break; }
      lastTail = a.tail.map((x) => [...x]);
      await playTail(a.tail, mode === 'respond' && shown === 0 && a.tail.length > 4);
      if (a.waiting !== me) { await Peek.pausableSleep(300); continue; }
      Object.values(seats).forEach((s) => s.classList.remove('active'));
      seats[me].classList.add('active');
      const c = await controls(a.high + 1, g.me_().mana, false, a.who);
      const r = c.pass ? await g.act('act_pass', {}) : await g.act('act_bid', { n: c.bid });
      if (!r) { const vr = await g.call('view'); if (vr.ok) g.setView(vr.result); }
    }
  } finally { ov.close(); }
  return true;
}

// ------------------------------------------------------------------ AI move banners
// One banner per AI turn stays up and steps through that AI's moves, each long enough to read.
// A tap anywhere jumps to the next move; "Skip" finishes the AI turns at once (g.skip).
export const AI_MOVE_MS = 4400;
export const AI_CAST_MS = 5000;
export const aiMoveMs = (e) => (e.cast ? AI_CAST_MS : AI_MOVE_MS);

// Reagent chips in flight order. `live`: the chips start hidden at 0 and fill in as each reagent lands.
function gatherOrder(reagents) {
  const grouped = new Map();
  for (const r of reagents) grouped.set(r, (grouped.get(r) || 0) + 1);
  return [...grouped];
}
function setGatherCount(chip, n) {
  chip.classList.toggle('reserved', !n);
  const c = chip.querySelector('.bgather-count, .log-reagent-count');
  if (c) { c.textContent = n >= 2 ? `×${n}` : ''; c.hidden = n < 2; }
}

function gatherBanner(g, e, live = false) {
  const data = e.gather;
  if (!data) return null;
  const chip = ([r, count]) => {
    const el = h('span', { class: 'bgather-chip', 'data-testid': 'ai-gather-reagent', 'data-reagent': r },
      h('img', { src: reagentIcon(r), alt: nice(r) }), h('span', { class: 'bgather-count' }));
    setGatherCount(el, live ? 0 : count);
    return el;
  };
  const track = ({ reagent: r, count }) => h('span', { class: 'bgather-track', 'data-testid': 'ai-gather-track' },
    h('img', { src: reagentIcon(r), alt: nice(r) }), h('span', { class: 'bgather-count' }, `▲+${count}`));
  const reagents = gatherOrder(e.gathered || [...(data.reagents || []), ...(data.bonus || [])]);
  const tracks = groupReagents(data.tracks || []);
  return h('div', { 'data-testid': 'ai-banner-text' },
    h('div', { class: 'bgather', 'data-testid': 'ai-gather-structured' },
      h('div', { class: 'bgather-headline' }, `${e.who || 'AI'} gathered`),
      h('div', { class: 'bgather-chips' },
        ...reagents.map(chip)),
      h('div', { class: `bgather-after ${live ? 'reserved' : ''}`, 'data-testid': 'ai-gather-after' },
        h('div', { class: 'bgather-divider' }),
        h('div', { class: 'bgather-tracks-label' }, 'Tracks up:'),
        h('div', { class: 'bgather-tracks' }, ...tracks.map(track)))));
}

// An AI gather on screen: its reagents fly from the price board into the banner chips. Returns { done, finish }.
function bannerGatherFlights(el, e) {
  const chips = (r) => el.querySelector(`[data-reagent="${r}"]`);
  const seen = new Map();
  const land = (r) => { seen.set(r, (seen.get(r) || 0) + 1); const c = chips(r); setGatherCount(c, seen.get(r)); GA.pulse(c); };
  const run = GA.flyReagents(e.gathered, { target: (r) => chips(r)?.querySelector('img'), onLand: land });
  const reveal = () => {
    el.querySelectorAll('[data-reagent]').forEach((c) => { const want = e.gathered.filter((x) => x === c.dataset.reagent).length; if ((seen.get(c.dataset.reagent) || 0) !== want) { seen.set(c.dataset.reagent, want); setGatherCount(c, want); } });
    el.querySelector('[data-testid=ai-gather-after]')?.classList.remove('reserved');
  };
  return { done: run.done.then(() => reveal()), finish: () => run.finish() };
}

function sellBanner(g, e) {
  const data = e.sell;
  if (!data) return null;
  const sales = Array.isArray(data.sales) ? data.sales : [];
  const chip = (sale) => h('span', { class: 'bsell-chip', 'data-testid': 'ai-sell-reagent' },
    h('img', { src: reagentIcon(sale.reagent), alt: nice(sale.reagent) }),
    sale.n >= 2 ? h('span', { class: 'bsell-count' }, `×${sale.n}`) : null);
  return h('div', { 'data-testid': 'ai-banner-text' },
    h('div', { class: 'bsell', 'data-testid': 'ai-sell-structured' },
      h('div', { class: 'bsell-headline' }, `${e.who || 'AI'} sold`),
      h('div', { class: 'bsell-row' },
        h('div', { class: 'bsell-chips' }, ...sales.map(chip)),
        sales.length === 1 ? h('span', { class: 'bsell-times', 'aria-hidden': 'true' }, '×') : null,
        sales.length === 1 ? logValueChip({ kind: 'mana', value: sales[0].value }) : null,
        h('span', { class: 'bsell-arrow', 'aria-hidden': 'true' }, '→'),
        h('div', { class: 'bsell-gain', 'data-testid': 'ai-sell-mana' },
          logValueChip({ kind: 'mana', value: data.mana })))));
}

function structuredBanner(g, e) {
  const data = e.structured;
  if (!data) return null;
  const chip = (item) => {
    if (item.mana !== undefined || item.gold !== undefined) {
      return h('span', { class: 'bstructured-chip', 'data-testid': 'ai-structured-chip' },
        logValueChip({ kind: item.mana !== undefined ? 'mana' : 'gold', value: item.mana ?? item.gold }));
    }
    if (item.reagent) {
      const count = item.count || Number((item.label || '').match(/^-?(\d+)/)?.[1]) || 1;
      return h('span', { class: 'bstructured-chip', 'data-testid': 'ai-structured-chip' },
        logReagentChip(item.reagent, { count }));
    }
    const card = item.card && (g.cards[item.card] || item.card.startsWith('Dungeon_'));
    const label = item.school ? (item.label || '').replace(new RegExp(`\\s+T?\\d*\\s*\\(${item.school}\\)`), '') : item.label;
    return h('span', { class: `bstructured-chip${item.card ? ' card' : ''}`, 'data-testid': 'ai-structured-chip' },
      card ? h('img', { src: art(item.card), alt: '' }) : item.shield
        ? h('span', { class: 'structured-shield-icon', 'aria-hidden': 'true' }, '🛡')
        : item.school ? logSchoolChip(item.school) : item.deck ? h('span', { class: 'structured-deck-icon', 'aria-hidden': 'true' }, '✦') : null,
      h('span', {}, label),
      item.school && card ? logSchoolChip(item.school, item.tier) : null);
  };
  return h('div', { 'data-testid': 'ai-banner-text' },
    h('div', { class: 'bstructured', 'data-testid': 'ai-structured' },
      h('div', { class: 'bstructured-headline' }, data.headline),
      h('div', { class: 'bstructured-row' }, ...(Array.isArray(data.chips) ? data.chips : []).map(chip)),
      data.note ? h('div', { class: 'bstructured-note' }, data.note) : null));
}

function plainBanner(g, e) {
  if (!e.text) return null;
  const values = Array.isArray(e.values) ? e.values : [];
  const reagents = Array.isArray(e.reagents) ? e.reagents : [];
  const hasChips = e.school || values.length || reagents.length;
  if (!hasChips) return null;
  return h('div', { 'data-testid': 'ai-banner-text' },
    h('div', { class: 'bstructured plain-structured', 'data-testid': 'ai-plain-structured' },
      h('div', { class: 'bstructured-headline' }, chronicleText(e)),
      h('div', { class: 'bstructured-row' },
        e.school ? logSchoolChip(e.school, e.tier) : null,
        reagents.length ? [logReagentRow(reagents)] : [],
        ...values.map(logValueChip))));
}

function bannerSubLines(g, e, live = false) {
  const lines = [];
  if ((e.act === 'summon' || e.act === 'rise') && e.use === 'gather' && e.reagents?.length) {
    const row = logReagentRow(e.reagents);
    if (live && e.gathered?.length) {
      row.querySelectorAll('.log-reagent-chip').forEach((c, i) => {
        const r = gatherOrder(e.gathered)[i]?.[0]; if (!r) return;
        c.dataset.reagent = r;
        if (!c.querySelector('.log-reagent-count')) c.appendChild(h('span', { class: 'log-reagent-count' }));
        setGatherCount(c, 0);
      });
    }
    lines.push(h('div', { class: 'bstructured-row bsub', 'data-testid': 'ai-sub-gather' }, h('span', {}, 'gathered'), row));
  }
  for (const c of e._casts || []) {
    const k = c.cast || String(c.spell || '').replace(/\.jpg$/i, '');
    const info = g.cards[k] || {};
    const name = String(info.display || k.replace(/^Spell_/, '').replace(/_/g, ' ')).replace(/\s+\([^()]*\)$/, '');
    lines.push(h('div', { class: 'bstructured-row bsub', 'data-testid': 'ai-sub-cast' },
      h('span', {}, `and cast ${name}`),
      c.reagents?.length ? h('span', {}, 'paying') : null, c.reagents?.length ? logReagentRow(c.reagents) : null));
  }
  for (const t of e._triggers || []) {
    lines.push(h('div', { class: 'bstructured-row bsub', 'data-testid': 'ai-sub-trigger' },
      h('span', {}, `${t.who} gets`), logValueChip({ kind: 'mana', value: t.gain || 0 }), h('span', {}, `from ${t.from || 'a spell'}`)));
  }
  return lines;
}

function achievementBanner(g, e) {
  if (e.act !== 'achievement' || !e.ach) return null;
  return h('div', { 'data-testid': 'ai-banner-text' },
    h('div', { class: 'bstructured' },
      h('div', { class: 'bstructured-headline' }, `${e.who} claimed an achievement`),
      h('div', { class: 'bstructured-row' }, ...achChips(e.ach), h('span', {}, `for ${e.vp || 10} VP`))));
}

export async function banner(g, e, i = 0, n = 1, turnOf = null) {
  if (g.skip) return;
  const layer = document.getElementById('banner-layer');
  const castKeys = (e._casts || []).map((c) => c.cast || String(c.spell || '').replace(/\.jpg$/i, ''));
  const imgs = (e.cast ? [e.cast] : [...(e.cards || []).filter((k) => !castKeys.includes(k)), ...castKeys]).filter((k) => g.cards[k]).slice(0, 4);
  const effectOf = e.cast || castKeys[0];
  const extra = effectOf && g.cards[effectOf] ? h('div', { style: { fontSize: '12.5px', color: '#d8ccff', marginTop: '3px' } }, `“${g.cards[effectOf].effect}”`) : null;
  const dur = castKeys.length ? AI_CAST_MS : aiMoveMs(e);
  const who = turnOf || e.who || 'AI';
  const live = !!e.gathered?.length && !GA.reducedMotion();
  let el = layer.querySelector('.banner:not(.out)');
  if (!el) { el = h('div', { class: 'banner', 'data-testid': 'ai-banner' }); replaceChildren(layer, el); }
  else { el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap'); }
  el.dataset.move = `${i + 1}/${n}`;
  replaceChildren(el,
    avatar(who === 'AI' ? '?' : who),
    h('div', { class: 'btext' },
      h('div', { class: 'bhead' }, `${who}'s turn${n > 1 ? ` · move ${i + 1} of ${n}` : ''}`),
      achievementBanner(g, e) || gatherBanner(g, e, live) || sellBanner(g, e) || structuredBanner(g, e) || plainBanner(g, e) || h('div', { 'data-testid': 'ai-banner-text' }, e.text),
      ...bannerSubLines(g, e, live), extra,
      h('div', { class: 'bfoot' }, h('span', { class: 'skiphint' }, i + 1 < n ? 'tap anywhere: next move' : 'tap anywhere to continue'),
        h('button', { class: 'bskip', 'data-testid': 'ai-skip', onclick: () => { g.skip = true; } }, 'Skip ⏭'))),
    imgs.length ? h('div', { class: 'bcards' }, imgs.map((k) => h('img', { src: art(k), alt: k }))) : null,
    h('div', { class: 'bprog', style: { animationDuration: `${dur}ms` } }));
  g.skipMove = false;
  const flights = live ? bannerGatherFlights(el, e) : null;
  let landed = !flights; flights?.done.then(() => { landed = true; });
  let shown = 0;
  while ((shown < dur || !landed || (flights && GA.testClock.hold) || Peek.isOpen()) && !g.skip && !g.skipMove) {
    const t0 = Date.now(); await sleep(50);
    if (!Peek.isOpen()) shown += Date.now() - t0;
  }
  if (flights) { flights.finish(); await flights.done; }
  g.skipMove = false;
}

export async function bannerDone(g) {
  const el = document.querySelector('#banner-layer .banner:not(.out)');
  if (!el) return;
  el.classList.add('out'); await sleep(g.skip ? 60 : 220); el.remove();
}

// ------------------------------------------------------------------ game over + menu
export function ranking(v) {
  const ranks = Object.entries(v.final || {}).sort((x, y) => y[1] - x[1]);
  const top = ranks.length ? ranks[0][1] : 0;
  const winners = ranks.filter(([, pts]) => pts === top).map(([n]) => n);
  return { ranks, winners, text: winners.length > 1 ? `Tie: ${winners.join(' & ')}` : `${winners[0]} wins` };
}

function rankRows(v, cls = 'rank') {
  const { ranks, winners } = ranking(v);
  return ranks.map(([n, pts]) => h('div', { class: `${cls} ${winners.includes(n) ? 'first' : ''}`, 'data-testid': `final-${n}` }, avatar(n, 30), h('span', {}, n), h('span', { class: 'pts' }, `${pts} VP`)));
}

export function gameOver(g) {
  const v = g.v; const ov = openOverlay('final', { testid: 'game-over' });
  appendNodes(ov.el, h('div', { class: 'ov-title' }, 'Game Over'), h('div', { class: 'winner', 'data-testid': 'winner' }, ranking(v).text), ...rankRows(v),
    h('div', { class: 'actions' },
      h('button', { class: 'act', 'data-testid': 'go-play-again', onclick: () => { ov.close(); replayNewGame(g); } }, 'Play again'),
      h('button', { class: 'act secondary', 'data-testid': 'go-new-setup', onclick: () => { ov.close(); openNewGameSetup(g); } }, 'New setup'),
      h('button', { class: 'act secondary', 'data-testid': 'go-mats', onclick: () => { ov.close(); openMats(g); } }, 'View mats'),
      h('button', { class: 'act secondary', 'data-testid': 'go-close', onclick: () => ov.close() }, 'Close')));
  g.sfx('win');
}

export function menu(g) {
  const v = g.v;
  const ov = openOverlay('sheet', { onScrim: (o) => o.close(), testid: 'menu' });
  const version = h('div', { class: 'menu-version', 'data-testid': 'menu-version' }, versionLabel());
  const scores = v.game_over ? [h('div', { class: 'phase-title', 'data-testid': 'menu-winner' }, `Final scores · ${ranking(v).text}`), h('div', { class: 'menu-scores', 'data-testid': 'menu-scores' }, rankRows(v))] : [];
  appendNodes(ov.el, h('div', { class: 'sheet-panel' }, h('button', { class: 'sheet-close', 'aria-label': 'Close', 'data-testid': 'menu-close', onclick: () => ov.close() }, '×'),
    ...(scores.length ? scores : [h('div', { class: 'phase-title' }, 'Game')]),
    h('div', { class: 'actions' },
      h('button', { class: v.game_over ? 'act' : 'act secondary', 'data-testid': 'menu-new-game', onclick: () => { ov.close(); openNewGameSetup(g); } }, 'New game'),
      v.game_over ? h('button', { class: 'act secondary', 'data-testid': 'menu-play-again', onclick: () => { ov.close(); replayNewGame(g); } }, 'Play again') : null,
      v.game_over ? h('button', { class: 'act secondary', 'data-testid': 'menu-final-scores', onclick: () => { ov.close(); gameOver(g); } }, 'Final scores') : null,
      h('button', { class: 'act secondary', 'data-testid': 'menu-export', onclick: () => { ov.close(); g.exportSave(); } }, 'Export save file'),
      h('button', { class: 'act secondary', 'data-testid': 'menu-import', onclick: () => { ov.close(); g.importSave(); } }, 'Import save file'),
      h('button', { class: 'act bug-report-btn', 'data-testid': 'menu-bug-report', onclick: async () => {
        ov.close();
        try {
          const BugReport = await import('./bug-report.js');
          BugReport.openBugReportDialog(g);
        } catch (e) {
          console.error('[bug-report] Failed to load bug report UI:', e);
          g.toast('Bug report could not open. Check the console or try again.');
        }
      } }, '🐛 Report Bug'),
      h('button', { class: 'act danger', 'data-testid': 'menu-restart', onclick: () => { ov.close(); g.restart(); } }, 'Load the paused game g8')),
    h('div', { class: 'ov-sub' }, g.savedNote()),
    version));
  import('./playtest.js').then((m) => m.bindLongPress(version, () => { ov.close(); m.openPlaytest(g); }));
}

export async function openNewGameSetup(g) {
  const { runSetupWizard } = await import('./setup.js');
  const cfg = await runSetupWizard(g);
  if (!cfg) return;
  await newGameWithConfig(g, cfg);
}

export async function replayNewGame(g) {
  const cfg = Store.loadSetup() || Store.defaultSetup();
  await newGameWithConfig(g, cfg);
}

// Legacy entry (tests): skip wizard, use last saved setup or default Keith vs 2 AIs.
export async function newGame(g) {
  const cfg = Store.loadSetup() || Store.defaultSetup();
  await newGameWithConfig(g, cfg);
}

async function newGameWithConfig(g, config) {
  // A new deal must replace the autosave, never resume it after setup/replay.
  Store.clearLocal();
  const ov = openOverlay('gather newgame', { testid: 'new-game' });
  appendNodes(ov.el, closeBtn(() => ov.close(), 'new-game-cancel'), h('div', { class: 'ov-title' }, 'New game'), h('div', { class: 'ov-sub' }, 'Dealing…'));
  const seeds = g.nextGameSeeds || {};
  const pr = await g.call('new_game_preview', { seed: seeds.seed, ai_seed: seeds.ai_seed, config });
  if (ov.closed) return;
  if (!pr.ok) { g.toast(pr.error); ov.close(); return; }
  const { hand, reagents, players, human } = pr.result;
  if (human) g.me = human;
  const picks = [];
  const start = h('button', { class: 'act setup-action setup-action-primary', disabled: true, 'data-testid': 'new-game-start' });
  const updateStart = () => {
    const sub = picks.length === 2 ? `Starting with ${nice(picks[0])} & ${nice(picks[1])}` : 'Pick 2 reagents';
    replaceChildren(start, h('span', { class: 'setup-action-title' }, 'Begin the game'),
      h('span', { class: 'setup-action-sub' }, sub));
    start.disabled = picks.length !== 2;
  };
  updateStart();
  const chips = reagents.map((r) => {
    const c = h('button', { class: 'chip', 'data-testid': `pick-${r}` }, h('img', { src: reagentIcon(r), alt: '' }), nice(r));
    c.onclick = () => {
      const i = picks.indexOf(r);
      if (i >= 0) { picks.splice(i, 1); c.classList.remove('on'); g.sfx('unselect'); }
      else if (picks.length < 2) { picks.push(r); c.classList.add('on'); g.sfx('select'); }
      updateStart();
    };
    return c;
  });
  ov.el.innerHTML = '';
  appendNodes(ov.el, closeBtn(() => ov.close(), 'new-game-cancel'), h('div', { class: 'ov-title' }, 'New game'),
    h('div', { class: 'ov-sub' }, `${players.join(', ')} · you sit first unless random first player applies. This replaces the current game (export first to keep it).`),
    h('div', { class: 'phase-title', style: { fontSize: '15px' } }, 'Your reagent cards'),
    h('div', { class: 'hand-preview', 'data-testid': 'new-game-hand' }, hand.map((k) => h('img', { src: art(k), alt: k, onclick: () => expandCard(g, k) }))),
    h('div', { class: 'phase-title', style: { fontSize: '15px' } }, 'Pick 2 different starting reagents'),
    h('div', { class: 'chips' }, chips), h('div', { class: 'actions' }, start));
  start.onclick = async () => {
    start.disabled = true;
    const r = await g.call('new_game_start', { picks, seed: seeds.board_seed });
    if (!r.ok) { g.toast(r.error); start.disabled = false; return; }
    closeAll();
    g.startedNewGame(r.view);
  };
}
