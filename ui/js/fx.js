// Motion for the "HUD / Swiss glass" look (AT-1): border glow, tilting pictures, magnetic buttons, the dock's
// zoom, the jelly search box, glitching headings, figures that count up, hold to confirm and slide to sign in.
// One set of listeners on the document, so the views stay plain HTML. Decoration only: with reduced motion or
// in low-resource mode (a game is running) nothing here moves, and everything still works.
(function (root) {
  'use strict';
  const { util: U, ui } = root.Attic;
  const doc = document;
  const still = () => ui.reducedMotion();
  if (!doc.documentElement.dataset.theme) ui.applyTheme('system');

  // ---------- pointer effects, once a frame ----------
  const GLOW = '.card, .hub-card, .dev-card, .share-card, .tr-row, .ptile, .vcard, .otile, .ftile, .row, .kpi';
  const TILT = '.ptile, .vcard, .ftile, .kpi';
  const MAGNET = '.btn:not(:disabled), .icon-btn:not(.eye)';
  const REACH = 170, PULL = 22, ZOOM = 0.55, DOCK_REACH = 130;
  let px = 0, py = 0, raf = 0, mouse = true, lit = new Set(), tilted = null, pulled = null, zoomed = false;

  function unTilt() { if (tilted) { tilted.classList.remove('tilting'); tilted.style.removeProperty('--rx'); tilted.style.removeProperty('--ry'); tilted = null; } }
  function unPull() { if (pulled) { pulled.style.removeProperty('translate'); pulled = null; } }
  function unZoom() { if (zoomed) { zoomed = false; doc.querySelectorAll('.tabs .tab').forEach(t => t.style.removeProperty('--zoom')); } }
  function rest() { lit.forEach(el => el.classList.remove('lit')); lit.clear(); unTilt(); unPull(); unZoom(); }

  function frame() {
    raf = 0;
    if (still()) return rest();
    // Every read first, then every write, so the page is laid out once a frame.
    const near = [];
    for (const el of doc.querySelectorAll(GLOW)) {
      const r = el.getBoundingClientRect();
      if (px > r.left - REACH && px < r.right + REACH && py > r.top - REACH && py < r.bottom + REACH) near.push([el, px - r.left, py - r.top, r.width, r.height]);
    }
    const over = doc.elementFromPoint(px, py);
    const card = mouse && over ? over.closest(TILT) : null;
    let magnet = null, mx = 0, my = 0;
    if (mouse) {
      let best = PULL;
      for (const b of doc.querySelectorAll(MAGNET)) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
        const dx = Math.max(r.left - px, 0, px - r.right), dy = Math.max(r.top - py, 0, py - r.bottom), d = Math.hypot(dx, dy);
        if (d < best) { best = d; magnet = b; mx = px - r.left - r.width / 2; my = py - r.top - r.height / 2; }
      }
    }
    const dock = mouse && over ? over.closest('.tabs') : null;
    const icons = dock ? [...dock.querySelectorAll('.tab')].map(t => { const r = t.getBoundingClientRect(); return [t, Math.min(DOCK_REACH, Math.abs(px - r.left - r.width / 2))]; }) : [];

    const now = new Set();
    for (const [el, x, y] of near) { el.style.setProperty('--gx', x + 'px'); el.style.setProperty('--gy', y + 'px'); el.classList.add('lit'); now.add(el); }
    lit.forEach(el => { if (!now.has(el)) el.classList.remove('lit'); });
    lit = now;
    if (tilted && tilted !== card) unTilt();
    const c = card && near.find(n => n[0] === card);
    if (c) {
      tilted = card;
      card.classList.add('tilting');
      card.style.setProperty('--ry', ((c[1] / c[3] - 0.5) * 16).toFixed(2) + 'deg');
      card.style.setProperty('--rx', ((0.5 - c[2] / c[4]) * 16).toFixed(2) + 'deg');
    }
    if (pulled && pulled !== magnet) unPull();
    if (magnet) {
      const cap = v => Math.max(-6, Math.min(6, v * 0.16));
      pulled = magnet;
      magnet.style.translate = `${cap(mx).toFixed(1)}px ${cap(my).toFixed(1)}px`;
    }
    if (dock) { zoomed = true; icons.forEach(([t, d]) => t.style.setProperty('--zoom', (1 + ZOOM * (Math.cos(d / DOCK_REACH * Math.PI) + 1) / 2).toFixed(3))); }
    else unZoom();
  }
  const track = e => { px = e.clientX; py = e.clientY; mouse = e.pointerType !== 'touch'; if (!raf) raf = requestAnimationFrame(frame); };
  doc.addEventListener('pointermove', track, { passive: true });
  doc.addEventListener('pointerdown', track, { passive: true });
  doc.documentElement.addEventListener('pointerleave', rest);
  const lift = e => { if (e.pointerType === 'touch') setTimeout(rest, 250); };
  doc.addEventListener('pointerup', lift, { passive: true });
  doc.addEventListener('pointercancel', lift, { passive: true });
  root.addEventListener('attic:low-resource', rest);

  // Search: squash and wobble when it's opened.
  doc.addEventListener('focusin', e => {
    const s = e.target.closest && e.target.closest('.search');
    if (!s || still()) return;
    s.classList.remove('jelly'); void s.offsetWidth; s.classList.add('jelly');
  });

  // ---------- figures that count up ----------
  // The first number in the element's own text runs up to its value, then the exact text goes back. A figure
  // already shown with that value stays still, so views that redraw themselves don't restart it.
  const COUNT = '.hero-num, .status-line b, .status-line .dash-link, #mcount, .kpi b, .leg .v, .leg .c, .share-row .num, .owner-row .num, .date-head .n, .group-head .n, .card-head .tag, .ftile .fbadge, .count-up';
  const seen = new Map();
  function countUp(el) {
    if (el.dataset.counting) return;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = null;
    while ((node = walker.nextNode())) if (/\d/.test(node.nodeValue)) break;
    if (!node) return;
    const full = node.nodeValue, m = /\d[\d.,\u00a0\u202f’]*/.exec(full);
    const token = m[0].replace(/[.,]$/, '');
    // "1,234.5" and "1.234,5": the last separator is the decimal point unless three digits follow it.
    const dec = /[.,](\d{1,2})$/.exec(token), places = dec ? dec[1].length : 0;
    const to = +(places ? token.slice(0, -places - 1).replace(/\D/g, '') + '.' + dec[1] : token.replace(/\D/g, ''));
    const host = el.closest('[id]'), key = location.hash + '|' + (host ? host.id : '') + '|' + (el.closest('[data-cat],[data-k],a[href]') || el).textContent.replace(/[\d.,]+/g, '#').slice(0, 60) + '|' + full.replace(/[\d.,]+/g, '#');
    if (seen.get(key) === to) return;
    seen.set(key, to);
    if (seen.size > 600) seen.clear();
    if (still() || !(to > 0) || !isFinite(to)) return;
    const fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: /\d[,.\u00a0\u202f’]\d{3}/.test(token) || to > 9999 });
    const start = performance.now(), time = 900, before = full.slice(0, m.index), after = full.slice(m.index + token.length);
    el.dataset.counting = '1';
    (function step(now) {
      const p = Math.min(1, Math.max(0, (now - start) / time));
      if (p < 1 && el.isConnected) { node.nodeValue = before + fmt.format(to * (1 - (1 - p) ** 4)) + after; requestAnimationFrame(step); }
      else { node.nodeValue = full; delete el.dataset.counting; }
    })(start);
  }

  // ---------- glitching headings ----------
  const GLITCH = '.page-head h1, .login-card h1, .brand-word, .card-head h2';
  function glitch(el) { const t = el.textContent; if (el.dataset.text !== t) { el.dataset.text = t; el.classList.add('glitch'); } }

  // What the views draw, as they draw it.
  let due = 0;
  function dress() {
    due = 0;
    doc.querySelectorAll(GLITCH).forEach(glitch);
    doc.querySelectorAll(COUNT).forEach(countUp);
  }
  new MutationObserver(list => {
    if (!due && list.some(m => m.addedNodes.length)) due = requestAnimationFrame(dress);
  }).observe(doc.body, { childList: true, subtree: true });
  dress();

  // ---------- hold to confirm ----------
  // run() happens after the button is held for HOLD ms, by pointer or by Enter/Space. A click that no press led
  // to (a screen reader's own "activate") goes straight through, since holding isn't possible there.
  const HOLD = 1000;
  ui.holdToConfirm = (btn, run) => {
    let timer = 0, pressed = false, fired = false, byKey = false;
    const label = btn.textContent.trim();
    btn.classList.add('hold');
    btn.style.setProperty('--hold', HOLD + 'ms');
    btn.innerHTML = `<span>${U.esc(label)}</span><span class="hold-fill" aria-hidden="true">${U.esc(label)}</span>`;
    btn.title = 'Press and hold';
    const start = () => {
      if (timer || btn.disabled) return;
      pressed = true; fired = false;
      btn.classList.add('holding');
      timer = setTimeout(() => { timer = 0; fired = true; btn.classList.remove('holding'); run(); }, HOLD);
    };
    const stop = () => {
      if (!timer) return;
      clearTimeout(timer); timer = 0;
      btn.classList.remove('holding');
      if (!fired) { btn.classList.remove('nudge'); void btn.offsetWidth; btn.classList.add('nudge'); }
    };
    btn.addEventListener('pointerdown', e => { if (e.button === 0) { byKey = false; start(); try { btn.setPointerCapture(e.pointerId); } catch (x) { /* already up */ } } });
    ['pointerup', 'pointercancel'].forEach(t => btn.addEventListener(t, stop));
    // Only for a held key: Safari takes the focus off a button as it's pressed, which would end every hold.
    btn.addEventListener('blur', () => { if (byKey) stop(); });
    btn.addEventListener('contextmenu', e => e.preventDefault());
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) { byKey = true; start(); } } });
    btn.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stop(); } });
    btn.addEventListener('click', e => { e.preventDefault(); if (pressed) { pressed = false; return; } run(); });
  };

  // ---------- slide to sign in ----------
  // The knob is the form's submit button. Dragging it to the end submits; so do Enter in a field (or Go on a
  // phone's keyboard) and Enter on the knob. A tap only nudges it, to show that it slides.
  ui.slide = (hint, label) => `<div class="slide" data-slide data-hint="${U.esc(hint)}">
    <span class="slide-hint" aria-hidden="true">${U.esc(hint)}</span><span class="slide-end" aria-hidden="true">${U.icon('lock')}</span>
    <button type="submit" class="slide-knob" aria-label="${U.esc(label)}" title="Slide, or press Enter">${U.icon('chevronRight')}</button></div>`;
  ui.wireSlide = (form) => {
    const track = form.querySelector('[data-slide]'), knob = track.querySelector('.slide-knob'), hint = track.querySelector('.slide-hint');
    let from = null, x = 0, dragged = false, isBusy = false;
    const max = () => track.clientWidth - knob.offsetWidth - 8;
    const move = v => { x = Math.max(0, Math.min(max(), v)); track.style.setProperty('--x', x + 'px'); track.style.setProperty('--p', (x / (max() || 1)).toFixed(3)); };
    knob.addEventListener('pointerdown', e => {
      if (isBusy || e.button !== 0) return;
      from = e.clientX - x; dragged = false;
      track.classList.add('drag');
      try { knob.setPointerCapture(e.pointerId); } catch (err) { /* already up */ }
    });
    knob.addEventListener('pointermove', e => { if (from !== null) { move(e.clientX - from); if (x > 4) dragged = true; } });
    const end = () => {
      if (from === null) return;
      from = null;
      track.classList.remove('drag');
      if (max() > 0 && x >= max() * 0.9) { move(max()); if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true })); if (!isBusy) move(0); }
      else { move(0); if (!dragged) { track.classList.remove('nudge'); void track.offsetWidth; track.classList.add('nudge'); } }
    };
    knob.addEventListener('pointerup', end);
    knob.addEventListener('pointercancel', () => { from = null; track.classList.remove('drag'); move(0); });
    // detail > 0: a click made with a pointer. Enter, and Go on a keyboard, arrive with 0 and submit.
    knob.addEventListener('click', e => { if (e.detail > 0) e.preventDefault(); });
    return (on) => {
      isBusy = on;
      track.classList.toggle('done', on);
      knob.disabled = on;
      hint.textContent = on ? 'Checking…' : track.dataset.hint;
      move(on ? max() : 0);
    };
  };

  // ---------- the storage core: a stack of glass slabs, one per type, as tall as its share of the drives ----------
  // slabs: [{ key, size, color, label }], the bottom one first. Turns by itself; drag to turn it by hand.
  ui.storageCore = (host, slabs, { onHover, onPick }) => {
    const total = slabs.reduce((n, s) => n + s.size, 0) || 1, H = 168, MIN = 7;
    const rest = Math.max(0, H - MIN * slabs.length);
    let y = 0;
    host.innerHTML = `<div class="core-turn"><div class="core-spin">${slabs.map(s => {
      const h = MIN + rest * s.size / total, at = y; y += h + 2;
      return `<div class="slab${s.key === 'free' ? ' free' : ''}" data-k="${U.esc(s.key)}" style="--h:${h.toFixed(1)}px;--y:${at.toFixed(1)}px;--c:${s.color}"><i class="t"></i><i class="b"></i><i class="s1"></i><i class="s2"></i><i class="s3"></i><i class="s4"></i></div>`;
    }).join('')}<div class="core-floor"></div></div></div>`;
    const turn = host.querySelector('.core-turn');
    let from = null, angle = 0, moved = false;
    host.onpointerdown = e => { from = e.clientX; moved = false; host.classList.add('held'); try { host.setPointerCapture(e.pointerId); } catch (x) { /* already up */ } };
    host.onpointermove = e => {
      if (from !== null) { const d = e.clientX - from; if (Math.abs(d) > 4) moved = true; turn.style.setProperty('--turn', angle + d * 0.7 + 'deg'); return; }
      const s = e.target.closest('.slab');
      onHover(s ? s.dataset.k : null, e);
    };
    const up = e => { if (from === null) return; angle += (e.clientX - from) * 0.7; from = null; host.classList.remove('held');
      if (!moved) { const hit = doc.elementFromPoint(e.clientX, e.clientY), s = hit && hit.closest('.slab'); if (s) onPick(s.dataset.k); } };
    host.onpointerup = up; host.onpointercancel = up;
    host.onpointerleave = e => onHover(null, e);
  };
})(window);
