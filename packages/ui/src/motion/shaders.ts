// The five places of the 3D world, one for each style: uLook 0 is Handheld, 1 The Line, 2 Squared
// Paper, 3 Neon and 4 Minimal. The website draws the same ones (site/js/world.js in the Questline
// repository), so change both.

/** The size of one square of ground. */
export const CELL = 1.7;
/** Waves that can run over the ground at the same time. */
export const SHOCKS = 4;

// Shared by every shader. uFade takes the picture towards the page's own colour, so that words
// in front of it stay readable.
const COMMON = `
precision highp float;precision highp int;
uniform int uLook;uniform float uTime,uFade,uDark,uLit;
uniform vec3 uBg,uInk,uAcc,uNow,uRule,uLift,uCam;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float path(float d){return 9.*sin(d*.021)+5.*sin(d*.047+1.3);}
float ground(vec2 p){
  float v=smoothstep(3.5,30.,abs(p.x-path(p.y)));
  float n=noise(p*.075),m=noise(p*.21+9.),k=noise(p*.028+4.);
  float y=v*(1.5+26.*pow(n,1.9)*(.35+k*1.1)+4.*m)+(1.-v)*.35*m-.4;
  if(uLook==0)return floor(y/1.5)*1.5;
  if(uLook==1)return v*1.2*m-.3;
  if(uLook==2)return y*.8;
  if(uLook==3)return -.3;
  return v*(1.+20.*n*n*(.5+k)+1.5*m)-.4;}
`;

const PAINT = `
out vec4 o;
float bayer(vec2 p){ivec2 i=ivec2(p)&3;int k=i.x+i.y*4;
  int t[16]=int[16](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);return (float(t[k])+.5)/16.;}
// Four shades and a dither pattern, as on an old screen. k: 0 is the page, 1 is the ink.
vec3 shade(float k){float q=clamp(floor(k*3.+bayer(gl_FragCoord.xy)),0.,3.)/3.;return mix(uBg,uInk,q);}
void put(vec3 c,float a){o=vec4(mix(c,uBg,uFade),1.)*a;}
`;

export const SKY_V = `#version 300 es
in vec2 a;out vec2 uv;void main(){uv=a;gl_Position=vec4(a,1.,1.);}`;
export const SKY_F = `#version 300 es
${COMMON}${PAINT}
in vec2 uv;uniform vec2 uRes,uSun;uniform float uSunR,uGoal;
float ring(float d,float r,float w){float e=fwidth(d);return smoothstep(w+e,w-e,abs(d-r));}
void main(){
  float asp=uRes.x/uRes.y;vec2 p=vec2(uv.x*asp,uv.y),s=vec2(uSun.x*asp,uSun.y);
  float h=uv.y-uSun.y,d=length(p-s),e=fwidth(d);
  float disc=smoothstep(uSunR+e,uSunR-e,d);
  if(uLook==0){
    float k=mix(.34,.0,smoothstep(-.1,.75,h));
    vec2 c=vec2(p.x*1.4+uTime*.012,p.y*4.5);
    k+=.3*step(.66,noise(floor(c*7.)/7.*1.6))*smoothstep(.15,.4,h);
    k=mix(k,uDark>.5?.95:.62,disc);
    o=vec4(mix(shade(k),uBg,uFade),1.);return;}
  if(uLook==1){put(mix(uBg,uNow,disc),1.);return;}
  if(uLook==2){
    vec2 g=abs(fract(gl_FragCoord.xy/uRes.y*30.)-.5);
    float w=30./uRes.y*1.1;
    vec3 c=mix(uBg,uRule,.5*smoothstep(.5-w,.5,max(g.x,g.y)));
    float t=atan(p.y-s.y,p.x-s.x),wob=.012*sin(t*3.+floor(uTime*4.)*2.1);
    float k=ring(d+wob,uSunR,.006);
    float ray=smoothstep(.06,.0,abs(fract(t*16./6.2832+.03*sin(floor(uTime*4.)))-.5)-.02);
    k=max(k,ray*step(uSunR*1.14,d)*step(d,uSunR*(1.32+.08*sin(floor(t*16./6.2832)*9.))));
    float hatch=smoothstep(.62,.5,abs(fract((p.x+p.y)*22.)-.5)*2.+.35);
    k=max(k,hatch*disc*.55);
    put(mix(c,uNow,k),1.);return;}
  if(uLook==3){
    vec3 c=uBg+mix(uAcc,uNow,.5+.5*sin(p.x*1.3))*exp(-abs(h)*5.)*(uDark>.5?.20:-.06);
    vec2 g=p*30.;vec2 id=floor(g);float r=hash(id);
    c+=uDark*.6*smoothstep(.09,.0,length(fract(g)-.5))*step(.93,r)*(.5+.5*sin(uTime*2.*r+r*40.))*smoothstep(.1,.6,h);
    float open=step(.35,abs(atan(p.y-s.y,p.x-s.x)+.78));
    float fl=step(.04,fract(uTime*.13))+step(.02,fract(uTime*.13));fl=min(fl,1.)*.75+.25;
    float tube=ring(d,uSunR,.022)*open,halo=exp(-abs(d-uSunR)*16.)*open;
    if(uDark>.5)c+=uNow*halo*.6*fl;
    c=mix(c,mix(uNow,vec3(1.),uDark*.35),tube*fl);
    put(c,1.);return;}
  float k=ring(d,uSunR,.0035)+ring(d,uSunR*.72,.0025)*.6+ring(d,uSunR*.44,.0025)*.35;
  put(mix(uBg,uAcc,min(k,1.)*.8),1.);
}`;

