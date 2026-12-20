import {visibleRings} from './visible_rings.js'
import {waterlineContacts} from './ultra_contacts.js'
import {windSlopes} from './ultra_spectrum.js'
import {field} from './ultra_wave.js'
import {seabed} from './ultra_depth.js'
import * as T from 'three'
import {noise} from './ultra_light.js'

// Eight engineering waves determine all structure and near-eye elevations.
// Extra crest relief fades in only on the open sea, away from these zones.
const vert=field+`
varying vec3 wp,nw;
varying vec2 capillarySlope;
varying float whiteTip;
varying vec4 mirrorUv;
uniform mat4 mirrorVP;
uniform float storm;
uniform vec2 wind;
uniform vec4 protectedXZ;
vec3 shortBand(vec2 p,vec4 east,vec4 north,vec4 a,vec4 phi,float distanceXZ){
 // Longer waves in the wind direction cross a shorter oblique band.
 east*=1.-.24*storm;
 north*=1.+.08*storm;
 vec4 k=sqrt(east*east+north*north);
 vec4 q=east*p.x+north*p.y-clockT*sqrt(9.81*k)+phi+storm*vec4(1.92,-1.28,2.25,3.71);
 // A phase compression steepens the forward face without raising
 // the maximum height. Fade out where the tessellation no longer
 // resolves the compressed wavelength. Include its Jacobian in slope.
 vec4 chop=.40*storm*(1.-smoothstep(vec4(17.),vec4(60.),distanceXZ*k));
 vec4 dq=1.+chop*cos(q-.44);
 q+=chop*sin(q-.44);
 vec4 u=cos(q);
 vec4 v=sin(q);
 vec4 w=a*(1.-smoothstep(vec4(42.),vec4(227.),distanceXZ*k));
 vec4 h=w*(u+.39*(2.*u*u-1.)+.145*u*(4.*u*u-3.));
 vec4 d=-w*v*dq*(1.+1.56*u+.435*(4.*u*u-1.));
 return vec3(dot(d,east),dot(h,vec4(1.)),dot(d,north));
}
void main(){
 vec2 x=position.xz+cameraPosition.xz-origin;
 vec3 wave=surface(x);
 // Reserve the exact sea under and around every imported member, and
 // around the lens. Resolved short swells then build up in open water.
 whiteTip=0.;
 capillarySlope=vec2(0.);
 if(hs>.4){
   vec2 outside=max(vec2(.0),abs(x-protectedXZ.xy)-protectedXZ.zw);
   float reach=length(position.xz);
   // The widest triangle influenced by the near band has a diagonal
   // below 6.8 m. Leave a guard wider than that to include interpolation.
   float strength=mix(.73*smoothstep(.4,1.55,hs),1.31*smoothstep(.4,5.,hs),storm);
   float deepBand=smoothstep(3.,10.,reach)*smoothstep(8.,16.,length(outside))*(1.-smoothstep(85.,153.,reach));
   // In the dense inner rings the longest affected triangle spans
   // less than .6 m. Preserve a separate metre-wide structural guard.
   float innerBand=smoothstep(1.2,3.,reach)*smoothstep(1.,3.,length(outside))*(1.-smoothstep(7.,15.,reach));
   float gain=strength*max(deepBand,.76*innerBand*(1.-storm));

   vec2 side=vec2(-wind.y,wind.x);
   mat2 frame=mat2(wind,side);
   vec2 p=x*frame;
   // Curved fronts interrupted by a crosswind, with analytic slopes.
   vec3 skew=p.y*vec3(.13,.29,.49)+vec3(1.,.21,2.68)-clockT*vec3(.27,-.19,.82);
   p.x+=storm*dot(sin(skew),vec3(2.48,.88,.49));
   p.y*=1.-.04*storm;
   vec3 tips=shortBand(p,vec4(.51,.78,.99,1.49),vec4(.28,-.55,.47,-.81),
                       vec4(.145,.094,.062,.048),vec4(.4,4.3,1.1,2.7),reach);
   tips+=shortBand(p,vec4(.88,1.23,1.92,2.53),vec4(.58,-.19,-.74,.66),
                   vec4(.048,.036,.028,.019),vec4(3.9,.91,4.1,1.7),reach);
   // Shorter ripples are resolved only by the dense inner rings.
   if(reach<15.&&storm<1.){
     vec2 oblique=vec2(.56*p.x+.83*p.y,.56*p.y-.83*p.x);
     vec3 ripples=shortBand(oblique,vec4(4.07,5.79,6.52,8.72),vec4(-1.82,3.96,-2.69,3.4),
                      vec4(.058,.042,.032,.026),vec4(1.48,4.48,1.86,5.33),reach);
     ripples.xz=mat2(.56,.83,-.83,.56)*ripples.xz;
     ripples*=.91*(1.-smoothstep(7.,15.,reach))*(1.-storm);
     tips+=ripples;
     capillarySlope=-frame*ripples.xz*gain;
   }
   tips.z*=1.-.04*storm;
   tips.z+=tips.x*storm*dot(cos(skew),vec3(.3224,.2552,.2401));
   tips*=gain;
   // Transfer the short-wave envelope to longer, resolved shoulders
   // before the outer rings run out of samples. Only a convex blend
   // of the two spectra may contribute to height. The longest diagonal
   // to 465 m remains within the offshore 24 m structural guard.
   if(storm>.0&&reach>34.&&reach<465.){
     vec3 shoulders=shortBand(x*frame,vec4(.094,.131,.178,.206),vec4(.03,-.049,.048,-.059),
                            vec4(.164,.132,.097,.087),vec4(2.1,.63,4.73,1.36),reach);
     float transfer=storm*smoothstep(34.,112.,reach);
     float rough=strength*smoothstep(24.,49.,length(outside))*(1.-smoothstep(242.,465.,reach));
     tips=mix(tips,shoulders*rough,transfer);
   }
   wave.xz+=frame*tips.xz;
   wave.y+=tips.y;
   whiteTip=tips.y;
 }
 wp=vec3(x.x+origin.x,wave.y,x.y+origin.y);
 nw=vec3(-wave.x,1.,-wave.z);
 float lod=1.-smoothstep(125.,1350.,length(wp-cameraPosition));
 wp.y=mix(tide,wp.y,lod);
 nw.xz*=lod;
 mirrorUv=mirrorVP*vec4(wp,1.);
 gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`
