'use strict';
// The two renderers own separate documents so their WebGL globals never overlap.
(async () => {
  const station = new URLSearchParams(location.search).get('route') === 'OSS';
  const routeSelect = document.querySelector('#route');
  const byId=id=>document.getElementById(id);
  const settings=byId('settings'),panel=byId('panel');
  settings.onclick=()=>{
    panel.hidden=!panel.hidden;
    settings.setAttribute('aria-expanded',!panel.hidden);
  };
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!panel.hidden){settings.click();settings.focus()}
  });
  routeSelect.value=station?'OSS':'A';
  routeSelect.addEventListener('change',e=>{
    viewerStatus('busy');
    if(station||routeSelect.value==='OSS'){
      e.stopImmediatePropagation();
      location.assign('/showcase.html?route='+routeSelect.value);
    } else history.replaceState(null,'','?route='+routeSelect.value);
  });
  addEventListener('pageshow',e=>{
    if(e.persisted){routeSelect.value=station?'OSS':bench.state().route;viewerStatus('ready')}
  });
  if(station){
    byId('steps').replaceChildren(byId('oss').content);
    byId('pdq').remove();
    byId('mode').textContent='500 MW';
  }else{
    routeSelect.disabled=true;
    byId('detail').addEventListener('change',e=>{
      byId('mode').textContent=e.target.selectedOptions[0].text;
      viewerStatus('busy','Updating detail…');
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
  viewerStatus('error',error.message);
});