export const LAND_V = `#version 300 es
${COMMON}
in vec2 a;uniform mat4 uVP;uniform vec2 uOrg;uniform vec4 uShock[${SHOCKS}];
out vec3 vP;out vec2 vG;out float vS;
void main(){
  vec2 p=uOrg+a*${CELL.toFixed(2)};float y=ground(p),s=0.;
  for(int i=0;i<${SHOCKS};i++){float age=uTime-uShock[i].z;
    if(uShock[i].w>0.&&age<3.5){float r=length(p-uShock[i].xy)-age*46.;
      float w=exp(-r*r*.035)*exp(-age*1.15)*uShock[i].w;y+=w*5.5;s+=w;}}
  vP=vec3(p.x,y,-p.y);vG=a;vS=s;gl_Position=uVP*vec4(vP,1.);
}`;
export const LAND_F = `#version 300 es
${COMMON}${PAINT}
in vec3 vP;in vec2 vG;in float vS;
float rule(vec2 g,float w){vec2 f=abs(fract(g-.5)-.5)/fwidth(g);return 1.-clamp(min(f.x,f.y)-w,0.,1.);}
void main(){
  vec3 n=normalize(cross(dFdx(vP),dFdy(vP)));if(n.y<0.)n=-n;
  float d=-vP.z,dist=length(vP-uCam),l=.5+.5*dot(n,normalize(vec3(-.75,.45,.35)));
  float fog=exp(-pow(dist*.0105,2.4));
  float hit=clamp(vS,0.,1.);
  if(uLook==0){
    float k=uDark>.5?.1+l*.55:.9-l*.75;
    k+=(uDark>.5?.35:.3)*hit;
    o=vec4(mix(shade(mix(.3,k,fog)),uBg,uFade),1.);return;}
  vec3 c;
  if(uLook==1){
    c=mix(uLift,uBg,.35);
    vec2 g=vec2(vP.x-path(d),d)/14.;
    c=mix(c,uBg,rule(g,2.));
    c=mix(c,uNow,hit);
  }else if(uLook==2){
    c=mix(uBg,uRule,.75*rule(vG,.3));
    float s=1.-l,q=abs(fract((gl_FragCoord.x+gl_FragCoord.y)*.11)-.5)*2.;
    c=mix(c,uAcc,smoothstep(.55,.95,s)*smoothstep(.55,.35,q)*.55);
    float up=abs(n.y);c=mix(c,uAcc,smoothstep(.35,.2,up)*.35);
    c=mix(c,uNow,hit*.5);
  }else if(uLook==3){
    float x=abs(vP.x-path(d));
    c=mix(uBg,uLift,.5);
    // A wet street: the signs lie on it, broken up by ripples.
    float rip=noise(vec2(vP.x*2.2,d*.55+uTime*.5));
    float a1=noise(vec2(d*.11,3.)),b1=noise(vec2(d*.09,8.));
    vec3 glow=uAcc*smoothstep(.45,.8,a1)+uNow*smoothstep(.45,.8,b1);
    c+=glow*(uDark>.5?.38:-.0)*smoothstep(.35,.9,rip)*exp(-abs(x-7.)*.18);
    c+=uAcc*exp(-x*.7)*(uDark>.5?.22:-.05);
    c=mix(c,mix(uAcc,uNow,.5+.5*sin(d*.2)),hit*.7);
  }else{
    c=mix(uBg,uLift,(1.-l)*.9);
    float y=vP.y/1.35,w=fwidth(y);float f=abs(fract(y-.5)-.5)/max(w,1e-4);
    float big=step(.5,1.-min(mod(floor(y+.5),5.),1.));
    c=mix(c,uAcc,(1.-clamp(f-(.1+big*.7),0.,1.))*(.4+.45*big)*smoothstep(.9,.35,w));
    c=mix(c,uAcc,hit*.5);
  }
  put(mix(uBg,c,fog),1.);
}`;

