import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";
import { WinterTree } from "./winter.js";

const preference = "amara.snowfall";
const random = (lo, hi) => lo + Math.random() * (hi - lo);
const targets = ".drop-zone, #home-stage, .card, .result-card, .page-primary-row .btn-primary, .preset-btn";
const cell = 5;

// Neighboring cells share a low rolling profile so a full ledge never
// turns into a straight line and stays clear of the control above it.
export function snowLimit(i) {
  return 6.6 + 1.35*Math.sin(i*.44) + .9*Math.sin(i*.17 + 1) + .65*Math.cos(i*1.27);
}

// Low drifts along the bottom of the window, under the lowest sidebar button.
export function floorLimit(i) {
  return 9 + 3.1*Math.sin(i*.061) + 2*Math.sin(i*.023 + 2) + .8*Math.sin(i*.37);
}

// 20 December to 7 January. Outside it the button is gone too, whatever was saved.
export function winterDefault(date) {
  const month = date.getMonth(), day = date.getDate();
  return (month === 11 && day >= 20) || (month === 0 && day <= 7);
}

// Distance to the whole mouse stroke, including fast sweeps between frames.
export function swept(x, y, a, b, radius) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((x-a.x)*dx + (y-a.y)*dy) / (dx*dx + dy*dy || 1)));
  return (x-a.x-t*dx)**2 + (y-a.y-t*dy)**2 < radius*radius;
}

// Change the prevailing wind, fall rate and density together, in active seconds.
export function forecast() {
  return { slope:random(-.54,-.16), speed:random(.72,1.25), density:random(.65,1.26) };
}

export function advanceWeather(weather, target, dt) {
  const mix = 1 - Math.exp(-dt / 6);
  weather.slope += (target.slope-weather.slope)*mix;
  weather.speed += (target.speed-weather.speed)*mix;
  weather.density += (target.density-weather.density)*mix;
}

// A soft tangential current around the nearest point on the pointer stroke.
// Acceleration fades to zero at the outer edge, with no impulse at the centre.
export function swirl(p, a, b, strength, dt) {
  const dx = b.x-a.x, dy = b.y-a.y;
  const t = Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy || 1)));
  const x = p.x-a.x-t*dx, y = p.y-a.y-t*dy;
  const weight = 1 - (x*x+y*y)/(108*108);
  if (weight <= 0) return;
  const force = weight*weight*strength*dt*11;
  p.vx += (x*.28-y)*force;
  p.vy += (y*.28+x)*force;
}

function sprite(light) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 32;
  const ctx = tile.getContext("2d");
  const g = ctx.createRadialGradient(12, 10, 1, 16, 16, 16);
  g.addColorStop(0, "#fff");
  g.addColorStop(.64, "#f6fbff");
  g.addColorStop(.86, light ? "#dceafb" : "#e1edfa");
  if (light) g.addColorStop(.93, "rgba(88,128,164,.36)");
  g.addColorStop(1, "rgba(211,230,252,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(16,16,16,0,Math.PI*2);
  ctx.fill();
  return tile;
}

// Join touching flakes into a gently uneven ridge. Cache the path until
// another flake lands or the pointer cuts through it.
function snowCap(pile) {
  const path = new Path2D();
  const depth = i => pile[i]?.depth || 0;
  for (let i=0; i<pile.length; i++) {
    if (!pile[i]) continue;
    const first = i;
    while (pile[i+1]) i++;
    const last = i;
    path.moveTo(first*cell-2, 1);
    path.quadraticCurveTo(first*cell-1, -depth(first), first*cell+cell/2, -depth(first));
    for (let j=first; j<last; j++) {
      const x = (j+.5)*cell;
      path.quadraticCurveTo(x, -depth(j), x+cell/2, -(depth(j)+depth(j+1))/2);
    }
    const right = (last+1)*cell;
    path.quadraticCurveTo(right-cell/2, -depth(last), right, -depth(last)*.65);
    path.quadraticCurveTo(right+2, -depth(last)*.3, right+2, 1);
    path.closePath();
  }
  return path;
}

