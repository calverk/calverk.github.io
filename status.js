(()=>{
 const loading=document.querySelector('#loading'),error=document.querySelector('#error'),retry=document.querySelector('#retry'),world=document.querySelector('#world');
 let timer;
 window.viewerStatus=(state,message)=>{
  clearTimeout(timer);
  loading.hidden=state!=='busy';
  error.hidden=retry.hidden=state!=='error';
  if(state==='error')error.textContent=message||'Model unavailable.';
  if(state==='busy'){
   loading.textContent=message||'Loading 3D model…';
   timer=setTimeout(()=>viewerStatus('error','Loading timed out.'),30000);
  }
 };
 retry.onclick=()=>location.reload();
 viewerStatus('busy');
 world.addEventListener('webglcontextlost',()=>viewerStatus('error','Graphics connection lost.'));
 world.addEventListener('keydown',e=>{
  if(['Home','Escape'].includes(e.key)){e.preventDefault();document.querySelector('#reset').click()}
 });
 window.addEventListener('error',e=>{if(e.target instanceof HTMLScriptElement
   ? new URL(e.target.src, location.href).origin === location.origin
   : Boolean(e.message))viewerStatus('error','Viewer unavailable.')},true);
})();