export const LINE_V = `#version 300 es
${COMMON}
in vec2 a;uniform mat4 uVP;uniform float uFrom;out vec2 v;
void main(){float d=uFrom+a.x;
  vec2 t=normalize(vec2(path(d+.5)-path(d-.5),1.));
  float wob=uLook==2?.16*(noise(vec2(d*.8,2.))-.5):0.;
  vec2 p=vec2(path(d)+wob,d)+vec2(t.y,-t.x)*a.y*1.5;
  v=vec2(d,a.y);gl_Position=uVP*vec4(p.x,.62,-p.y,1.);}`;
export const LINE_F = `#version 300 es
${COMMON}${PAINT}
in vec2 v;
void main(){float y=abs(v.y),far=v.x+uCam.z,lit=smoothstep(uLit+.4,uLit-.4,v.x);
  float w=fwidth(v.y)*1.2,a=exp(-max(0.,far-70.)*.02)*smoothstep(1.,5.,far);
  if(uLook==0){float k=step(y,.5);float dash=step(.4,fract(v.x*.4));
    if(k*max(lit,dash)<.5)discard;o=vec4(mix(lit>.5?uInk:shade(.5),uBg,uFade),1.);return;}
  if(uLook==1){float bed=smoothstep(.62+w,.62,y),core=smoothstep(.30+w,.30,y);
    float tie=step(.55,fract(v.x*.7))*(1.-lit);
    put(mix(mix(uInk,uBg,core),mix(uBg,uInk,tie*.35),core*(1.-lit))*(1.-lit*core)+uAcc*lit*core,bed*a);return;}
  if(uLook==2){float dash=step(.45,fract(v.x*.55));float s=smoothstep(.13+w,.13,y);
    float s2=smoothstep(.13+w,.13,abs(v.y-.24-.1*sin(v.x*.7)));
    put(mix(uAcc,uNow,lit),max(s*max(lit,dash*.7),s2*lit)*a);return;}
  if(uLook==3){float core=smoothstep(.16+w,.16,y),pulse=pow(.5+.5*sin(v.x*.32-uTime*6.),14.);
    vec3 on=mix(uAcc,vec3(1.),uDark*(.35+.6*pulse));vec3 c=mix(uRule,on,lit);
    float glow=exp(-y*4.6)*smoothstep(1.,.7,y)*lit*(.45+pulse*.5)*uDark;
    float all=max(core,glow);put(mix(uAcc,c,core),all*a);return;}
  put(mix(uRule,uAcc,lit),smoothstep(.2+w,.2,y)*a);}`;

export const NODE_V = `#version 300 es
${COMMON}
in vec2 a;in vec3 i;uniform mat4 uVP;uniform vec3 uR,uU;out vec2 v;out float lit;out float kind;
void main(){kind=i.y;lit=step(i.x,uLit+.5);
  float pop=lit*exp(-max(0.,uLit-i.x)*.12);
  float s=(kind>1.5?2.6:1.35)*(1.+pop*.7);
  float hop=uLook==0?floor(2.*fract(uTime*1.2+i.x*.1))*.3:sin(uTime*1.4+i.x)*.14;
  vec3 c=vec3(path(i.x),.62+s*.62+hop,-i.x);
  float turn=uLook==2||uLook==4?0.:pop*3.;
  vec2 q=vec2(a.x*cos(turn),a.y);
  v=a*1.6;gl_Position=uVP*vec4(c+(uR*q.x+uU*q.y)*s*1.6,1.);}`;