export class Snowfall {
  constructor(button) {
    this.button = button;
    this.workspace = document.getElementById("workspace");
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)");
    this.enabled = true;
    try {
      const saved = localStorage.getItem(preference);
      if (saved !== null) this.enabled = saved === "on";
    } catch { /* Private storage may be unavailable. */ }
    this.flakes = [];
    this.ledges = [];
    this.weather = { slope:-.34, speed:1, density:1 };
    this.target = { ...this.weather };
    this.untilForecast = 60;
    this.spin = 0;
    this.scrolling = 0;
    this.tick = this.tick.bind(this);
    this.invalidate = () => { this.dirty = true; };
    this.resize = new ResizeObserver(this.invalidate);
    this.reduced.addEventListener("change", () => this.sync());
    button.addEventListener("click", () => {
      this.enabled = !this.enabled;
      try { localStorage.setItem(preference, this.enabled ? "on" : "off"); } catch {}
      this.sync();
    });
  }

  today() { return new Date(); }

  setLabel(label) {
    this.button.title = label;
    this.button.setAttribute("aria-label", label);
  }

  sync() {
    const season = winterDefault(this.today());
    this.button.hidden = !season;
    this.button.setAttribute("aria-pressed", String(this.enabled));
    this.decorate(season && this.enabled);
    const active = season && this.enabled && !document.hidden && !this.reduced.matches &&
      !document.body.matches(".no-anim,.is-calm") &&
      !document.documentElement.matches(".power-saving,.effects-paused");
    if (!active) {
      cancelEffectFrame(this.frame);
      this.events?.abort();
      this.spin = this.scrolling = 0;
      this.resize.disconnect();
      this.boxes = [];
      for (const l of this.ledges) {
        l.strip?.remove();
        l.strip = l.el = null;
      }
      this.canvas?.remove();
      this.canvas = this.ctx = this.pointer = this.lastPointer = null;
      if (!season || !this.enabled) {
        this.flakes = [];
        this.ledges = [];
      }
      return;
    }
    const light = document.body.classList.contains("theme-light");
    if (this.light !== light) {
      this.light = light;
      this.tile = sprite(light);
    }
    if (this.canvas) {
      this.invalidate();
      return;
    }
    this.canvas = document.createElement("canvas");
    this.canvas.id = "snowfall";
    this.canvas.setAttribute("aria-hidden", "true");
    this.ctx = this.canvas.getContext("2d");
    document.body.append(this.canvas);
    this.events = new AbortController();
    const opts = { signal:this.events.signal, passive:true };
    window.addEventListener("resize", this.invalidate, opts);
    // The browser scrolls the cached snow strips with their panels. No
    // canvas copies, geometry reads or per-particle releases on wheel input.
    this.workspace.addEventListener("scroll", () => { this.scrolling = .12; }, opts);
    document.addEventListener("pointermove", e => {
      this.pointer = { x:e.clientX, y:e.clientY };
      this.lastPointer ??= { ...this.pointer };
    }, opts);
    document.addEventListener("pointerleave", () => { this.pointer = this.lastPointer = null; }, opts);
    this.layout(this.page);
    this.last = 0;
    this.frame = requestEffectFrame(this.tick);
  }

  // The tree stays, without moving, when only the animation is off.
  decorate(on) {
    if (on && !this.tree) {
      this.tree = new WinterTree(document.getElementById("studio"), (powder,away) => this.scatter(powder,away));
    } else if (!on && this.tree) {
      this.tree.el.remove();
      this.tree = null;
    }
  }

  scatter(powder, away) {
    if (!this.canvas) return;
    for (const { x,y } of powder) {
      if (this.flakes.length >= 255) return;
      const p = this.flake(y);
      p.x = x;
      p.r *= .72;
      p.vx = away*random(12,86) + random(-46,46);
      p.vy = -p.fall*this.weather.speed - random(24,96);
      p.life = random(.8,1.7);
      this.flakes.push(p);
    }
  }

  layout(page) {
    this.page = page;
    if (!this.canvas) return;
    this.resize.disconnect();
    this.resize.observe(this.workspace);
    this.resize.observe(document.getElementById("studio-head"));
    this.resize.observe(document.getElementById("open-palette"));
    this.boxes = [...document.querySelectorAll("#studio :is(" + targets + ")")];
    for (const el of this.boxes) this.resize.observe(el);
    this.dirty = true;
  }

  measure() {
    this.dirty = false;
    const w = innerWidth, h = innerHeight;
    if (this.w && this.h && (w !== this.w || h !== this.h)) {
      for (const flake of this.flakes) {
        flake.x *= w/this.w;
        flake.y *= h/this.h;
      }
    }
    this.w = w;
    this.h = h;
    const scale = Math.min(devicePixelRatio, 1.5, Math.sqrt(3200000 / (w*h || 1)));
    const width = Math.round(w*scale), height = Math.round(h*scale);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.ctx.setTransform(scale,0,0,scale,0,0);
    }
    const old = new Map(this.ledges.map(l => [l.key,l]));
    this.ledges = [];
    const ws = this.workspace;
    const bounds = ws.getBoundingClientRect();
    const originX = bounds.left + ws.clientLeft - ws.scrollLeft;
    const originY = bounds.top + ws.clientTop - ws.scrollTop;
    const strips = [];
    const add = (el, key) => {
      const r = el.getBoundingClientRect();
      if (!el.isConnected || r.width < 48 || r.height < 12) return;
      const scrolls = ws.contains(el);
      const visible = r.top >= (scrolls ? bounds.top + 4 : 10) && r.top <= h;
      // Keep occupied edges above/below the viewport so scrolling back
      // reveals exactly the same ridge. The workspace clips it naturally.
      if (!visible && !old.get(key)?.strip) return;
      const css = getComputedStyle(el);
      const left = r.left + (parseFloat(css.borderTopLeftRadius) || 0);
      const right = r.right - (parseFloat(css.borderTopRightRadius) || 0);
      const n = Math.floor((right-left)/cell);
      if (n < 4) return;
      const prior = old.get(key);
      const pile = prior?.pile || [];
      if (pile.length > n) pile.length = n;
      const fill = this.ctx.createLinearGradient(0,-7,0,1);
      fill.addColorStop(0, "#ffffff");
      fill.addColorStop(.6, "#f2f7ff");
      fill.addColorStop(1, this.light ? "#b4cde0" : "#bccde2");
      old.delete(key);
      const strip = prior?.strip;
      const cap = prior?.n === n && prior.light === this.light ? prior.cap : null;
      const ledge = { key, left, y:r.top, n, pile, fill, cap, el, strip, light:this.light,
        limit:snowLimit, scrolls, visible, x:r.left, width:r.width, stripX:left-originX-2,
        stripY:r.top-originY-11, scale };
      this.ledges.push(ledge);
      if (strip) strips.push(ledge);
    };
    add(document.getElementById("open-palette"), "search");
    if (!this.workspace.inert) {
      this.boxes.forEach((el,i) =>
        add(el, this.page + ":" + (el.id || el.classList[0] + i)));
    }
    const drift = old.get("floor"), n = Math.ceil(w/cell);
    old.delete("floor");
    const ground = this.ctx.createLinearGradient(0,-13,0,1);
    ground.addColorStop(0, "#ffffff");
    ground.addColorStop(1, this.light ? "#b4cde0" : "#bccde2");
    const pile = drift?.pile || [];
    if (pile.length > n) pile.length = n;
    this.ledges.push({ key:"floor", left:0, y:h, n, pile, fill:ground, limit:floorLimit, visible:true,
      cap:drift?.n === n && drift.light === this.light ? drift.cap : null, light:this.light });
    for (const stale of old.values()) stale.strip?.remove();
    this.tree?.measure();
    for (const ledge of strips) this.positionStrip(ledge);
    this.ledges.sort((a,b) => a.y-b.y);
    this.baseCount = w*h/9200;
    if (!this.flakes.length) {
      const count = this.desiredCount();
      for (let i=0;i<count;i++) this.flakes.push(this.flake(random(0,h)));
    }
  }

  desiredCount() {
    return Math.round(Math.min(175,this.baseCount)*this.weather.density);
  }

  // Transforms and changes above a panel can move it without a resize event.
  // Check only occupied ledges after scrolling settles.
  moved() {
    for (const l of this.ledges) {
      if (!l.el || !l.visible || !l.pile.length) continue;
      const r = l.el.getBoundingClientRect();
      if (Math.abs(r.top-l.y)>.5 || Math.abs(r.left-l.x)>.5 || Math.abs(r.width-l.width)>.5) return true;
    }
    return false;
  }

  flake(y) {
    const r = random(1.35, 3.55);
    return { x:Math.random()*this.w, y, r, aspect:random(.78,1.12),
      fall:random(28,62) + r*10, phase:random(0,6.28), drift:random(4,13),
      alpha:random(.48,.96), vx:0, vy:0 };
  }

  dot(x,y,r,aspect,alpha) {
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(this.tile,x-r,y-r*aspect,2*r,2*r*aspect);
  }

  // A thin transparent bitmap in workspace content coordinates. This also
  // works for glass panels that clip children at their rounded corners.
  positionStrip(l) {
    if (!l.strip) {
      l.strip = document.createElement("canvas");
      l.strip.setAttribute("aria-hidden","true");
      l.strip.style.cssText = "position:absolute;pointer-events:none;z-index:3;height:13px";
    }
    const strip = l.strip;
    const width = l.n*cell+4;
    const pixels = Math.ceil(width*l.scale);
    const height = Math.ceil(13*l.scale);
    if (strip.width !== pixels || strip.height !== height) {
      strip.width = pixels;
      strip.height = height;
      strip.style.width = width+"px";
      l.cap = null;
    }
    strip.style.left = l.stripX+"px";
    strip.style.top = l.stripY+"px";
    if (!strip.isConnected) this.workspace.append(strip);
  }

  paintStrip(l) {
    if (l.strip && l.cap) return;
    if (!l.strip) this.positionStrip(l);
    const ctx = l.strip.getContext("2d");
    ctx.resetTransform();
    ctx.clearRect(0,0,l.strip.width,l.strip.height);
    ctx.scale(l.strip.width/(l.n*cell+4),l.strip.height/13);
    ctx.translate(2,11);
    ctx.globalAlpha = .94;
    ctx.fillStyle = l.fill;
    l.cap = snowCap(l.pile);
    ctx.fill(l.cap);
  }

  sweepPile(l,prev,m) {
    const first = Math.max(0,Math.floor((Math.min(prev.x,m.x)-34-l.left)/cell));
    const last = Math.min(l.pile.length,Math.ceil((Math.max(prev.x,m.x)+34-l.left)/cell));
    for (let i=first;i<last;i++) {
      const p = l.pile[i];
      if (p && swept(l.left+(i+.5)*cell,l.y-p.depth/2,prev,m,34)) {
        l.cap = null;
        this.release(l,i);
        l.pile[i] = null;
      }
    }
  }

  release(l,i) {
    if (this.flakes.length >= 255) return;
    const p = this.flake(l.y-l.pile[i].depth);
    p.x = l.left + (i+.5)*cell;
    p.r *= .78;
    p.vx = random(-28,28);
    p.vy = -p.fall*this.weather.speed - random(12,46);
    p.life = random(.55,1.1);
    this.flakes.push(p);
  }

  tick(now) {
    if (!this.canvas) return;
    const dt = this.last ? Math.max(0,Math.min(.05,(now-this.last)/1000)) : 0;
    this.last = now;
    if (this.scrolling) {
      this.scrolling = Math.max(0,this.scrolling-dt);
      if (!this.scrolling) this.dirty = true;
    }
    if (this.dirty || (!this.scrolling && this.moved())) this.measure();
    this.untilForecast -= dt;
    if (this.untilForecast <= 0) {
      this.target = forecast();
      this.untilForecast += 60;
    }
    advanceWeather(this.weather,this.target,dt);
    const desired = this.desiredCount();
    const { w,h,pointer:m } = this;
    const prev = this.lastPointer || m;
    const moving = m && m !== this.lastPointer;
    this.spin *= Math.exp(-5*dt);
    if (moving) {
      const travel = Math.hypot(m.x-prev.x,m.y-prev.y);
      this.spin = Math.min(1,this.spin+travel/70);
    }
    this.lastPointer = m;
    this.ctx.clearRect(0,0,w,h);
    for (const l of this.ledges) {
      if (!l.visible || (l.scrolls && this.scrolling)) continue;
      if (moving && Math.min(prev.y,m.y) <= l.y+34 && Math.max(prev.y,m.y) >= l.y-44) {
        this.sweepPile(l,prev,m);
      }
      if (l.scrolls && l.pile.length) this.paintStrip(l);
      else if (l.pile.length) {
        l.cap ??= snowCap(l.pile);
        this.ctx.save();
        this.ctx.translate(l.left,l.y);
        this.ctx.globalAlpha = .94;
        this.ctx.fillStyle = l.fill;
        this.ctx.fill(l.cap);
        this.ctx.restore();
      }
    }
    this.tree?.step(dt);
    const damping = Math.exp(-3.6*dt);
    // Count only falling snow; temporary powder must not change the weather.
    let population = this.flakes.length;
    for (const p of this.flakes) if (p.life != null) population--;
    for (let k=this.flakes.length-1;k>=0;k--) {
      const p = this.flakes[k];
      if (m && this.spin > .01) swirl(p,prev,m,this.spin,dt);
      if (p.life != null) p.life -= dt;

      const y0 = p.y;
      p.vx *= damping;
      p.vy *= damping;
      const fall = p.fall*this.weather.speed;
      p.x += (p.vx + Math.sin(now*.0013+p.phase)*p.drift + fall*this.weather.slope)*dt;
      p.y += (fall+p.vy)*dt;
      if (p.x < -5) p.x += w+10;
      if (p.x > w+5) p.x -= w+10;
      let landed = p.life == null && Boolean(this.tree?.land(p,y0));
      for (const l of this.ledges) {
        if (landed || p.life != null) break;
        if (!l.visible || (l.scrolls && this.scrolling)) continue;
        if (p.y+p.r < l.y-16 || y0+p.r > l.y) continue;
        const i = Math.floor((p.x-l.left)/cell);
        if (i<0 || i>=l.n) continue;
        const depth = l.pile[i]?.depth || 0;
        const surface = l.y-depth;
        if (y0+p.r > surface || p.y+p.r < surface || depth >= l.limit(i)) continue;
        // Some flakes fall in front of a ledge and reach the panels below.
        if (l.el && Math.random() > .64) continue;
        l.cap = null;
        const next = Math.min(l.limit(i),depth + random(2.2,4.2));
        l.pile[i] = { depth:next };
        // A little powder falls sideways as the mound grows.
        for (const j of [i-1,i+1]) {
          if (j < 0 || j >= l.n) continue;
          const neighbor = l.pile[j]?.depth || 0;
          if (next > neighbor+1) l.pile[j] = { depth:Math.min(l.limit(j),neighbor + (next-neighbor)*.38) };
        }
        landed = true;
        break;
      }
      if (p.life != null && p.life <= 0) this.flakes.splice(k,1);
      else if (landed || p.y > h+6) {
        if (p.life != null || population > desired) {
          this.flakes.splice(k,1);
          if (p.life == null) population--;
        } else this.flakes[k] = this.flake(-random(5,46));
      } else this.dot(p.x,p.y,p.r,p.aspect,p.alpha*Math.min(1,(p.life ?? 1)*2));
    }
    if (population < desired && this.flakes.length < 255) this.flakes.push(this.flake(-random(5,46)));
    this.frame = requestEffectFrame(this.tick);
  }
}
