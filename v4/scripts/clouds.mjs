// Offline generator for two seamless cloud layers. Run from v4 with Node and FFmpeg.
import { spawnSync } from "node:child_process";
import os from "node:os";
os.setPriority(0, os.constants.priority.PRIORITY_LOW);
const W = 960, H = 384, clamp = x => Math.max(0, Math.min(1,x));
let seed = 3861;
const table = Float32Array.from({length: 1<<18}, () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/2147483648-1));
const fade = t => t*t*(3-2*t);
function noise(x,y,z,period) {
  const i=Math.floor(x), j=Math.floor(y), k=Math.floor(z);
  const u=fade(x-i), v=fade(y-j), w=fade(z-k);
  const a=i&(period-1), b=(i+1)&(period-1);
  function row(n) {return table[(a+n)&262143]*(1-u)+table[(b+n)&262143]*u}
  const n=j*601+k*3571;
  return ((1-v)*row(n)+v*row(n+601))*(1-w)+((1-v)*row(n+3571)+v*row(n+4172))*w;
}
function bake(name, puffs, offset) {
  const pixels = Buffer.alloc(W*H*4);
  for (let y=0;y<H;y++) for(let x=0;x<W;x++){
    const u=x/W, v=y/H;
    let field=-5;
    for(const [cx, cy, rx, ry] of puffs){
      const dx=Math.abs(u-cx);
      const f=1-(Math.min(dx,1-dx)/rx)**2-((v-cy)/ry)**2;
      field=Math.max(field,f);
    }
    if(field < -1.35) continue;
    let opacity=0, light=0;
    for(let i=0;i<20 && opacity<.997;i++){
      const depth=(i-10)/9;
      let d=field*.82-depth*depth;
      if(d < -1.25) continue;
      let shade=0;
      for(let f=16,amp=.51;f<=256;f*=2,amp*=.54){
        const a=u*f, b=(v*.4+offset)*f, c=depth*.063*f+offset;
        const n=noise(a,b,c,f);
        d+=amp*n;
        if(f<=64)shade+=amp*(noise(a+.007*f,b-.026*f,c-.012*f,f)-n);
      }
      const a=clamp(d*1.12)*(1-opacity);
      light+=a*clamp(1.21-v*.92-shade*.89-depth*.16);
      opacity+=a;
    }
    if(!opacity)continue;
    const l=light/opacity, idx=(y*W+x)*4;
    pixels[idx]=Math.round(172+81*l);
    pixels[idx+1]=Math.round(201+52*l);
    pixels[idx+2]=Math.round(228+25*l);
    pixels[idx+3]=Math.round(255*opacity*fade(clamp((1-v)*6))*fade(clamp(v*6)));
  }
  const run=spawnSync("ffmpeg",["-v","error","-y","-f","rawvideo","-pix_fmt","rgba","-s",W+"x"+H,"-i","pipe:0","-frames:v","1","-c:v","libwebp","-quality","90","ui/assets/themes/cloud-"+name+".webp"],{input:pixels,windowsHide:true});
  if(run.status!==0) throw run.error || Error(String(run.stderr));
}
bake("near",[[.06,.61,.15,.17],[.16,.50,.078,.23],[.21,.65,.14,.19],[.35,.71,.10,.09],[.72,.71,.16,.12],[.84,.58,.13,.24],[.94,.45,.085,.29],[.99,.62,.12,.20]],.27);
bake("far",[[.02,.6,.16,.11],[.10,.48,.10,.19],[.22,.6,.13,.13],[.49,.54,.12,.065],[.68,.50,.095,.19],[.76,.59,.16,.14],[.91,.64,.11,.07]],.91);