export const NODE_F = `#version 300 es
${COMMON}${PAINT}
in vec2 v;in float lit;in float kind;
float seg(vec2 p,vec2 a,vec2 b){vec2 q=p-a,e=b-a;return length(q-e*clamp(dot(q,e)/dot(e,e),0.,1.));}
void main(){
  float dia=(abs(v.x)+abs(v.y)-.68),box=max(abs(v.x),abs(v.y))-.52,cir=length(v)-.6;
  float d=uLook==0?box:uLook==3?dia:cir;
  if(uLook==2)d+=.05*sin(atan(v.y,v.x)*3.+1.);
  float w=fwidth(d),fill=smoothstep(w,-w,d),th=uLook==1?.13:uLook==0?.1:.06,edge=smoothstep(th+w,th-w,abs(d+th));
  float tick=min(seg(v,vec2(-.22,0.),vec2(-.05,-.18)),seg(v,vec2(-.05,-.18),vec2(.28,.2)));
  float t=smoothstep(.075+w,.075-w,tick)*lit;
  vec3 key=kind>1.5?uNow:uLook==1||uLook==0?uInk:uAcc;
  vec3 c=mix(uBg,key,lit*(uLook==1||uLook==2?0.:1.));
  if(uLook==1&&kind>1.5)c=uNow;
  c=mix(c,uLook==2?uAcc:key==uNow&&uLook==1?uInk:key,edge);
  c=mix(c,uLook==1?uInk:uLook==2?uNow:uBg,t);
  float g=uLook==3?exp(-max(d,0.)*5.)*.45*lit*uDark*(1.-fill):0.;
  if(fill+g<.02)discard;
  put(mix(key,c,step(.02,fill)),max(fill,g));}`;

// Boxes: the city of The Line and Neon, the trees of Handheld, and whatever runs along the line.
export const BOX_V = `#version 300 es
${COMMON}
in vec3 a;in vec3 n;uniform mat4 uVP;uniform float uRow,uRun;
flat out vec3 vN;flat out vec2 vId,vSize;out vec3 vP;out vec2 vUv;
void main(){
  float i=float(gl_InstanceID),d,x,w,h,l,y;vec2 id;
  if(uRun>.5){
    id=vec2(i,-1.);d=uLit+.8-i*(uLook==1?4.6:0.);x=path(d);
    w=uLook==1?1.05:uLook==0?1.:.8;l=uLook==1?2.15:uLook==0?1.:1.7;h=uLook==1?1.9:uLook==0?2.:.8;
    y=.7+(uLook==0?abs(sin(uTime*7.))*1.3:0.);
  }else{
    float side=mod(i,2.)*2.-1.,lane=mod(floor(i/2.),3.),row=uRow+floor(i/6.);
    id=vec2(row*2.+lane*31.,side);float r=hash(id*.173+3.),q=hash(id*.31+7.);
    d=row*(uLook==0?6.:8.)+q*3.;
    float gap=uLook==0?7.:uLook==3?8.5:11.;
    x=path(d)+side*(gap+lane*(uLook==0?10.:9.5)+r*4.);
    w=uLook==0?.8:2.2+r*1.6;l=uLook==0?.8:2.4+q;
    h=uLook==0?1.8+floor(r*3.)*.7:uLook==3?5.+q*q*19.+lane*3.:2.5+r*r*11.;
    y=ground(vec2(x,d))-.3;
  }
  vec2 t=normalize(vec2(path(d+.5)-path(d-.5),1.));
  vec3 p=vec3(a.x*w,a.y*h,a.z*l);
  // Handheld's trees are wider at the top than at the foot.
  if(uLook==0&&uRun<.5&&a.y<.5)p.xz*=.55;
  if(uLook==2){p=a*vec3(1.6,1.,2.2);p.y+=2.2+sin(uTime*2.)*.5;float b=sin(uTime*1.3)*.35;p.xy=mat2(cos(b),sin(b),-sin(b),cos(b))*p.xy;}
  vec3 q3=vec3(t.y*p.x+t.x*p.z,p.y,-(-t.x*p.x+t.y*p.z));
  vP=vec3(x,y,-d)+q3;vN=n;vId=id;vSize=vec2(abs(n.x)>.5?l:w,h);
  vUv=vec2(abs(n.x)>.5?a.z:a.x,a.y);
  gl_Position=uVP*vec4(vP,1.);}`;
