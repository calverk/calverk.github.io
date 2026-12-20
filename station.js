'use strict';
startViewer('showcase', ({scene,camera,orbit,renderer,model,gl})=>{
  if(!gl.getExtension('EXT_color_buffer_float'))throw Error('Floating-point color buffers are required.');
  const fx=oceanStudio(THREE,renderer,scene,camera);
  const {parts}=model.parser.json.extras;
  const objects=parts.map(name=>model.scene.getObjectByName(name));
  if(objects.length!==13 || objects.some(o=>!o))throw Error('Incomplete station assembly.');
  const materials=new Set(),depth=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
  model.scene.traverse(m=>{
    if(!m.isMesh)return;
    if(!materials.has(m.material)){fx.coat(m.material);materials.add(m.material)}
    m.customDepthMaterial=depth;m.layers.enable(1);m.receiveShadow=m.castShadow=true;
  });
  orbit.minDistance=9; orbit.maxDistance=560;
  const slider=document.querySelector('input'),buttons=[...document.querySelectorAll('[data-stage]')];
  const station=document.querySelector('#reset');
  let level=0,goal=0,last=0,dirty=true,autoFrame=true;
  const step=(x,k)=>THREE.MathUtils.smoothstep(x,k,k+1);
  function position(){
    // S1 clears roof equipment, S2 opens walls and decks, S3 lifts the topside off the jacket.
    const a=step(level,0),b=step(level,1),lift=14*step(level,2);
    const roof=lift+18*b,top=roof+13*a;
    const offsets={
      Transformers:[0,lift,0],Switchgear:[0,lift+10*b,0],Roof:[0,roof,0],
      Helipad:[0,top,0],RoofPlant:[0,top,0],SouthWall:[0,lift-14*b,19*b],
      NorthWall:[0,lift,-19*b],WestWall:[-19*b,lift,0],EastWall:[19*b,lift-11*b,0]
    };
    for(const o of objects)o.position.set(...(offsets[o.name]||[0,0,0]));
    if(autoFrame){
      orbit.target.set(0,20+6*level+4*b,0);
      const narrow=camera.aspect<1 ? Math.max(1.1,(.99+.11*a)/camera.aspect) : 1;
      camera.position.copy(vec(57,22,105).multiplyScalar((1+.195*level)*narrow)).add(orbit.target);
      orbit.update();
    }
    renderer.shadowMap.needsUpdate=true;
    dirty=true;
  }
  function select(stage){
    document.querySelector('#explode').textContent=stage?'Assemble':'Separate';
    goal=stage; autoFrame=true;
    slider.value=stage;
    slider.setAttribute('aria-valuetext',buttons[stage].textContent);
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',stage===i));
    if(reduced.matches){level=goal;position()}
  }
  buttons.forEach((button,i)=>button.onclick=()=>select(i));
  slider.oninput=()=>select(+slider.value);
  function reset(){
    select(0);level=0;
    position();
  }
  station.onclick=reset; document.querySelector('#explode').onclick=()=>select(goal?0:3);
  orbit.addEventListener('start',()=>autoFrame=false);
  orbit.addEventListener('change',()=>dirty=true);
  select(0);
  return {reset,resize(){fx.resize(canvas.width,canvas.height);autoFrame=true;position()},
    draw(time){
      if(goal!==level){
        const delta=Math.min(80,time-last)*.0016;
        level+=Math.sign(goal-level)*Math.min(Math.abs(goal-level),delta);
        if(Math.abs(level-goal)<1e-5)level=goal;
        position();
      }
      last=time;
      if(reduced.matches&&!dirty)return;
      fx.render(reduced.matches?2.4:time*.001,false,orbit.target,dirty,false,0);
      if(dirty){
        canvas.dataset.eye=camera.position.toArray().join(',');
        canvas.dataset.stage=String(level);
        canvas.dataset.offsets=JSON.stringify(objects.map(o=>o.position.toArray()));
      }
      dirty=false;
    }
  };
}).catch(showError);
