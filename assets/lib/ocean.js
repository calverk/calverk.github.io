'use strict';
function oceanStudio(T,renderer,scene,camera){
 const V=T.Vector3, uniform=value=>({value}), sun=new V(-.78,.064,-.625).normalize();
 const shared={clockSec:uniform(0),sunDir:uniform(sun),split:uniform(0),day:uniform(0),under:uniform(0),reveal:uniform(0),scan:uniform(0),mirroring:uniform(0)};
 const field=new T.Group();scene.add(field);
 const noise=`
 float hash21(vec2 p){
   vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
   q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);
 }
 float n2(vec2 p){
   vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
   return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),
     mix(hash21(i+vec2(0,1)),hash21(i+1.),f.x),f.y);
 }
 float fb(vec2 p){
   mat2 r=mat2(1.65,1.3,-1.3,1.65);
   float s=n2(p)*.53;p=r*p;s+=n2(p)*.26;p=r*p;
   return s+n2(p)*.14+n2(r*p)*.07;
 }
 float caustic(vec2 p){
   p+=.42*sin(p.yx*1.25+clockSec*.65)+.23*sin(p.yx*2.2-clockSec*.72);
   return pow(max(0.,1.-abs(sin(p.x)+cos(p.y))*.8),8.);
 }`;
 const common=`varying vec3 wp;uniform float clockSec,split,under,day,scan,reveal,mirroring;uniform vec3 sunDir;`+noise;
 const air=`
 vec3 atmosphere(vec3 d, float disc){
   float h=max(.0,d.y),mu=max(0.,dot(d,sunDir));
   float m=1./(h+.095);
   vec3 trans=exp(-m*vec3(.055,.105,.21));
   vec3 rayleigh=vec3(.17,.39,.78)*(1.+mu*mu*.45)*trans;
   vec3 horizon=mix(vec3(.84,.225,.068),vec3(.27,.52,.83),day);
   float haze=exp(-h*9.6);
   vec3 c=mix(rayleigh,horizon,haze);
   float mie=.012/(1.904-1.9*mu);
   vec3 solar=mix(vec3(1.,.34,.082),vec3(1.,.87,.64),day);
   return c+solar*(mie+pow(mu,18.)*.29+disc*27.*smoothstep(.99983,.99991,mu));
 }`;
 const vertex=`varying vec3 wp;
 void main(){wp=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);}`;
 function surface(geometry,fragment,vert=vertex,more={}){
   const obj=new T.Mesh(geometry,new T.ShaderMaterial({vertexShader:vert,fragmentShader:common+fragment,uniforms:{...shared,...more},side:T.DoubleSide}));
   field.add(obj);return obj;
 }
 const sky=surface(new T.SphereGeometry(3500,32,20),air+`
 void main(){
   vec3 d=normalize(wp-cameraPosition);
   vec3 c=atmosphere(d,1.-scan);
   vec2 p=d.xz/(max(.0,d.y)+.075)*vec2(.91,.76);
   p=vec2(p.x+.22*p.y,p.y*1.02);
   float cloud=fb(p+clockSec*.003)*.77+.23*fb(p*3.1+clockSec*.009);
   cloud+=.17*(fb(p*7.+vec2(clockSec*.04,0.))-.45);
   float mask=smoothstep(.37,.64,cloud)*smoothstep(.008,.109,d.y);
   vec3 rim=mix(vec3(1.12,.36,.09),vec3(1.5),day);
   c=mix(c,mix(rim,vec3(.076,.082,.134),smoothstep(.42,.65,cloud))+.19*c,mask*.91);
   float shaft=fb(vec2(atan(d.x,d.z)*14.+clockSec*.075,d.y*1.2));
   vec3 sea=mix(vec3(.002,.015,.043),vec3(.024,.31,.42),smoothstep(-.43,.69,d.y));
   sea*=.66+.64*shaft+.64*pow(max(d.y,0.),4.);
   float line=d.y+.002*sin(d.x*82.+clockSec);
   float water=mix(under,1.-smoothstep(-.006,.006,line),split);
   c=mix(c,sea,water);
   c=mix(c,mix(vec3(.004,.021,.047),vec3(.035,.115,.17),smoothstep(-.64,.1,d.y)),
         reveal*(1.-smoothstep(-.14,.12,d.y)));
   c=mix(c,vec3(.004,.019,.048)+max(.0,d.y)*vec3(.021,.06,.12),scan);
   gl_FragColor=vec4(c,1.);
 }`);
 sky.material.side=T.BackSide;sky.material.depthWrite=false;sky.renderOrder=2;
 const envScene=new T.Scene(),dome=sky.clone();dome.geometry=new T.SphereGeometry(55,40,24);envScene.add(dome);
 const pmrem=new T.PMREMGenerator(renderer),env=pmrem.fromScene(envScene,.025,.1,120);
 shared.day.value=1;sun.set(-.62,.47,-.62).normalize();
 const daylight=pmrem.fromScene(envScene,.025,.1,120);
 pmrem.dispose();dome.geometry.dispose();scene.environment=env.texture;
 const target=(depthBuffer=false)=>new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType,depthBuffer});
 const reflected=target(true),mirrorCam=camera.clone(),mirrorVP=new T.Matrix4();
 const seaGeo=new T.PlaneGeometry(1,1,256,192);seaGeo.rotateX(-Math.PI/2);
 const attr=seaGeo.attributes.position;
 for(let i=0;i<attr.count;i++){
   const x=attr.getX(i)*2,z=attr.getZ(i)*2;
   attr.setXYZ(i,x*(260+2880*x*x*x*x),0,z*(260+2880*z*z*z*z));
 }
 // Periodic slope map with mip levels to keep distant highlights band limited.
 const dim=256,texels=new Uint8Array(dim*dim*4);
 for(let j=0;j<dim;j++)for(let i=0;i<dim;i++){
   const x=i*2*Math.PI/dim,z=j*2*Math.PI/dim,k=(j*dim+i)*4;
   let u=0,v=0,h=0;
   for(let l=1;l<=12;l++){
     const a=(l*7)%17-8,b=(l*11)%19-9,f=x*a+z*b+l*l*.54;
     const w=Math.cos(f)/Math.hypot(a,b);
     u+=a*w;v+=b*w;h+=Math.sin(f);
   }
   texels[k]=T.MathUtils.clamp(128+24*u,0,255);
   texels[k+1]=T.MathUtils.clamp(128+24*v,0,255);
   texels[k+2]=T.MathUtils.clamp(128+19*h,0,255);texels[k+3]=255;
 }
 const slopesMap=new T.DataTexture(texels,dim,dim);
 slopesMap.wrapS=slopesMap.wrapT=T.RepeatWrapping;slopesMap.generateMipmaps=true;
 slopesMap.magFilter=T.LinearFilter;slopesMap.minFilter=T.LinearMipMapLinearFilter;slopesMap.needsUpdate=true;
 const sea=surface(seaGeo,air+`
 uniform sampler2D reflection;
 uniform mat4 mirrorVP;
 uniform sampler2D waveMap;
 void main(){
   vec3 eye=cameraPosition-wp;float dist=length(eye);vec3 v=eye/dist;
   if(split>.001 && dist>max(6.,(1.-split)*1200.))discard;
   if(cameraPosition.y<0.){
     vec3 skyWater=mix(vec3(.002,.015,.043),vec3(.024,.31,.42),smoothstep(-.43,.69,-v.y));
     skyWater*=.66+.64*fb(vec2(atan(-v.x,-v.z)*14.+clockSec*.075,-v.y*1.2))+.64*pow(max(-v.y,0.),4.);
     gl_FragColor=vec4(mix(skyWater,vec3(.048,.36,.46)*(.55+fb(wp.xz*.13+clockSec*.08)),smoothstep(.06,.72,-v.y)),mix(.86,.23,smoothstep(.04,.62,-v.y)));return;
   }
   vec2 p=wp.xz*vec2(.013,.021);float t=clockSec;p+=vec2(.049*sin(wp.x*.074+wp.z*.019),.061*cos(wp.z*.047+wp.x*.051));
   vec3 a=texture2D(waveMap,p+vec2(.008,.013)*t).rgb-.5;
   vec3 b=texture2D(waveMap,p*3.4-vec2(.018,.006)*t).rgb-.5;
   vec3 c=texture2D(waveMap,p*8.6+vec2(-.026,.04)*t).rgb-.5;
   vec2 ripples=texture2D(waveMap,p*21.+.04*t).xy-.5;
   vec2 slopes=(a.xy*.32+b.xy*.26+c.xy*.25+ripples*.19)*vec2(.69,1.);
   float fade=1.-smoothstep(320.,1000.,dist);
   vec3 N=normalize(vec3(slopes.x+fade*.022*sin(wp.x*.34+t),1.,slopes.y+fade*.044*cos(wp.z*.53-t)));
   vec3 r=reflect(-v,N);
   float fres=.021+.979*pow(1.-clamp(dot(N,v),0.,1.),5.);
   vec4 proj=mirrorVP*vec4(wp,1.);
   vec2 raw=proj.xy/proj.w*.5+.5+N.xz*vec2(.042,.137);
   // Fade the mirror into reflected sky before clamping texture samples.
   vec2 edge=smoothstep(vec2(0.),vec2(.04,.06),min(raw,1.-raw));
   vec2 uv=clamp(raw,.005,.995);
   vec2 dx=vec2(.0012,.004);
   vec4 obj=(texture2D(reflection,uv)*2.+texture2D(reflection,uv+dx)+texture2D(reflection,uv-dx)
     +texture2D(reflection,uv+dx*vec2(-1.,1.))+texture2D(reflection,uv-dx*vec2(-1.,1.)))/6.;
   vec3 reflectedSky=min(vec3(3.5),atmosphere(normalize(vec3(r.x,abs(r.y)+.016,r.z)),0.))*.52;
   reflectedSky=mix(reflectedSky,min(vec3(1.8),atmosphere(normalize(vec3(-v.x,.025,-v.z)),0.))*.86,smoothstep(650.,1600.,dist));
   obj.a*=edge.x*edge.y*(1.-smoothstep(425.,780.,dist));
   vec3 scatter=vec3(.002,.031,.062)+vec3(.004,.08,.078)*smoothstep(.10,.63,wp.y)*max(0.,dot(v,-sunDir));
   vec3 ocean=mix(scatter,mix(reflectedSky,obj.rgb,clamp(obj.a,0.,1.)),fres*.75+.097);
   float gloss=clamp(dot(r,sunDir),0.,1.);
   ocean+=vec3(1.,.45,.11)*(5.*pow(gloss,850.)+.19*pow(gloss,62.));
   float crest=smoothstep(.32,.64,wp.y+a.z*.54);
   float foam=crest*smoothstep(.02,.38,b.z+c.z)*(1.-smoothstep(155.,490.,dist)*.86);
   float contact=max(0.,length(abs(wp.xz)-vec2(14.2,9.15))-1.2);
   float froth=smoothstep(-.32,.32,b.z+c.z+ripples.x+.09);
   foam+=exp(-contact*.48)*(.29+froth*.87)+exp(-contact*.147)*froth*.41;
   ocean=mix(ocean,vec3(.79,.87,.91),min(1.,foam)*.78);
   float glint=pow(max(0.,dot(normalize(-v.xz),normalize(sunDir.xz))),130.);
   ocean+=vec3(.88,.36,.081)*glint*(.24+smoothstep(-.13,.17,slopes.y)*1.4)*(1.-day);
   reflectedSky+=vec3(1.,.51,.15)*glint*(1.-day)*(.13+.62*n2(wp.xz*vec2(.019,.048)+t*.08));
   gl_FragColor=vec4(mix(ocean,reflectedSky,smoothstep(650.,1500.,dist)*.85),1.-.85*reveal);
 }`,`varying vec3 wp;uniform float clockSec,split;
 void main(){wp=position;
 wp.y=(.29*sin(position.z*.43+position.x*.24+clockSec*1.18)+.17*sin(position.x*.52-position.z*.33+clockSec)+.11*sin(position.z*1.03-clockSec*1.62))*(1.-split);
 gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);}`,{waveMap:uniform(slopesMap),reflection:uniform(reflected.texture),mirrorVP:uniform(mirrorVP)});
 const sand=surface(new T.PlaneGeometry(1600,1600,192,192),`
 void main(){
  vec2 p=wp.xz;
  float angle=sin(p.x*.84+fb(p*.13)*6.)*(1.-smoothstep(12.,65.,distance(wp,cameraPosition)));
  float farBed=smoothstep(40.,160.,distance(wp,cameraPosition));
  float light=.14+fb(p*mix(.42,.055,farBed))*.77+angle*.19+mix(n2(p*20.)*.34,fb(p*.15)*.28,farBed)+.12*caustic(p*.86)*(1.-farBed);
  vec2 local=abs(abs(p)-vec2(16.66,10.89))-vec2(3.5);
  light*=.24+.76*smoothstep(0.,3.,max(local.x,local.y));
  float bed=fb(p*.063)*.83+n2(p*1.93)*.17;
  vec3 c=mix(light*mix(vec3(.077,.155,.182),vec3(.31,.34,.275),bed),vec3(.004,.071,.103),smoothstep(7.,63.+split*390.,distance(wp,cameraPosition))*mix(1.,.91,split));
  c=mix(c,vec3(.004,.07,.11),smoothstep(440.,750.,distance(wp,cameraPosition)));
  gl_FragColor=vec4(c,1.-smoothstep(470.,720.,distance(wp,cameraPosition)));
 }`);sand.material.transparent=true;sand.material.depthWrite=false;sand.renderOrder=-1;sand.rotation.x=-Math.PI/2;sand.position.y=-34.08;
 const terrain=sand.geometry.attributes.position;
 for(let i=0;i<terrain.count;i++){
   const x=terrain.getX(i),z=-terrain.getY(i);
   terrain.setZ(i,(.88*Math.sin(x*.14)*Math.cos(z*.19)+1.3*Math.sin(z*.066))*T.MathUtils.smoothstep(Math.hypot(x,z),115,195));
 }
 const key=new T.DirectionalLight(0xffdaab,3.25),fill=new T.HemisphereLight(0xc4e0ff,0x5a727f,1.08);
 scene.add(key,fill,key.target);mirrorCam.layers.set(1);key.layers.enable(1);fill.layers.enable(1);
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
 key.castShadow=true;key.shadow.mapSize.set(2048,2048);key.shadow.normalBias=.06;key.shadow.bias=-.00012;
 let lastShadow=-1;
 function shadows(wind,deep,detail){
   const code=(wind?4:0)+(deep?2:0)+(detail?1:0);
   if(lastShadow===code)return;
   lastShadow=code;
   const size=deep?47:70;
   key.target.position.set(0,deep?-22:31,0);
   key.position.copy(key.target.position).addScaledVector(new V(-.65,1,.46).normalize(),340);
   Object.assign(key.shadow.camera,{left:-size,right:size,top:size,bottom:-size,near:1,far:750});
   key.shadow.camera.updateProjectionMatrix();renderer.shadowMap.needsUpdate=true;
 }
 function coat(mat){
   mat.side=T.FrontSide;
   mat.envMapIntensity=.76;
   mat.metalness=Math.min(.88,mat.metalness*.85+.14);
   mat.roughness=Math.max(.13,mat.roughness*.86);
   if(mat.emissiveIntensity>1)mat.emissiveIntensity*=.46;
   mat.onBeforeCompile=s=>{
     Object.assign(s.uniforms,shared);
     s.vertexShader='varying vec3 wp;\n'+s.vertexShader.replace('#include <worldpos_vertex>','#include <worldpos_vertex>\nwp=(modelMatrix*vec4(transformed,1.)).xyz;');
     s.fragmentShader=common+'\n'+s.fragmentShader.replace('#include <roughnessmap_fragment>',`
       #include <roughnessmap_fragment>
       float grime=fb(wp.xy*vec2(1.84,.082)+wp.z*.93);
       float grain=n2((wp.xy+wp.z*.78)*62.);
       roughnessFactor=clamp(roughnessFactor+(.44*(grime-.5)+.19*(grain-.5))*(1.-.91*day*smoothstep(9.,21.,wp.y))-.14*exp(-abs(wp.y)),.105,.88);
       diffuseColor.rgb*=mix(.85+.3*grain,.99+.02*grain,day*smoothstep(9.,21.,wp.y));
       `).replace('#include <opaque_fragment>',`
       if(mirroring>.5&&wp.y<0.)discard;
       float patina=fb(wp.xy*vec2(2.4,.13)+wp.z*.17);
       outgoingLight*=mix(.56+.72*patina,.98+.04*patina,day*smoothstep(9.,21.,wp.y));
       float wet=1.-smoothstep(-.5,.5,wp.y);
       if(under>.5&&split<.4&&wp.y>0.)outgoingLight=mix(outgoingLight*vec3(.29,.52,.68),vec3(.01,.13,.19),1.-exp(-wp.y*.047));
       float dist=distance(wp,cameraPosition);
       float rays=caustic(wp.xz*.91+wp.y*.42);
       vec3 tint=vec3(.006,.085,.15);
       float extinction=1.-exp(-max(0.,dist-6.)*mix(.031-.011*day,.00092,max(split,reveal)));
       vec3 sub=outgoingLight*mix(vec3(.52,.79,1.04),vec3(1.13,1.32,1.35),day)*(.83+rays*.21*(1.-.86*split));
       outgoingLight=mix(outgoingLight,mix(sub,tint,extinction),wet)*(1.+.43*split+.5*scan);
       #include <opaque_fragment>`);
   };
 }
 // Fine suspended matter in the inspection volume.
 const dustGeo=new T.BufferGeometry(),dustXYZ=new Float32Array(25650);
 let seed=19;
 function random(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296}
 for(let k=0;k<dustXYZ.length;k+=3){
   dustXYZ[k]=-35+70*random();dustXYZ[k+1]=-34+34*random();dustXYZ[k+2]=-35+80*random();
 }
 dustGeo.setAttribute('position',new T.BufferAttribute(dustXYZ,3));
 const dust=new T.Points(dustGeo,new T.ShaderMaterial({
   uniforms:{clockSec:shared.clockSec},transparent:true,blending:T.AdditiveBlending,depthWrite:false,
   vertexShader:`uniform float clockSec;varying float weight;
   void main(){vec3 p=position;p.x+=.5*sin(position.z+clockSec*.24);p.y+=.4*cos(position.x+clockSec*.42);
     vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv;
     gl_PointSize=clamp(32./max(.1,-mv.z),1.,5.);weight=.54*(1.-smoothstep(6.,33.,-mv.z));}`,
   fragmentShader:`varying float weight;void main(){gl_FragColor=vec4(.55,.88,1.,weight*(1.-smoothstep(.08,.49,length(gl_PointCoord-.5))));}`
 }));scene.add(dust);
 const hdr=target(true),half=target(),blur=target();
 hdr.depthTexture=new T.DepthTexture(1,1,T.UnsignedIntType);
 const post=new T.Scene(),ortho=new T.OrthographicCamera(-1,1,1,-1,0,1);
 const screen=new T.Mesh(new T.PlaneGeometry(2,2));screen.material.dispose();post.add(screen);
 const pixel=uniform(new T.Vector2()),planes=uniform(new T.Vector2());
 function pass(code,uniforms){
   return new T.ShaderMaterial({uniforms:{pixel,...uniforms},depthTest:false,depthWrite:false,
    vertexShader:'varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:'varying vec2 st;uniform vec2 pixel;uniform sampler2D src;\n'+code});
 }
 const bloom=`
 uniform vec2 axis;uniform float threshold;
 vec3 tap(float delta){
   vec3 c=texture2D(src,st+pixel*axis*delta).rgb;
   float l=max(c.r,max(c.b,c.g));
   return min(c,vec3(16.))*mix(1.,smoothstep(.87,2.45,l),threshold);
 }
 void main(){gl_FragColor=vec4(tap(0.)*.227027+(tap(1.3846)+tap(-1.3846))*.316216+(tap(3.2308)+tap(-3.2308))*.07027,1.);}`;
 const bright=pass(bloom,{src:uniform(hdr.texture),axis:uniform(new T.Vector2(2,0)),threshold:uniform(1)});
 const soften=pass(bloom,{src:uniform(half.texture),axis:uniform(new T.Vector2(0,2)),threshold:uniform(0)});
 const lineHeight=uniform(.5);
 const finish=pass(`
 uniform float split,clockSec,lineHeight,under;

 uniform sampler2D glow,zbuf;uniform vec2 planes;
 #include <tonemapping_pars_fragment>
 float viewZ(vec2 uv){float d=texture2D(zbuf,uv).x;return planes.x*planes.y/(planes.y-d*(planes.y-planes.x));}
 void main(){
  vec3 c=texture2D(src,st).rgb;
  vec3 low=(texture2D(src,st+vec2(pixel.x,0.)).rgb+texture2D(src,st-vec2(pixel.x,0.)).rgb+
    texture2D(src,st+vec2(0.,pixel.y)).rgb+texture2D(src,st-vec2(0.,pixel.y)).rgb)*.25;
  c=mix(c,low,.24*smoothstep(.07,.4,length(c-low)));
  float z=viewZ(st),occ=0.;
  vec2 dir=vec2(1.,0.);
  for(int i=0;i<8;i++){
    float dz=(z-viewZ(st+dir*pixel*(2.+float(i))))/max(z,.01);
    occ+=smoothstep(.002,.018,dz)*(1.-smoothstep(.04,.16,dz));
    dir=mat2(-.737,.676,-.676,-.737)*dir;
  }
  c=c*(1.-occ*.057)+texture2D(glow,st).rgb*.17;
  vec2 q=st-.5;
  float beams=.5+.26*sin(st.x*34.+st.y*7.+clockSec*.27)+.24*sin(st.x*77.+st.y*17.-clockSec*.39);
  float ripple=.002*sin(st.x*89.+clockSec*.96)+.0008*cos(st.x*213.-clockSec*1.3)+.0014*sin(st.x*51.+clockSec*.72)*cos(st.x*99.);
  float ridge=st.y-lineHeight+ripple;
  float lens=exp(-abs(ridge)*133.)*split;
  c=mix(c,texture2D(src,st+vec2(ripple*.8,ripple*3.6-.004)).rgb,lens*.89);
  c=mix(c,c*vec3(.52,.78,.92)+vec3(.001,.014,.023),split*(1.-smoothstep(-.006,.003,ridge)));
  c+=split*vec3(.05,.155,.183)*exp(-abs(ridge)*410.)*(.8+.49*sin(st.x*82.));
  c+=vec3(.006,.057,.078)*(beams*beams)*max(under*(1.-split),split*(1.-smoothstep(-.29,0.,ridge)))*st.y*st.y;
  c=ACESFilmicToneMapping(c*(1.-.54*dot(q,q)));
  gl_FragColor=vec4(c,1.);
  #include <colorspace_fragment>
 }`,{src:uniform(hdr.texture),glow:uniform(blur.texture),zbuf:uniform(hdr.depthTexture),planes,lineHeight,...shared,toneMappingExposure:uniform(.98)});
 function resize(w,h){
   hdr.setSize(w,h);pixel.value.set(1/w,1/h);w=Math.ceil(w/2);h=Math.ceil(h/2);
   for(const rt of [half,blur,reflected])rt.setSize(w,h);
 }
 function drawPass(mat,rt){screen.material=mat;renderer.setRenderTarget(rt);renderer.render(post,ortho)}
 const targetLook=new V();let dirty=true;
 function render(time,wind,focus,motion,xray,reveal){
   shared.reveal.value=reveal;
   const y=camera.position.y;
   shared.clockSec.value=time;
   shared.split.value=(1-T.MathUtils.smoothstep(Math.abs(y),.02,5));
   shared.under.value=1-T.MathUtils.smoothstep(y,-.25,.25);
   shared.day.value=wind?1:0;scene.environment=wind?daylight.texture:env.texture;
   shared.scan.value=xray?1:0;
   sun.set(camera.aspect<.7?-.58:-.72, .026,camera.aspect<.7?-.81:-.70).normalize();
   sand.position.y=-34.08;
   sky.position.copy(camera.position);
   const deep=y<-3;dust.visible=deep;
   key.color.setHex(deep?0xb5efff:wind?0xf7fbff:0xffce96);
   key.intensity=deep?4.3:wind?3.15:2.48;fill.intensity=wind&&y<0?2.35:1.72;
   shadows(wind,deep,!wind&&focus.x>68&&focus.y>8);
   sea.visible=!xray&&shared.split.value<.999;
   const translucent=y<0||reveal>0;
   if(sea.material.transparent!==translucent){
     sea.material.transparent=translucent;sea.material.depthWrite=!translucent;sea.renderOrder=translucent?3:0;
   }
   if((dirty||motion||mirrorCam.position.y+y>12.||mirrorCam.position.y+y< -12.)&&sea.visible&&y>0){
     mirrorCam.projectionMatrix.copy(camera.projectionMatrix);mirrorCam.position.copy(camera.position);mirrorCam.position.y=-y;
     targetLook.copy(focus);targetLook.y*=-1;
     mirrorCam.up.set(0,-1,0);mirrorCam.lookAt(targetLook);mirrorCam.updateMatrixWorld();
     mirrorVP.multiplyMatrices(mirrorCam.projectionMatrix,mirrorCam.matrixWorldInverse);
     field.visible=false;shared.mirroring.value=1;
     renderer.setRenderTarget(reflected);
     renderer.render(scene,mirrorCam);field.visible=true;shared.mirroring.value=0;dirty=false;
   }else if(!sea.visible||y<=0)dirty=true;
   renderer.setRenderTarget(hdr);renderer.render(scene,camera);
   planes.value.set(camera.near,camera.far);
   lineHeight.value=.5+.5*camera.matrixWorld.elements[9]*camera.projectionMatrix.elements[5]/Math.max(.05,Math.hypot(camera.matrixWorld.elements[8],camera.matrixWorld.elements[10]));
   drawPass(bright,half);drawPass(soften,blur);drawPass(finish,null);
 }
 function dispose(){
   for(const rt of [env,daylight,hdr,half,blur,reflected])rt.dispose();
   for(const m of [bright,soften,finish])m.dispose();
   slopesMap.dispose();screen.geometry.dispose();key.shadow.dispose();
 }
 return {coat,resize,render,dispose};
}