export const BOX_F = `#version 300 es
${COMMON}${PAINT}
flat in vec3 vN;flat in vec2 vId,vSize;in vec3 vP;in vec2 vUv;uniform float uRun;
void main(){
  float dist=length(vP-uCam),fog=exp(-pow(dist*.0105,2.4)),top=step(.5,vN.y),side=abs(vN.x);
  vec2 m=vec2(vUv.x*.5+.5,vUv.y);
  vec2 e=min(m,1.-m)/fwidth(m);float edge=1.-clamp(min(e.x,e.y)-.6,0.,1.);
  float r=hash(vId*.7+1.);vec3 c;
  if(uLook==0){
    float k=uDark>.5?.45+top*.4-side*.2:.72-top*.45+side*.2;if(uRun>.5)k=uDark>.5?1.:.98;
    o=vec4(mix(shade(mix(.3,k,fog)),uBg,uFade),1.);return;}
  if(uLook==2){c=mix(uBg,uAcc,.12+.2*step(0.,vN.x));c=mix(c,uAcc,edge);put(c,1.);return;}
  if(uLook==1){
    c=mix(uBg,uRule,top>.5?.12:side>.5?.75:.42);
    vec2 g=fract(vec2(m.x*vSize.x*1.1,vUv.y*vSize.y*.9));
    float win=step(.3,g.x)*step(g.x,.72)*step(.3,g.y)*step(g.y,.75)*(1.-top);
    c=mix(c,uBg,win*.7);c=mix(c,uInk,edge*.4);
    if(uRun>.5){c=mix(uAcc,uInk,side*.12);float band=step(.48,vUv.y)*step(vUv.y,.78)*(1.-top);
      c=mix(c,uBg,band*step(.12,fract(m.x*5.)));c=mix(c,uNow,step(vUv.y,.22)*(1.-top));fog=1.;}
  }else{
    c=mix(uBg,uLift,top>.5?.9:side>.5?.35:.6)*(uDark>.5?.75:1.);
    vec2 cell=vec2(m.x*vSize.x*1.5,vUv.y*vSize.y*.8),g=fract(cell);
    float on=step(.62,hash(floor(cell)+vId+floor(uTime*.25+r*9.)*.01));
    float win=step(.22,g.x)*step(g.x,.78)*step(.3,g.y)*step(g.y,.8)*(1.-top)*on;
    vec3 tone=r<.5?uAcc:uNow;
    c=mix(c,mix(tone,vec3(1.),uDark*.15),win*(uDark>.5?.55:.3));
    // One building in three carries a sign: a tube round the edge that sometimes stutters.
    float sign=step(.62,hash(vId*.9+5.))*(1.-top)*side;
    vec2 b=abs(m-vec2(.5,.62))-vec2(.3,.24);float bd=max(b.x*vSize.x,b.y*vSize.y);
    float st=.3+.7*step(.08,fract(uTime*(.2+r*.3)+r*7.));
    float tube=smoothstep(.16,.1,abs(bd));
    c=mix(c,uDark>.5?uBg*.6:uLift,sign*step(bd,0.));
    c+=tone*sign*exp(-abs(bd)*2.2)*.5*st*uDark;
    c=mix(c,mix(tone,vec3(1.),uDark*.4),sign*tube*st);
    if(uRun>.5){c=mix(uLift,uNow,step(.45,vUv.y)*step(vUv.y,.7));fog=1.;}
  }
  put(mix(uBg,c,fog),1.);
}`;

export const DUST_V = `#version 300 es
${COMMON}
in vec4 a;uniform mat4 uVP;uniform float uLen,uCx;out float v;out float tone;
void main(){float span=130.;float back=-uCam.z;float e=float(gl_VertexID&1);
  float d=back+mod(a.z*span-back-uTime*(1.2+a.w*2.),span)-4.,far=d-back;
  float x=uCx+(a.x-.5)*90.,y=1.+a.y*a.y*34.;
  if(uLook==3){y=mod(a.y*40.-uTime*(26.+a.w*12.),40.);gl_Position=uVP*vec4(x+e*.12,y+e*1.5,-(d+e*uLen*.4),1.);}
  else gl_Position=uVP*vec4(x,y+(uLook==2?e*.5*sin(uTime*9.+a.w*50.):0.),-(d+e*uLen),1.);
  v=(uLook==3?.5:1.-e*.8)*smoothstep(0.,14.,far)*smoothstep(126.,70.,far);tone=a.w;}`;
export const DUST_F = `#version 300 es
${COMMON}${PAINT}
in float v;in float tone;uniform float uWarp;
void main(){float k=v*(uLook==3?.7:.35+uWarp);vec3 c=tone<.6?uAcc:tone<.9?uNow:uInk;
  if(uLook==0){if(k<.12)discard;o=vec4(mix(uInk,uBg,uFade),1.);return;}
  put(uLook==3?mix(uInk,uAcc,.5):c,min(k,1.));}`;
