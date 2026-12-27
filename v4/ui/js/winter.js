// The small fir in the corner. Snowfall owns it: it decides when the tree is
// there and drives it. The pictures come from v4/scripts/winter-tree.py.
const random = (lo, hi) => lo + Math.random() * (hi - lo);
const art = name => "assets/winter/" + name + ".webp";

// Branches that gather snow, in parts of the picture's width and height.
const rows = [[.13,[.5]], [.23,[.43,.57]], [.34,[.36,.5,.65]], [.46,[.3,.45,.58,.71]],
  [.58,[.25,.41,.57,.75]], [.71,[.2,.35,.5,.66,.82]], [.85,[.15,.32,.5,.68,.86]]];
export const treeSpots = rows.flatMap(([y,xs]) => xs.map(x => ({ x, y })));
const width = 90, height = width*440/340, margin = 18;

// Degrees, a slow damped pendulum. False once it has come to rest.
export function swayStep(s, dt) {
  for (let left = Math.min(dt,.064); left > 0; left -= .008) {
    const step = Math.min(.008,left);
    s.speed += (-14*s.angle - 1.15*s.speed)*step;
    s.angle += s.speed*step;
  }
  if (Math.abs(s.angle) > .04 || Math.abs(s.speed) > .15) return true;
  s.angle = s.speed = 0;
  return false;
}

// The branch a flake lands on while it moves from y0 to p.y, if any.
export function catchFlake(spots, p, y0, chance = Math.random) {
  for (const s of spots) {
    if (s.level >= 1 || Math.abs(p.x-s.sx) > s.reach || y0 > s.sy || p.y < s.sy) continue;
    if (chance() > .75) continue; // Falls in front of the branch.
    s.level = Math.min(1,s.level + .34 + chance()*.2);
    return s;
  }
  return null;
}

export function shed(spots) {
  const powder = [];
  for (const s of spots) {
    for (let i=0; i<Math.round(s.level*4); i++) powder.push({ x:s.sx + random(-1,1)*s.reach, y:s.sy });
    s.level = 0;
  }
  return powder;
}

export class WinterTree {
  constructor(host, onShed) {
    this.el = document.createElement("div");
    this.el.id = "winter-tree";
    this.el.setAttribute("aria-hidden","true");
    this.canvas = document.createElement("canvas");
    // Only an ornament: no tab stop and nothing to read out.
    const hit = document.createElement("button");
    hit.type = "button";
    hit.tabIndex = -1;
    this.el.append(this.canvas,hit);
    host.append(this.el);
    this.spots = treeSpots.map(s => ({ ...s, level:0 }));
    this.swing = { angle:0, speed:0 };
    this.picture = document.createElement("canvas");
    this.mask = document.createElement("canvas");
    [this.bare,this.snowy] = ["tree","tree-snow"].map(name => {
      const img = new Image();
      img.onload = () => this.compose();
      img.src = art(name);
      return img;
    });
    hit.addEventListener("click", e => {
      const r = this.el.getBoundingClientRect();
      const away = e.clientX < r.left + r.width/2 ? 1 : -1;
      this.swing.speed = Math.max(-34,Math.min(34,this.swing.speed + away*24));
      this.moving = true;
      onShed(shed(this.spots),away);
      this.compose();
    });
    this.measure();
  }

  measure() {
    const r = this.el.getBoundingClientRect();
    this.left = r.left;
    this.right = r.right;
    for (const s of this.spots) {
      s.sx = r.left + s.x*width;
      s.sy = r.top + s.y*height;
      s.reach = width*.085;
    }
    const scale = Math.min(2,Math.max(1,devicePixelRatio || 1));
    if (this.scale === scale) return;
    this.scale = scale;
    for (const c of [this.picture,this.mask]) {
      c.width = Math.round(width*scale);
      c.height = Math.round(height*scale);
    }
    this.canvas.width = Math.round((width+2*margin)*scale);
    this.canvas.height = this.picture.height;
    this.compose();
  }

  // The same tree was drawn twice. Soft patches of the snowy picture show
  // through wherever flakes have settled.
  compose() {
    if (!this.bare.naturalWidth) return;
    const { width:w, height:h } = this.picture;
    const ctx = this.picture.getContext("2d"), mask = this.mask.getContext("2d");
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(this.bare,0,0,w,h);
    if (this.snowy.naturalWidth && this.spots.some(s => s.level)) {
      mask.globalCompositeOperation = "source-over";
      mask.clearRect(0,0,w,h);
      for (const s of this.spots) {
        if (!s.level) continue;
        const r = w*(.09 + .10*s.level);
        const g = mask.createRadialGradient(s.x*w,s.y*h,0,s.x*w,s.y*h,r);
        g.addColorStop(.35,`rgba(0,0,0,${s.level})`);
        g.addColorStop(1,"rgba(0,0,0,0)");
        mask.fillStyle = g;
        mask.fillRect(s.x*w-r,s.y*h-r,2*r,2*r);
      }
      mask.globalCompositeOperation = "source-in";
      mask.drawImage(this.snowy,0,0,w,h);
      ctx.drawImage(this.mask,0,0);
    }
    this.draw();
  }

  // Rows shift more towards the top, so the trunk bends and stays rooted.
  draw() {
    const ctx = this.canvas.getContext("2d");
    const { width:w, height:h } = this.picture, x = margin*this.scale;
    ctx.clearRect(0,0,this.canvas.width,h);
    const lean = Math.tan(this.swing.angle*Math.PI/180)*h;
    if (!lean) return ctx.drawImage(this.picture,x,0);
    for (let y=0;y<h;y+=2) {
      ctx.drawImage(this.picture,0,y,w,2,x + lean*(1-y/h)**1.7,y,w,2);
    }
  }

  land(p, y0) {
    if (p.x < this.left || p.x > this.right) return false;
    if (!catchFlake(this.spots,p,y0)) return false;
    this.compose();
    return true;
  }

  step(dt) {
    if (!this.moving) return;
    this.moving = swayStep(this.swing,dt);
    this.draw();
  }
}
