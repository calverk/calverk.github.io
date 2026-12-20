'use strict';
const $=id=>document.getElementById(id), T=THREE, V=(...p)=>new T.Vector3(...p);
const params=new URLSearchParams(location.search),clean=params.get('clean')==='1';
const still=matchMedia('(prefers-reduced-motion: reduce)');
const assetRoot=new URL('assets/',document.currentScript.src);
const pending=new Map(),pool=new Map();
window.CalverkAsset=(key,data)=>pending.get(key)(data);
async function moduleGLB(key,revision){
 if(pool.has(key))return pool.get(key);
 if(!/^[ABD][012]M\d\d[AB]?$/.test(key))throw Error('Unknown part');
 const data=await new Promise((resolve,reject)=>{
   pending.set(key,resolve);
   const script=document.createElement('script');
   script.src=new URL(key+'.js?v='+revision,assetRoot);script.onerror=()=>{pending.delete(key);script.remove();reject(Error('Missing '+key))};
   script.onload=()=>{pending.delete(key);script.remove()};document.head.append(script);
 });
 const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
 const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
 const buffer=await new Response(stream).arrayBuffer();
 const group=(await new Loader.GLTFLoader().parseAsync(buffer,'')).scene;
 if(dead){group.traverse(o=>{o.geometry?.dispose();o.material?.dispose()});return null}
 let triangles=0;
 group.traverse(o=>{
  if(!o.isMesh)return;
  if(!o.geometry.attributes._finish)throw Error('Missing PBR channels');
  const slot=new Uint8Array(o.geometry.attributes.position.count);
  if(key[0]==='A'&&key.endsWith('M13'))slot.fill(1);
  o.geometry.setAttribute('_tower',new T.BufferAttribute(slot,1));
  if(!o.geometry.attributes._ao){
   if(key[0]==='A')throw Error('PDQ requires baked AO '+key);
   const count=o.geometry.attributes.position.count;
   o.geometry.setAttribute('_ao',new T.BufferAttribute(new Uint8Array(count).fill(255),1,true));
  }
  triangles+=o.geometry.index.count/3;
  o.material.dispose();o.castShadow=o.receiveShadow=true;o.customDepthMaterial=key.endsWith('M13')?towerDepth:depth;
  o.material=coat;
 });
 group.userData.triangles=triangles;
 pool.set(key,group);return group;
}
const canvas=$('world'),gl=canvas.getContext('webgl2',{alpha:false,powerPreference:'high-performance'});
if(!gl||!gl.getExtension('EXT_color_buffer_float'))throw Error('WebGL2 floating point buffers required');
const renderer=new T.WebGLRenderer({canvas,context:gl}),scene=new T.Scene(),camera=new T.PerspectiveCamera(37,1,.5,6200);
const controls=new Controls.OrbitControls(camera,canvas);
Object.assign(controls,{enableDamping:true,dampingFactor:.14,minDistance:1.2,maxDistance:850,maxPolarAngle:Math.PI*.499});
const climate={hour:17.34,weather:'clear'},overlayGroup=new T.Group();
scene.add(overlayGroup);
const rt={scene,camera,renderer,controls,overlayGroup,accelerated:true,getEnvironment:()=>env,listEntities:f=>entities.filter(f),getEntity:id=>entities.find(e=>e.uid===id)};
const draw=renderer.render.bind(renderer),depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking});
const sky=Optics.skySystem(renderer,scene);
Object.assign(sky.uniforms,{dive:{value:0},inspection:{value:0},seaTint:{value:V(1,1,1)}});
const light=Optics.rig({...rt,packageData:null},sky,depth),sea=Optics.water(rt,sky,draw,depth),post=Optics.createPost(renderer,draw,sky,rt,climate),probe=Optics.marineProbe(renderer);
renderer.info.autoReset=false;
Object.assign(renderer.shadowMap,{enabled:true,type:T.PCFSoftShadowMap,autoUpdate:false,needsUpdate:true});
let sun;
scene.traverse(o=>{if(o.isDirectionalLight)sun=o});
sun.target.position.set(0,30,0);
Object.assign(sun.shadow.camera,{left:-62,right:62,bottom:-62,top:62});
sun.shadow.camera.updateProjectionMatrix();
const coat=new T.MeshStandardMaterial({vertexColors:true,metalness:1,roughness:1,envMapIntensity:1.22,side:T.FrontSide});
coat.onBeforeCompile=Film.coat;
const fire=Film.torch(scene),towerDepth=depth.clone();towerDepth.onBeforeCompile=Film.shadow;
// Complementary coverage masks keep the depth and reflection passes opaque.
const transition={value:1},fading=[];
function fadeMaterial(incoming){
 const mat=coat.clone();mat.side=T.FrontSide;
 mat.customProgramCacheKey=()=>incoming?'dither-in':'dither-out';
 mat.onBeforeCompile=s=>{
  coat.onBeforeCompile(s);
  s.uniforms.blendStep=transition;
  s.fragmentShader='uniform float blendStep;\n'+s.fragmentShader.replace('void main() {',
   'void main() { float mask=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584)))); if(mask '+(incoming?'>=':'<')+' blendStep) discard;');
 };
 return mat;
}
const incoming=fadeMaterial(true),outgoing=fadeMaterial(false);
function finishFade(){
 for(const g of fading)scene.remove(g);
 fading.length=0;
 for(const g of Object.values(parts))g.traverse(m=>{if(m.isMesh)m.material=coat});
 transition.value=1;
}
const lampMaterial=new T.MeshBasicMaterial({color:new T.Color(20,7.2,1.7)}),bulb=new T.SphereGeometry(.115,8,6);
const lamps=new T.Group();scene.add(lamps);
let route,env,entities=[],parts={},rotors=[],cranes=[],lod=-1,loading=false,level=0,target=0,auto=true,angle=0,craneMotion=false,dead=false,raf,measure=null;
let levels={},distances={},desiredRoute,statsFPS=0,blocked=false;
const box=new T.Box3();
const names={M01:'Jacket',M02:'Deck truss',M03:'Compression',M04:'Living quarters',M05:'Helideck',M06:'Flare boom',M08:'Crane',M09:'Lifeboat',M10:'Wellheads',M07:'Derrick',M11:'Conductors',M12:'Gas turbines',M13:'Process towers',M14:'Pipe rack + mast',M15:'Deck cargo'};
const tagOrder=['M08','M03','M06','M10','M01','M05','M04','M09','M02','M07','M11','M12','M13','M14','M15'];
const lines=document.createElementNS('http://www.w3.org/2000/svg','svg');lines.setAttribute('width','100%');lines.setAttribute('height','100%');$('labels').append(lines);
const labels=tagOrder.map(id=>{
 let el=document.createElement('div');el.className='pin';el.innerHTML='<b>'+id+'</b><span> '+names[id]+'</span>';$('labels').append(el);
 // Both strokes inherit from their parent. One set of coordinates drives the pair.
 const line=document.createElementNS(lines.namespaceURI,'line');
 line.id='leader-'+id;
 const ink=document.createElementNS(lines.namespaceURI,'use');
 ink.setAttribute('href','#'+line.id);lines.append(line,ink);
 return {id,el,line};
});
function updateLabels(){
 $('labels').hidden=level<.08||clean;
 if($('labels').hidden)return;
 const pdq=route==='A',sides=[[],[]];
 $('labels').classList.toggle('pdq',pdq);
 labels.forEach(({id,el,line},j)=>{
   const tag=parts[id]?id:id+'A',g=parts[tag];
   el.hidden=!g;line.style.display=g?'':'none';
   if(!g)return;
   const b=assembly.routes[route].parts[tag].lod[levels[tag]].bounds;
   const c=V(...b[0]).lerp(V(...b[1]),.5);
   // Land on the exposed deck corner and the west end of the cooler bank.
   if(id==='M02')c.set(route!=='D'?20:9,route!=='D'?-11:-7,22);
   if(id==='M03')c.set(route!=='D'?-9.4:-8,route!=='D'?1:-5,route!=='D'?44:42);
   if(pdq){
    const anchor={M11:[-26,-7,9],M14:[-20,-11,49],M12:[-10,-10,44],M08:[-14,9,42],
                  M10:[-26,-4,23],M13:[12,-11.8,30],M15:[20,-10,36],M09:[28,8,23]};
    if(anchor[id])c.set(...anchor[id]);
   }
   const pos=V(c.x,id==='M01'?9:c.z,-c.y).add(g.position).project(camera);
   const x=(pos.x+1)*canvas.clientWidth/2,y=(1-pos.y)*canvas.clientHeight/2;
   if(pdq){
    const side=['M01','M06','M07','M08','M10','M11','M12','M14'].includes(id)?0:1;
    sides[side].push({el,line,x,y});return;
   }
   const left=j<5,narrow=canvas.clientWidth<780;
   const px=left?(narrow&&j>=2?[12,12,12,43,99][j]:12):canvas.clientWidth-el.offsetWidth-12;
   const row=j%5;
   const py=canvas.clientWidth<780?(row<2?50+row*50:canvas.clientHeight-178+(row-2)*50)
       :canvas.clientHeight*[.14,.235,.47,.675,.825,.165,.34,.585,.76][j];
   el.style.left=px+'px';el.style.top=py+'px';
   for(const [k,v] of Object.entries({x1:left?px+el.offsetWidth*(narrow&&j===2?.58:1):px,y1:narrow&&j===2?py:py+14,x2:x,y2:y}))line.setAttribute(k,v);
 });
 // Distribute the two rails in projected order as the user orbits.
 sides.forEach((rail,side)=>{
  rail.sort((a,b)=>a.y-b.y);
  const margin=canvas.clientWidth<780?48:74;
  const row=i=>margin+(canvas.clientHeight-2*margin)*i/(rail.length-1);
  // Uncross leaders with unequal lengths by swapping their origins.
  const distance=(item,i)=>Math.hypot(item.x-(side?canvas.clientWidth:0),item.y-row(i));
  for(let pass=0;pass<rail.length;pass++){
   let swapped=false;
   for(let j=1;j<rail.length;j++)for(let i=0;i<j;i++){
    const a=rail[i],b=rail[j];
    if(distance(a,i)+distance(b,j)>distance(a,j)+distance(b,i)+.001){
     rail[i]=b;rail[j]=a;swapped=true;
    }
   }
   if(!swapped)break;
  }
  rail.forEach(({el,line,x,y},i)=>{
  const narrow=canvas.clientWidth<780,edge=narrow?5:14;
  const px=side?canvas.clientWidth-edge-el.offsetWidth:edge;
  const py=row(i);
  el.style.left=px+'px';el.style.top=(py-el.offsetHeight/2)+'px';
  for(const [k,v] of Object.entries({x1:side?px:px+el.offsetWidth,y1:py,x2:x,y2:y}))line.setAttribute(k,v);
  });
 });
}
function setLight(value){
 $('light').value=value;
 Film.strength.value=({blue:1,golden:.57,storm:.64,noon:.025})[value];
 for(const m of [coat,incoming,outgoing])m.envMapIntensity=value==='blue'?.61:.89;
 const [hour,weather]=({golden:[17.34,'clear'],blue:[18.57,'clear'],noon:[12,'clear'],storm:[15.6,'storm']})[value];
 Object.assign(climate,{hour,weather});env?.applyPreset(weather==='storm'?'typhoon':'moderate');
 for(const m of [coat,incoming,outgoing]){m.envMap=probe.get(hour,weather);m.needsUpdate=true}lamps.visible=value!=='noon';
 renderer.shadowMap.needsUpdate=true;
}
function ocean(){
 env?.dispose();env=new Optics.OceanEnvironmentPlugin();
 entities=[];const batches=[],legFootprints=[];
 parts.M01.updateWorldMatrix(true,true);
 parts.M01.traverse(mesh=>{
  if(!mesh.isMesh||!mesh.userData.joint.includes('/LEG-'))return;
  const uid=mesh.userData.joint,bbox=new T.Box3().setFromObject(mesh);
  const p=bbox.getCenter(V());entities.push({bbox,uid});
  legFootprints.push({x:p.x,z:p.z,radius:.72});
  batches.push({mesh,parts:[{uid,startFace:0,endFace:mesh.geometry.index.count/3}]});
 });
 // Keep these vertical tubes out of the raked pile solver, seabed and spray emitters.
 const pipes=route==='A'?m11Waterline.map(([,x,z,shaft,sleeve])=>new T.Vector4(x,z,shaft,sleeve)):[];
 if(pipes.length!==(route==='A'?22:0)||pipes.some(v=>!v.toArray().every(Number.isFinite)||v.z<=0||v.w<v.z))throw Error('Invalid M11 section');
 rt.packageData={batches,pipes,pipeOffset:new T.Vector3()};
 env.attach(scene,renderer,camera,{legFootprints,mudlineZ:-50,deckMinZ:20.15});
 env.applyPreset(climate.weather==='storm'?'typhoon':'moderate');
 const contact=Optics.waterlineContacts(rt,env);
 if(contact.legs.length!==(route!=='D'?8:4)||contact.legs.some(p=>p.x>1e6))throw Error('Waterline section missing');
 canvas.dataset.contacts=contact.legs.length+pipes.length;
 for(const m of lamps.children)if(m.isInstancedMesh)m.dispose();
 lamps.clear();
 const bulbs=[];
 const X=route!=='D'?22:11,Y=route!=='D'?13:9;
 for(const y of [-Y,Y])for(const h of [21.4,route!=='D'?27.4:26.9,route!=='D'?33.9:32.4]){
  for(let x=-X+1;x<X;x+=4){
   bulbs.push(new T.Matrix4().makeTranslation(x,h,-y));
  }
 }
 const bank=new T.InstancedMesh(bulb,lampMaterial,bulbs.length);
 bulbs.forEach((matrix,i)=>bank.setMatrixAt(i,matrix));lamps.add(bank);
 for(const x of [-X*.68,0,X*.68])for(const h of [26,32.7]){
  const point=new T.PointLight(0xff9c40,41,9);point.position.set(x,h,Y-2.1);lamps.add(point);
 }
}
function animationParts(){
 rotors=[];cranes=[];
 for(const g of Object.values(parts))g.traverse(m=>{
  if(!m.isMesh)return;
  if(m.userData.joint.includes('FAN_ROTOR_'))rotors.push(m);
  if(m.userData.joint==='CRANE_SLEW_GROUP')cranes.push(m);
 });
}
function choose(d,prior){
 if(d<26)return 0;
 if(d>92)return 2;
 if(prior===0&&d<=32)return 0;
 if(prior===2&&d>=78)return 2;
 return 1;
}
function desired(){
 const mode=$('detail').value,plan={};
 for(const [id,g] of Object.entries(parts)){
  // setFromObject refreshes matrixWorld including Explode and moving children.
  const d=box.setFromObject(g).distanceToPoint(camera.position);
  distances[id]=d;
  const next=mode==='auto'?choose(d,levels[id]):Number(mode);
  if(next!==levels[id])plan[id]=next;
 }
 return plan;
}
function stats(){
 const counts=[0,0,0];
 let triangles=0;
 for(const [id,g] of Object.entries(parts)){
  counts[levels[id]]++;
  triangles+=g.userData.triangles;
 }
 return {counts,triangles};
}
function hud(){
 const {counts,triangles}=stats();
 const name=$('detail').value==='auto'||lod<0?'LOD 0/1/2: '+counts.join('/'):'LOD '+lod;
 $('stats').textContent=name+'  ·  '+triangles.toLocaleString('en-US')+' tris  ·  '+statsFPS+' fps';
}
async function load(r,plan){
 if(loading||dead)return;
 loading=true;
 try{
  const change=route!==r;
  const results=await Promise.allSettled(Object.entries(plan).map(async([id,l])=>{
   const entry=assembly.routes[r].parts[id].lod[l];
   const g=await moduleGLB(entry.file,entry.sha256);
   if(!dead&&g.userData.triangles!==entry.triangles)throw Error('Triangle count mismatch '+entry.file);
   return [id,l,g];
  }));
  if(dead||desiredRoute!==r)return;
  const failure=results.find(x=>x.status==='rejected');
  if(failure)throw failure.reason;
  const pairs=results.map(x=>x.value);
  const current=change?plan:desired();
  if(change){
   finishFade();
   for(const g of Object.values(parts))scene.remove(g);
   parts={};levels={};distances={};route=r;
  }
  const blend=!still.matches&&!change&&target===level;
  for(const [id,l,g] of pairs){
   if(current[id]!==l)continue; // Camera or manual lock changed during fetch.
   const old=parts[id];
   if(blend){
    fading.push(old);transition.value=0;
    old.traverse(m=>{if(m.isMesh)m.material=outgoing});
   }else if(old)scene.remove(old);
   g.traverse(m=>{if(m.isMesh)m.material=blend?incoming:coat});
   parts[id]=g;levels[id]=l;scene.add(g);
  }
  const active=new Set(Object.values(levels));
  lod=active.size===1?levels.M01:-1;
  animationParts();position();
  if(change){ocean();reset()}
  hud();
 }finally{
  // The active station owns its three LODs. Drop abandoned requests as well.
  for(const [key,g] of pool)if(key[0]!==route){
   g.traverse(o=>o.geometry?.dispose());pool.delete(key);
  }
  loading=false;
 }
}
function switchRoute(r){
 desiredRoute=r;
 const l=$('detail').value==='auto'?2:Number($('detail').value);
 return load(r,Object.fromEntries(Object.keys(assembly.routes[r].parts).map(id=>[id,l])));
}
function pose(eye,aim){
 controls.enableDamping=false;controls.update();camera.position.set(...eye);controls.target.set(...aim);controls.update();controls.enableDamping=true;
}
function frame(){
 if(route==='A'){
  const t=.78*T.MathUtils.smoothstep(level,0,1)+.22*level/4,focus=V(-8+6*t,38+17*t,0);
  const span=(1+t*.368)*(clean?1:1.085)*Math.max(1,1.18/camera.aspect);
  const eye=V(61-25*t,23+16*t,135+12*t).multiplyScalar(span).add(focus);
  pose(eye.toArray(),focus.toArray());return;
 }
 const b=route!=='D',scale=(b?1.06:.9)*Math.max(1,(b?1.29:1.19)/camera.aspect);
 const focus=V(b?-8:-5,(b?32:27)+level*6,0);
 // Leave the top instrument bars outside the crane/helideck silhouette.
 const margin=clean||canvas.clientWidth<780?1:(b?1.05:1.13)+level*(b?.03:.043);
 const eye=V((b?65:31)-level*(b?12:4),13+level*6,119).multiplyScalar(scale*margin*(1+level*.14)).add(focus);
 pose(eye.toArray(),focus.toArray());
}
function position(){
 const step=n=>T.MathUtils.smoothstep(level,n-1,n);
 const a=step(1),b=step(2),c=step(3),h=step(4)*18;
 const offsets={M02:[0,h,0],M03:[-6*c,h+22*c,4*c],M04:[13*c,h+21*c,0],M05:[13*c+11*a,h+21*c+20*a,0],M06:[-19*b,h+2*b,7*b],M08A:[-29*a,h+36*a,-14*a],M08B:[46*a,h+10*a,21*a],M09A:[16*b,h,-12*b],M09B:[16*b,h,12*b],M10:[-11*b,h-5*b,16*b]};
 if(route==='A'){
  // S1 upper lifts, S2 perimeter, S3 process skids, S4 deck and guide array.
  const d=h/18;
  Object.assign(offsets,{
   M05:[28*a,47*a,-6*a],M08A:[-10*a,49*a,-8*a],M08B:[60*a,32*a,0],
   M07:[-26*a,25*a,0],M06:[-27*b,17*b,2*b],
   M09A:[7*b,0,-4*b],M09B:[7*b,0,4*b],M10:[-33*b,14*b,8*b],
   M14:[16*b,34*b,2*b],M12:[-19*b,25*b,0],M03:[9*c,51*c,-6*c],
   M04:[27*c,29*c,0],M13:[63*c,1*c,-7*c],M15:[31*c,23*c,2*c],
   M11:[-19*d,14*d,0],M02:[0,h,0]
  });
 }
 for(const [id,g] of Object.entries(parts))g.position.set(...(offsets[id]||[0,0,0]));
 if(parts.M11&&rt.packageData)rt.packageData.pipeOffset.copy(parts.M11.position);
 lamps.position.y=h;
 renderer.shadowMap.needsUpdate=true;
}
function stage(n){
 target=Number(n);auto=true;$('stage').value=n;$('explode').textContent=n>0?'Assemble':'Separate';
 for(const button of document.querySelectorAll('[data-step]'))button.setAttribute('aria-pressed',+button.dataset.step===target);
}
function reset(){camera.zoom=1;camera.updateProjectionMatrix();stage(0);level=0;position();frame()}
function resize(){
 camera.aspect=canvas.clientWidth/canvas.clientHeight;camera.updateProjectionMatrix();
 renderer.setPixelRatio(clean?2:1);renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
 if(auto&&route)frame();
}
function shot(name){
 auto=false;
 const shots={
 derrick:[[-39,66,40],[-21,58,1]],
 floor:[[-36,48,14],[-21,40,1]],
 stacks:[[-13,57.5,44],[-1,45.5,9]],
 catwalk:[[12,44.5,7],[2,39.4,6.8]],
 housing:[[33,52,-25],[20,44,-16]],
 array:[[-50,9,12],[-25,1,0]],
 rack:[[12,47,22],[4,39,7]],
 facade:[[30,39,31],[14,32,10]],
 separator:[[-0.5,25.3,9.2],[-5,24,5.5]],
 splash:[[-37,6,15],[-25,0,3]],
 submerged:[[-50,-4,10],[-25,-11,0]],
 seabed:[[-49,-37,10],[-25,-45,0]],
 oc4left:[[14.13,44.60,-12.69],[6.38,37.80,-5.80]],
 oc4:[[13.85,44.60,-13.02],[6.38,37.80,-5.80]],
 oc4right:[[13.56,44.60,-13.34],[6.38,37.80,-5.80]],
 cpp:[[31.6,53.6,-24.8],[20.8,45.4,-17.3]],
 dive:[[20,-2,16],[15,-3.5,10]],
 fan:[[5.4,46.55,1.12],[4,43.86,-.68]],
 door:[[18.4,38.44,10.2],[16.3,37.75,3.82]],
 heli:[[35,83,7],[25.66,53.7,-10]],
 flare:[[-52,74,37],[-65,73.6,12]],
 crane:[[24,47,20],[14,43,9]],
 boat:[[39,27,15],[29,23,7.5]],
 foam:route==='A'?[[-27.4,3.65,15.5],[-25.45,.55,7.3]]:[[22,4,18],[16,0,11]]
 };
 camera.zoom=name.startsWith('oc4')?1.38:1;
 camera.updateProjectionMatrix();
 pose(...shots[name]);
}
function fail(e){blocked=true;viewerStatus('error',e.message);console.error(e)}
let last=0,count=0,start=0,frames=0;
function tick(t){
 if(dead)return;
 const dt=Math.max(0,Math.min((t-last)/1000,.08));last=t;
 if(fading.length){
  transition.value+=dt*5.5;
  if(transition.value>=1||level!==target)finishFade();
 }
 if(level!==target){
  level+=Math.sign(target-level)*Math.min(Math.abs(target-level),still.matches?4:dt*2.5);
  if(Math.abs(level-target)<1e-6)level=target;
  position();if(auto)frame();
 }
 controls.update();
 for(const g of fading)g.traverse(m=>{
  if(!m.isMesh)return;
  if(m.userData.joint.includes('FAN_ROTOR_'))m.rotation.y=still.matches?0:t*.00086;
  if(m.userData.joint==='CRANE_SLEW_GROUP')m.rotation.y=angle;
 });
 rotors.forEach(m=>m.rotation.y=still.matches?0:t*.00086);
 angle+=((craneMotion?.103*Math.sin(t*.0005):0)-angle)*(1-Math.exp(-dt*4));
 cranes.forEach(m=>m.rotation.y=angle);
 if((craneMotion||Math.abs(angle)>.00001)&&frames%5===0)renderer.shadowMap.needsUpdate=true;
 if(!loading&&!blocked){
  if(desiredRoute!==route)switchRoute(desiredRoute).catch(fail);
  else if(!fading.length){
   const changes=desired();
   if(Object.keys(changes).length)load(route,changes).catch(fail);else if(!$('loading').hidden)viewerStatus('ready');
  }
 }
 fire.update(still.matches?2:t*.001,route,parts.M06,level);env.update(still.matches?0:dt);sky.update(climate,env.time);light.update(env);
 renderer.info.reset();sea.render();post.render(scene,camera,sea.compose);
 renderer.setRenderTarget(null);updateLabels();
 const info=renderer.info.render;
 if(measure)measure.push([t,info.calls,info.triangles]);
 if(!start)start=t;
 if(++count&&t-start>=450){
  statsFPS=Math.round((count-1)*1000/(t-start));hud();
  start=t;count=1;
 }
 ++frames;raf=requestAnimationFrame(tick);
}
function distance(m){
 auto=false;
 const v=camera.position.clone().sub(controls.target).setLength(m);
 pose(v.add(controls.target).toArray(),controls.target.toArray());
}
function destroy(){
 dead=true;cancelAnimationFrame(raf);controls.dispose();removeEventListener('resize',resize);
 for(const g of pool.values())g.traverse(o=>o.geometry?.dispose());
 for(const m of lamps.children)if(m.isInstancedMesh)m.dispose();
 pool.clear();fire.dispose();env.dispose();sea.dispose();post.dispose();light.dispose();sky.dispose();probe.dispose();coat.dispose();incoming.dispose();outgoing.dispose();depth.dispose();towerDepth.dispose();bulb.dispose();lampMaterial.dispose();scene.clear();
 renderer.dispose();renderer.forceContextLoss();
 return {...renderer.info.memory};
}
async function init(){
 resize();addEventListener('resize',resize);
 $('route').value=Object.hasOwn(assembly.routes,params.get('route'))?params.get('route'):'A';
 $('detail').value=['0','1','2'].includes(params.get('lod'))?params.get('lod'):'auto';
 $('mode').textContent=$('detail').selectedOptions[0].text;
 setLight(params.get('light')||'golden');
 await switchRoute($('route').value);
 reset();if(params.get('shot'))shot(params.get('shot'));
 if(params.has("stage"))stage(+params.get("stage"));
 $('detail').onchange=()=>{
  hud();
  if(!loading&&!fading.length&&desiredRoute===route){
   const plan=desired();
   if(Object.keys(plan).length)load(route,plan).catch(fail);
  }
 };
 $('light').onchange=e=>setLight(e.target.value);
 $('route').disabled=false;
 $('route').onchange=e=>{desiredRoute=e.target.value;blocked=false};
 $('craneMotion').onclick=()=>{$('craneMotion').setAttribute('aria-pressed',craneMotion=!craneMotion)};
 $('explode').onclick=()=>stage(target>0?0:4);
 $('stage').oninput=e=>stage(e.target.value);
 for(const b of document.querySelectorAll('[data-step]'))b.onclick=()=>stage(+b.dataset.step);
 $('reset').onclick=canvas.ondblclick=reset;
 controls.addEventListener('start',()=>auto=false);
 window.bench={inspect(eye,aim){auto=false;pose(eye,aim)},setLight,shot,stage,reset,destroy,distance,choose,begin(){measure=[]},end(){const rows=measure;measure=null;return rows},
 state:()=>({frames,tip:fire.position.toArray(),route,lod,offsets:Object.fromEntries(Object.entries(parts).map(([k,g])=>[k,g.position.toArray()])),cache:[...pool.keys()],levels:{...levels},distances:{...distances},...stats(),hud:$('stats').textContent,near:camera.near,sides:[coat,incoming,outgoing].map(m=>m.side),minDistance:controls.minDistance,loading,blend:transition.value,level,target,angle,contacts:+canvas.dataset.contacts,eye:camera.position.toArray(),aim:controls.target.toArray(),rotors:rotors.map(m=>m.rotation.y),cranes:cranes.length,lights:climate.weather,calls:renderer.info.render.calls,contextLost:gl.isContextLost(),memory:{...renderer.info.memory}})};
 tick(performance.now());viewerStatus('ready');
}
init().catch(fail);
