(() => {
const device=async()=>{ try{ const a=navigator.gpu&&await navigator.gpu.requestAdapter(); return a?await a.requestDevice():null }catch(e){ return null } };
const pipeline=(dev,code)=>{ const module=dev.createShaderModule({code}); return dev.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}}) };
const GOLD_LIB=`
fn st(a:f32,b:f32,x:f32)->f32{return smoothstep(a,b,x);}
fn wrap(a:f32)->f32{return a-6.2831853*round(a/6.2831853);}
fn rot(p:vec2f,a:f32)->vec2f{let c=cos(a);let s=sin(a);return vec2f(c*p.x-s*p.y,s*p.x+c*p.y);}
fn studio(d:vec2f)->f32{
  let s=dot(d,vec2f(-.56,-.83));let x=dot(d,vec2f(.83,-.56));let w=s+.10*sin(x*3.1)+.05*x;
  var e=.16;
  e=mix(e,.75,st(-1.35,-1.02,w));e=mix(e,1.5,st(-.98,-.90,w)*(1.-st(-.82,-.74,w)));e=mix(e,.11,st(-.76,-.66,w));
  e=mix(e,.62,st(-.46,-.10,w));e=mix(e,1.05,st(-.10,.20,w));e=mix(e,.13,st(.24,.30,w));
  e=mix(e,.5,st(.34,.46,w));e=mix(e,4.6,st(.50,.58,w));e=mix(e,1.35,st(.86,1.0,w));e=mix(e,.55,st(1.12,1.4,w));
  return e+2.4*exp(-pow((x-.78)/.10,2.))*st(-.5,-.1,s)*(1.-st(.25,.5,s));}
fn sun(d:vec2f)->f32{let q=d-vec2f(-.60,-.89);return 11.*exp(-dot(q,q)/.012);}
fn star(p:vec2f,s:vec4f)->f32{
  let q=(p-s.xy)/s.w;let r=length(q);if(s.z<=.01||r>4.){return 0.;}let g=abs(vec2f(q.x+q.y,q.x-q.y))*.7071;let a=abs(q);
  return s.z*(1.-smoothstep(2.4,4.,r))*(1.5*exp(-r*r/.05)+.30*exp(-r*1.9)+.95*exp(-a.y/.055)*exp(-a.x/.62)+.95*exp(-a.x/.055)*exp(-a.y/.62)+.35*exp(-g.x/.05)*exp(-g.y/.3)+.35*exp(-g.y/.05)*exp(-g.x/.3));}
fn glow(base:vec4f,l:f32,w:f32,lite:f32,P:f32)->vec4f{
  if(lite>.5){let a=clamp((l*.62+w*.5)*(1.-base.a),0.,.8);let hot=clamp(l*.75,0.,.9)*base.a;return vec4f(mix(base.rgb,vec3f(1.,.96,.80)*base.a,hot)+vec3f(.97,.69,.16)*a,base.a+a);}
  let c=(vec3f(1.,.90,.66)*l*(.55+.45*P)+vec3f(1.,.70,.25)*w);return vec4f(base.rgb+c,clamp(base.a+max(c.r,c.g)*.5,0.,1.));}
fn streak(f:f32,tail:f32)->f32{return exp(-pow(max(f,0.)/.07,2.)-pow(min(f,0.)/tail,2.));}
fn metal(e0:f32,nz:f32,lite:f32)->vec3f{var e=e0;
  if(lite>.5){e=min(e,.82+max(e-.82,0.)*.20)*.96;}
  let c=mix(mix(vec3f(1.,.40,.045),vec3f(1.,.60,.085),st(.08,.7,e)),vec3f(1.,.80,.36),st(mix(.9,.85,lite),mix(3.2,1.7,lite),e)*(1.-.35*lite));
  return c*e*1.02+vec3f(1.,.93,.74)*max(e-2.,0.)*.30+c*.25*pow(1.-nz,3.);}
fn over(dst:vec4f,c:vec3f,a:f32)->vec4f{return vec4f(c*a+dst.rgb*(1.-a),a+dst.a*(1.-a));}
fn squash(v:vec4f)->vec4f{let e=max(v.rgb,vec3f(0.));return vec4f(e/(1.+max(e.r,max(e.g,e.b))*.12),v.a);}
fn finish(c:vec4f,P:f32)->vec4f{var h=pow(c.rgb/max(c.a,.001),vec3f(1./2.2));let m=max(h.r,max(h.g,h.b));
  let k=select(m,.82+(P-.82)*(1.-exp(-(m-.82)/(P-.82))),m>.82);h=h/max(m,.001)*k;if(P<1.2){h=mix(h,vec3f(k),.35*smoothstep(1.,1.7,m));}
  return vec4f(h*c.a,c.a);}
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{let p=array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
`;
function goldCanvas(cv,wgsl,draw,lost){
  let g=null,raf=0,last=0,t=0,tex=null,dead=false;
  const bind=()=>g.bg=g.dev.createBindGroup({layout:g.pipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:g.buf}},{binding:1,resource:tex.createView()},{binding:2,resource:g.smp}]});
  const still=matchMedia('(prefers-reduced-motion:reduce)');
  let rdy=null; const init=()=>rdy=rdy||(async()=>{
    const dev=await device(), ctx=dev&&cv.getContext('webgpu'); if(!ctx) return false;
    for(const colorSpace of ['display-p3','srgb']) try{ ctx.configure({device:dev,format:'rgba16float',alphaMode:'premultiplied',toneMapping:{mode:'extended'},colorSpace}); break }catch(e){ if(colorSpace==='srgb') return false }
    const pipe=await pipeline(dev,GOLD_LIB+wgsl);
    g={dev,ctx,pipe,buf:dev.createBuffer({size:112,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),smp:dev.createSampler({magFilter:'linear',minFilter:'linear'}),peak:matchMedia('(dynamic-range: high)').matches?2.1:1};
    dev.lost.then(()=>{ dead=true; cancelAnimationFrame(raf); raf=0; cv.remove(); lost() });
    return true })().catch(()=>false);
  function frame(ts){ raf=requestAnimationFrame(frame); if(ts-last<15) return;
    if(!still.matches) t+=Math.min(.1,(ts-last)/1000); last=ts; const u=tex&&draw(t,g.peak); if(!u||!cv.width) return;
    const {dev,ctx,pipe,buf,bg}=g; dev.queue.writeBuffer(buf,0,new Float32Array(u));
    const enc=dev.createCommandEncoder(), pass=enc.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),loadOp:'clear',clearValue:{r:0,g:0,b:0,a:0},storeOp:'store'}]});
    pass.setPipeline(pipe); pass.setBindGroup(0,bg); pass.draw(3); pass.end(); dev.queue.submit([enc.finish()]) }
  return {get ready(){ return init().then(ok=>ok&&!dead) },
    image(w,h,data){ if(!g||dead) return; tex&&tex.destroy(); tex=g.dev.createTexture({size:[w,h],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}); g.dev.queue.writeTexture({texture:tex},data,{bytesPerRow:w*4},[w,h]); bind() },
    warm(){ if(!g||dead||!tex) return; const t0=g.dev.createTexture({size:[4,4],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT}), enc=g.dev.createCommandEncoder(), p=enc.beginRenderPass({colorAttachments:[{view:t0.createView(),loadOp:'clear',storeOp:'store'}]}); p.setPipeline(g.pipe); p.setBindGroup(0,g.bg); p.draw(3); p.end(); g.dev.queue.submit([enc.finish()]) },
    start(){ if(g&&!raf&&!dead) raf=requestAnimationFrame(frame) }, stop(){ cancelAnimationFrame(raf); raf=0 }};
}
const goldLite=()=>{ const t=document.documentElement.dataset.theme; return (t?t==='light':matchMedia('(prefers-color-scheme: light)').matches)?1:0 };
function goldRing(host,before,spin,lost){
  const V=74, N=800, cv=document.createElement('canvas'); cv.className='goldcv'; cv.setAttribute('aria-hidden','true'); cv.style.cssText='position:absolute;pointer-events:none;display:none'; host.insertBefore(cv,before);
  function normals(){
    const c=document.createElement('canvas'); c.width=c.height=N; const x=c.getContext('2d',{willReadFrequently:true}), k=N/100; x.setTransform(k,0,0,k,N/2,N/2); x.fillStyle='#fff'; x.font='800 7.5px system-ui,-apple-system,"Segoe UI",sans-serif'; x.textAlign='center'; x.strokeStyle='#fff'; x.lineWidth=.16; x.lineJoin='round';
    const T=host.querySelector('.ring text'), mid=i=>{ const a=T.getStartPositionOfChar(i), b=T.getEndPositionOfChar(i); return Math.atan2(a.y+b.y-200,a.x+b.x-200)+Math.PI/2 };
    [...T.textContent].forEach((ch,i)=>{ if(!ch.trim()) return; const m=mid(i); x.save(); x.rotate(m); x.fillText(ch,0,-42); x.strokeText(ch,0,-42); x.restore() });
    const im=x.getImageData(0,0,N,N).data, M=N*N, d=new Float32Array(M), INF=1e9;
    for(let i=0;i<M;i++) d[i]=im[i*4+3]>127?INF:0;
    const f=new Float32Array(N), v=new Int32Array(N), z=new Float32Array(N+1);
    const pass=(off,st)=>{ for(let q=0;q<N;q++) f[q]=d[off+q*st]; let j=0; v[0]=0; z[0]=-INF; z[1]=INF;
      for(let q=1;q<N;q++){ let s; do{ const r=v[j]; s=(f[q]+q*q-f[r]-r*r)/(2*q-2*r) }while(s<=z[j]&&--j>-1); j++; v[j]=q; z[j]=s; z[j+1]=INF } j=0;
      for(let q=0;q<N;q++){ while(z[j+1]<q) j++; d[off+q*st]=(q-v[j])**2+f[v[j]] } };
    for(let i=0;i<N;i++) pass(i,N); for(let i=0;i<N;i++) pass(i*N,1);
    const W=.5*k, h=new Float32Array(M); for(let i=0;i<M;i++){ const e=Math.min(1,Math.sqrt(d[i])/W); h[i]=W*Math.sqrt(1-(1-e)*(1-e)) }
    const R=Math.max(1,Math.round(k*.12)); for(let p=0;p<2;p++) for(const st of [1,N]){ const b=h.slice(); for(let i=R*st;i<M-R*st;i++){ let s=0; for(let q=-R;q<=R;q++) s+=b[i+q*st]; h[i]=s/(2*R+1) } }
    const out=new Uint8Array(M*4); for(let i=N;i<M-N;i++){ const nx=h[i-1]-h[i+1], ny=h[i-N]-h[i+N], l=Math.hypot(nx,ny,2); out[i*4]=127.5+127.5*nx/l; out[i*4+1]=127.5+127.5*ny/l; out[i*4+2]=im[i*4+3]; out[i*4+3]=255 }
    return out;
  }
  const WGSL=`struct U{ang:f32,t:f32,ring:f32,peak:f32,rim:f32,lite:f32,px:f32,rimA:f32,s:array<vec4f,5>};
@group(0) @binding(0) var<uniform> u:U;@group(0) @binding(1) var T:texture_2d<f32>;@group(0) @binding(2) var S:sampler;
fn gold(n:vec3f,p:vec2f)->vec3f{
  let a=atan2(p.y,p.x);let f=a-u.t*2.;let k=streak(wrap(f),.80)+.5*streak(wrap(f+3.1416),.55);
  let d=n.xy*1.05+p/47.*.78+.17*vec2f(sin(a*3.-u.t*1.5)+.6*sin(a*7.+u.t*1.1),cos(a*4.+u.t*1.3)+.6*sin(a*6.-u.t*1.9));
  return metal(studio(rot(d,.35*sin(u.t*.5)))*(.82+.5*k)+k*k*3.4*(.35+.65*n.z)+sun(d),n.z,u.lite);}
fn torus(p:vec2f,R:f32,w:f32)->vec4f{let r=length(p);let x=(r-R)/w;let c=clamp((w-abs(r-R))/u.px+.5,0.,1.);let k=clamp(x,-1.,1.);return vec4f(p/max(r,.001)*sign(k)*pow(abs(k),2.2)*.62,sqrt(max(1.-pow(abs(k),4.4)*.38,.02)),c);}
fn px(p:vec2f)->vec4f{
  var o=vec4f(0.);var r=vec4f(0.);
  if(u.rimA>0.){let t=torus(p,u.rim,1.65);if(t.w>0.){o=vec4f(gold(t.xyz,p),1.)*t.w*u.rimA;}}
  if(u.ring<=0.){return o;}
  let t=torus(p,48.,.62);if(t.w>0.){r=over(r,gold(t.xyz,p),t.w);}
  let q=rot(p,-u.ang);let inn=step(max(abs(q.x),abs(q.y)),49.9);
  r=over(r,vec3f(.030,.012,.002),textureSampleLevel(T,S,rot(p-vec2f(.32,.44),-u.ang)/100.+.5,0.).z*inn*mix(.9,.62,u.lite));
  let s=textureSampleLevel(T,S,q/100.+.5,0.);let nn=rot(s.xy*2.-1.004,u.ang);
  r=over(r,gold(normalize(vec3f(nn*.9,sqrt(max(1.-dot(nn,nn),.03)))),p),s.z*inn)*u.ring;
  return r+o*(1.-r.a);}
@fragment fn fs(@builtin(position) fc:vec4f)->@location(0) vec4f{
  let p=fc.xy*u.px-${V}.;let r=length(p);if(r>${V}.){return vec4f(0.);}
  var l=0.;for(var i=0;i<5;i++){l+=star(p,u.s[i]);}
  let toSun=clamp(.5+.5*dot(p/max(r,.01),vec2f(-.56,-.83)),0.,1.);let k=streak(wrap(atan2(p.y,p.x)-u.t*2.),.80);
  let w=(exp(-abs(r-46.)/4.)*u.ring+.6*exp(-abs(r-u.rim)/3.5)*u.rimA)*(.05+.20*pow(toSun,4.)+.16*k)*(1.-smoothstep(${V}.-16.,${V}.,r));
  if(u.ring*step(abs(r-44.5),6.5)+u.rimA*step(abs(r-u.rim),3.)<=0.){return glow(vec4f(0.),l,w,u.lite,u.peak);}
  var c=vec4f(0.);for(var i=0;i<3;i++){for(var j=0;j<3;j++){c+=squash(px((fc.xy+(vec2f(f32(i),f32(j))-1.)/3.)*u.px-${V}.));}}
  return glow(finish(c/9.,u.peak),l,w,u.lite,u.peak);}`;
  let ring=0,rim=0,wantRing=false,wantRim=false,lt=0,R=34.4,off=null;
  let P=0; const place=()=>{ const b=host.offsetWidth, d=b*V/50; if(!b) return 0; cv.style.width=cv.style.height=d+'px'; cv.style.left=cv.style.top=(b-d)/2+'px';
    const p=Math.round(d*Math.min(2,devicePixelRatio||1)); if(cv.width!==p) cv.width=cv.height=p; return P=p };
  const remeasure=()=>{ P=0 }; new ResizeObserver(remeasure).observe(host); addEventListener('resize',remeasure);
  const go=goldCanvas(cv,WGSL,(t,peak)=>{ const p=P||place(); if(!p) return null;  const n=performance.now(), dt=Math.min(.1,(n-lt)/1000); lt=n;
    const step=(v,w,s)=>w?Math.min(1,v+dt/s):Math.max(0,v-dt/s); ring=step(ring,wantRing,wantRing?.45:.9); rim=step(rim,wantRim,.35);
    const A=((spin.currentTime||0)%40000)/40000*Math.PI*2, SUN=-2.16, near=(a,b,w)=>{ const d=a-b, e=d-Math.PI*2*Math.round(d/Math.PI/2); return Math.exp(-((e/w)**2)) };
    const L=[0,1,2,3].flatMap(i=>[.10,.78].map(x=>Math.PI+x+i*1.5708+A)), at=(a,r,v,z)=>[Math.cos(a)*r,Math.sin(a)*r,v,z], sway=SUN+.10*Math.sin(t*.7);
    const pass=L.map(a=>[near(a,SUN+.32,.26),a]).sort((x,y)=>y[0]-x[0])[0], far=L.map(a=>[near(a,SUN+Math.PI,.22),a]).sort((x,y)=>y[0]-x[0])[0];
    const tw=(f,q)=>.5+.5*Math.sin(t*f+q);
    return [A,t,ring,peak,R,goldLite(),2*V/p,rim, ...at(sway,48,ring*(.7+.6*tw(1.9,0)),8.5), ...at(pass[1],45,ring*pass[0]*1.2,6.5), ...at(far[1],45,ring*far[0]*.8,5), ...at(SUN+.5-.08*Math.sin(t*.9),R,rim*(ring>.5?.6:1.3)*(.4+.6*tw(1.3,2)**2),ring>.5?9:14), ...at(SUN+Math.PI-.3,R,rim*.7*tw(1.7,4)**3,8)] },lost);
  let made=null, paused=false; const make=()=>made=made||go.ready.then(ok=>{ if(ok){ go.image(N,N,normals()); go.warm() } return ok });
  const upd=()=>{ clearTimeout(off); if(wantRing||wantRim){ P=0; make(); made.then(ok=>{ if(ok&&wantRing&&!paused){ cv.style.display=''; go.start() } }) }
    else off=setTimeout(()=>{ go.stop(); cv.style.display='none'; ring=rim=0 },1100) };
  return {prepare:make,get ready(){ return go.ready },ring(on){ if(on!==wantRing){ wantRing=on; upd() } },pause(v){ paused=v; if(v) go.stop(); else if(wantRing) upd() }};
}
window.goldRing=goldRing;
})();
