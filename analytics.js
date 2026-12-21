'use strict';
(() => {
  const events = new Set([
    'click_try_audit', 'click_member_diff', 'click_pdf_download',
    'click_showcase', 'click_copy_email', 'click_copy_template',
    'click_cgtrader', 'click_github_oss', 'click_contact_email',
    'mesh_check_local_file', 'mesh_check_copy_report'
  ]);
  const members = new Set(['M104', 'M82', 'M106']);
  const ossRepos = new Set(['fastfarm-preflight', 'hydrodyn-check', 'agent-mesh-preflight']);
  const checkStatuses = new Set(['PASS', 'FAIL', 'PARTIAL']);

  // Strict allowlist sanitizer: never transmits filenames, model data, or arbitrary strings.
  const props = (name, data) => {
    if (name === 'click_member_diff' && members.has(data?.member)) return {member: data.member};
    if (name === 'mesh_check_local_file' && checkStatuses.has(data?.status)) return {status: data.status};
    if (name === 'click_github_oss' && ossRepos.has(data?.repo)) return {repo: data.repo};
    if (name === 'click_cgtrader' && typeof data?.sku === 'string' && /^\d{2}$/.test(data.sku)) return {sku: data.sku};
    return {};
  };

  const local = location.protocol === 'file:' || ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  const stub = local && Array.isArray(window.__calverkEvents) ? window.__calverkEvents : null;
  let deliver = stub ? (name, data) => stub.push({name, data}) : () => {};
  window.calverkTrack = (name, data) => {
    if (events.has(name)) deliver(name, props(name, data));
  };

  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    const tagged = event.target.closest?.('[data-analytics]');
    if (link) {
      const href = link.getAttribute('href') || '';
      if (/^https:\/\/www\.cgtrader\.com\//i.test(href)) {
        window.calverkTrack('click_cgtrader', {sku: link.dataset.sku});
        return;
      }
      const ghMatch = href.match(/^https:\/\/github\.com\/calverk\/(fastfarm-preflight|hydrodyn-check|agent-mesh-preflight)(?:\/|$)/i);
      if (ghMatch) {
        window.calverkTrack('click_github_oss', {repo: ghMatch[1].toLowerCase()});
        return;
      }
      if (/^mailto:contact@calverk\.com(?:\?|$)/i.test(href)) {
        window.calverkTrack('click_contact_email');
        return;
      }
    }
    if (tagged) window.calverkTrack(tagged.dataset.analytics);
  }, true);

  // Only the real public site can activate transmission. Local/file tests never load a tracker.
  if (local || location.protocol !== 'https:' || location.hostname !== 'calverk.com') return;
  const {provider, endpoint, websiteId} = ANALYTICS;
  if (provider !== 'umami' || !endpoint || !websiteId) return;
  let scriptUrl;
  try { scriptUrl = new URL(endpoint); } catch { return; }
  if (scriptUrl.protocol !== 'https:' || scriptUrl.username || scriptUrl.password || scriptUrl.search || scriptUrl.hash) return;
  const paths = new Set([
    '/','/index.html',
    '/assets/','/assets/index.html',
    '/mesh-check/','/mesh-check/index.html',
    '/audit.html','/showcase.html','/benchmarks.html','/contact.html',
    '/tools/','/tools/index.html',
    '/pro/','/pro/index.html',
    '/contact/','/contact/index.html'
  ]);
  if (!paths.has(location.pathname)) return;
  // Only fixed page paths and allowlisted business events can enter the analytics payload.
  window.calverkBeforeSend = (type, payload) => {
    if (type !== 'event' || (payload.name && !events.has(payload.name))) return false;
    const clean = {website: websiteId, hostname: 'calverk.com', url: location.pathname};
    if (payload.name) {
      clean.name = payload.name;
      clean.data = props(payload.name, payload.data);
    }
    return clean;
  };
  const queued = [];
  deliver = (name, data) => { if (queued.length < 50) queued.push([name, data]); };
  const script = document.createElement('script');
  script.src = scriptUrl.href;
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  Object.assign(script.dataset, {
    websiteId, domains: 'calverk.com', autoPageview: 'false',
    excludeSearch: 'true', excludeHash: 'true', beforeSend: 'calverkBeforeSend',
    fetchCredentials: 'omit', doNotTrack: 'true'
  });
  script.onload = () => {
    if (typeof window.umami?.track !== 'function') { deliver = () => {}; return; }
    const track = (...args) => {
      try { Promise.resolve(window.umami.track(...args)).catch(() => {}); } catch { /* optional analytics */ }
    };
    deliver = (name, data) => track(name, data);
    track();
    queued.splice(0).forEach(args => deliver(...args));
  };
  script.onerror = () => { queued.length = 0; deliver = () => {}; };
  document.head.append(script);
})();
