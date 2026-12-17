/* Anonymous action counters. Never read field values, names, text or full URLs. */
(() => {
  if (window.__veeGrowthTracker) return;
  window.__veeGrowthTracker = true;
  const script = document.currentScript;
  const prefix = script?.dataset.prefix || '';
  // Matches the navigation tag: a page family with its own endpoint and identity (Alenu's /miluim*).
  const scope = /^[a-z0-9-]{1,32}$/.test(script?.dataset.scope || '') ? script.dataset.scope : '';
  const endpoint = /^\/\.well-known\/vee-growth-signal(?:-[a-z0-9-]{1,32})?$/.test(script?.dataset.endpoint || '')
    ? script.dataset.endpoint : `${prefix}/.well-known/vee-growth-signal`;
  const externalHost = host => host !== location.hostname &&
    !(location.hostname === 'bestpresent.gift' && /(^|\.)bestpresent\.gift\.?$/i.test(host));
  const portfolio = /^(www\.)?lawebs\.co\.il$/.test(location.hostname) && !prefix;
  // Native collectors share this host-wide flag; the monitor also drops flagged requests server-side.
  const internalParam = new URLSearchParams(location.search).get('monitor_internal');
  if (internalParam === '1' || internalParam === '0') {
    document.cookie = `monitor_internal=${internalParam}; Path=/; Max-Age=${internalParam === '1' ? 31536000 : 0}; Secure; SameSite=Lax`;
  }
  if (document.cookie.split(';').some(c => c.trim() === 'monitor_internal=1')) return;
  const liveSites = { koral: 'https://lawebs.co.il/koralevents', miryam: 'https://miryamzelig.co.il', pinhas: 'https://pinhasratzon.co.il', reuven: 'https://www.dfusreuven.co.il', sos: 'https://sosbaderech.co.il', seder: 'https://lawebs.co.il/seder', pdf: 'https://lawebs.co.il/pdf-studio', pizza: 'https://lawebs.co.il/PizzaManager' };
  const projects = new Set(['koral', 'miryam', 'pinhas', 'reuven', 'sos', 'seder', 'pdf', 'pizza']);
  const projectAt = path => { const name = path.match(/^\/work\/([^/]+)\/?$/)?.[1]; return projects.has(name) ? name : ''; };
  const placementAt = el => el?.closest('.wa-float') ? 'floating' : el?.closest('header') ? 'header' : el?.closest('footer') ? 'footer' : el?.closest('#contact') ? 'contact' : el?.closest('.hero') ? 'hero' : 'content';
  const storageKey = `vee.growth:${scope || prefix || '/'}`;
  const random = () => crypto.randomUUID();
  // Read only the installed collector's anonymous ID. Never infer identity from IP or timing.
  function navigationSession() {
    const shared = window.__monitorNavigationIdentity?.();
    if (shared?.session) return shared.session;
    const native = prefix === '/seder' ? 'seder' : prefix === '/pdf-studio' ? 'pdf-studio'
      : prefix === '/OnYourWay' ? 'on-your-way' : /miryamzelig/.test(location.hostname) ? 'miryam'
      : /sosbaderech/.test(location.hostname) ? 'sos' : /vee-app/.test(location.hostname) && !prefix ? 'vee' : '';
    if (!native) return '';
    try {
      const raw = sessionStorage.getItem(`${native}.monitor.session`);
      const value = raw?.startsWith('{') ? JSON.parse(raw)?.id : raw;
      return /^[A-Za-z0-9_-]{16,96}$/.test(value || '') ? value : '';
    } catch { return ''; }
  }
  const safeTag = value => /^[\p{L}\p{N}_. -]{1,80}$/u.test(value || '') ? value : '';
  let session, visitor, attribution;
  try {
    const previous = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    session = previous?.expires > Date.now() ? previous.session : random();
    visitor = session;
    const query = new URLSearchParams(location.search);
    attribution = previous?.session === session ? previous.attribution : null;
    // An explicitly tagged new arrival replaces the session's source, even in the same tab.
    if (!attribution || safeTag(query.get('utm_source'))) {
      let referrer = '';
      try { const ref = new URL(document.referrer); if (externalHost(ref.hostname)) referrer = ref.hostname; } catch { /* no referrer */ }
      const tagged = safeTag(query.get('utm_source'));
      attribution = { source: tagged || safeTag(referrer),
        medium: safeTag(query.get('utm_medium')), campaign: safeTag(query.get('utm_campaign')),
        content: safeTag(query.get('utm_content')), evidence: tagged ? 'tagged' : referrer ? 'referrer' : 'unknown' };
    }
    sessionStorage.setItem(storageKey, JSON.stringify({ session, attribution, expires: Date.now() + 30 * 60000 }));
  } catch {
    session = visitor = random();
    const query = new URLSearchParams(location.search);
    let host = ''; try { const ref = new URL(document.referrer); if(externalHost(ref.hostname))host=ref.hostname; } catch { /* no referrer */ }
    const source = safeTag(query.get('utm_source'));
    attribution = { source: source || safeTag(host), medium: safeTag(query.get('utm_medium')), campaign: safeTag(query.get('utm_campaign')),
      content: safeTag(query.get('utm_content')), evidence: source ? 'tagged' : host ? 'referrer' : 'unknown' };
  }
  // Only allow-listed attribution, never full URLs, form fields or visitor identity.
  let first = attribution, latest = attribution;
  const firstKey = `${storageKey}:arrival`;
  try {
    const saved = JSON.parse(localStorage.getItem(firstKey) || 'null');
    if (saved?.expires > Date.now()) { first = saved.first; latest = saved.latest; }
    if (attribution.source || !latest) latest = attribution;
    localStorage.setItem(firstKey, JSON.stringify({ first, latest, expires: saved?.expires > Date.now() ? saved.expires : Date.now() + 90 * 86400000 }));
  } catch { /* storage unavailable: current visit only */ }
  window.__monitorAttribution = () => ({ first, latest, current: attribution, navigation_session_id: navigationSession() });
  // Core Web Vitals, once per page load, whichever monitor script runs first. Numbers only.
  if (!window.__veeVitals && 'PerformanceObserver' in window && !document.cookie.split(';').some(c => c.trim() === 'monitor_internal=1')) {
    window.__veeVitals = true;
    const vitals = { lcp: null, inp: null, cls: 0, ttfb: null };
    const watch = (type, handle, options = {}) => { try { new PerformanceObserver(list => list.getEntries().forEach(handle)).observe({ type, buffered: true, ...options }); } catch { /* unsupported */ } };
    watch('largest-contentful-paint', entry => { vitals.lcp = entry.startTime; });
    watch('event', entry => { if (entry.interactionId) vitals.inp = Math.max(vitals.inp || 0, entry.duration); }, { durationThreshold: 40 });
    let windowValue = 0, windowStart = 0, windowLast = 0;
    watch('layout-shift', entry => {
      if (entry.hadRecentInput) return;
      if (entry.startTime - windowLast > 1000 || entry.startTime - windowStart > 5000) { windowValue = 0; windowStart = entry.startTime; }
      windowValue += entry.value; windowLast = entry.startTime; vitals.cls = Math.max(vitals.cls, windowValue);
    });
    try { vitals.ttfb = performance.getEntriesByType('navigation')[0]?.responseStart || null; } catch { /* unsupported */ }
    let sent = false;
    const flush = () => {
      if (sent || document.visibilityState !== 'hidden' || vitals.lcp == null) return;
      sent = true;
      const width = innerWidth;
      fetch(endpoint, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'vitals', event_id: crypto.randomUUID(), path: location.pathname, lcp: vitals.lcp, inp: vitals.inp,
          cls: Math.round(vitals.cls * 1000) / 1000, ttfb: vitals.ttfb, viewport_class: width < 768 ? 'mobile' : width < 1100 ? 'tablet' : 'desktop',
          webdriver: navigator.webdriver === true }) }).catch(() => {});
    };
    addEventListener('visibilitychange', flush);
    addEventListener('pagehide', () => { if (document.visibilityState !== 'hidden') return; flush(); });
  }
  // First real interaction on this page: lets visits from hosting networks (VPNs, offices) count.
  const interactionEvents = ['pointerdown', 'keydown', 'touchstart', 'wheel'];
  let lastInteraction = 0;
  const interacted = (event) => {
    if (!event.isTrusted || document.visibilityState !== 'visible') return;
    if (Date.now() - lastInteraction < 60000) return;
    lastInteraction = Date.now();
    if (document.cookie.split(';').some(c => c.trim() === 'monitor_internal=1')) return;
    fetch(endpoint, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'interaction', scope: 'growth', event_id: crypto.randomUUID(), session_id: session, webdriver: navigator.webdriver === true }) }).catch(() => {});
    const navigation = navigationSession();
    if (navigation) fetch(endpoint, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'interaction', event_id: crypto.randomUUID(), session_id: navigation, webdriver: navigator.webdriver === true }) }).catch(() => {});
  };
  interactionEvents.forEach(type => addEventListener(type, interacted, { capture: true, passive: true }));
  const started = new WeakSet();
  const last = new Map();
  const validPath = () => (!prefix || location.pathname === prefix || location.pathname.startsWith(prefix + '/'))
    && !/(?:^|\/)(?:admin|login|dashboard|account|checkout)(?:\/|$)/i.test(location.pathname);
  function send(type, label = '', element = null, project = '') {
    if (!validPath()) return;
    if (document.cookie.split(';').some(c => c.trim() === 'monitor_internal=1')) return;
    const placement = portfolio ? placementAt(element) : '';
    const signature = `${type}:${label}:${location.pathname}:${placement}:${project}`;
    if (Date.now() - (last.get(signature) || 0) < 1000) return;
    last.set(signature, Date.now());
    fetch(endpoint, { method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        kind: 'growth', event_id: random(), visitor_id: visitor, session_id: session, navigation_session_id: navigationSession(),
        path: location.pathname, event_type: type, label, ...attribution,
        placement, project: portfolio ? project || projectAt(location.pathname) : '',
        device: innerWidth < 768 ? 'mobile' : innerWidth < 1100 ? 'tablet' : 'desktop', webdriver: navigator.webdriver === true
      }) }).catch(() => {});
  }
  function contactForm(element) {
    const form = element?.closest?.('form');
    if (!form || form.querySelector('input[type="password"]')) return null;
    return form.querySelector('input[type="tel"],input[type="email"],textarea') ? form : null;
  }
  document.addEventListener('focusin', event => {
    const form = contactForm(event.target);
    if (form && !started.has(form)) { started.add(form); send('form_start', 'form'); }
  }, true);
  document.addEventListener('submit', event => { if (contactForm(event.target)) send('form_submit', 'form'); }, true);
  document.addEventListener('invalid', event => { if (contactForm(event.target)) send('form_error', 'form'); }, true);
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (/^tel:/i.test(href)) send('contact_click', 'phone', link);
    else if (/^mailto:/i.test(href)) send('contact_click', 'email', link);
    else if (/^(?:https?:\/\/)?(?:wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\//i.test(href)) send('contact_click', 'whatsapp', link);
    else if (portfolio) {
      try {
        const url = new URL(href, location.href);
        if (url.origin === location.origin && projectAt(url.pathname)) send('project_open', 'link', link, projectAt(url.pathname));
        else if ((url.origin + url.pathname).replace(/\/$/, '').toLowerCase() === liveSites[projectAt(location.pathname)]?.toLowerCase()) send('outbound_click', 'link', link);
      } catch { /* not a navigation URL */ }
    }
  }, true);
  // An app may explicitly report a visible success, but this never verifies a lead.
  addEventListener('vee:form-success', () => send('form_success_observed', 'form'));
  if (!scope && !prefix && location.hostname === 'alenu.co.il') {
    const start = () => {
      const action = label => send('alenu_journey', label);
      const landing = /^\/(?:index\.html)?$/.test(location.pathname);
      const intake = /^\/start(?:\.html)?\/?$/.test(location.pathname);
      if (!landing && !intake) return;
      const scrolled = () => {
        if (scrollY <= 0) return;
        action('page-scroll');
        removeEventListener('scroll', scrolled);
      };
      addEventListener('scroll', scrolled, { passive: true });
      if (landing) {
        action('landing-open');
        const sections = ['hero', 'ours', 'form', 'accounts', 'updates', 'price', 'faq', 'about', 'closing'];
        if ('IntersectionObserver' in window) {
          const observer = new IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
              if (!isIntersecting) continue;
              action('section-' + target.id);
              observer.unobserve(target);
            }
          }, { rootMargin: '0px 0px -25% 0px' });
          for (const id of sections) {
            const section = document.getElementById(id);
            if (section) observer.observe(section);
          }
        }
        document.addEventListener('click', event => {
          if (!event.isTrusted) return;
          const target = event.target;
          if (target.closest?.('a[href="/start"]')) {
            const place = target.closest('#sticky, header, #hero, #price, #closing');
            if (place) action('start-' + (place.tagName === 'HEADER' ? 'header' : place.id));
          }
          if (target.closest?.('a[href="#form"]')) action('nav-how');
          if (target.closest?.('a[href="#price"]')) action('nav-price');
          if (target.closest?.('a[href="/miluim"]')) action('nav-miluim');
          if (target.closest?.('#faq summary')) action('faq-toggle');
          if (target.closest?.('#formToggle')) action('video-toggle');
        }, true);
      }
      if (!intake) return;
      const selection = document.getElementById('selectionStep');
      const details = document.getElementById('detailsStep');
      const handoff = document.getElementById('handoff');
      const form = document.getElementById('requestForm');
      if (!selection || !details || !handoff || !form) return;
      const fields = { fName: 'name', fPhone: 'phone', fCity: 'city' };
      const buttons = { nextStep: 'next-details', editSelection: 'back-selection', editDetails: 'back-details', copyMessage: 'copy-message' };
      const states = { sending: 'crm-sending', sent: 'crm-received', wa: 'crm-unconfirmed' };
      let stage;
      const reflectStep = () => {
        const current = !handoff.hidden ? states[handoff.dataset.state] : !details.hidden ? 'details-open' : !selection.hidden ? 'selection-open' : '';
        if (!current || current === stage) return;
        stage = current;
        action(current);
      };
      const steps = new MutationObserver(reflectStep);
      for (const section of [selection, details, handoff]) {
        steps.observe(section, { attributes: true, attributeFilter: ['hidden', 'data-state'] });
      }
      reflectStep();
      const edited = new Set();
      form.addEventListener('input', event => {
        const field = fields[event.target.id];
        if (!event.isTrusted || !field || edited.has(field)) return;
        edited.add(field);
        action('edit-' + field);
      });
      document.addEventListener('change', event => {
        if (!event.isTrusted) return;
        const control = event.target;
        const account = control.closest?.('.utility-choice')?.dataset.u;
        if (['elec', 'water', 'arnona', 'gas'].includes(account)) action('account-' + account);
        if (control.matches?.('[data-bind="address"]')) action('change-address');
        if (control.matches?.('[data-role]')) action('change-role');
        if (control.matches?.('[data-direction]')) action('change-direction');
      });
      document.addEventListener('click', event => {
        if (!event.isTrusted) return;
        const button = event.target.closest?.('button[id]');
        const label = button && buttons[button.id];
        if (typeof label === 'string') action(label);
        if (event.target.closest?.('.flow-addon summary')) action('address-toggle');
      }, true);
      // Read validation state after the form's own submit handler has run.
      document.addEventListener('submit', event => {
        if (event.target !== form) return;
        const invalid = [...form.querySelectorAll('input[aria-invalid="true"]')].map(input => fields[input.id]).filter(Boolean);
        if (invalid.length) {
          send('form_error', 'form');
          invalid.forEach(field => action('invalid-' + field));
        }
      });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
  let path = '';
  function navigation() { if (path !== location.pathname) { path = location.pathname; send('page_view'); } }
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function (...args) { const result = original.apply(this, args); queueMicrotask(navigation); return result; };
  }
  addEventListener('popstate', navigation);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', navigation, { once: true });
  else navigation();
})();
