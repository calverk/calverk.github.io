'use strict';
const $ = s => document.querySelector(s);
const scene = $('#scene'), back = $('#back'), progress = $('#progress');
const angle = $('#orbit input'), split = $('#split input'), play = $('#play');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const portrait=matchMedia('(max-aspect-ratio: 1/1)');
let focusLayer=0;
const groups = Array.from($('#tools').children);
const count=36, step=360/count;
const key = (prefix,i) => prefix + String(i).padStart(prefix==='c'?1:2,'0');
const closeName=i=>key('c',i)+(portrait.matches?'-m':'');
const files = new Map();
let active = $('#hero'), current = 'o00', requested = null;
let mode=0, detail=0, rotation=0, separation=0, playing=false, tick=0, drag=null;
const hero = active;
const error = $('#error');
const saveData = () => navigator.connection?.saveData === true;
let pending = 0;
function load(name) {
  if (!files.has(name)) {
    const img = name === 'o00' && (!hero.complete || hero.naturalWidth) ? hero : new Image();
    img.draggable = false;
    if (img !== hero) img.src = 'frames/' + name + '.webp';
    pending++;
    progress.style.width = '45%';
    progress.style.opacity = 1;
    files.set(name, img.decode().then(() => img).catch(() => {
      files.delete(name);
      return null;
    }).finally(() => {
      if (--pending === 0) {
        progress.style.width = '100%';
        progress.style.opacity = 0;
        scene.dataset.loaded = files.size;
      }
    }));
  }
  return files.get(name);
}
// Stay one frame ahead and behind, including while dragging or playing.
function neighbours(name) {
  if (saveData() || !/^[oe]\d{2}$/.test(name)) return;
  const n = Number(name.slice(1));
  for (const offset of [-1, 1]) {
    const i = n + offset;
    if (name[0] === 'o') load(key('o', (i + count) % count));
    else if (i >= 0 && i <= 12) load(key('e', i));
  }
}
async function display(name) {
  if (name === requested) return;
  requested = name;
  error.textContent = '';
  const image = await load(name);
  if (requested !== name) return;
  if (!image) {
    error.textContent = 'Frame unavailable · ' + name;
    requested = null;
    return;
  }
  error.textContent = '';
  scene.dataset.frame = name;
  neighbours(name);
  if (image === active) {
    back.getContext('2d').drawImage(image, 0, 0, 96, 60);
    return;
  }
  const fade=!reduced.matches && (name[0]!==current[0] || mode===2 || name.includes('-l') || current.includes('-l'));
  const previous=active;
  image.alt=mode===2?$('#details').children[detail].textContent:
    mode===1?'Three vertical sections of the offshore platform':'Offshore platform at blue hour';
  image.dataset.name=name;
  scene.append(image);
  active=image;
  current=name;
  back.getContext('2d').drawImage(image,0,0,96,60);
  if(fade){
    const effect=image.animate([{opacity:0},{opacity:1}],{duration:320,easing:'ease-out'});
    effect.finished.then(()=>{if(previous!==active) previous.remove()});
  } else previous.remove();
}
function update(){
  const j=((Math.round(rotation)%count)+count)%count;
  const value=Math.round(separation);
  angle.value=j*step;
  angle.nextElementSibling.value=String(j*step).padStart(3,'0')+'°';
  split.value=value;
  split.nextElementSibling.value=value+'%';
  for(const el of [angle,split]) el.style.setProperty('--pos',100*el.value/el.max+'%');
  const exploded=value===100 && focusLayer ? 'e12-l'+focusLayer : key('e',Math.round(value*.12));
  display(mode===0?key('o',j):mode===1?exploded:closeName(detail));
}
function stop(){
  cancelAnimationFrame(tick);
  playing=false;
  play.setAttribute('aria-label','Play rotation');
  play.querySelector('path').setAttribute('d','M3 1L15 8 3 15Z');
}
function glide(target,duration,opening=false){
  stop();
  const start=performance.now()+(opening?300:0), from=mode===0?rotation:separation;
  function step(now){
    const t=reduced.matches?1:Math.min(1,Math.max(0,(now-start)/duration));
    const value=from+(target-from)*(opening?t*t*(3-2*t):1-(1-t)**3);
    if(mode===0) rotation=value; else separation=value;
    update();
    if(t<1) tick=requestAnimationFrame(step);
  }
  tick=requestAnimationFrame(step);
}
play.onclick=()=>{
  if(playing) return stop();
  stop();
  playing=true;
  play.setAttribute('aria-label','Pause rotation');
  play.querySelector('path').setAttribute('d','M3 1h4v14H3zM10 1h4v14h-4z');
  let last=performance.now();
  function loop(now){
    rotation+=Math.min(120,now-last)/120;
    last=now;
    update();
    tick=requestAnimationFrame(loop);
  }
  tick=requestAnimationFrame(loop);
};
document.addEventListener('visibilitychange',()=>{if(document.hidden) stop()});
function choose(selector,handler){
  const buttons=Array.from($(selector).children);
  buttons.forEach((btn,i)=>btn.onclick=()=>{
    buttons.forEach(other=>other.setAttribute('aria-pressed',String(other===btn)));
    handler(i);
  });
}
choose('.cinema-tabs',i=>{
  if(mode===i) return;
  stop(); drag=null; wheelTime=-1000; mode=i;
  $('.cinema').dataset.mode=i;
  groups.forEach((g,n)=>g.hidden=n!==i);
  $('aside').hidden=i!==1;
  update();
  if(i===1 && separation===0) glide(100,1050,true);
});
portrait.addEventListener('change',update);
choose('#layers',i=>{
  focusLayer=focusLayer===i+1 ? 0 : i+1;
  Array.from($('#layers').children).forEach((button,index)=>
    button.setAttribute('aria-pressed',String(focusLayer===index+1)));
  if(separation<100) glide(100,520); else update();
  $('aside p').textContent=focusLayer===0 ? 'Choose a layer to see what it does.' : [
    'Eight steel legs carry the decks above the sea.',
    'These decks separate oil, gas and water.',
    'The upper decks house the drill rig and crew.'
  ][i];
});
choose('#details',i=>{detail=i;update()});
angle.oninput=()=>{stop();rotation=angle.value/step;update()};
split.onpointerdown=stop;
split.oninput=()=>{stop();separation=Number(split.value);update()};
scene.onpointerdown=e=>{
  if(mode===2 || e.button!==0 || drag) return;
  stop();
  scene.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,time:e.timeStamp,v:0};
};
scene.onpointermove=e=>{
  if(!drag || e.pointerId!==drag.id) return;
  const delta=(e.clientX-drag.x)/innerWidth;
  if(mode===0) rotation+=delta*count*.74;
  else separation=Math.max(0,Math.min(100,separation+delta*145));
  drag.v=.45*drag.v+.55*delta*count*.74/Math.max(8,e.timeStamp-drag.time);
  drag.x=e.clientX;
  drag.time=e.timeStamp;
  update();
};
scene.onpointercancel = e => { if (drag?.id === e.pointerId) drag = null; };
scene.onlostpointercapture=e=>{
  if(!drag || e.pointerId!==drag.id) return;
  if(mode===0 && !reduced.matches && e.timeStamp-drag.time<90)
    glide(rotation+Math.max(-6,Math.min(6,drag.v*100)),370);
  drag=null;
};
let wheelGoal=0,wheelTime=-1000;
scene.onwheel=e=>{
  if(mode===2 || (!e.ctrlKey && document.activeElement !== scene)) return;
  e.preventDefault();
  const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY;
  if(e.timeStamp-wheelTime>200) wheelGoal=mode===0?rotation:separation;
  wheelTime=e.timeStamp;
  wheelGoal+=delta*(e.deltaMode?16:1)/(mode===0?62:5);
  if(mode===1) wheelGoal=Math.max(0,Math.min(100,wheelGoal));
  glide(wheelGoal,200);
};
update();
