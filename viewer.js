'use strict';
const canvas = document.querySelector('#world');
const vec = (...values) => new THREE.Vector3(...values);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
function showError(error) {
  const message = document.querySelector('#error');
  viewerStatus('error');
  message.textContent = 'Viewer unavailable. ' + error.message;
  canvas.dataset.state = 'error';
}
async function readModel(path) {
  let bytes;
  if (location.protocol === 'file:') {
    // Chromium denies file: fetches. Load the byte-identical local wrapper on disk only.
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = path.replace(/\.glb$/, '.js');
      script.onload = resolve;
      script.onerror = () => reject(new Error('Local model file missing.'));
      document.head.append(script);
    });
    bytes = Uint8Array.from(atob(window.localModel), c => c.charCodeAt(0)).buffer;
    delete window.localModel;
  } else {
    const url = new URL(path, location.href);
    if (url.origin !== location.origin) throw Error('Local models only.');
    const response = await fetch(url, {redirect:'error'});
    if (!response.ok) throw Error('Model request failed.');
    bytes = await response.arrayBuffer();
  }
  return new Loader.GLTFLoader().parseAsync(bytes, '');
}
async function startViewer(type, prepare) {
  const options = {alpha:true, antialias:true, powerPreference:'high-performance', preserveDrawingBuffer:true};
  const gl = canvas.getContext('webgl2', options);
  if (!gl) throw Error('WebGL 2 is required.');
  const renderer = new THREE.WebGLRenderer({canvas, context:gl, ...options});
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, .14, 4000);
  const orbit = new Controls.OrbitControls(camera, canvas);
  orbit.enablePan = false;
  const model = await readModel(MODELS[type]);
  scene.add(model.scene);
  const view = prepare({scene, camera, orbit, renderer, model, gl});
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    camera.aspect = w/h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, type==='audit'?2:1.5));
    renderer.setSize(w,h,false);
    view.resize();
  }
  resize();
  new ResizeObserver(resize).observe(canvas.parentElement);
  const reset = () => view.reset();
  document.querySelector('#reset').onclick=canvas.ondblclick = reset;
  canvas.onkeydown = e => { if (e.key === 'Escape' || e.key === 'Home') reset() };
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    showError(Error('Graphics context lost. Reload this page.'));
  });
  function frame(time) {
    if (canvas.dataset.state==='error') return;
    try {
      view.draw(time);
      if (!canvas.dataset.state) {canvas.dataset.state = 'ready';viewerStatus('ready')}
      requestAnimationFrame(frame);
    } catch (error) { showError(error) }
  }
  requestAnimationFrame(frame);
}
