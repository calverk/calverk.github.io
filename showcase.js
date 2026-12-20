'use strict';
// The two renderers own separate documents so their WebGL globals never overlap.
(async () => {
  const station = new URLSearchParams(location.search).get('route') === 'OSS';
  const routeSelect = document.querySelector('#route');
  if (station) {
    document.querySelector('link[rel=stylesheet]').href = 'style.css';
    document.body.className = 'B show';
    document.body.replaceChildren(document.querySelector('#oss').content);
  } else {
    routeSelect.disabled = true;
    routeSelect.addEventListener('change', event => {
      if (routeSelect.value !== 'OSS') return;
      event.stopImmediatePropagation();
      location.assign('showcase.html?route=OSS');
    });
    addEventListener('pageshow', event => {
      if (event.persisted && window.bench) routeSelect.value = bench.state().route;
    });
  }
  const scripts = station
    ? ['site-config.js', 'assets/lib/three.js', 'viewer.js', 'assets/lib/ocean.js', 'station.js']
    : ['lib/three.js', 'lib/optics.js', 'manifest.js', 'lib/m11-waterline.js', 'lib/cinematic.js', 'workbench.js']
      .map(file => 'showcase_pdq/' + file);
  await Promise.all(scripts.map(src => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = false;
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(Error('Missing script ' + src));
    document.head.append(script);
  })));
  if (!station) {
    addEventListener('pagehide', event => {
      if (!event.persisted) window.bench?.destroy();
    });
  }
})().catch(error => {
  const message = document.querySelector('#error, #loading');
  message.hidden = false;
  message.textContent = error.message;
  console.error(error);
});
