'use strict';
startViewer('audit', ({scene, camera, orbit, renderer, model}) => {
  const touch = matchMedia('(pointer: coarse), (max-width: 760px)');
  const toggle = document.querySelector('#orbit-toggle');
  function setOrbit(active) {
    toggle.hidden = !touch.matches;
    toggle.setAttribute('aria-pressed', String(active));
    toggle.textContent = active ? 'Done orbiting' : 'Tap to orbit';
    orbit.enabled = !touch.matches || active;
    canvas.style.touchAction = orbit.enabled ? 'none' : 'pan-y';
  }
  toggle.onclick = () => setOrbit(!orbit.enabled);
  touch.addEventListener('change', () => setOrbit(false));
  canvas.addEventListener('pointercancel', () => { down = null; });
  setOrbit(false);
  const members = new Map(), changes = [...document.querySelectorAll('[data-member]')];
  const colors = new Map([[104,0x1658cc],[82,0xff8300],[106,0x009478]]);
  model.scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    const id = mesh.userData.member_id;
    if (!id || members.has(id)) throw Error('OC4 member register mismatch.');
    members.set(id,mesh);
    mesh.material = new THREE.MeshStandardMaterial({color:colors.get(id)??0xabbcc9, metalness:.18,roughness:.42, side:THREE.DoubleSide});
    mesh.castShadow = mesh.receiveShadow = true;
  });
  if (members.size!==112) throw Error('Incomplete OC4 model.');
  // Preserve the public GLB. Apply the three illustrative Rev B changes in memory.
  for (const [id, diameter] of [[104,1.4],[82,.9]]) {
    const mesh=members.get(id), ratio=diameter/mesh.userData.d1_m;
    mesh.scale.x = mesh.scale.z = ratio;
  }
  const pile = members.get(106);
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(1.17,1.17,2,64),pile.material.clone());
  pile.material.color.setHex(0xabbcc9);
  sleeve.position.y=2;
  sleeve.castShadow = true;
  sleeve.userData.member_id=106;
  pile.add(sleeve);
  model.scene.updateMatrixWorld(true);
  const center = id => new THREE.Box3().setFromObject(members.get(id)).getCenter(vec());
  const sky = new THREE.HemisphereLight(0xf4faff,0xbbcddd,1.7);
  const sun = new THREE.DirectionalLight(0xfffaf2,2.7);
  sun.position.set(-29,68,40);
  sun.castShadow=true;
  sun.shadow.mapSize.set(2048,2048);
  Object.assign(sun.shadow.camera,{left:-46,right:46,top:46,bottom:-46,near:.2,far:170});
  sun.shadow.normalBias=.025;
  const rim = new THREE.DirectionalLight(0xb6e4ff,2.4);
  rim.position.set(6,8,-7);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(240,240),new THREE.ShadowMaterial({opacity:.085}));
  floor.rotation.x=-Math.PI/2; floor.position.y=-50.01; floor.receiveShadow=true;
  scene.add(sky,sun,rim,floor);
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate=false;
  renderer.shadowMap.needsUpdate=true;
  orbit.minDistance=4; orbit.maxDistance=310;
  let flight=null, selected=null, dirty=true;
  function go(id, instant=false) {
    if (id && id!==selected && colors.has(id) && !instant) window.calverkTrack?.('click_member_diff',{member:'M'+id});
    selected=id; sleeve.material.emissive.setHex(id===106?0x155d47:0);
    const target=id ? center(id) : vec(0,-9,0);
    const distance=id ? (id===82?36:24) : 132;
    const direction=vec(1.12,id ? .59 : 1.4,1.8).normalize();
    const eye=direction.multiplyScalar(distance*Math.max(1,.69/camera.aspect)).add(target);
    for(const [key,mesh] of members) {
      mesh.material.emissive.setHex(key===id ? (colors.has(key)?0x242424:0x1658cc):0);
    }
    for(const button of changes) {
      const active=Number(button.dataset.member)===id;
      button.setAttribute('aria-pressed',active);
      button.title=active?'Clear selection':'Focus member';
    }
    canvas.dataset.member=id||'';
    flight={time:performance.now(), from:camera.position.clone(), focus:orbit.target.clone(),eye,target};
    canvas.dataset.moving='true';
    if(instant || reduced.matches) move(1);
  }
  function move(t){
    const k=t*t*(3-2*t);
    camera.position.lerpVectors(flight.from,flight.eye,k);
    orbit.target.lerpVectors(flight.focus,flight.target,k);
    orbit.update(); dirty=true;
    if(t===1){flight=null;canvas.dataset.moving='false'}
  }
  orbit.addEventListener('start',()=>{flight=null; canvas.dataset.moving='false'});
  orbit.addEventListener('change',()=>{dirty=true});
  for(const button of changes)button.onclick=()=>{
    const id=Number(button.dataset.member);
    go(selected===id ? null : id);
  };
  const ray=new THREE.Raycaster();
  let down;
  canvas.addEventListener('pointerdown', e=>{down=e.isPrimary?[e.clientX,e.clientY]:null});
  canvas.addEventListener('pointerup', e=>{
    if(!down || Math.hypot(e.clientX-down[0],e.clientY-down[1])>5) return;
    const r=canvas.getBoundingClientRect();
    ray.setFromCamera({x:2*(e.clientX-r.left)/r.width-1,y:1-2*(e.clientY-r.top)/r.height},camera);
    const hit=ray.intersectObject(model.scene,true)[0];
    const id=hit?.object.userData.member_id;
    go(!id||id===selected?null:id);
    down=null;
  });
  canvas.dataset.members=members.size;
  return {
    resize:()=>go(selected,true), reset:()=>go(null),
    draw(now){
      if(flight) move(THREE.MathUtils.clamp((now-flight.time)/680,0,1));
      if(!dirty)return;
      renderer.render(scene,camera);
      canvas.dataset.eye=camera.position.toArray().join(',');
      canvas.dataset.focus=orbit.target.toArray().join(',');
      dirty=false;
    }
  };
}).catch(showError);
