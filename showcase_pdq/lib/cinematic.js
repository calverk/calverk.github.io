// Gauge-independent lighting. Local position sticks to moving meshes.
const Film = (() => {
 const T=THREE;
 function grain(){
  const n=256,data=new Uint8Array(n*n*4);let seed=3827;
  for(let j=0;j<data.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[j]=seed>>>24}
  const t=new T.DataTexture(data,n,n,T.RGBAFormat);
  t.wrapT=t.wrapS=T.RepeatWrapping;t.magFilter=T.LinearFilter;t.minFilter=T.LinearMipmapLinearFilter;
  t.generateMipmaps=true;t.needsUpdate=true;return t;
 }
 const texture=grain(),strength={value:1},exploded={value:0};
 // 120 mm riser radius. Work in part coordinates so the holes follow M13 during assembly.
 const pipePass=`
 float rimDistance(vec3 p) {
  float dx=min(abs(p.x-3.3),abs(p.x-7.28));
  float dy=min(min(abs(p.y-40.9),abs(p.y-46.29)),abs(p.y-(p.x<5.29?53.59:51.51)));
  return max(length(vec2(dx,p.z-9.01)),dy);
 }`;
 function shadow(s){
  s.vertexShader='attribute vec2 _finish; varying vec4 contactPos;\n'+s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncontactPos=vec4(position,_finish.x);');
  s.fragmentShader='varying vec4 contactPos;\n'+pipePass+'\n'+s.fragmentShader.replace('void main() {', 'void main() { if(contactPos.w>.45 && rimDistance(contactPos.xyz)<.172)discard;');
 }
 function coat(s){
  // All local lamps have finite ranges. Skip BRDF evaluation outside the light volume.
  const lightCode=T.ShaderChunk.lights_fragment_begin.replace(
   /(getPointLightInfo\( pointLight,[\s\S]*?)(RE_Direct\( directLight,.*?;)/,
   '$1if ( directLight.visible ) $2');
  s.fragmentShader=s.fragmentShader.replace('#include <lights_fragment_begin>',lightCode);
  Object.assign(s.uniforms,{mill:{value:texture},lit:strength,lifted:exploded});
  s.vertexShader=`attribute vec2 _finish; attribute float _ao; attribute float _tower; varying float towerPart;
   varying vec3 localSteel,worldSteel,patina,steelN;
   `+s.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
    towerPart=_tower;localSteel=position;worldSteel=(modelMatrix*vec4(position,1.)).xyz;
    patina=vec3(_finish,_ao);steelN=normal;`);
  s.fragmentShader=`varying float towerPart; varying vec3 localSteel,worldSteel,patina,steelN;
   ${pipePass}
   uniform sampler2D mill;uniform float lit,lifted;
   vec3 roll(vec3 p,vec3 w){
    return texture2D(mill,p.yz).rgb*w.x+texture2D(mill,p.zx).rgb*w.y+texture2D(mill,p.xy).rgb*w.z;
   }
   `+s.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
   vec3 paint=diffuseColor.rgb;
   if(towerPart>.5 && patina.x>.45 && abs(localSteel.z-9.01)<.24 && localSteel.y>40.64){
    float d=rimDistance(localSteel);
    if(d<.172)discard;
    if(d<.234)paint=vec3(.46,.29,.066);
   }
   vec3 w=pow(abs(normalize(steelN)),vec3(4.)); w/=max(.001,dot(w,vec3(1.)));
   vec3 grit=roll(localSteel*vec3(.091,.31,.091),w)-.5;
   vec3 wash=roll(localSteel*vec3(.011,.0018,.011),w)-.5;
   float occ=mix(patina.z,1.,lifted*.52);
   float splash=1.-smoothstep(.04,2.6,worldSteel.y+wash.r*.85);
   float glassID=1.-smoothstep(.004,.015,distance(paint,vec3(.00212,.08866,.14126)));
   float streak=smoothstep(.14,.52,wash.r+.17*grit.y)*(.24-.16*occ);
   diffuseColor.rgb=mix(paint,vec3(.15,.045,.011),streak);
   diffuseColor.rgb*=.79+.17*wash.g+.09*grit.z+.16*occ;
   diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.065,.035,.018)*(.8+.48*wash.b),splash*.72);
   `).replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
   roughnessFactor=clamp(patina.y+grit.r*.21+wash.b*.12-.23*splash,.105,.91);`)
   .replace('#include <metalnessmap_fragment>',`#include <metalnessmap_fragment>
   metalnessFactor=clamp(patina.x+.056*grit.y,0.,.96);`)
   .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
   normal=normalize(normal+grit*(.043+.046*patina.x));`)
   .replace('#include <aomap_fragment>',`#include <aomap_fragment>
   reflectedLight.indirectDiffuse*=.23+.77*occ;
   reflectedLight.indirectSpecular*=.37+.63*occ;
   reflectedLight.directDiffuse*=.77+.23*occ;
   float edge=pow(1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.),4.);
   reflectedLight.indirectSpecular+=vec3(.075,.10,.136)*edge*patina.x*occ;
   totalEmissiveRadiance+=lit*glassID*vec3(2.,.84,.29)*(.73+wash.r);
   float lens=step(.94,paint.g)*step(paint.r,.01)*step(.19,paint.b);
   totalEmissiveRadiance+=lit*lens*vec3(.05,9.,2.1);
   totalEmissiveRadiance+=lit*step(.98,paint.r)*step(paint.g,.012)*vec3(10.,.05,.01);
   `);
 }
 function torch(scene){
  const t={value:0},group=new T.Group(),core=new T.PointLight(0xff681e,510,19,2);
  const mat=new T.ShaderMaterial({uniforms:{t,tex:{value:texture}},transparent:true,depthWrite:false,
   blending:T.NormalBlending,side:T.FrontSide,
   vertexShader:`varying vec3 p,eye;void main(){p=position;eye=cameraPosition-modelMatrix[3].xyz;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`varying vec3 p,eye;uniform float t;uniform sampler2D tex;
   float turbulence(vec3 v){
    vec3 i=floor(v);vec3 f=fract(v);f=f*f*(3.-2.*f);
    vec2 uv=i.xz+vec2(37.,17.)*i.y+f.xz+.5;
    return mix(texture2D(tex,uv/256.,-10.).r,texture2D(tex,(uv+vec2(37.,17.))/256.,-10.).r,f.y);
   }
   void main(){
    vec3 dir=normalize(p-eye);
    vec3 farSide=(sign(dir)*vec3(5.,3.9,2.6)-p)/(dir+1e-7);
    float dt=min(farSide.x,min(farSide.y,farSide.z))/28.;
    vec3 energy=vec3(0.);float trans=1.;
    for(int j=0;j<28;j++){
     vec3 v=p+dir*(float(j)+.5)*dt+vec3(-3.,3.57,0.);
     float h=clamp(v.y/6.9,0.,1.);
     vec3 uv=v*vec3(2.,1.36,2.)+vec3(1.3,-3.,0.)*t;
     float n=.65*turbulence(uv)+.35*turbulence(uv*2.52);
     float bend=h*h*(5.5+.51*sin(t*2.4))+.22*h*sin(t*3.+v.y);
     float r=min(length(v.xz+vec2(bend,.43)),length(v.xz+vec2(bend,-.43))+.54*h);
     float gas=(.27+sin(h*3.14)*.82-r+(n-.5)*(.18+3.1*sqrt(h)));
     float w=smoothstep(-.13,.55,gas)*smoothstep(-.25,.13,v.y)*(1.-smoothstep(.6,1.,h));
     energy+=trans*w*dt*mix(vec3(1.4,.029,.001),vec3(3.6,.49,.014),w*w);
     trans*=exp(-w*dt*1.22);
    }
    gl_FragColor=vec4(energy,clamp(energy.r*.74,0.,.91));
   }`});
  const plume=new T.Mesh(new T.BoxGeometry(10,7.8,5.2),mat);
  plume.position.set(-3,3.57,0);core.position.set(-.62,1.42,0);
  // Physical pilot cores bridge the first ray-march step at grazing angles.
  const nozzle=new T.CylinderGeometry(.084,.191,1.48,12,1,false);
  const pilot=new T.ShaderMaterial({uniforms:{t},transparent:false,depthWrite:true,
   side:T.FrontSide,
   vertexShader:`varying float h;uniform float t;void main(){
    h=clamp(position.y/1.48+.5,0.,1.);vec3 v=position;
    v.x-=(.16+.035*sin(9.*t))*h*h;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(v,1.);
   }`,
   fragmentShader:`varying float h;void main(){
    gl_FragColor=vec4(mix(vec3(2.45,.36,.015),vec3(3.7,.72,.023),h),1.);
   }`});
  for(const side of [-1,1]){
   const jet=new T.Mesh(nozzle,pilot);jet.position.set(0,.55,side*.43);group.add(jet);
  }
  group.add(plume,core);scene.add(group);
  return {update(seconds,route,boom,stage){
   const M=assembly.routes[route].parts.M06.matrix,L=route==='D'?35:55;
   group.position.set(M[0][3]-(L-.47)*Math.SQRT1_2,M[2][3]+5.93+(L+.47)*Math.SQRT1_2,-M[1][3]).add(boom.position);
   t.value=seconds;core.intensity=570+56*Math.sin(seconds*8.2)+32*Math.sin(seconds*15.5);
   exploded.value=Math.min(stage,1);
  },position:group.position,dispose(){group.removeFromParent();mat.dispose();nozzle.dispose();pilot.dispose();plume.geometry.dispose();texture.dispose()}};
 }
 return {torch,coat,strength,shadow};
})();
