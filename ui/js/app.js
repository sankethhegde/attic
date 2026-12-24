// Bootstrap and hash router. The URL always reflects where you are, so back/forward and reload work.
(function (root) {
  'use strict';
  // Part of Attic didn't load: boot.js is showing why, with Try again. Don't start half an app over it.
  if (root.AtticBoot && root.AtticBoot.failed()) return;
  const A = root.Attic;
  const { api, ui } = A;
  const app = document.getElementById('app');

  const VIEWS = { dashboard: A.dashboard, files: A.files, photos: A.media, videos: A.media, other: A.media, settings: A.settings,
    devices: A.devices, transfers: A.transfers };

  // Per-tab conveniences (scroll, sort, folder); per browser, not synced between devices.
  const freshTabs = (view) => ({
    files: { view: view || 'list', sort: { key: 'name', dir: 1 }, query: '', lastHash: '#/files' },
    photos: { sort: 'newest', share: '', query: '', group: 'all', folder: null },
    videos: { sort: 'newest', share: '', query: '', group: 'all', folder: null },
    other: { sort: 'newest', share: '', query: '' }
  });
  const state = { session: null, account: null, settings: null, needsSetup: false, needsPairing: false, unpaired: false, tabs: freshTabs(), scroll: {}, cameFromDashboard: false };
  let shellApi = null, ctx = null, token = 0, prevKey = null, loginOpts = null;

  function parse() {
    const h = location.hash.replace(/^#\/?/, '');
    const [p, q] = h.split('?');
    return { segs: p.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (e) { return s; } }), query: Object.fromEntries(new URLSearchParams(q || '')), key: '#/' + p };
  }
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  function replace(hash) { history.replaceState(null, '', hash); route(); }
  const landing = () => state.session.type === 'master' ? '#/dashboard' : '#/files';

  async function signOut() {
    await api.signOut().catch(() => {});
    leaveShell();
    state.session = state.account = null;
    state.tabs = freshTabs(state.settings.filesView);
    state.scroll = {};
    ui.toast('Signed out');
    go('#/login');
  }
  function leaveShell() { if (ctx && ctx.cleanup) ctx.cleanup(); ctx = null; shellApi = null; prevKey = null; }

  async function route() {
    if (root.AtticBoot) root.AtticBoot.started();
    const my = ++token;
    const r = parse();
    const seg = r.segs[0] || '';
    ui.closeMenus();
    document.querySelectorAll('.veil, .lightbox, .chart-tip').forEach(x => x.remove());

    // Phase 2, 2-2: a device the HP doesn't know pairs first; nothing else answers until it has.
    if (state.needsPairing) {
      if (seg !== 'pair') return replace('#/pair');
      leaveShell();
      document.title = 'Pair this device · Attic Hub';
      return A.login.renderPair(app, async () => {
        state.needsPairing = false;
        state.unpaired = false;
        A.background.engine.unmount();
        try { state.needsSetup = await api.needsSetup(); } catch (e) { /* the next screen reports it */ }
        go(state.needsSetup ? '#/setup' : '#/login');
      }, { unpaired: state.unpaired });
    }
    if (seg === 'pair') return replace(state.session ? landing() : '#/login');
    if (state.needsSetup) {
      if (seg !== 'setup') return replace('#/setup');
      leaveShell();
      document.title = 'Set up · Attic Hub';
      return A.login.renderSetup(app, (opts) => { state.needsSetup = false; loginOpts = opts; A.background.engine.unmount(); go('#/login'); });
    }
    // Feedback round 1: the reset link from the email, signed in or not; Forgot password and sign-up from sign-in.
    if (seg === 'reset') {
      leaveShell();
      document.title = 'New password · Attic Hub';
      return A.login.renderReset(app, r.query.token || '', (res) => {
        if (state.session) { state.session = null; state.account = null; } // signed out everywhere by the HP
        loginOpts = { username: res.username, notice: res.message };
        go('#/login');
      });
    }
    if (!state.session && (seg === 'forgot' || seg === 'signup')) {
      leaveShell();
      document.title = (seg === 'forgot' ? 'Forgot password' : 'Create an account') + ' · Attic Hub';
      return seg === 'forgot' ? A.login.renderForgot(app) : A.login.renderSignup(app);
    }
    if (!state.session) {
      if (seg !== 'login') return replace('#/login');
      leaveShell();
      document.title = 'Sign in · Attic Hub';
      const opts = loginOpts; loginOpts = null;
      return A.login.renderLogin(app, (res) => {
        A.background.engine.unmount();
        state.session = res.session; state.account = res.account;
        go(landing());
      }, opts || {});
    }
    if (!seg || seg === 'login' || seg === 'setup') return replace(landing());
    if (!VIEWS[seg] || (seg === 'dashboard' && state.session.type !== 'master')) return replace('#/files');

    if (!shellApi) {
      A.background.engine.unmount();
      shellApi = A.shell.create(app, { state, signOut });
      A.send.watch(); // 3-3: files from File Explorer, and files dropped on the window, open the Send dialog
    }
    // Leaving a view: remember its scroll so returning lands where you were.
    const main = shellApi.main;
    if (prevKey) state.scroll[prevKey] = main.scrollTop;
    state.cameFromDashboard = prevKey === '#/dashboard' && seg === 'dashboard';
    if (ctx && ctx.cleanup) ctx.cleanup();
    prevKey = r.key;

    shellApi.setTab(seg);
    document.title = ({ dashboard: 'Dashboard', files: 'Files', photos: 'Photos', videos: 'Videos', other: 'Other', settings: 'Settings',
      devices: 'Devices', transfers: 'Transfers' }[seg]) + ' · Attic Hub';
    ctx = {
      main, route: r, state, shell: shellApi, shellApi, go, signOut,
      reset: () => { location.hash = '#/setup'; location.reload(); },
      refreshShell: () => { leaveShell(); route(); }
    };
    main.scrollTop = 0;
    const result = await VIEWS[seg].render(ctx);
    if (my !== token) return;
    if (!(result && result.keepScroll)) main.scrollTop = state.scroll[r.key] || 0;
    // Keyboard users land in the new content instead of back at the top of the page.
    if (!document.activeElement || document.activeElement === document.body) main.focus({ preventScroll: true });
  }

  document.addEventListener('keydown', e => { if (ctx && ctx.onKey) ctx.onKey(e); });
  root.addEventListener('resize', () => { if (ctx && ctx.onResize) ctx.onResize(); });

  async function boot() {
    try {
      state.settings = await api.getSettings();
      ui.applyTheme(state.settings.theme);
      state.tabs = freshTabs(state.settings.filesView);
      const p = await api.getPairing();
      state.needsPairing = p.required && !p.paired;
      state.needsSetup = !state.needsPairing && await api.needsSetup();
      if (!state.needsSetup && !state.needsPairing) {
        const s = await api.getSession();
        if (s) { state.session = s.session; state.account = s.account; }
      }
    } catch (e) {
      if (root.AtticBoot) root.AtticBoot.started();
      app.innerHTML = `<div class="page">${ui.errorState(e)}</div>`;
      app.querySelector('#retry').onclick = () => location.reload();
      return;
    }
    root.addEventListener('hashchange', route);
    // Unpaired on the HP while in use: every call now answers NOT_PAIRED, so start again from pairing.
    root.addEventListener('attic:not-paired', () => {
      if (state.needsPairing) return;
      leaveShell();
      state.needsPairing = true;
      state.unpaired = true;
      state.session = state.account = null;
      route();
    });
    route();
  }
  boot();
})(window);
