import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";

// Two pre-lit, horizontally periodic banks. Only their offsets change per frame.
export class CloudBackdrop {
  constructor(root) {
    this.root = root;
    this.motion = matchMedia("(prefers-reduced-motion: reduce)");
    this.motion.addEventListener("change", () => this.sync());
    this.tick = this.tick.bind(this);
    this.travel = 0;
    this.speed = 1;
  }

  configure(enabled, animate, busy) {
    this.enabled = enabled;
    this.animate = animate;
    this.setJobActive(busy);
    if (enabled && !this.layers) {
      this.layers = ["far", "near"].map(name => {
        const bank = this.root.ownerDocument.createElement("div");
        bank.className = "cloud-bank cloud-" + name;
        this.root.append(bank);
        return bank;
      });
      this.paint();
    }
    this.sync();
  }

  setJobActive(active) {
    this.target = active ? 20 : 1;
  }

  sync() {
    if (!this.enabled || !this.animate || this.motion.matches) {
      cancelEffectFrame(this.frame);
      this.frame = this.last = null;
      this.speed = 1;
    } else if (!this.frame) {
      this.frame = requestEffectFrame(this.tick);
    }
  }

  paint() {
    // The layer spans two identical tiles. Wrap precisely one tile at a time.
    const far = (this.travel / 228 + .58) % 1;
    const near = (this.travel / 119 + .04) % 1;
    this.layers[0].style.transform = "translate3d(" + (far - 1) * 50 + "%,0,0)";
    this.layers[1].style.transform = "translate3d(" + (near - 1) * 50 + "%,0,0)";
  }

  tick(now) {
    const dt = this.last == null ? 0 : (now - this.last > 400 ? 0 : Math.min((now - this.last) / 1000, .08));
    this.last = now;
    this.speed += (this.target - this.speed) * (1 - Math.exp(-dt / 0.92));
    this.travel += dt * this.speed;
    this.paint();
    this.frame = requestEffectFrame(this.tick);
  }
}