const frag=noise+`
varying vec3 wp,nw;
varying vec2 capillarySlope;
varying float whiteTip;
varying vec4 mirrorUv;
uniform vec2 mirrorScale;
uniform sampler2D spectrum,mirror,lowerMirror,behind,behindZ;
uniform vec3 legs[COUNT],sun,horizon,seaTint;
#ifdef PIPE_COUNT
uniform vec4 pipes[PIPE_COUNT],pipeBounds;
uniform vec3 pipeOffset;
#endif
uniform vec2 rake[COUNT];
uniform vec2 origin,screen,nearFar,current,wind;
uniform float night,dusk,storm,clockT,hs,tide,bed,cut,murk,flash,cloudy,foggy,windSpeed,eyeElevation;
uniform mat4 lens;
float depth(vec2 uv){
 float z=texture2D(behindZ,uv).r;
 return nearFar.x*nearFar.y/(nearFar.y*(1.-z)+nearFar.x*z);
}
float border(vec2 uv){
 vec2 edge=min(uv,1.-uv);
 return smoothstep(.003,.055,min(edge.x,edge.y));
}
// Slopes of a short directional spectrum. Attenuate unresolved bands first.
vec2 chop(vec2 p,float footprint,out float folding){
 vec2 slope=vec2(0.);
 float local=valueNoise(p*.31-wind*clockT*.36);
 float veer=(local-.5)*.58;
 float stretch=0.;
 vec2 dir=wind;
 float k=1.55;
 vec2 warp=p+.13*vec2(sin(p.y*1.87+clockT*.61),sin(p.x*2.36-clockT*.84));
 for(int i=0;i<12;i++){
   float j=float(i),a=1.19*sin(j*13.9+2.3);
   vec2 d=mat2(cos(a),sin(a),-sin(a),cos(a))*dir;
   float phase=k*dot(d,mix(p,warp,.72/(1.+k*.11)))+veer*(1.+.35*j)-clockT*sqrt(9.81*k+.000074*k*k*k)+j*4.58;
   float visible=1.-smoothstep(.75,3.2,k*footprint);
   float amp=(.038-.0021*j)*visible;
   slope+=amp*d*(sin(phase)+.13*sin(phase*2.));
   stretch+=amp*cos(phase);
   k*=1.423;
 }
 folding=stretch;
 return slope*(.61+.81*local);
}
// Optical slopes only. The engineering surface, waterline depth, and
// wave probes use exactly the same coordinates as before.
vec3 aerialSea(vec2 p,vec3 V,float footprint){
 mat2 axes=mat2(wind,vec2(-wind.y,wind.x));
 vec2 x=p*axes;
 float t=clockT;
 // Three decorrelated scales of gusts, advected downwind. Rotate each
 // octave so that the lattice and the wind don't share an axis.
 vec2 adv=x-vec2(t*(1.2+.19*windSpeed),.14*t);
 vec2 offset=vec2(valueNoise(adv*.0071+4.19),valueNoise(adv.yx*.0127+2.39))-.5;
 vec2 cell=adv+offset*54.;
 float windField=.49*valueNoise(cell/348.+5.4)
            +.32*valueNoise(mat2(.8,.6,-.6,.8)*cell/137.+2.74)
            +.19*valueNoise(mat2(.47,-.883,.883,.47)*cell/52.2-5.51);
 float gust=smoothstep(.375,.625,windField);
 float sea=smoothstep(.4,3.3,hs);
 float rough=mix(.39,1.34,gust)+.22*sea;
 // Local phase bending with deep-water dispersion. Independent packets
 // drift at group velocity. Irrational wavelength ratios avoid a beat grid.
 vec2 q=x+offset*16.+vec2(3.2,1.9)*sin(x.yx*vec2(.071,.099)+t*vec2(.14,-.16));
 vec4 k=.159*sqrt(vec4(1.,3.,7.,23.));
 vec4 a=vec4(.16,-.51,.78,-1.09);
 vec4 u=cos(a),v=sin(a);
 vec4 phase=(u*q.x+v*q.y)*k-t*sqrt(9.81*k);
 vec4 envelope=.18+.82*smoothstep(-.71,.83,sin((u*x.x+v*x.y-t*.5*sqrt(9.81/k))*k*.23+vec4(1.1,4.5,-.5,3.1)+4.*offset.yxxy));
 vec4 waves=sin(phase)*envelope*vec4(.030,.027,.023,.019)
            *(1.-smoothstep(vec4(.55),vec4(2.45),k*footprint));
 vec2 longSlope=vec2(dot(waves,u),dot(waves,v))*(.55+.64*gust+.8*sea);
 // Sample the band-limited slope spectrum in metres with independent
 // rotations. Use mip levels from the unperturbed footprint.
 vec2 dx=dFdx(x),dy=dFdy(x);
 mat2 turn=mat2(.644,.765,-.765,.644);
 vec2 drift=q+offset*8.;
 vec2 low=textureGrad(spectrum,(drift-vec2(3.13*t,.0))*.0097,dx*.0097,dy*.0097).xy-.5;
 vec2 mid=textureGrad(spectrum,(turn*drift-vec2(1.49*t,.12*t))*.0271,turn*dx*.0271,turn*dy*.0271).xy-.5;
 vec2 high=textureGrad(spectrum,(drift+.88*low-vec2(.83*t,.0))*.083,dx*.083,dy*.083).xy-.5;
 vec2 tilt=axes*(longSlope+rough*(.138*low+.144*(mid*turn)+.155*high));
 vec3 N=normalize(vec3(tilt.x,1.,tilt.y));
 vec3 R=reflect(-V,N);
 float mu=clamp(dot(V,N),.0,1.);
 float haze=1.-smoothstep(.06,.58,V.y);
 float F=.02037+.97963*pow(1.-max(.0,mix(mu,V.y,.54*haze)),5.);
 // Short wind seas spread the bright sky lobe. Sheltered water returns
 // more of the sky. Retain the perspective-correct reflected jacket.
 vec2 m=mirrorUv.xy/max(.0001,mirrorUv.w)*.5+.5;
 m+=(mat3(viewMatrix)*vec3(tilt.x,.0,tilt.y)).xy*vec2(.125,.16);
 vec3 mirrorRGB=texture2D(mirror,clamp(m,.003,.997)).rgb;
 vec3 sky=mix(vec3(.067,.177,.368),vec3(.265,.423,.565),haze);
 sky=mix(sky,horizon,.78*dusk+.64*cloudy*(1.-dusk));
 sky=mix(sky,mirrorRGB,border(m)*(.42-.26*haze));
 float shape=dot(tilt,V.xz);
 float face=clamp(.50+5.1*shape+.38*low.y,.0,1.);
 vec3 body=vec3(.0018,.055,.127)*pow(seaTint,vec3(.58))*(1.-.35*cloudy-.32*dusk);
 body*=(.71+.75*face+.08*murk)*(1.18-.45*gust);
 vec3 c=mix(body,sky,F*(1.-.32*gust))+
        vec3(.028,.059,.092)*(.21+face)*(.22+.78*haze)*(1.-.62*gust)*(1.-.72*dusk);
 // Soft cloud penumbra moves independently from the wind sea.
 vec2 cloudUV=(p+sun.xz*320./max(.45,sun.y))/418.+vec2(.013,.004)*t;
 float cover=smoothstep(.37,.72,fbm(cloudUV+offset*.22+3.87));
 // Resolve small, broken reflections from sky-facing facets down to
 // the pixel footprint, then integrate them into the broad sky lobe.
 vec2 fineAxis=turn*(drift+.48*mid+.92*low)-vec2(1.22,.11)*t;
 vec3 skin=textureGrad(spectrum,fineAxis*.058,turn*dx*.037,turn*dy*.037).xyz-.5;
 float facing=dot(axes*(skin.xy*turn),V.xz)+.25*low.y+.19*mid.x+.36*high.y;
 facing+=.16*dot(vec2(.8,.6),skin.xy)+.04*sea;
 float streak=smoothstep(.10,.49,facing)*(.35+smoothstep(-.25,.27,high.x+skin.z));
 float light=(1.-.79*cloudy)*(1.-.57*dusk);
 c+=vec3(.064,.093,.122)*light*streak*(.42+.76*gust);
 c+=vec3(.043,.071,.098)*light*smoothstep(.31,.53,facing+.13*skin.z)*(.25+.75*gust);
 c+=vec3(.029,.064,.077)*light*(.25+.75*face)*(1.-gust)*(1.-gust);
 c*=1.-cover*(.37-.14*cloudy);
 float alignment=clamp(dot(R,sun),0.,1.);
 float power=950./(1.+rough*rough*2.5+min(6.,footprint*.92));
 float glint=pow(alignment,power)*power*.005+.084*pow(alignment,48.);
 c+=mix(vec3(1.,.95,.77),vec3(1.,.41,.12),dusk)*glint*(1.-cloudy)*(1.-.86*cover);
 return c;
}
void main(){
 vec2 p=wp.xz-origin,st=gl_FragCoord.xy/screen;
 float dist=length(cameraPosition-wp);
 float footprint=max(length(dFdx(p)),length(dFdy(p)));
 float fade=1.-smoothstep(75.,345.,dist);
 vec3 V=normalize(cameraPosition-wp);
 float folding;
 vec2 slope=chop(p,footprint,folding);
 vec2 adv=p-current*clockT*.31;
 float r=fbm(adv*1.54+wind*clockT*.51);
 float b=fbm(adv.yx*3.6-wind.yx*clockT*.57);
 float fine=1.-smoothstep(.012,.095,footprint);
 vec2 side=vec2(-wind.y,wind.x);
 vec2 along=vec2(dot(p,wind),dot(p,side));
 // Along-wind phase diffusion keeps broad storm swells coherent
 // while interrupting long runs of parallel facets.
 vec2 drift0=vec2(valueNoise(p*.132+wind*clockT*.078),valueNoise(p.yx*.19+clockT*.059))-.5;
 along+=storm*(1.31*drift0+.34*vec2(r,b));
 vec2 drift=along+.32*vec2(sin(along.y*.68+clockT*.57),cos(along.x*.82+clockT*.29));
 mat2 turn=mat2(.857,.515,-.515,.857);
 vec3 a0=texture2D(spectrum,drift*.029-vec2(.057,.003)*clockT).rgb-.5;
 vec3 a1=texture2D(spectrum,turn*drift*.079-vec2(.092,-.013)*clockT).rgb-.5;
 vec3 a2=texture2D(spectrum,drift*turn*.32-vec2(.205,.034)*clockT,-.67).rgb-.5;
 vec3 a3=texture2D(spectrum,turn*along*.94-vec2(.31,.055)*clockT,-.63).rgb-.5;
 float breeze=clamp(.65+.047*windSpeed,.72,1.42);
 mat2 basis=mat2(wind,side);
 vec2 facet=basis*(a0.xy*.27+(a1.xy*turn)*.224);
 vec2 micro=basis*(turn*a2.xy*.26+(a3.xy*turn)*.174);
 vec3 detail=texture2D(spectrum,mat2(.46,-.89,.89,.46)*drift*.14-vec2(.063,.125)*clockT,-.62).rgb-.5;
 micro+=basis*detail.xy*.184;
 vec3 gust=texture2D(spectrum,turn*drift*.013-vec2(.042,.004)*clockT,-.6).rgb-.5;
 vec2 arc=along+.83*gust.xy;
 vec3 breaker=texture2D(spectrum,arc*vec2(.038,.018)-vec2(.098,-.004)*clockT,-.68).rgb-.5;
 facet+=basis*(.29+.19*storm)*gust.xy+basis*(.17+.23*storm)*breaker.xy;
 // Lens-scale capillaries are most visible just above a wave. Use a
 // nonparallel pair of advected bands to break up the grazing reflection.
 float close=1.-smoothstep(.64,3.8,dist);
 vec3 filmA=texture2D(spectrum,turn*along*2.78-clockT*vec2(.67,.09)).rgb-.5;
 vec3 filmB=texture2D(spectrum,drift*7.13+filmA.xy*.011-clockT*vec2(1.56,-.21)).rgb-.5;
 micro+=basis*(filmA.xy*.235+turn*filmB.xy*.178)*close;
 // Steeper forward faces, rounder backs. Keep a coherent ridge
 // across many capillary wavelengths instead of perturbing every pixel.
 vec2 patchUV=p*.115-wind*clockT*.16;
 vec2 ripple=vec2(fbm(patchUV),fbm(patchUV.yx+13.2))-.5;
 vec2 swash=vec2(valueNoise(along*.35+clockT*.08),valueNoise(along*.39-clockT*.13));
 vec2 q0=along+swash*1.38+ripple*1.77+.074*gust.xy;
 vec3 s0=vec3(dot(q0,vec2(3.4,1.15)),dot(q0,vec2(4.51,-2.64)),dot(q0,vec2(2.72,-.15)))-clockT*vec3(5.93,7.16,5.18);
 s0+=vec3(.88,.7,1.13)*a0.xyz;
 vec3 roll=sin(s0+.37*sin(s0)+vec3(.61,.45,.58)*cos(s0.zxy));
 vec2 rise=vec2(dot(roll,vec3(.086,.054,.092)),dot(roll,vec3(.036,-.071,.012)));
 float crisp=1.-smoothstep(.085,.55,footprint);
 float openSea=smoothstep(3.2,16.5,dist)*(1.-.77*storm);
 facet=mix(facet,facet*.71+basis*rise*.95*crisp,openSea);
 micro*=1.-openSea*.76;
 slope*=1.-openSea*.34;
 // At grazing angles the footprint is long in the viewing direction.
 // Integrate along the long axis without blurring the transverse ripples.
 vec2 bay=turn*(along+.67*ripple+.34*gust.xy)*vec2(.077,.043)-vec2(.082,.017)*clockT;
 vec2 gx=dFdx(bay),gy=dFdy(bay);
 float widthX=length(gx),widthY=length(gy);
 vec2 major=widthX>widthY?gx:gy;
 float lodAxis=log2(max(.0001,256.*max(min(widthX,widthY),.36*max(widthX,widthY))));
 vec3 transverse=(textureLod(spectrum,bay-major*.33,lodAxis).xyz+
                  textureLod(spectrum,bay,lodAxis).xyz+
                  textureLod(spectrum,bay+major*.33,lodAxis).xyz)/3.-.5;
 float distant=smoothstep(14.,44.,dist)*(1.-smoothstep(116.,325.,dist))*(1.-.76*storm);
 facet+=distant*basis*(transverse.xy*turn)*.31;
 vec3 N=nw;
 N.xz+=((facet+slope)*breeze+micro*(.75+.45*breeze+.36*storm))*fade;

 N.xz+=ripple*(.32+.26*storm)*(1.-smoothstep(120.,660.,dist));
 if(storm>.5){
   vec2 cell=p*1.55;
   float age=fract(clockT*2.+hash21(floor(cell)));
   vec2 d=fract(cell)-.5;
   N.xz+=d*cos(69.*(length(d)-age*.44))*exp(-38.*abs(length(d)-age*.44))*(1.-age)*fade;
 }
 N=normalize(N);
 bool below=!gl_FrontFacing;
 if(below)N=-N;
 float cosine=clamp(dot(N,V),.001,1.);
 float fres=.02037+.97963*pow(1.-cosine,5.);
 vec2 uv=mirrorUv.xy/max(.0001,mirrorUv.w)*.5+.5;
 vec2 perturb=(mat3(viewMatrix)*vec3(N.x,0.,N.z)).xy;
 uv+=perturb*vec2(.18,.29)*fade;
 vec3 reflected=mix(horizon*.54,(below?texture2D(lowerMirror,mirrorScale*clamp(uv,.002,.998)).rgb:texture2D(mirror,mirrorScale*clamp(uv,.002,.998)).rgb),border(uv));
 vec3 sunTint=mix(vec3(1.,.95,.76),vec3(1.,.37,.076),dusk);
 sunTint=mix(sunTint,vec3(.19,.42,.8),night);
 float spec=max(0.,dot(reflect(-V,N),sun));
 vec3 dx=dFdx(N),dy=dFdy(N);
 float slopeVariance=min(.006,.051*(dot(dx,dx)+dot(dy,dy)));
 float power=1800./(1.+1800.*slopeVariance);
 float crest=(wp.y-tide)/max(.08,hs);
 float back=pow(max(0.,dot(normalize(sun+vec3(0,.22,0)),-V)),3.);
 // Probe the color/depth prepass along the Snell ray. Reject hits on foreground.
 vec3 eyeP=(viewMatrix*vec4(wp,1.)).xyz;
 float gap=max(0.,depth(st)+eyeP.z);
 vec3 smoothN=normalize(nw+vec3(micro.x,0.,micro.y)*close*.56+vec3(facet.x,0.,facet.y)*breeze*.81+vec3(slope.x,0.,slope.y)*.46);
 if(below)smoothN=-smoothN;
 vec3 ray=refract(-V,smoothN,below?1.333:.7502);
 vec3 eyeRay=mat3(viewMatrix)*ray;
 float path=min(gap/max(.25,-eyeRay.z),max(.1,wp.y-bed)/max(.38,-ray.y));
 vec4 probe=lens*vec4(eyeP+eyeRay*min(12.,path),1.);
 vec2 hit=probe.xy/max(.001,probe.w)*.5+.5;
 vec2 offset=hit-st;
 float aperture=smoothstep(.0,.24,-eyeP.z-nearFar.x);
 hit=st+offset*min(aperture,.093/max(.001,length(offset)));
 float dz=depth(hit)+eyeP.z;
 float valid=border(hit)*smoothstep(.12,.52,dz)*smoothstep(.005,.49,gap);
 // When a distorted probe crosses a silhouette, retain the nearest
 // valid sample on its own side of the foreground depth discontinuity.
 vec2 middle=mix(st,hit,.55);
 float md=depth(middle)+eyeP.z;
 float confidence=smoothstep(.08,.33,md);
 vec2 safe=mix(st,middle,confidence*smoothstep(.03,.46,gap));
 hit=mix(safe,hit,valid*confidence);
 float span=max(.0,depth(hit)+eyeP.z);
 float column=min(span/max(.23,-eyeRay.z),max(.1,wp.y-bed)/max(.34,-ray.y));
 // Keep saturated metal visible only across a short optical path.
 vec2 blurExtent=clamp((abs(dFdx(hit))+abs(dFdy(hit)))*.43,vec2(.86)/screen,vec2(.0036));
 vec3 source=(texture2D(behind,hit+blurExtent*vec2(.85,.32)).rgb+
              texture2D(behind,hit+blurExtent*vec2(-.32,.85)).rgb+
              texture2D(behind,hit-blurExtent*vec2(.85,.32)).rgb+
              texture2D(behind,hit-blurExtent*vec2(-.32,.85)).rgb)*.25;
 source*=mix(vec3(1.),vec3(.47,.72,.74),smoothstep(.12,3.5,column));
 vec3 transmission=exp(-vec3(.265,.091,.063)*column*(.54+murk*2.8));
 vec3 body=mix(vec3(.001,.070,.078),vec3(.008,.184,.149),exp(-.071*column));
 body+=(.15+back*.84)*vec3(.015,.245,.132)*smoothstep(.17,.77,crest+folding*.52+a0.z*.34);
 body*=(1.-.86*night-.48*dusk)*(1.-.49*storm);
 // Masking by unresolved short wave facets keeps glancing sky from bleaching out.
 float grazing=1.-smoothstep(.02,.54,abs(V.y));
 float masking=(1.-.62*grazing)*(1.-.16*storm);
 reflected*=masking;
 // Averaged short-wave reflection near the entrance pupil. A nearby crest
 // can project past both edges of the planar map in a single pixel.
 vec3 wetRim=mix(horizon*vec3(.28,.47,.57),vec3(.009,.048,.051),.45+.32*filmA.z);
 reflected=mix(reflected,wetRim*(1.+filmA.z*.75+.44*filmB.z),.63*close*grazing);
 float sparkle=smoothstep(.15,.39,detail.z+a2.z*.41+a1.z*.34);
 float grainLight=.12+.88*max(0.,dot(N,normalize(sun+vec3(.0,1.,.0))));
 body*=.94+.18*a1.z+.09*detail.z+.09*a2.z;
 reflected*=mix(vec3(.65,.86,.78),vec3(1.),smoothstep(.09,.58,cosine));
 float grazingLobe=mix(.058,.31,1.-smoothstep(1.8,7.,column))*pow(1.-cosine,1.92);
 fres=mix(fres,max(fres,grazingLobe),smoothstep(.19,2.,column));
 vec3 c=mix(body*(1.-transmission)+transmission*source,reflected,fres);
 // Fresnel from a partially resolved capillary lobe. Retain low-angle sky
 // sparkle even when the primary specular probe hits the dark jacket.
 float lobe=pow(max(0.,dot(normalize(reflect(-V,N)),sun)),35.);
 c+=vec3(.015,.045,.048)*pow(1.-cosine,1.5)*(.6+.8*a1.z+.36*detail.z)*(1.-night);
 c+=sunTint*(.031+.11*storm)*lobe*(.26+.75*max(0.,a1.x))*(1.-night);
 c+=vec3(.014,.021,.023)*sparkle*grainLight*(.25+.81*(1.-cosine))*(1.-night)*(1.-.4*dusk);
 c+=storm*(1.-night)*vec3(.009,.012,.012)*(.67+.83*max(.0,dot(N,V)));
 c+=vec3(.001,.014,.009)*grazing*smoothstep(.0,.46,crest)*(1.-night);
 float rippleLight=pow(max(dot(reflect(-V,N),sun),0.),55.);
 c+=sunTint*rippleLight*(1.-cloudy)*(.058+.32*max(0.,filmA.z)*close);
 float curtain=pow(max(dot(reflect(-V,N),normalize(vec3(-.34,.18,-.78))),0.),17.);
 c+=storm*curtain*vec3(.127,.11,.094)*(.38+.59*r);
 float glare=1.-.965*cloudy-.82*foggy;
 c+=sunTint*(8.1*power/1500.*pow(spec,power)+.38*pow(spec,226.)+.025*pow(spec,12.))*max(0.,glare);
 // Sky patches just above the horizon light coherent windward facets.
 // The longest slopes define the lobe, the unresolved capillaries
 // determine its width and break it into narrow glints.
 vec3 sheenN=normalize(N+vec3(micro.x,.0,micro.y)*.54);
 vec3 bounce=reflect(-V,sheenN);
 float highSky=smoothstep(.18,.4,bounce.y);
 float glitter=pow(max(.0,dot(bounce,sun)),710.);
 float sheet=smoothstep(.35,.74,cosine)*smoothstep(.14,.5,bounce.y);
 float skyBand=smoothstep(.13,.27,bounce.y)*(1.-smoothstep(.33,.56,bounce.y));
 float horizonSun=pow(max(.0,dot(normalize(bounce.xz+vec2(.00001)),normalize(sun.xz+vec2(.00001)))),5.);
 float facets=clamp(.71+detail.z*.84+a2.z*.5,0.,1.);
 float angular=smoothstep(.05,.28,cosine)*(1.-smoothstep(.24,.58,cosine));
 float skyLight=skyBand*angular*facets*.78;
 float day=(1.-night)*(1.-.93*storm)*(1.-.74*dusk);
 float scatter=day*openSea*fade;
 c*=mix(vec3(1.),vec3(.63,.89,.9),scatter*(.5+.5*highSky));
 c+=scatter*(vec3(.16,.214,.248)*skyLight*(.31+1.42*horizonSun)+vec3(.079,.105,.14)*skyBand*sheet*facets);
 c+=scatter*sunTint*glitter*.87;
 vec2 combCoord=turn*(drift+.54*gust.xy+.31*swash+.14*facet);
 vec3 creases=texture2D(spectrum,combCoord*vec2(.21,.126)-clockT*vec2(.22,.013),-.42).xyz-.5;
 vec2 narrow=facet+.23*creases.xy+.09*micro;
 vec3 cap=normalize(nw+vec3(narrow.x,.0,narrow.y));
 float skyFilm=reflect(-V,cap).y;
 float capRim=smoothstep(.21,.31,skyFilm)*(1.-smoothstep(.33,.45,skyFilm));
 c+=vec3(.126,.172,.176)*scatter*capRim*smoothstep(.08,.45,.65*creases.z+.56*detail.z+.2*a2.z)*(.62+1.33*horizonSun);
 float compression=crest+folding*2.4;
 float white=smoothstep(.45-.24*storm,.80-.17*storm,compression+.34*(r+b-1.)+.41*a0.z)*smoothstep(.65,5.8,hs);
 float turbulence=clamp(.5+.73*a1.z+.64*a2.z+.5*(r-.5),0.,1.);
 float washMask=smoothstep(.16,.74,turbulence+.24*(b-.5));
 // Scene depth catches the sloping braces as well as legs. Near
 // grazing incidence their projected contact region becomes thin.
 float oblique=smoothstep(.13,.52,hs)*(1.-smoothstep(.28,.79,V.y));
 float contact=(1.-smoothstep(.0,(.23+.119*hs)*(1.+.58*oblique),gap))*(.18+.82*washMask);
 float wake=0.,touch=0.;
 float energy=smoothstep(.13,4.6,hs);
 float airy=smoothstep(.03,2.3,cameraPosition.y-eyeElevation);
 vec2 leeward=normalize(wind+.35*current);
 for(int i=0;i<COUNT;i++){
   vec2 radial=p-legs[i].xy-rake[i]*(wp.y-tide);
   float radius=legs[i].z;
   if(radius<.01)continue;
   vec2 radialDir=normalize(radial+vec2(.0001));
   float impact=smoothstep(-.35,.72,crest-.44*dot(radialDir,wind)+dot(radialDir,nw.xz));
   float brokenFront=smoothstep(.28,.69,.41*r+.29*b+.34*turbulence+.18*gust.y);
   float d=abs(length(radial)-radius+(.075+.26*energy)*(r-.5));
   float width=(.054+.13*impact+.41*energy)*(.45+.94*brokenFront);
   float froth=(1.-smoothstep(.0,width,d))*brokenFront*(.07+.93*impact);
   vec2 lee=vec2(dot(radial,leeward),dot(radial,vec2(-leeward.y,leeward.x)));
   float behindLeg=max(0.,lee.x);
   float drift=lee.y+.15*sin(3.2*lee.x-clockT*1.65)+.27*(r-.5);
   float tail=smoothstep(.0,radius,lee.x)*exp(-behindLeg/(.64+1.38*energy+.48*length(current)));
   tail*=1.-smoothstep(.02,.32+.12*behindLeg,abs(abs(drift)-radius));
   touch=max(touch,froth+tail*brokenFront*.65);
   wake=max(wake,tail*brokenFront*(.16+.76*energy));
   contact=max(contact,froth*(.33+.75*energy));
 }
 float comb=fbm(vec2(dot(adv,wind)*2.9,dot(adv,vec2(-wind.y,wind.x))*.56)+.65*r);
 white*=smoothstep(.13,.67,comb)*(1.-smoothstep(.18,.91,footprint));
 float raw=max(white,max(contact,wake*.97));
 vec2 wash=vec2(dot(adv,wind)*.68,dot(adv,side)*1.47)+vec2(r,b)*.21;
 vec3 silk=texture2D(spectrum,wash*.31-vec2(clockT*.13,0.)).rgb-.5;
 float pore=texture2D(spectrum,wash*1.54+silk.xy*.012).b;
 float lace=(b-.5)*1.08+(r-.5)*.74+silk.z*.42+fine*(pore-.5)*.34;
 float cells=texture2D(spectrum,.74*wash+.028*silk.xy).a;
 float foam=smoothstep(.23,.81,raw+lace*min(1.,raw*3.))*(.62+.38*pore)*fade;
 float fan=smoothstep(.14,.67,raw)*smoothstep(.16,.51,abs(silk.z+.18*silk.y));
 foam=mix(foam,max(foam*.76,fan*.79),.53);
 float ridge=crest+folding*1.75+.57*a0.z+.21*a1.z;
 float blown=smoothstep(.24,.68,ridge+.29*(comb-.5));
 foam=max(foam,storm*blown*(.46+.31*silk.y)*fade*(1.-smoothstep(.25,1.65,footprint)));
 foam*=.5+.5*smoothstep(.035,.18,abs(silk.z+.23*silk.x));
 float opening=texture2D(spectrum,.159*wash+.019*silk.xy).a;
 foam=mix(foam,foam*(.47+.63*cells)+.11*raw*cells,fine);
 foam*=1.-.37*fine*smoothstep(.59,.94,opening+.28*silk.z);
 foam*=.91+.21*max(-.42,silk.z);
 vec2 windTrail=vec2(along.x-clockT*1.1,along.y)+.65*gust.xy+.29*a0.xy;
 float streak=texture2D(spectrum,windTrail*vec2(.016,.19)).b;
 float driving=crest+.88*breaker.z+.79*gust.z+1.94*folding+.35*a1.z;
 float spray=smoothstep(.27,.83,driving+.31*(b-.5));
 float streamer=smoothstep(.48,.87,streak+.26*a1.z)*smoothstep(-.37,.49,driving);
 float streakB=texture2D(spectrum,windTrail*vec2(.036,.48)+.032*silk.xy).b;
 float stormFoam=(spray*(.41+.43*silk.z+.48*(r-.5))+.39*streamer)*fade;
 stormFoam*=.65+.77*streakB;
 foam=max(foam,stormFoam*.72*storm*(1.-smoothstep(.21,1.27,footprint)));
 foam=clamp(foam,0.,1.);
 // Drainage breaks the edge of each streak into a branching rim. The
 // fine layer uses the advected world coordinate, not a screen noise mask.
 vec2 strand=turn*(windTrail+silk.xy*.057+a2.xy*.048);
 vec4 bubble=texture2D(spectrum,strand*vec2(.28,.57),-.83);
 float rip=texture2D(spectrum,windTrail*vec2(.191,.61)+a1.xy*.15,-.86).b;
 float frothNoise=clamp((rip-.5)*1.64+(bubble.z-.5)*1.25+.59*(bubble.a-.27),-.94,1.);
 float torn=smoothstep(.145,.51,foam+.39*frothNoise);
 float laceMask=min(1.,foam*9.6);
 float roughFoam=foam*(.39+.28*bubble.a)+torn*laceMask*(.39+.19*rip);
 float roller=smoothstep(.34,.81,driving+.37*(streak-.5)+.31*a2.z);
 float streakEdge=smoothstep(.29,.65,roller+.65*(rip-.52)+.84*bubble.a-.23);
 float mist=storm*streakEdge*roller*smoothstep(.38,.64,streakB+.23*silk.z);
 roughFoam=max(roughFoam,mist*(.65+.31*bubble.x));
 foam=mix(foam,roughFoam,1.-smoothstep(.11,.8,footprint));
 float offshore=.7*storm*smoothstep(35.,108.,dist)*(1.-smoothstep(250.,460.,dist));
 foam+=offshore*smoothstep(.17,.67,driving+breaker.z+.34*(streak-.5))*(.24+.44*streak);
 foam=clamp(foam,.0,1.);
 // Vorticity at the crest pulls foam apart, exposing small irregular
 // patches of darker water between sunlit filaments.
 vec2 shear=turn*(windTrail+gust.xy*.42+silk.xy*.045);
 vec4 froth=texture2D(spectrum,shear*vec2(.25,.46),-.55);
 float edgeMask=smoothstep(.31,.69,.74*froth.z+.44*bubble.z+.25*froth.a+.47*foam-.33);
 float tipped=smoothstep(.31,.58,.43*silk.z+.39*streakB+.5*froth.z);
 float flake=smoothstep(.18,.57,comb+.42*breaker.z+.15*creases.z+.24*(r-.5));
 // The whole elevated swell does not break. Restrict the dense white
 // layer to steep, overturning faces and isolated aerated tips.
 float steep=smoothstep(.034,.28,abs(dot(nw.xz,wind))+.072*breaker.z+.088*r);
 float surge=smoothstep(.27,.72,crest);
 float crestCap=smoothstep(.44,.72,.31*r+.33*b+.33*comb+.36*breaker.z+.42*gust.z+.36*folding);
 float retained=clamp(.54*steep+.67*crestCap+.19*edgeMask,.16,1.);
 foam*=mix(1.,.18+.78*retained,storm*surge*(1.-smoothstep(.21,.72,contact)));
 foam*=mix(1.,(.25+.56*edgeMask+.44*tipped)*(.62+.41*flake-.21*surge),storm);
 float trim=smoothstep(.05,.48,crest)*(1.-smoothstep(.11,.51,contact));
 foam*=1.-storm*trim*(.32+.22*(1.-tipped));
 foam=mix(foam,smoothstep(.099,.87,foam),.53*storm);
 foam=max(foam,.38*storm*steep*edgeMask*smoothstep(.42,.62,driving)*smoothstep(.44,.69,streakB)*fade);
 // Films thin from the centre, leaving a cloudy rim around dark cells.
 // Average the film coverage past the angular resolution of the pixel.
 vec2 spin=vec2(silk.z,.7*silk.x)+.84*gust.xy+turn*detail.xy*.18;
 vec2 filmUV=(turn*wash)*vec2(.26,.49)+.048*spin;
 vec4 bark=texture2D(spectrum,filmUV+vec2(-.18,.02)*clockT,-.72);
 vec4 frothTip=texture2D(spectrum,turn*filmUV*2.15+.041*bark.xy+clockT*vec2(.071,-.387),-.53);
 float shell=smoothstep(.14,.61,bark.a*.58+frothTip.a*.65+.18*bark.z);
 float broken=.32*shell+.46*frothTip.z+.43*bark.z;
 float edgeCover=smoothstep(.14,.58,foam+.83*(broken-.55));
 float rim=mix(foam*(.54+.44*broken),edgeCover*min(1.,foam*3.4),.55);
 float aeration=(.49+.48*storm)*(1.-smoothstep(.054,.39,footprint));
 foam=mix(foam,rim,aeration)*mix(1.,.74+.21*shell,storm);
 // Soften the outer fringe around the contact zone as it breaks up.
 float fringe=smoothstep(.025,.35,contact)*(1.-storm);
 foam=mix(foam,.79*foam+.21*smoothstep(.0,.94,foam+.15*contact),fringe);
 foam=clamp(foam,.0,1.);
 // Leave the diffuse core at active crests and structure impacts.
 float crestOnly=smoothstep(.15,.61,crest+.84*folding+.43*breaker.z);
 float openFoam=day*openSea*(1.-smoothstep(.02,.19,max(contact,wake)));
 foam*=1.-(.45+.186*(1.-crestOnly)*(1.-storm))*openFoam;

 // Surface tension draws the thinning, dispersing sheet into connected
 // strands, on top of a dense bed of unresolved bubbles at the impact.
 vec2 netUV=vec2(dot(adv,wind),dot(adv,side))-.16*vec2(clockT,.0)+.31*gust.xy+.085*a1.xy+.017*silk.xy;
 vec4 scales=texture2D(spectrum,netUV*vec2(.28,.41)+.008*silk.xy,-.55);
 vec4 filaments=texture2D(spectrum,turn*netUV*vec2(.63,.84)+.018*scales.xy,-.46);
 float network=clamp(.69*scales.a+.44*filaments.a+.15*shell,.0,1.);
 float envelope=smoothstep(.043,.57,max(contact*1.41,wake)*(.93+.61*silk.x+.35*gust.x));
 float aerated=smoothstep(.25,.79,foam+.37*silk.z+.24*scales.z+.18*gust.x);
 float island=smoothstep(.25,.56,.54*foam+.31*silk.z+.72*bark.z+.26*scales.z-.27);
 float netFoam=max(foam*(.091+.94*network+.43*aerated),envelope*(.031+.782*network)*(.27+.78*island));
 // The compressed outer rim is dense in the oncoming flow, torn
 // along the tangent. Keep a narrow strip of air at the impact.
 float burst=smoothstep(-.27,.36,.81*silk.z+.63*a1.y+.48*gust.x+.34*scales.y-.18);
 float aerationEdge=1.-smoothstep(.009,(.114+.221*oblique)*(.59+.66*burst),gap);
 netFoam=mix(netFoam,netFoam*.456+.27+.341*burst,aerationEdge);
 foam=mix(foam,netFoam,.93*day*(1.-smoothstep(.018,.066,footprint)));
 foam*=1.-storm*(1.-smoothstep(.04,.62,contact));
 // A submerged face uses the foam field but replaces all air-side
 // lighting. Avoid computing the unused sky and storm lobes for it.
 if(!below){
  c=mix(c,vec3(.77,.9,.94)*(1.-night*.84-dusk*.44)*(1.-storm*.37)*(.51+.75*b),foam);
 // Forward-scattered light in the thin, grazing entry path.
 c+=vec3(.006,.027,.033)*grazing*(1.-night)*(.8+.43*filmA.z);
 // Directional sky lobe and sharp glancing reflection on the forward
 // rim, masked by leeward faces. Avoid amplifying unresolved normal noise.
 float sunward=dot(normalize(V.xz+vec2(.000001)),normalize(-sun.xz+vec2(.0001)));
 float attenuation=(1.-night)*(1.-.74*storm)*(1.-.76*dusk);
 float facetLight=pow(max(0.,dot(reflect(-V,N),normalize(vec3(-V.x,.29,-V.z)))),12.);
 float sideRim=smoothstep(.22,.48,abs(N.x)+.42*abs(N.z));
 float shine=smoothstep(.17,.32,reflect(-V,N).y)*(1.-smoothstep(.34,.53,reflect(-V,N).y));
 float edgeSheen=pow(1.-cosine,4.4);
 c*=mix(vec3(1.),vec3(.71,.90,.84),attenuation*smoothstep(3.,13.,dist));
 c+=vec3(.064,.106,.11)*edgeSheen*(.68+.64*facetLight)*attenuation;
 c+=vec3(.034,.044,.041)*shine*sideRim*attenuation*max(.2,.41+.56*sunward);
 float turbulent=smoothstep(.04,.44,a1.z+.55*detail.x+.47*breaker.z);
 c+=vec3(.002,.014,.012)*turbulent*(.54+.47*cosine)*(1.-night)*(1.-storm*.63);
 // At grazing incidence the physical near-field footprint tends to
 // infinity along the ray. Integrate a reflected sky distribution over
 // an anisotropic angular footprint aligned with the visible wave tangent.
 vec2 windowP=(viewMatrix*vec4(-V,.0)).xy;
 vec2 fieldP=vec2(windowP.x,windowP.y+.022*sin(windowP.x*7.71+.4*clockT)+.009*cos(windowP.x*11.4-.29*clockT));
 vec2 uvLens=fieldP*vec2(.71,5.17)+clockT*vec2(-.029,.094);
 vec3 lensWaves=texture2D(spectrum,fieldP*vec2(.18,1.6)+clockT*vec2(.028,-.074)).xyz-.5;
 vec3 fresh=texture2D(spectrum,uvLens+.041*lensWaves.xy,-.78).xyz-.5;
 vec3 smallLens=texture2D(spectrum,fieldP*vec2(2.04,8.18)+.042*fresh.xy+clockT*vec2(.093,.068),-.93).xyz-.5;
 vec2 waveN=vec2(fresh.x+.53*smallLens.x,.69*fresh.y+.45*smallLens.y)+lensWaves.xy;
 vec3 facetN=normalize(nw+.52*vec3(waveN.x,0.,waveN.y));
 vec3 skyRay=reflect(-V,facetN);
 float band=smoothstep(-.21,.43,skyRay.y+.34*smallLens.z+.52*fresh.z);
 vec3 glow=mix(vec3(.046,.105,.157),vec3(.144,.219,.285),band);
 float lensGlint=pow(max(.0,dot(skyRay,sun)),211.);
 float ts=dot(normalize(-V.xz+vec2(.00001)),normalize(sun.xz+vec2(.00001)));
 float spark=pow(max(.0,ts),5.)*smoothstep(.43,.85,.85*smallLens.x+fresh.y+.21*lensWaves.z+.21);
 glow+=sunTint*(lensGlint*.98+.31*spark)*(1.-cloudy);
 glow*=.98+.29*lensWaves.z+.24*fresh.z+.24*smallLens.z;
 // The reflected sky narrows alongside the meniscus. Near tangency,
 // the wave shadow constrains both the highlight width and its intensity.
 float lensShade=smoothstep(-.21,.17,skyRay.y+.51*lensWaves.x-.27*fresh.x);
 float lensStrip=exp(-7.7*abs(.11-skyRay.y+.39*lensWaves.z+.13*smallLens.x));
 glow*=.78+.27*lensShade;
 glow+=vec3(.053,.067,.078)*lensStrip*(.38+.83*lensShade);
 // Blend with local reflected light as a ray leaves the near surface.
 float edgeDistance=smoothstep(.29,.95,dist);
 vec3 rimTint=mix(vec3(.043,.104,.137),vec3(.129,.208,.243),band);
 glow=mix(glow,rimTint,.29*edgeDistance);
 glow+=vec3(.024,.041,.045)*edgeDistance*smoothstep(.15,.54,fresh.z+.67*lensWaves.x);
 float wetBand=(1.-smoothstep(.14,.59,abs(eyeElevation-cameraPosition.y)))*(1.-smoothstep(1.18,4.33,dist));
 c=mix(c,glow*(1.-night*.93)*(1.-storm*.74),wetBand*.94);
 // Ripples on the narrow sky reflection survive a partial crossing.
 // Only modify reflected light, leaving the surface location intact.
 float spot=smoothstep(.035,.35,smallLens.z+.6*fresh.x+.37*lensWaves.z);
 c+=day*wetBand*vec3(.024,.038,.042)*(.28+.72*spot)*(.47+.53*band);
 c+=flash*vec3(.29,.43,.57);
 float grey=dot(c,vec3(.299,.587,.114));
 c=mix(c,grey*vec3(.88,.97,1.01),.68*storm);
 float facing=smoothstep(.31,.61,capRim*.31+.36*creases.z+.31*breaker.z+.36*a1.z+.15);
 c+=storm*vec3(.023,.02,.017)*facing*fade;
 // Multiple highlights at grazing incidence on the sun-facing slopes.
 float lowSun=day*(1.-cloudy)*grazing*smoothstep(.36,1.03,dist)*(1.-smoothstep(5.,13.,dist));
 float lowGlint=smoothstep(.1,.38,bounce.y)*(1.-smoothstep(.49,.92,bounce.y));
 c+=sunTint*lowSun*horizonSun*lowGlint*(.056+3.85*smoothstep(.21,.56,detail.z+.29*a2.z+.51*creases.z+.48*smallLens.x));
 // Resolved capillary reflections across the low-angle entrance pupil.
 float pupil=day*(1.-cloudy)*grazing*(1.-smoothstep(.055,.26,abs(eyeElevation-cameraPosition.y)))*smoothstep(.45,1.19,dist)*(1.-smoothstep(5.,11.,dist));
 vec2 nearFlow=vec2(dot(adv,wind),dot(adv,side));
 vec2 skinUV=nearFlow*vec2(.81,.52)+.017*fresh.xy-.14*clockT;
 vec3 skin1=texture2D(spectrum,skinUV,-.62).xyz-.5;
 vec3 skin2=texture2D(spectrum,turn*skinUV*2.3+.023*skin1.xy-.15*clockT,-.28).xyz-.5;
 vec2 filmslope=basis*(.24*skin1.xy+.13*skin2.xy)+.11*micro;
 filmslope+=.084*smallLens.xy+.057*fresh.xy+.067*lensWaves.xy;
 vec3 mirrorN=normalize(nw+vec3(filmslope.x,.0,filmslope.y));
 vec3 lowRay=reflect(-V,mirrorN);
 float lowMirror=smoothstep(.03,.23,lowRay.y)*(1.-smoothstep(.27,.54,lowRay.y));
 float shinePoint=pow(max(.0,dot(sun,lowRay)),131.);
 float sunSlope=smoothstep(.26,.68,lowRay.y)*smoothstep(.51,.97,sunward);
 c=mix(c,vec3(.033,.091,.131)+lowMirror*vec3(.158,.205,.261),pupil*.54);
 c+=pupil*sunTint*(16.1*shinePoint+6.5*sunSlope*smoothstep(.25,.51,skin1.z+.71*skin2.y+.68*smallLens.z));
 float atLens=grazing*(1.-smoothstep(.055,.28,abs(eyeElevation-cameraPosition.y)));
 float acrossRidge=atLens*day*(1.-cloudy)*smoothstep(6.,13.,dist)*(1.-smoothstep(36.,68.,dist));
 float longFleck=smoothstep(.08,.31,.79*transverse.y+.64*gust.x+.35*breaker.z+.49*creases.x);
 // At grazing incidence, cross-wind wave trains interrupt a
 // long reflected patch even on a nearly flat part of the swell.
 vec2 lipPoint=nearFlow+.19*gust.xy+.091*skin1.xy+.088*skin2.xy;
 vec3 lipSlope=sin(vec3(dot(lipPoint,vec2(3.1,1.3)),dot(lipPoint,vec2(1.2,-4.7)),dot(lipPoint,vec2(6.4,7.8)))-clockT*vec3(5.74,6.89,9.95));
 float lipPhase=.23*lipSlope.x+.13*lipSlope.y+.06*lipSlope.z+.26*skin1.y+.14*skin2.x;
 float glancing=day*(1.-cloudy)*atLens*smoothstep(1.73,3.28,dist)*(1.-smoothstep(16.,28.,dist));
 float washRidge=smoothstep(.03,.34,lowRay.y+lipPhase);
 float litBank=smoothstep(.087,.32,abs(lipPhase+.27*skin1.z+.13*a2.x));
 c*=1.-.38*glancing*(1.-washRidge);
 c+=glancing*sunTint*(.078+.95*pow(litBank,5.))*(.45+.56*lowMirror)*smoothstep(.16,.63,skin2.x+.72*a1.y+.18*lipSlope.z+.23*skin1.z);
 c+=glancing*vec3(.34,.47,.516)*smoothstep(.21,.62,lipPhase+.22*lowRay.y)*(.54+.71*skin1.z);
 float lowBand=atLens*day*(1.-cloudy)*smoothstep(1.6,2.95,dist)*(1.-smoothstep(18.,36.,dist));
 float lipRim=smoothstep(.31,.62,.72*smallLens.z+.84*fresh.y+.43*lensWaves.x+.28*litBank);
 c*=1.-lowBand*(.15+.31*smallLens.y+.18*fresh.y);
 c+=lowBand*sunTint*lipRim*(.055+.31*washRidge)*(.39+.68*glancing+.41*litBank);
 c*=1.-.25*acrossRidge*(1.-lowMirror);
 c+=acrossRidge*sunTint*(.071+.49*horizonSun)*longFleck*(.43+.69*lowMirror+.62*sunSlope);
 c*=1.-.314*storm;
 float oceanTint=day*smoothstep(11.,31.,dist)*(1.-smoothstep(140.,490.,dist));
 c*=mix(vec3(1.),vec3(.65,.71,.86),oceanTint);
 c+=vec3(.061,.067,.081)*oceanTint*pow(max(.0,1.-cosine),3.)*smoothstep(-.2,.37,transverse.z+.36*breaker.z);
 c=mix(c,c*vec3(1.16,1.02,.95)+vec3(.002,.001,0.),.72*storm);
 // Skylight falls off inside the trough and returns on the windward lip.
 float swell=crest+.36*breaker.z+.45*gust.z+.83*folding;
 float washLight=smoothstep(-.13,.47,swell);
 float slopeLight=smoothstep(-.32,.41,dot(nw.xz,wind)+.74*gust.x);
 vec3 seaGreen=vec3(.31,.56,.57)+vec3(.33,.44,.62)*washLight;
 float daylight=day*smoothstep(.06,.22,abs(V.y))*smoothstep(6.,15.,dist)*(1.-smoothstep(100.,380.,dist));
 float shadowFace=1.-smoothstep(.015,.33,swell);
 float reflection=dot(c,vec3(.299,.587,.114));
 c*=mix(vec3(1.),seaGreen,daylight*shadowFace*(1.-smoothstep(.31,.82,reflection)));
 c+=daylight*(vec3(.001,.019,.014)*shadowFace+vec3(.021,.042,.034)*washLight*(.26+.86*slopeLight));
 // Resolve visible gravity-wave facets below the engineering wavelength.
 // Do not displace geometry: the same instantaneous wave still drives clearance.
 vec2 loc=vec2(dot(p,wind),dot(p,side));
 vec2 waveTrack=loc+.37*drift0+.33*gust.xy+.09*breaker.xy;
 vec3 s=vec3(dot(waveTrack,vec2(.67,.38)),dot(waveTrack,vec2(.93,-.58)),dot(waveTrack,vec2(2.15,.19)))-vec3(2.73,3.25,4.59)*clockT;
 s+=.43*cos(s.zxy)+.34*sin(s*1.07)+.28*gust.z;
 vec3 faces=sin(s+.46*sin(s));
 vec2 face=basis*vec2(dot(faces,vec3(.124,.084,.057)),dot(faces,vec3(.052,-.059,.006)));
 vec3 brokenN=normalize(nw+vec3(face.x,.0,face.y)+.16*(N-nw));
 float brightness=dot(reflect(-V,brokenN),normalize(vec3(-V.x,.52,-V.z)));
 float tender=smoothstep(.845,.992,brightness);
 float steepness=clamp(.48+.93*dot(face,wind)+.38*breaker.z+.54*gust.x,.0,1.);

 float skin=dot(-cos(s),vec3(.37,.26,.17));
 float shallowFace=smoothstep(.04,.93,skin+.21*gust.x);
 c*=1.+daylight*(.32*skin-.052);
 c+=daylight*(vec3(.002,.014,.011)*steepness+vec3(.051,.068,.084)*tender*steepness*shallowFace);
 // Windward faces reflect a continuous strip of sky close to the horizon.
 vec3 rollN=normalize(nw+vec3((face+.61*slope+.3*facet+.25*micro).x,.0,(face+.61*slope+.3*facet+.25*micro).y));
 vec3 rollSky=reflect(-V,rollN);
 float ribbon=smoothstep(-.03,.09,rollSky.y)*(1.-smoothstep(.25,.46,rollSky.y));
 float capMask=smoothstep(.08,.38,dot(rollN,V));
 float veilLight=.72+.28*smoothstep(-.16,.38,rollSky.y);
 c*=1.-daylight*(1.-veilLight);
 c+=daylight*vec3(.063,.105,.133)*ribbon*capMask*(.72+.28*smoothstep(-.25,.25,face.x));
 float pocketLight=smoothstep(.13,.56,rollSky.y);
 float polish=daylight*(1.-smoothstep(.38,.81,reflection));
 vec3 coat=vec3(.002,.078,.099)*(.34+.53*pocketLight)+vec3(.089,.133,.161)*ribbon*capMask;
 c=mix(c,coat,polish*.52);
 vec2 sheetSlope=slope+.71*facet+.18*micro+.045*basis*creases.xy;
 vec3 sheetN=normalize(nw+vec3(sheetSlope.x,.0,sheetSlope.y));
 vec3 sheetRay=reflect(-V,sheetN);
 float strip=smoothstep(.03,.16,sheetRay.y)*(1.-smoothstep(.28,.52,sheetRay.y));
 float sheetFleck=smoothstep(.11,.3,dot(V,sheetN))*(.42+.67*smoothstep(-.26,.25,detail.x+.74*creases.z));
 c+=daylight*vec3(.114,.145,.172)*strip*sheetFleck*(.44+.63*smoothstep(.13,.52,rollSky.y));
 c+=daylight*vec3(.001,.024,.019)*smoothstep(.33,.76,abs(V.y));
 vec2 catPaws=turn*waveTrack*vec2(.43,.26)-vec2(.18,.021)*clockT+.042*gust.xy;
 vec3 shortGlint=texture2D(spectrum,catPaws,-.71).xyz-.5;
 float streakLight=smoothstep(.24,.62,shortGlint.z+.58*detail.x+.53*a2.z+.23*micro.y);
 c*=mix(vec3(1.),vec3(.77,.92,.97),daylight*.81);
 c+=vec3(.042,.069,.073)*daylight*streakLight*(.27+.81*edgeSheen+.61*shallowFace);
 // A small sun image is only visible on part of a ripple. Resolve its
 // angular width on the shorter, crosswind axis of the pixel footprint.
 vec2 combWind=along-vec2(.47,.068)*clockT+.037*gust.xy+.01*a0.xy;
 vec3 veil=texture2D(spectrum,combWind*vec2(.148,.14),-.41).xyz-.5;
 vec3 tiplets=texture2D(spectrum,turn*combWind*vec2(.41,.26)+.009*veil.xy,-.47).xyz-.5;
 float thin=1.-smoothstep(.055,.29,min(length(dFdx(p)),length(dFdy(p))));
 vec2 patinaSlope=face*.4+slope*.57+facet*.68+basis*(veil.xy*.26+tiplets.xy*.29);
 vec3 choppy=normalize(nw+vec3(patinaSlope.x,.0,patinaSlope.y));
 vec3 mirrorRay=reflect(-V,choppy);
 float tinySky=smoothstep(.23,.35,mirrorRay.y)*(1.-smoothstep(.43,.56,mirrorRay.y));
 float silver=smoothstep(.22,.57,tiplets.z+.47*veil.x+.37*detail.z+.37*shortGlint.x);
 float incidentLight=.32+.68*smoothstep(.0,.73,dot(mirrorRay,sun));
 float sprayLight=thin*daylight*(1.-smoothstep(.0,.23,contact));
 float seaCov=smoothstep(.07,.29,abs(V.y))*smoothstep(3.6,12.,dist)*day*(1.-smoothstep(.02,.27,contact));
 float cool=seaCov*thin*(1.-smoothstep(.21,.92,reflection));
 c=mix(c,c*vec3(.116,.163,.184)+vec3(.0008,.034,.038),cool);
 c+=seaCov*vec3(.004,.032,.033)*(.5+.72*veil.z+.59*tiplets.x+.27*shallowFace);
 float windLight=smoothstep(-.096,.18,mirrorRay.y)*(1.-smoothstep(.34,.67,mirrorRay.y));
 float swellTint=daylight*smoothstep(13.,31.,dist);
 c+=vec3(.031,.069,.082)*swellTint*(.23+.54*windLight+.21*rollSky.y+.42*tiplets.z+.35*veil.z);
 c+=vec3(.075,.101,.116)*swellTint*(.13+.87*windLight)*smoothstep(.06,.51,veil.y+.72*tiplets.z+.51*shortGlint.y);
 c+=vec3(.165,.26,.31)*sprayLight*incidentLight*tinySky*(.09+.65*silver);
 c+=vec3(.13,.21,.26)*sprayLight*smoothstep(.27,.57,veil.z+.57*tiplets.y+.32*a2.z)*(.076+.67*tinySky);
 float outcrop=smoothstep(.06,.48,.45*veil.z+.61*tiplets.y+.42*creases.y+.75*shortGlint.z);
 vec3 finiteSpark=vec3(.066,.11,.128)*outcrop*(.12+.37*tinySky+.72*windLight);
 c+=seaCov*thin*finiteSpark;
 c+=daylight*vec3(.081,.118,.141)*windLight*smoothstep(.12,.49,.79*gust.z+.55*tiplets.z+.43*micro.y)*swellTint;
 // At middle distance, blend narrow coherent reflection with the
 // much rougher reflection lobe. Read the same live planar image.
 vec2 longUV=mirrorUv.xy/max(.0001,mirrorUv.w)*.5+.5;
 longUV+=vec2(.052,.073)*perturb*fade;
 vec3 longReflection=texture2D(mirror,mirrorScale*clamp(longUV,.002,.998)).rgb;
 float occluded=1.-smoothstep(.045,.25,dot(longReflection,vec3(.22,.59,.19)));
 float mirrorBand=daylight*border(longUV)*(1.-smoothstep(.074,.42,reflection));
 c=mix(c,c*.22+.106*min(longReflection,vec3(.54)),mirrorBand*occluded*.81);
 // A clear ocean reflects progressively larger sky patches across each
 // gravity wave. Integrate the solar disc over the unresolved slope spread.
 float deepDay=(1.-cloudy)*(1.-night)*(1.-dusk)*(1.-storm)*smoothstep(6.,17.,column);
 deepDay*=smoothstep(.5,3.3,cameraPosition.y-eyeElevation)*(1.-smoothstep(.01,.2,max(wake,contact)));
 float oceanMix=deepDay*smoothstep(2.7,6.5,dist)*(1.-smoothstep(174.,526.,dist));
 // Separate the steepest short-wave slopes from their parent swells.
 // Retain a fraction of the instantaneous tilt and integrate unresolved
 // ripples over the sky and solar lobes to avoid parallel bands.
 vec3 swellN=nw-.947*vec3(capillarySlope.x,.0,capillarySlope.y);
 vec2 radialSlope=.78*slope+.91*facet+face*.09+.23*basis*gust.xy+.25*micro+.12*basis*veil.xy+.131*basis*tiplets.xy+.14*basis*turn*detail.xy;
 vec3 blueN=normalize(swellN*vec3(.88,1.,.88)+vec3(radialSlope.x,0.,radialSlope.y));
 vec3 skyImage=reflect(-V,blueN);
 float blueCos=clamp(dot(V,blueN),0.,1.);
 float broad=pow(1.-blueCos,3.63+2.54*smoothstep(.27,.64,V.y));
 float windowDepth=smoothstep(.29,.73,blueCos);
 float medianRay=smoothstep(.085,.207,V.y)*(1.-smoothstep(.31,.604,V.y));
 float overSky=smoothstep(-.28,.13,skyImage.y)*(1.-smoothstep(.36,.95,skyImage.y));
 vec3 seaBase=vec3(.0005,.072,.086)*(.93+.26*washLight+.21*skin);
 vec3 oceanSky=vec3(.337,.487,.664)*(.91+.17*overSky+.19*gust.z);
 vec3 filmColor=mix(seaBase,oceanSky,broad*(.63+.37*overSky));
 float solarField=max(.0,dot(skyImage,sun));
 // Capillary trains stretch along the swell. A glint is visible only
 // along the piece of a moving facet aligned with the reflected sun.
 vec2 streakP=combWind+.043*veil.xy+.079*gust.xy;
 vec3 corrugation=texture2D(spectrum,streakP*vec2(.045,.084),-.56).xyz-.5;
 vec3 wavelet=texture2D(spectrum,(streakP+.031*corrugation.xy)*vec2(.151,.293),-.82).xyz-.5;
 float shineSlope=.53*corrugation.y+.91*wavelet.y+.32*tiplets.x+.44*veil.y+.15*detail.z;
 float grainShine=smoothstep(.056,.32,shineSlope+.45*a2.y+.23*detail.x);
 vec3 silverCap=texture2D(spectrum,(streakP+.012*wavelet.xz)*vec2(.246,.433),-.83).xyz-.5;
 // Cross waves refract the same reflected band independently of
 // the dominant swell. Long fronts remain continuous along the crest.
 vec2 tiltUV=mat2(.71,-.704,.704,.71)*(loc+.18*gust.xy+.042*breaker.xy);
 vec3 shift=texture2D(spectrum,tiltUV*vec2(.009,.037)-clockT*vec2(.006,.053)).xyz-.5;
 vec3 obliqueRipple=texture2D(spectrum,(tiltUV+.027*detail.xy)*vec2(.038,.118)-clockT*vec2(.014,.121)).xyz-.5;
 vec2 filmTilt=basis*vec2(.37*shift.x+.24*obliqueRipple.y+.059*a1.y,.32*shift.y+.17*obliqueRipple.x+.16*gust.z);
 vec3 filmN=normalize(swellN*vec3(.91,1.,.91)+vec3(filmTilt.x,.0,filmTilt.y));
 float sheetSun=pow(max(0.,dot(reflect(-V,filmN),sun)),11.2);
 float beam=smoothstep(-.053,.119,.41*obliqueRipple.z+.32*shift.y+.16*gust.y+.18*veil.y+.11*wavelet.y-.128*breaker.y+.32*a1.x);
 vec2 glossUv=mat2(.943,.333,-.333,.943)*(loc-vec2(.21,.053)*clockT+.017*veil.xy+.027*gust.xy)*vec2(.572,.821);
 vec2 gu=dFdx(glossUv),gv=dFdy(glossUv);
 // Fade unresolved crosswind ripples into the broad solar image.
 float flowLod=clamp(log2(106.*max(length(gu),length(gv))),.0,5.);
 vec3 lobeSet=textureLod(spectrum,glossUv,flowLod).xyz-.5;
 float stria=1.42*lobeSet.y+.62*lobeSet.x+.29*silverCap.y-.17*wavelet.x;
 // Average subpixel variation across the specular lobe.
 float capFilterWidth=min(.167,.17*fwidth(stria));
 float striation=stria+.09*a3.y+.16*detail.y+.13*tiplets.z-.027;
 float spangle=smoothstep(-.017-capFilterWidth,.142+capFilterWidth,striation);
 spangle*=.32+.68*smoothstep(-.32,.39,silverCap.x+.81*wavelet.z-.59*lobeSet.z+.22*tiplets.y);
 spangle*=.98+.77*lobeSet.x;
 spangle=mix(spangle,.424,smoothstep(3.16,5.,flowLod));
 // Short specular trains follow the wind while travelling over the swell.
 vec2 silverWave=mat2(.989,.148,-.148,.989)*(loc+.154*shift.xy+.085*obliqueRipple.xy+.21*gust.zx);
 vec3 flashes=texture2D(spectrum,silverWave*vec2(.083,.318)-clockT*vec2(.093,.204),-.38).xyz-.5;
 float peakLight=smoothstep(-.071,.25,flashes.y+.37*flashes.z+.33*shift.x+.32*gust.y+.37*wavelet.x);
 float glintRamp=smoothstep(-.3,.23,.75*obliqueRipple.z+.19*a1.y+.26*shift.z+.23*detail.z);
 filmColor+=vec3(.243,.252,.26)*peakLight*spangle*glintRamp*sheetSun*(.61+.61*beam);
 filmColor+=vec3(.037,.045,.054)*peakLight*glintRamp*sheetSun*beam;
 // As the wave tips over, its lit flank catches the grazing sky.
 vec2 crestUV=mat2(.36,-.933,.933,.36)*(loc+.23*gust.xy+.081*obliqueRipple.xy+.022*wavelet.xy);
 vec3 flanks=texture2D(spectrum,crestUV*vec2(.061,.238)-vec2(.014,.175)*clockT,-.28).xyz-.5;
 float sharpFace=smoothstep(.124,.34,.68*flanks.x+.47*flanks.y+.49*obliqueRipple.x+.38*shift.z+.27*gust.x+.48*radialSlope.x);
 float crestLayer=smoothstep(.14,.39,V.y)*(1.-smoothstep(.74,.93,V.y));
 filmColor+=vec3(.074,.108,.128)*sharpFace*crestLayer*(.67+.44*tiplets.z+.3*flashes.y)*(.16+.84*overSky);
 // Grazing sky rolls over the same cross-swell as the bright sun.
 float sheenPhase=.97*flanks.y+.44*shift.z+.61*obliqueRipple.x+.39*wavelet.x;
 float sheetLight=smoothstep(-.14,.27,sheenPhase);
 vec2 phaseCoord=crestUV+vec2(.45,.72)*shift.xy+.21*obliqueRipple.xy+.37*gust.zx;
 vec4 frontPhase=vec4(1.48,2.59,3.1,-.68)*phaseCoord.x+vec4(8.02,13.61,5.79,17.73)*phaseCoord.y-clockT*vec4(8.99,11.76,8.03,13.24);
 float solarFace=dot(sin(frontPhase+.44*sin(frontPhase.zwxy)),vec4(.23,.14,.19,.098));
 float narrowCloud=smoothstep(-.16,.32,solarFace+.36*flanks.z+.22*flashes.x);
 float skySilk=sheetSun*(.31+.69*beam)*smoothstep(.13,.52,V.y);
 filmColor+=vec3(.182,.192,.209)*narrowCloud*skySilk*(.41+.78*spangle);
 filmColor+=vec3(.11,.126,.139)*sheetLight*sheetSun*(.14+.86*beam)*smoothstep(.12,.51,V.y);
 float swashRay=pow(max(.0,dot(rollSky,sun)),8.);
 float sheenArc=pow(max(.0,dot(normalize(-V.xz+vec2(.0001)),normalize(sun.xz+vec2(.0001)))),9.);
 filmColor+=vec3(.02,.024,.03)*sheenArc*sheetSun*(.24+.76*beam);
 filmColor+=vec3(.765,.79,.81)*mix(sheetSun,swashRay,.053)*(.027+.94*beam)*(.23+.89*narrowCloud)*spangle*(.88+.26*silverCap.x);
 filmColor+=vec3(.013,.045,.051)*overSky*(1.-windowDepth)*(.51+.26*veil.z+.33*tiplets.y+.28*micro.y);
 vec3 softWater=c/(1.+.98*c);
 float medianSky=smoothstep(.05,.36,skyImage.y);
 filmColor+=medianRay*vec3(.053,.072,.094)*medianSky*(.64+.7*tiplets.z+.61*detail.x);
 filmColor*=mix(vec3(1.),vec3(.34,.87,.79),windowDepth*(1.-smoothstep(.23,.74,solarField)));
 float densePatch=1.-smoothstep(.017,.148,footprint);
 float grating=smoothstep(.064,.31,a3.x+.65*a2.z+.71*detail.y+.31*tiplets.y);
 float crestedSun=pow(max(0.,dot(sun,bounce)),85.);
 filmColor+=densePatch*grating*.06*crestedSun*vec3(.84,.94,1.);
 float faceView=smoothstep(.26,.74,V.y)*(1.-smoothstep(.14,.76,pow(solarField,14.)));
 float shadowSky=smoothstep(.14,.38,blueCos)*(1.-medianSky);
 // The planar solar image has already been integrated in the angular
 // lobe. Avoid counting wide, clipped texels of that disc twice.
 float discClip=smoothstep(.38,1.42,max(c.r,max(c.g,c.b)));
 vec3 skyBlue=mix(softWater*vec3(.51,.92,.89),filmColor,mix(.85+.11*windowDepth,.993,discClip));
 float skyWell=smoothstep(.26,.62,V.y)*(1.-smoothstep(.0,.14,sheetSun));
 skyBlue=mix(skyBlue,seaBase*(.86+.23*gust.z+.19*tiplets.z),.93*skyWell);
 skyBlue*=mix(vec3(1.),vec3(.005,.97,.94),max(skyWell,.68*faceView));
 skyBlue*=1.-.12*shadowSky*medianRay;
 float crossSlope=dot(radialSlope,normalize(V.xz+vec2(.00001)));
 float pearly=smoothstep(-.12,.15,crossSlope-.17*dot(nw.xz,V.xz)+.087*breaker.z);
 skyBlue+=vec3(.021,.03,.04)*medianRay*(.51-pearly);
 skyBlue*=vec3(.79,1.04,1.04);
 skyBlue+=vec3(.022,.038,.052)*medianRay*max(.0,1.47*tiplets.x+.83*veil.z+1.18*micro.y);
 skyBlue*=1.-.28*medianRay*smoothstep(.1,.49,V.y);
 skyBlue+=vec3(.001,.003,.005)*overSky*windowDepth;
 // High capillary ridges light up along the tilted band of the reflected sky.
 float rimWidth=pow(1.-abs(blueCos-.31),7.);
 float rippleCrown=smoothstep(.104,.42,.56*tiplets.x+.38*veil.z+.48*shortGlint.x+.61*a1.y+.41*micro.y);
 skyBlue+=vec3(.116,.137,.145)*rippleCrown*rimWidth*(.34+.75*overSky)*(.41+.59*thin)*(.18+.78*medianRay+.32*sunward*sunward);
 skyBlue+=vec3(.0,.006,.005)*faceView;
 // Light transmitted through a steep sunlit edge and the dark flank
 // behind it follow the long wave, not the capillary distribution.
 float sunArc=pow(max(.0,dot(normalize(-V.xz+vec2(.0001)),normalize(sun.xz+vec2(.0001)))),6.);
 float flood=smoothstep(.016,.371,crest+.76*folding+.19*gust.z);
 skyBlue+=vec3(.0009,.017,.013)*flood*(.37+.63*sunArc)*(.51+.62*windowDepth);
 skyBlue+=vec3(.014,.02,.02)*sunArc*overSky*grainShine*(.36+1.04*windowDepth);
 skyBlue*=1.-.069*medianRay*(1.-flood);
 float offshoreHaze=1.-smoothstep(.026,.159,V.y);
 skyBlue=mix(skyBlue,vec3(.215,.288,.355),.84*offshoreHaze);
 skyBlue+=vec3(.063,.093,.119)*medianRay*(.34*tiplets.y+.39*veil.z+.31*micro.y+.34*detail.z);
 // Longer ocean paths lose warm light between sun-facing facets.
 float glassBody=smoothstep(.14,.45,V.y)*(1.-smoothstep(.078,.19,skyBlue.g-.48*seaBase.g));
 skyBlue*=mix(vec3(1.),vec3(.017,.97,.99),glassBody);
 // At steep incidence the water column dominates dark troughs.
 // Exposed lips still reflect a narrow slit of sky between the swells.
 float oceanWindow=smoothstep(.32,.78,V.y)*(1.-smoothstep(.013,.185,sheetSun));
 float crestFlash=smoothstep(-.126,.31,-.56*dot(swellN.xz,V.xz)+.46*solarFace-.112*flanks.z-.096*gust.y+.16*shift.y+.21*flashes.x);
 float microSky=smoothstep(-.016,.363,.47*flanks.y+.25*obliqueRipple.x+.22*wavelet.z+.17*shift.x+.46*solarFace-.24*flashes.x);
 vec3 clearTrough=vec3(.0,.078,.089)*(.976+.057*skin+.04*shift.z);
 clearTrough+=vec3(.001,.018,.019)*smoothstep(-.116,.46,crest+.32*shift.x+.33*folding);
 clearTrough+=vec3(.049,.072,.095)*crestFlash*microSky*(.77+.71*obliqueRipple.z+.47*flashes.y);
 skyBlue=mix(skyBlue,clearTrough,oceanWindow*.73);
 // Wind opens narrow gaps in the reflected sun. Compress the peak of
 // the lobe to distribute its energy over neighbouring ripples.
 float laneSun=smoothstep(.15,.49,V.y)*smoothstep(.051,.51,sheetSun);
 float brokenSky=smoothstep(-.192,.153,.53*flashes.y+.36*wavelet.z+.51*shift.y+.56*lobeSet.y+.48*obliqueRipple.x-.39*veil.z+.41*silverCap.x);
 vec3 scattered=skyBlue*mix(.73,1.38,brokenSky)+vec3(.207,.198,.191)*brokenSky*peakLight*(.37+.63*beam)*glintRamp;
 // Reflect the clear strip of sky over a second, oblique facet.
 float skyShard=smoothstep(.02,.31,.83*silverCap.z+.61*flashes.x+.53*shift.x+.48*detail.y-.32*gust.z);
 scattered+=vec3(.166,.155,.151)*skyShard*(.29+.71*beam)*(.39+.61*glintRamp)*(.29+.57*brokenSky);
 // Terminate narrow flash trains at short, crosswind capillaries.
 float flashPass=.69*wavelet.x+.35*flashes.z-.68*lobeSet.x+.76*silverCap.y+.37*shift.z;
 float clarity=1.-smoothstep(2.1,4.41,flowLod);
 float capBand=smoothstep(-.114,.081,flashPass);
 scattered+=vec3(.018,.04,.043)*(.45+.63*peakLight+.58*beam);
 scattered*=mix(1.,.505+.98*capBand,clarity*smoothstep(.05,.20,scattered.g));
 float capOcclusion=smoothstep(-.037,.055,.67*lobeSet.y+.81*wavelet.y+.28*tiplets.x+.21*obliqueRipple.x);
 scattered*=mix(1.,.466+.864*capOcclusion,clarity*smoothstep(.23,.52,scattered.g));
 skyBlue=mix(skyBlue,scattered/(1.+1.654*scattered),laneSun);
 skyBlue=mix(skyBlue,softWater,occluded*border(longUV)*.87);
 c=mix(c,skyBlue,oceanMix);
 c=mix(c,horizon,deepDay*.79*smoothstep(171.,558.,dist));
 if(storm>.0){
   // Specular reflection of a low ceiling of cloud. Preserve large
   // coherent slopes through the capillary scales instead of lighting
   // the foam and the wave face with the same texture.
   vec2 waveUV=loc+.95*drift0+.44*gust.xy+.19*swash;
   vec4 kx=vec4(1.28,1.83,2.71,3.21);
   vec4 ky=vec4(.71,-.62,.42,-1.08);
   vec4 phase=kx*waveUV.x+ky*waveUV.y-clockT*sqrt(9.81*sqrt(kx*kx+ky*ky));
   phase+=vec4(.33,1.97,.18,4.12)+.39*cos(phase.zwxy)+.23*a0.y;
   vec4 tips=cos(phase);
   vec4 d=sin(phase)*(1.+.71*tips)*vec4(.114,.093,.058,.052);
   vec2 slopeSea=basis*vec2(dot(d,vec4(1.)),dot(d,ky/kx));
   // Directional spreading. Oblique short fronts split the reflected
   // cloud into silver patches even when looking across the wind.
   vec4 bend=vec4(.53,-.31,1.74,.78);
   vec4 across=vec4(.96,1.69,2.21,3.82);
   vec4 transverse=bend*waveUV.x+across*waveUV.y-clockT*sqrt(9.81*sqrt(bend*bend+across*across));
   transverse+=.43*sin(phase.wxyz)+.67*gust.x+vec4(.19,.64,.72,1.39);
   vec4 driftWave=sin(transverse)*(1.+.6*cos(transverse))*vec4(.142,.118,.094,.079);
   slopeSea+=basis*vec2(dot(driftWave,bend/across),dot(driftWave,vec4(1.)));
   float high=dot(cos(transverse),vec4(.22,.18,.12,.11))+dot(tips,vec4(.29,.19,.15,.12))+.39*gust.z+.24*breaker.z;
   vec2 uvFine=loc*vec2(.2,.21)+.038*gust.xy+.019*a0.xy-vec2(.18,.003)*clockT;
   vec3 mist=texture2D(spectrum,uvFine,-.63).xyz-.5;
   vec3 sprayMask=texture2D(spectrum,turn*uvFine*2.4+.026*mist.xy,-.41).xyz-.5;
   // Integrate the sky over coherent swells and resolve the bright
   // slit beneath the cloud deck on the shortest capillaries.
   float fetch=smoothstep(42.,164.,dist);
   vec2 swell=slopeSea*.95+facet*.59+micro*.29+.18*basis*mist.xy;
   vec3 baseSlope=mix(nw,vec3(nw.x*.61,1.,nw.z*.61),1.-fetch);
   vec3 broad=normalize(baseSlope+vec3(swell.x,.0,swell.y)*(1.-.41*fetch));
   vec3 twist=texture2D(spectrum,turn*loc*vec2(.24,.81)+.041*mist.xy-clockT*vec2(.065,.22),-.53).xyz-.5;
   vec3 fineWind=texture2D(spectrum,(loc+.09*mist.xy+.06*twist.xy)*vec2(1.42,.28)-vec2(.45,.02)*clockT,-.75).xyz-.5;
   vec2 small=micro*.84+facet*.59+slope*.37+basis*(.31*mist.xy+.29*sprayMask.xy+.31*twist.xy+.36*fineWind.xy);
   vec3 sea=normalize(broad+vec3(small.x,.0,small.y)*(.69-.05*fetch));
   vec3 broadRay=reflect(-V,broad);
   vec3 skyProbe=reflect(-V,sea);
   float faceSlope=dot(wind,broad.xz);
   float summit=.29*crest+.94*whiteTip+.31*high+.12*gust.z;
   float litSide=smoothstep(-.27,.49,summit-.38*faceSlope);
   float grazing=pow(1.-clamp(dot(broad,V),.0,1.),3.);
   float strip=smoothstep(-.19,.1,broadRay.y)*(1.-smoothstep(.14,.48,broadRay.y));
   float shine=exp(-9.*abs(skyProbe.y-.13));
   float shadow=smoothstep(-.16,.46,broadRay.y+.33*litSide);
   vec3 wet=vec3(.004,.007,.005)+vec3(.006,.012,.009)*litSide;
   wet+=vec3(.043,.047,.045)*(.33+.67*grazing)*(.14+.86*strip)*(.36+.64*shadow);
   wet+=vec3(.04,.042,.039)*shine*(.57+.43*shadow);
   float pool=smoothstep(-.43,.49,skyProbe.y+.57*twist.x+.64*fineWind.z+.18*sprayMask.x);
   wet+=vec3(.021,.021,.02)*pool*(.68+.44*twist.y+.45*fineWind.z);
   wet+=vec3(.016,.016,.015)*(.41+.26*mist.y+.3*twist.z+.25*fineWind.y+.18*sprayMask.z);
   wet+=reflected*(.025+.051*grazing)*shadow;
   // Wind strips white water off the breaking lip. Streaks along the
   // wind project through a crosswise band locked to the rising slope.
   vec2 stream=loc-vec2(1.62*clockT,.0)+.54*drift0+.19*gust.xy+.075*mist.xy;
   stream=mat2(.93,-.368,.368,.93)*stream;
   vec3 plume=texture2D(spectrum,stream*vec2(.042,.016),-.55).xyz-.5;
   vec4 porous=texture2D(spectrum,(stream+.18*plume.xy)*vec2(.11,.43),-.61);
   vec3 wisp=porous.xyz-.5;
   float spilling=smoothstep(.117,.465,summit+.26*plume.z+.16*twist.y);
   float lip=1.-smoothstep(.074,.39,abs(faceSlope+.09+.16*plume.x+.15*wisp.z));
   float thread=smoothstep(.11,.39,.37*plume.z+.81*wisp.z+.23*mist.x+.24*sprayMask.z+.28*twist.x);
   float lacuna=smoothstep(-.12,.25,wisp.x+.47*sprayMask.z);
   float linings=spilling*lip;
   float froth=linings*(.025+.95*thread)*(.32+.34*lacuna+.34*porous.a);
   wet+=vec3(.128,.135,.128)*froth;
   wet+=vec3(.093,.096,.095)*spilling*thread*(.17+.83*lacuna);
   vec3 shred=texture2D(spectrum,turn*(stream+.13*twist.xy)*vec2(.112,.706)+.024*wisp.xy,-.71).rgb-.5;
   wet*=.97-.37*smoothstep(.071,.25,wet.g);
   float obliqueSky=1.-smoothstep(.11,.69,V.y);
   wet*=.568+.34*obliqueSky;
   wet+=vec3(.02,.019,.018)*obliqueSky*(.76+.37*twist.z+.43*mist.x);
   float halfLight=exp(-6.3*abs(skyProbe.y-.23+.61*twist.y+.42*fineWind.x));
   wet+=vec3(.018,.018,.016)*halfLight*(.21+.84*obliqueSky);
   wet*=1.-.33*smoothstep(.41,.78,V.y);
   // Distributed glint of windrows on slopes facing a low bright sky.
   vec2 lobe=mat2(.89,-.456,.456,.89)*(stream+.09*mist.xy+.067*gust.xy);
   vec3 cap=texture2D(spectrum,lobe*vec2(.13,.86)+.011*shred.xy,-.55).xyz-.5;
   vec3 film=texture2D(spectrum,lobe*vec2(.28,1.27)+.024*cap.xy,-.72).xyz-.5;
   float luster=exp(-8.*abs(.19-skyProbe.y+.66*cap.x+.49*film.z));
   float wash=smoothstep(-.04,.41,.58*plume.x+.32*gust.z+.64*shred.y+.39*mist.z+.31*high);
   wet+=vec3(.005,.006,.005)*luster*(.49+.93*wash);
   float arcLight=pow(clamp(.94-.74*abs(skyProbe.y-.32+.28*twist.y),.0,1.),5.);
   wet+=vec3(.014,.015,.014)*arcLight*(.65+.73*litSide);
   float billow=smoothstep(-.36,.37,.53*gust.x+.58*plume.z+.48*twist.y-.26*high+.49*film.z);
   wet+=vec3(.013,.013,.012)*billow*(1.-smoothstep(.034,.086,wet.g))*(.26+.79*obliqueSky);

   // Unresolved breakers retain a varying coverage over each long
   // swell. Evaluate their long axes in metres to prevent a flat shelf
   // behind an otherwise detailed foreground at grazing incidence.
   vec2 chain=loc+2.1*drift0-vec2(1.07,.06)*clockT;
   vec3 rows=texture2D(spectrum,chain*vec2(.008,.013),-.42).xyz-.5;
   // A front extends along the crest, with shorter streaks peeling
   // off at the wind angle. Bend in phase with the parent swell.
   chain=mat2(.43,-.903,.903,.43)*(chain+.31*gust.xy+.16*mist.xy);
   vec3 combed=texture2D(spectrum,(chain+.84*rows.xy+.14*mist.xy)*vec2(.036,.341),-.67).xyz-.5;
   vec3 ribbons=texture2D(spectrum,(chain+.84*rows.xy+.11*combed.xy)*vec2(.093,.81),-.61).xyz-.5;
   float line=smoothstep(.203,.54,.79*combed.z+.53*ribbons.x+.22*rows.y+.21*twist.x+.16*mist.z);
   float breakZone=smoothstep(-.18,.42,.39*crest+.58*whiteTip+.79*rows.z+.24*high-.21*faceSlope);
   wet+=vec3(.111,.114,.107)*line*breakZone*(.49+.83*ribbons.y+.54*twist.y+.37*wisp.z)*(.27+.91*lip);
   float blade=smoothstep(-.25,.45,.41*crest+.47*whiteTip+.71*rows.x+.27*gust.y+.42*strip-.24);
   float group=smoothstep(-.27,.42,.25*crest+.97*rows.x+.49*rows.y+.28*whiteTip);
   float flank=.5+.5*sin(.19*loc.x+.36*loc.y-1.991*clockT+1.7*rows.y);
   vec3 filtered=vec3(.062,.064,.06)*(.54+.16*blade+.34*group+.16*rows.z+.24*flank+.15*gust.x);
   float curls=smoothstep(.25,.52,rows.z*.72+rows.y*.36+.24*crest+.14*flank+.12*combed.y);
   filtered+=vec3(.066,.068,.064)*curls*(.47+.57*combed.z+.44*rows.x+.32*gust.x+.17*flank);
   filtered+=vec3(.075,.076,.072)*breakZone*(.14+.99*line+.56*max(.0,combed.x));
   wet=mix(wet,filtered,1.-(1.-.34*smoothstep(.046,.49,footprint))*(1.-smoothstep(23.,78.,dist)));
   wet=mix(wet,vec3(.053,.055,.054)*(.9+.15*litSide+.23*rows.y+.19*group),smoothstep(120.,309.,dist));
   // Spray torn from the rim follows the flow more tightly than
   // the crest. Fade with footprint before threads become sub-pixel.
   vec2 tails=chain+.46*rows.xy+.13*combed.xy+.03*mist.xy;
   vec3 filaments=texture2D(spectrum,tails*vec2(.079,1.14),-.47).xyz-.5;
   float lace=smoothstep(.315,.595,.56*combed.x+.66*filaments.z+.53*ribbons.z+.25*mist.z+.21*wisp.x);
   float frosty=(.32+.81*breakZone)*(.47+.74*lip)*(.67+.58*filaments.y);
   wet+=vec3(.148,.151,.141)*lace*frosty*(1.-smoothstep(.041,.23,footprint));
   // Project the crest cap over several scales. The widest strip is
   // still visible in the distance, even as the near flecks fade.
   vec2 swellAxis=loc+.72*rows.xy-.91*vec2(clockT,.0);
   vec3 streamField=texture2D(spectrum,swellAxis*vec2(.021,.043),-.38).xyz-.5;
   vec3 marks=texture2D(spectrum,(swellAxis+.27*streamField.xy+.13*gust.xy)*vec2(.086,.049),-.22).xyz-.5;
   float curl=smoothstep(.24,.55,.66*streamField.z+.68*marks.x+.41*rows.y+.23*crest+.12*gust.y);
   float fringeWind=smoothstep(-.35,.45,.39*streamField.y+.47*marks.z+.23*gust.x+.51*twist.x+.43*wisp.z);
   float sprayArea=smoothstep(5.,32.,dist)*(1.-smoothstep(119.,260.,dist));
   wet+=vec3(.081,.082,.076)*curl*sprayArea*(.11+.78*fringeWind+.44*combed.y+.29*mist.x);
   // At oblique angles the crosswind footprint can be a fraction
   // of the along-view footprint. Approximate anisotropic filtering
   // with a pair of taps along the major axis, retaining the crests.
   vec2 du=dFdx(swellAxis),dv=dFdy(swellAxis);
   vec2 major=dot(du,du)>dot(dv,dv)?du:dv;
   float minor=min(length(du),length(dv));
   float lod=clamp(log2(max(.01,256.*.026*max(minor,length(major)*.26))),.0,6.);
   vec2 fs=swellAxis*.026+.017*rows.xy;
   vec3 lobes=.5*(textureLod(spectrum,fs+.006*major,lod).xyz+textureLod(spectrum,fs-.006*major,lod).xyz)-.5;
   float distant=smoothstep(22.,68.,dist)*(1.-smoothstep(117.,359.,dist));
   float swellMask=smoothstep(.16,.47,.51*rows.x+.66*lobes.z+.41*streamField.z+.18*flank+.23*crest);
   wet+=vec3(.043,.044,.04)*distant*swellMask*(.68+.61*lobes.x+.31*combed.y);
   wet+=vec3(.01,.011,.009)*distant*(.19+.75*lobes.x+.76*lobes.y);
   // Narrow downwind strands feed back from the breaking front.
   vec2 tailUV=(loc-vec2(1.72,.11)*clockT+.49*rows.xy+.19*streamField.xy+.11*mist.xy);
   vec3 foamWake=texture2D(spectrum,tailUV*vec2(.063,.62),-.6).xyz-.5;
   vec3 foamEnds=texture2D(spectrum,(tailUV+.038*foamWake.xy)*vec2(.11,1.07),-.68).xyz-.5;
   float tailMask=smoothstep(.349,.622,.87*foamWake.z+.46*foamEnds.y+.31*mist.x+.32*combed.z+.16*twist.x);
   float leading=smoothstep(-.31,.28,.33*gust.x+.5*rows.z+.29*high+.37*streamField.x+.44*foamWake.y);
   wet+=vec3(.275,.278,.267)*tailMask*(.13+.78*leading)*(.62+.66*foamEnds.x+.31*ribbons.y)*(1.-smoothstep(.039,.25,footprint));
   float silverCloud=smoothstep(.23,.45,.6*mist.z+.64*filaments.x+.44*foamWake.x+.43*marks.z);
   wet+=vec3(.016,.017,.016)*silverCloud*(.38+.7*shadow)*(.48+.67*leading);
   // Looking across wind, coherent specular reflection breaks up.
   // Long combers keep their white point even in a shadowed trough.
   float crosswind=abs(dot(V.xz,side));
   float diffuseBand=(1.-smoothstep(19.,41.,dist))*(.53+.47*crosswind);
   wet*=1.-.09*diffuseBand*(1.-smoothstep(.05,.108,wet.g));
   float spurs=smoothstep(.375,.58,.83*foamWake.x+.41*foamEnds.z+.29*ribbons.y+.31*marks.x+.16*combed.z);
   wet+=vec3(.353,.356,.339)*spurs*diffuseBand*(.43+.65*leading+.48*mist.y+.26*foamEnds.x);
   // Resolved cloud reflection follows the main face into the trough.
   float skydome=exp(-6.7*abs(broadRay.y-.18+.27*mist.y));
   wet=mix(wet,vec3(.018,.021,.019)+vec3(.071,.074,.068)*skydome,.19*diffuseBand);
   // The unresolved whitecap tails scatter broadly while exposed
   // windward tips still reflect the bright strip under the clouds.
   float squall=smoothstep(8.,23.,dist)*(1.-smoothstep(92.,187.,dist));
   float ribbonSky=exp(-8.9*abs(.17-broadRay.y+.24*combed.y+.19*marks.z));
   wet+=squall*vec3(.043,.045,.044)*ribbonSky*(.51+.46*litSide+.54*gust.x);
   // Wind strips spray off the exposed lip. Fewer filaments survive
   // on a sheltered face, even where a secondary capillary breaks.
   float shelter=1.-smoothstep(-.28,.28,.39*crest+.37*whiteTip+.81*rows.x-.33*faceSlope+.32*streamField.y);
   float tears=smoothstep(.295+.033*shelter,.534+.054*shelter,.67*marks.z+.67*combed.x+.42*lobes.z+.46*ribbons.y+.24*mist.z);
   wet+=squall*vec3(.188,.197,.19)*tears*(.39+.71*leading)*(.52+.57*marks.y+.37*mist.z);
   float nearSky=exp(-7.21*abs(.21-skyProbe.y+.44*mist.z+.23*fineWind.x));
   wet+=vec3(.007,.008,.008)*nearSky*(.46+.54*litSide)*(1.-smoothstep(21.,52.,dist));
   float atSea=storm*(1.-smoothstep(.01,.36,contact))*smoothstep(1.4,4.7,dist);
   wet*=1.-.054*(1.-smoothstep(6.,21.,dist))*smoothstep(.1,.38,wet.g);
   wet*=(1.-.78*night-.24*dusk);
   vec3 boltDir=normalize(vec3(-.374,.17,-.92));
   float boltGlint=pow(max(.0,dot(skyProbe,boltDir)),22.);
   wet+=flash*vec3(.13,.18,.24)*(.34+1.2*boltGlint+.37*linings+.14*high+.12*wisp.y+.11*plume.x);
   c=mix(c,max(vec3(.002),wet),atSea*mix(.975,1.,smoothstep(42.,82.,dist)));
   c+=vec3(.23,.26,.24)*max(wake,contact)*(.44+.77*washMask)*(.73+.68*sprayMask.z)*(1.-.82*night-.29*dusk);
 }
 // Resolve the wind-driven wave bands before adding the optical
 // response. A narrow solar reflection is independent of aerated foam.
 // Do not relight the underside or the waterline near-clip film.
 float calm=1.-smoothstep(.76,3.15,hs);
 float clean=airy*(1.-storm)*smoothstep(.035,.28,V.y)*calm;
 // Skip the short-wave pass when its weight is zero for the entire
 // draw. The uniform condition keeps the normal derivatives well-defined.
 vec3 liquid=c;
 if(airy*calm*(1.-storm)>0.){
   // Meter-scale ripples ride the engineering swell. Attenuate their
   // slopes, rather than the resulting highlights, at the pixel footprint.
   vec2 uvWave=along+vec2(.23,.41)*sin(along.yx*vec2(.77,.49)+clockT*.52)+.54*gust.xy;
   vec4 ax=vec4(2.31,3.67,5.08,8.3),ay=vec4(.91,-1.65,1.23,-3.11);
   vec4 waveK=sqrt(ax*ax+ay*ay);
   vec4 phaseSmall=uvWave.x*ax+uvWave.y*ay-clockT*sqrt(9.81*waveK);
   vec4 smallSlope=cos(phaseSmall+.21*sin(phaseSmall.yzwx))*(1.-smoothstep(vec4(.65),vec4(2.6),waveK*footprint));
   vec2 silkSlope=basis*vec2(dot(smallSlope,vec4(.044,.031,.026,.019)),dot(smallSlope,vec4(.017,-.014,.008,-.009)));
   float seaEnergy=smoothstep(.0,1.4,hs);
   vec2 sheenSlope=silkSlope+basis*(a0.xy*.134+(a1.xy*turn)*.089)+slope*.43+micro*.24;
   // A wind ripple train crosses the swell, with gusts altering its width.
   vec2 breezeUV=along+.32*vec2(r,b)+.16*gust.xy;
   vec4 lobes=vec4(11.4,15.4,18.3,23.2),splay=vec4(-4.3,4.8,1.9,-8.2);
   vec4 pitch=lobes*breezeUV.x+splay*breezeUV.y-clockT*sqrt(9.81*lobes);
   vec4 ripples=sin(pitch+.44*sin(phaseSmall))* (1.-smoothstep(vec4(.42),vec4(2.81),lobes*footprint));
   sheenSlope+=basis*vec2(dot(ripples,vec4(.041,.035,.029,.022)),dot(ripples,vec4(-.016,.011,.004,-.009)))*(.86+gust.y);
   vec3 filmN=normalize(nw+vec3(sheenSlope.x,0.,sheenSlope.y)*(.72+1.18*seaEnergy)*fade);
   vec3 reflectRay=reflect(-V,filmN);
   float cosV=clamp(dot(filmN,V),0.,1.);
   float filmF=.02037+.97963*pow(1.-cosV,5.);
   vec2 planeUv=mirrorUv.xy/max(.0001,mirrorUv.w)*.5+.5;
   vec2 bendUv=(mat3(viewMatrix)*vec3(filmN.x,0.,filmN.z)).xy;
   planeUv+=bendUv*vec2(.117,.19)*fade;
   vec3 reflecting=mix(horizon,texture2D(mirror,mirrorScale*clamp(planeUv,.002,.998)).rgb,border(planeUv));
   // Long paths absorb the seabed even at minimum transparency.
   // Local in-scatter and Fresnel reflection remain present at all settings.
   vec3 tau=exp(-vec3(.31,.103,.059)*column*(.58+murk*2.6)*pow(seaTint,vec3(-.25)));
   float waveFace=smoothstep(-.15,.23,dot(filmN.xz,wind)+.10*crest);
   vec3 blue=vec3(.0017,.041,.111)+vec3(.0019,.038,.075)*waveFace;
   blue+=vec3(.003,.052,.064)*smoothstep(-.09,.65,crest+.18*a0.z)*(.47+.53*back);
   blue*=seaTint*(1.-.9*night)*(1.-.56*dusk)*(1.-.56*cloudy);
   blue*=1.-.24*exp(-column*.26);
   float rayDepth=max(.0,min(path,14.));
   tau*=exp(-vec3(.3,.255,.22)*murk*rayDepth);
   float skyStrip=exp(-29.*pow(abs(reflectRay.y-.26),2.));
   float shelf=(.52+.48*dot(reflectRay,normalize(vec3(.45,.6,.68))));
   vec3 skyPatch=vec3(.097,.134,.165)*skyStrip*shelf*(1.-night)*(1.-dusk*.91)*(1.-cloudy*.67);
   float specWeight=filmF+.036*(1.-cosV);
   liquid=mix(blue*(1.-tau)+source*tau,reflecting,specWeight)+skyPatch;
   float glintCos=clamp(dot(reflectRay,sun),0.,1.);
   float slopeAA=dot(fwidth(filmN),fwidth(filmN));
   float sharpness=1380./(1.+75.*slopeAA);
   float reflectedSun=pow(glintCos,sharpness)*sharpness*.0046+.086*pow(glintCos,68.);
   liquid+=sunTint*reflectedSun*(1.-cloudy)*(1.-.86*night)*(1.-foggy);
   float edgeWash=max(touch,.47*contact*smoothstep(.32,.74,washMask));
   liquid=mix(liquid,vec3(.63,.8,.9)*(1.-.89*night-.54*dusk),edgeWash*(.31+.38*energy)*fade);
 }
  // Retain the storm spectrum and the high-energy whitecap field.
   float highSea=airy*(1.-clean);
   c*=mix(vec3(1.),vec3(.93,.96,1.24)*pow(seaTint,vec3(.67)),highSea*(1.-.63*storm)*(1.-.82*foam));
   c=mix(c,liquid,clean);
   // Keep near-eye, storm and underwater optics on their original path.
   float flight=smoothstep(14.,67.,cameraPosition.y-tide)*(1.-storm)*(1.-night)*(1.-foggy);
   if(flight>0.){
     float blend=flight*smoothstep(42.,102.,dist)*(1.-.17*dusk);
     vec3 aerial=aerialSea(p,V,footprint);
     c=mix(c,aerial,blend*(1.-smoothstep(.03,.68,contact)));
   }
#ifdef PIPE_COUNT
   // M11 translates during S4. Evaluate in its local frame on the displaced surface.
   vec3 local=wp-pipeOffset;
   if(all(lessThan(abs(local.xz-pipeBounds.xy),pipeBounds.zw))){
     float collar=0.;
     float detail=1.-smoothstep(.025,.18,footprint);
     float fizz=clamp(.45+.8*frothNoise+.36*silk.x+.21*gust.y,0.,1.);
     for(int i=0;i<PIPE_COUNT;i++){
       vec4 tube=pipes[i];
       vec2 delta=local.xz-tube.xy;
       // Maximum width = shaft * .58 * 1.64 plus at most .055 m AA.
       float reach=tube.w+tube.z+.065;
       if(dot(delta,delta)>reach*reach)continue;
       // M11 jacket extents in metres, from the source sleeve sections.
       float radius=tube.z;
       if(tube.z<.5){
         if(local.y>=-.56&&local.y<=1.84)radius=tube.w;
         else if(local.y>=-3.&&local.y<=-.58)radius=.426;
         else if(local.y>=1.86&&local.y<=6.)radius=.417;
       }else if(local.y>=-3.1&&local.y<=5.9)radius=tube.w;
       float facing=.5-.5*dot(delta/max(.01,length(delta)),wind);
       float wash=clamp(.44*turbulence+.31*b+.25*facing,0.,1.);
       float width=tube.z*(.19+.3*wash+.09*energy)*mix(1.,.49+1.15*fizz,detail);
       float aa=min(.055,footprint*.23);
       float edge=length(delta)-radius;
       // The bores are open. A camera above the tube must see water inside.
       float ring=smoothstep(-.043,-.014,edge)*(1.-smoothstep(.012,width+aa,edge));
       ring*=mix(1.,.34+.66*smoothstep(.04,.71,fizz+.36*ring),detail);
       collar=max(collar,ring*(.62+.37*wash));
     }
     // Retain gaps between rows and break up the outer edge with advected foam.
     float froth=collar*(.57+.42*smoothstep(.21,.68,b+.35*silk.x)+.11*bubble.x);
     froth=mix(froth,smoothstep(.035,.84,froth+.22*frothNoise*min(1.,collar*7.)),detail*.67);
     c=mix(c,vec3(1.26,1.38,1.39)*(1.-.86*night-.24*dusk-.42*storm),
           clamp(froth,0.,.94)*fade*airy);
   }
#endif
   // Use the sky dome's current linear radiance at zero elevation.
   // Follow the camera and reach the same limit well inside the last ring.
   float airPath=max(0.,dist-abs(cameraPosition.y-tide));
   float clearAir=flight*(1.-cloudy)*(1.-dusk);
   float horizonBlend=smoothstep(mix(185.,645.,clearAir),3200.,airPath);
   horizonBlend=max(horizonBlend,1.-smoothstep(.0,.034,V.y));
   c=mix(c,horizon,airy*horizonBlend);
 }
 c=mix(c,horizon,smoothstep(680.,4040.,dist));
 c=mix(c,horizon,.77*storm*smoothstep(184.,810.,dist));
 float projected=clamp(dot(smoothN,V),.001,1.);
 float k=1.-1.333*1.333*(1.-projected*projected);
 float edge=clamp(fwidth(k)*.86,.022,.17);
 if(below){
   vec3 sky=mix(horizon,vec3(.18,.63,1.09)*(1.-night*.97),max(ray.y,0.));
   sky=mix(sky,source,.72*valid);
   sky+=sunTint*6.*pow(max(dot(ray,sun),0.),340.)*(1.-cloudy);
   float through=smoothstep(-edge,.064+edge,k)*(1.-pow(1.-sqrt(clamp(k+edge*.17,.0,1.)),5.));
   vec3 dark=reflected*vec3(.035,.175,.22)+vec3(.002,.025,.055)*(.38+1.3*b)*(1.-.8*night);
   dark+=vec3(.031,.094,.118)*smoothstep(.18,.47,a1.z+.55*a2.z)*(.6+.65*b)*(1.-night);
   dark+=vec3(.009,.042,.055)*close*(.72+filmA.z+.45*filmB.z)*(1.-night);
   // TIR suppresses transmission, but the last submerged portion of
   // a pile is still brightly reflected at grazing angles near contact.
   // Resolve the lowest metre of the reflected pile in screen space.
   // Mirror the candidate in the tangent plane, then reject samples whose
   // depth no longer agrees with that local reflection. The large planar
   // map handles the rest of the view and never has to align both horizons.
   vec2 shimmer=.044*perturb+.035*a1.xy+.024*a2.xy+.012*silk.xy;
   vec2 incident=st+shimmer*smoothstep(.0,.72,gap);
   float dst=depth(incident);
   float spanR=clamp(dst+eyeP.z,.0,14.);
   vec3 skew=(vec3((incident-st)*2./vec2(lens[0].x,lens[1].y),0.)*dst)*mat3(viewMatrix);
   vec3 airPoint=wp-V*spanR/max(.03,-normalize(eyeP).z)+skew;
   vec3 tangent=normalize(nw);
   float ht=clamp(dot(airPoint-wp,tangent),.0,2.);
   float lip=(1.-smoothstep(.09,2.25,ht))*(1.-smoothstep(.6,12.,spanR));
   vec3 imagePoint=airPoint-2.*ht*tangent;
   vec4 q=viewMatrix*vec4(imagePoint,1.);
   vec4 h=lens*q;
   vec2 loc=h.xy/max(.01,h.w)*.5+.5;
   loc+=ht*(.115*perturb+.045*a1.xy+.032*a2.xy+.018*silk.xy);
   float error=abs(depth(loc)+q.z);
   float matched=border(loc)*border(incident)*(1.-smoothstep(.19,1.29,error));
   vec3 rim=texture2D(behind,clamp(loc,.001,.999)).rgb;
   float strength=matched*lip*(.965-.11*smoothstep(.09,.59,ht));
   dark=mix(dark,rim*vec3(.85,.88,.91),strength);
   dark+=vec3(.022,.102,.126)*lip*(.64+.72*silk.z)*(1.-night);
   // Water-to-air, unpolarized Fresnel. k < 0 gives a dark mirror.
   // Blend only across the pixel footprint at the critical angle.
   float ct=sqrt(max(k+.27*edge,0.));
   float rs=(1.333*projected-ct)/(1.333*projected+ct);
   float rp=(projected-1.333*ct)/(projected+1.333*ct);
   float passLight=(1.-.5*(rs*rs+rp*rp))*smoothstep(-edge,edge*1.5,k);
   float immersion=smoothstep(.08,1.65,eyeElevation-cameraPosition.y);
   float sparkleU=max(0.,dot(ray,sun));
   float dayU=(1.-night)*(1.-cloudy);
   float lensFocus=clamp(.78+.52*a1.z+.28*filmA.z+.53*crest,.32,1.35);
   float haloU=(.93*pow(sparkleU,17.)+3.2*pow(sparkleU,112.))*dayU;
   vec3 windowLight=sky*vec3(.95,1.32,1.24)+haloU*lensFocus*vec3(.44,1.,.87);
   vec3 mirrorLight=dark*vec3(.4,.53,.64)+reflected*vec3(.028,.114,.12)*(.5+smoothstep(-.27,.4,a2.z+filmA.z));
   c=mix(mix(dark,sky,through),mix(mirrorLight,windowLight,passLight),immersion);
   c=mix(c,vec3(.23,.43,.47)*(1.-night*.85),foam*.69);
 }
 // When a face is subpixel high at the horizon, finite raster depth
 // may resolve its underside from air. It is inside the extinction range.
 float farAir=smoothstep(1.2,3.5,cameraPosition.y-eyeElevation)*smoothstep(145.,360.,dist);
 if(below)c=mix(c,horizon,farAir);
 gl_FragColor=vec4(c,mix(1.,.14+foam*.4,cut*fade*(below?0.:1.)));
}
`
const dropsV=field+`
attribute vec4 seed;
uniform vec3 legs[COUNT];uniform vec2 rake[COUNT];
varying float life;
void main(){
 float t=fract(clockT*(.72+seed.w*.6)+seed.x+seed.w*.83);
 vec2 dir=vec2(cos(seed.y+seed.x*3.),sin(seed.y+seed.x*3.));
 int slot=int(position.x);
 vec3 leg=legs[slot];
 vec2 p=leg.xy+dir*(leg.z+.023);
 vec3 wave=surface(p);
 p+=rake[slot]*(wave.y-tide);
 float speed=clamp(length(wave.xz)*2.4+hs*.065,.05,1.25);
 p+=dir*t*(.27+speed*seed.w*1.89);
 float y=wave.y+4.*t*(1.-t)*speed*(.08+.38*seed.w+.35*smoothstep(4.,8.,hs)*seed.w);
 vec4 v=viewMatrix*vec4(p.x+origin.x,y,p.y+origin.y,1.);
 gl_Position=projectionMatrix*v;
 gl_PointSize=clamp((115.+seed.w*113.)/max(1.,-v.z),2.,18.);
 life=pow(1.-t,1.4)*smoothstep(.49,4.8,hs)*min(.22,speed*.22);
}`
export function water(rt,sky,draw,depth){
 const renderer=rt.renderer,scene=rt.scene,cam=rt.camera
 const mirror=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType})
 const lowerMirror=mirror.clone()
 const refractedSceneRT=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType})
 refractedSceneRT.depthTexture=new T.DepthTexture(1,1,T.UnsignedIntType)
 // Both passes have identical lens and resolution. Reuse the first pass
 // including its device depth, then draw only water and overlays against it.
 const backdrop=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
   uniforms:{colorImage:{value:refractedSceneRT.texture},depthImage:{value:refractedSceneRT.depthTexture}},
   vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
   fragmentShader:`
    uniform sampler2D colorImage,depthImage;
    void main(){
      ivec2 sampleAt=ivec2(gl_FragCoord.xy);
      gl_FragColor=texelFetch(colorImage,sampleAt,0);
      gl_FragDepth=texelFetch(depthImage,sampleAt,0).r;
    }`,
   depthFunc:T.AlwaysDepth,depthWrite:true,blending:T.NoBlending,toneMapped:false
 }))
 backdrop.frustumCulled=false
 const spectrum=windSlopes(rt.accelerated)
 const optics={mirrorScale:{value:new T.Vector2(1,1)},spectrum:{value:spectrum},eyeElevation:{value:0},behind:{value:refractedSceneRT.texture},behindZ:{value:refractedSceneRT.depthTexture},
   lens:{value:cam.projectionMatrix},nearFar:{value:new T.Vector2()},screen:{value:new T.Vector2()},
   wind:{value:new T.Vector2()},current:{value:new T.Vector2()},windSpeed:{value:0}}
 const reflected=new T.PerspectiveCamera(),vp=new T.Matrix4()
 const group=new T.Group()
 scene.add(group)
 let env,fx,surfaceMesh,farWater,contactMap,selectRings
 const direction=new T.Vector3(),hidden=[]
 function reset(){
   if(env?.root)env.root.visible=true
   for(const child of group.children){if(child.isInstancedMesh)child.dispose();child.geometry.dispose();child.material.dispose()}
   group.clear()
 }
 function build(next){
   reset();env=next
   if(!env)return
   env.root.visible=false
   const u={...env.u,...sky.uniforms,...optics,mirror:{value:mirror.texture},lowerMirror:{value:lowerMirror.texture},mirrorVP:{value:vp},origin:{value:new T.Vector2(env.x,env.z)}}
   // Close submerged grazing rays beyond the visibility limit. The sky does
   // not write depth, so an open ocean rim would leave those pixels at far-Z.
   farWater=new T.Mesh(new T.CylinderGeometry(4270,4270,2800,96,1,true),
     new T.MeshBasicMaterial({side:T.BackSide,color:0x073438}))
   farWater.name='Ocean extinction boundary'
   group.add(farWater)
   fx=seabed(group,env,u,rt)
   u.bed={value:fx.datum}
   contactMap=waterlineContacts(rt,env)
   u.legs={value:contactMap.legs}
   u.rake={value:contactMap.rake}
   u.cut={value:0}
   for(const m of group.children)if(m.castShadow)m.customDepthMaterial=depth
   const bounds=new T.Box3()
   for(const e of rt.listEntities(item=>item.bbox&&!item.bbox.isEmpty()))bounds.union(e.bbox)
   const mid=bounds.getCenter(new T.Vector3()),size=bounds.getSize(new T.Vector3())
   u.protectedXZ={value:new T.Vector4(mid.x-env.x,mid.z-env.z,size.x*.5,size.z*.5)}
   const geo=new T.RingGeometry(0,1,624,328).rotateX(-Math.PI/2)
   const attr=geo.attributes.position
   for(let i=0;i<attr.count;i++){
     const x=attr.getX(i),z=attr.getZ(i),r=Math.hypot(x,z),scale=5+57*r**2+4338*r**11
     attr.setXYZ(i,x*scale,0,z*scale)
   }
   const pipes=rt.packageData?.pipes
   const defines={COUNT:u.legs.value.length}
   if(pipes?.length){
     defines.PIPE_COUNT=pipes.length
     const reach=Math.max(...pipes.map(v=>v.w+v.z+.065))
     const box=new T.Box2().setFromPoints(pipes).expandByScalar(reach)
     const mid=box.getCenter(new T.Vector2()),half=box.getSize(new T.Vector2()).multiplyScalar(.5)
     u.pipes={value:pipes}
     u.pipeOffset={value:rt.packageData.pipeOffset}
     u.pipeBounds={value:new T.Vector4(mid.x,mid.y,half.x,half.y)}
   }
   const mat=new T.ShaderMaterial({uniforms:u,defines,vertexShader:vert,fragmentShader:frag,
     side:T.DoubleSide,transparent:true,depthWrite:false})
   mat.forceSinglePass=true
   selectRings=visibleRings(geo)
   const surface=new T.Mesh(geo,mat)
   surfaceMesh=surface;surface.frustumCulled=false;surface.renderOrder=2;group.add(surface)
   const pos=[],seed=[]
   for(const [slot,leg] of env.u.legs.value.entries()){
     if(leg.x>1e6)continue
     for(let j=0;j<640;j++){
       pos.push(slot,0,0)
       seed.push((j*.618034)%1,j*2.4,leg.z+.023,(Math.sin(1.485*j)*19248.716%1+1)%1)
     }
   }
   if(!pos.length)return
   const g=new T.BufferGeometry()
   g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
   g.setAttribute('seed',new T.Float32BufferAttribute(seed,4))
   const particles=new T.Points(g,new T.ShaderMaterial({uniforms:u,defines:{COUNT:u.legs.value.length},vertexShader:dropsV,
    fragmentShader:`varying float life;uniform float night;void main(){
      vec2 q=gl_PointCoord-.5;
      q.x+=q.y*(.36+.18*sin(gl_FragCoord.x*.22));
      float a=1.-smoothstep(.0,.5,length(q*vec2(1.7,1.)));
      gl_FragColor=vec4(vec3(.78,.93,1.)*(1.-night*.72),a*a*life*.87);
    }`,transparent:true,depthWrite:false}))
   particles.frustumCulled=false;particles.renderOrder=3;group.add(particles)
 }
 const plane=new T.Plane(new T.Vector3(0,1,0))
 return {
  render(){
    if(rt.getEnvironment()!==env)build(rt.getEnvironment())
    if(!env)return
    const state=env.state,h=state.tideM
    farWater.position.set(cam.position.x,h-1400,cam.position.z)
    const rad=Math.PI/180
    optics.wind.value.set(Math.sin(state.waveDirDeg*rad),-Math.cos(state.waveDirDeg*rad))
    optics.current.value.set(Math.sin(state.currentDirDeg*rad),-Math.cos(state.currentDirDeg*rad)).multiplyScalar(state.currentSpeedMs)
    optics.windSpeed.value=state.windSpeedMs
    optics.nearFar.value.set(cam.near,cam.far)
    renderer.getDrawingBufferSize(optics.screen.value)
    refractedSceneRT.setSize(optics.screen.value.x,optics.screen.value.y)
    mirror.setSize(Math.max(1,renderer.domElement.width>>1),Math.max(1,renderer.domElement.height>>1))
    lowerMirror.setSize(mirror.width,mirror.height)
    // At a split waterline two views share the reflection pixel budget.
    // Change only their viewports, keeping the targets alive. Main color,
    // scene depth, contact tests and the near-plane film stay full size.
    const scale=2/3+T.MathUtils.smoothstep(Math.abs(cam.position.y-h),.16,1.25)/3
    const w=Math.max(1,Math.round(mirror.width*scale))
    const rows=Math.max(1,Math.round(mirror.height*scale))
    mirror.viewport.set(0,0,w,rows)
    lowerMirror.viewport.copy(mirror.viewport)
    optics.mirrorScale.value.set(w/mirror.width,rows/mirror.height)
    reflected.copy(cam,false)
    reflected.position.y=2*h-cam.position.y
    const look=cam.getWorldDirection(direction)
    selectRings(cam,env,rt.accelerated)
    look.y*=-1
    reflected.up.set(0,-1,0)
    reflected.lookAt(look.add(reflected.position))
    reflected.updateMatrixWorld()
    vp.multiplyMatrices(reflected.projectionMatrix,reflected.matrixWorldInverse)
    const previous=renderer.clippingPlanes,overlays=rt.overlayGroup.visible
    optics.eyeElevation.value=env.getWaveElevationAt(cam.position.x,cam.position.z)
    const submerged=cam.position.y<optics.eyeElevation.value
    fx.rain.visible=!!sky.uniforms.storm.value&&!submerged
    fx.snow.visible=cam.position.y<optics.eyeElevation.value+.26
    surfaceMesh.material.depthWrite=true
    contactMap.update(h)
    if(submerged)farWater.material.color.setHex(0x073438)
    else farWater.material.color.copy(sky.uniforms.horizon.value)
    // Opposite sides can appear together when the lens straddles a crest.
    // Preserve both reflection maps, including for a stationary half-wet lens.
    const waveBound=env.components.reduce((s,c)=>s+c.wave.w*(1+c.shape.x),0)+1.0
    const shadows=renderer.shadowMap.autoUpdate
    rt.overlayGroup.visible=false
    try{
      // Keep opaque geometry on both sides for the near-plane split view.
      for(const child of group.children)child.visible=!child.material.transparent
      renderer.setRenderTarget(refractedSceneRT)
      draw(scene,cam)
      renderer.shadowMap.autoUpdate=false
      renderer.clippingPlanes=[...previous,plane]
      for(const side of [1,-1]){
        if((cam.position.y-h)*side < -waveBound)continue
        plane.normal.y=side
        plane.constant=-h*side
        for(const child of group.children)child.visible=side<0&&!child.material.transparent
        renderer.setRenderTarget(side>0?mirror:lowerMirror)
        draw(scene,reflected)
      }
    }finally{
      renderer.shadowMap.autoUpdate=shadows
      renderer.clippingPlanes=previous
      for(const child of group.children)child.visible=true
      fx.rain.visible=!!sky.uniforms.storm.value&&!submerged
      fx.snow.visible=cam.position.y<optics.eyeElevation.value+.26
      rt.overlayGroup.visible=overlays
    }
  },
  compose(){
    if(!env)return draw(scene,cam)
    draw(backdrop,cam)
    hidden.length=0
    const auto=renderer.autoClear,background=scene.background
    try{
      for(const item of group.children)if(!item.material.transparent){item.visible=false;hidden.push(item)}
      for(const item of scene.children){
        if(!item.visible||item===group||item===rt.overlayGroup)continue
        item.traverseVisible(node=>{
          if(node.material){node.visible=false;hidden.push(node)}
        })
      }
      scene.background=null;renderer.autoClear=false
      draw(scene,cam)
    }finally{
      renderer.autoClear=auto;scene.background=background
      for(const node of hidden)node.visible=true
      hidden.length=0
    }
  },
  dispose(){reset();backdrop.geometry.dispose();backdrop.material.dispose();spectrum.dispose();mirror.dispose();lowerMirror.dispose();refractedSceneRT.dispose();group.removeFromParent()}
 }
}
