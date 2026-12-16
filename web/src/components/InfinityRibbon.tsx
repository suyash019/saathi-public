import { useEffect, useLayoutEffect, useRef, useState } from "react";

const tau = 2 * Math.PI;

// The two heads are rotating shells of dots. A common pulse keeps them
// connected to the ribbon even at the smaller size used in a conversation.
function drawHead(ctx: CanvasRenderingContext2D, x: number, y: number, hue: number,
  radius: number, time: number, rows: number, dotSize: number) {
  const tilt = .34 + .16 * Math.sin(time * .65);
  const sinTilt = Math.sin(tilt);
  const cosTilt = Math.cos(tilt);
  for (let row = 0; row < rows; row++) {
    const latitude = Math.PI * (row + .5) / rows;
    const ring = Math.sin(latitude);
    const height = Math.cos(latitude);
    const count = Math.round(2 * rows * ring);
    for (let j = 0; j < count; j++) {
      const angle = tau * j / count + time * .3 + .24 * Math.sin(latitude * 3 + time);
      const side = ring * Math.cos(angle);
      const depth = ring * Math.sin(angle);
      const front = depth * cosTilt + height * sinTilt;
      const down = height * cosTilt - depth * sinTilt;
      const light = 37 - 11 * side - 9 * down;
      ctx.fillStyle = `hsl(${hue} 58% ${Math.round(light)}% / ${front > 0 ? .88 : .23})`;
      ctx.beginPath();
      ctx.arc(x + radius * side, y + radius * down, dotSize * (.93 + .25 * front), 0, tau);
      ctx.fill();
    }
  }
}

// Coordinates use a 640 × 420 stage. Draw the descending, lavender fold
// first so the darker ribbon crosses in front from bottom left to top right.
function drawRibbon(ctx: CanvasRenderingContext2D, time: number, compact: boolean, thinking: boolean) {
  ctx.clearRect(0, 0, 640, 420);
  const steps = thinking ? 152 : compact ? 260 : 380;
  const strands = thinking ? 15 : compact ? 33 : 49;
  const dotSize = thinking ? 2.65 : compact ? 1.4 : 1.04;
  const rows = thinking ? 14 : compact ? 24 : 35;
  const drift = time * .54;
  const breath = .5 + .5 * Math.sin(tau * time / 2.6);
  const scale = (thinking ? .90 : .96) + (thinking ? .09 : .035) * breath;
  ctx.save();
  ctx.translate(320, 210);
  ctx.scale(scale, scale);
  ctx.translate(-320, -210);
  const headRadius = 49 + 8 * breath;
  drawHead(ctx, 227, 91, 295, headRadius, time, rows, dotSize);
  drawHead(ctx, 423, 95, 239, headRadius, time, rows, dotSize);

  for (let i = 0; i < steps; i++) {
    const t = tau * (i + (time * 4) % 1) / steps + Math.PI / 2;
    const sin = Math.sin(t);
    const depth = Math.cos(t);
    const x = 320 + 224 * sin;
    const y = 282 - 78 * Math.sin(2 * t);
    const dx = 224 * depth;
    const dy = -156 * Math.cos(2 * t);
    const length = Math.hypot(dx, dy);
    const tilt = .64 * Math.sin(3 * t + drift) + .36 * Math.cos(2 * t - drift);
    const width = 32 + 5 * breath + 4 * Math.sin(3 * t - drift);
    const hue = 266 - 37 * sin;
    const fold = Math.max(0, -depth);
    // Rolling elliptical cross sections give the woven surface depth without
    // tilting the silhouette or moving either head into the loop.
    for (let j = 0; j < strands; j++) {
      const angle = tau * j / strands + .4 * Math.sin(4 * t - drift);
      const u = Math.cos(angle);
      const v = Math.sin(angle);
      const normal = width * (u * Math.cos(tilt) - .38 * v * Math.sin(tilt));
      const z = u * Math.sin(tilt) + .38 * v * Math.cos(tilt);
      const ripple = 3 * Math.sin(5 * t + 2 * angle + drift);
      const px = x - dy / length * (normal + ripple) + 8 * z;
      const py = y + dx / length * (normal + ripple) - 12 * z;
      const light = 37 + 20 * z + 6 * Math.sin(angle + t) + 31 * fold;
      const radius = dotSize * (1 + .1 * depth + .16 * v);
      ctx.fillStyle = `hsl(${Math.round(hue + 10 * z + 18 * fold)} 57% ${Math.round(light)}% / .84)`;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, tau);
      ctx.fill();
    }
    if (thinking) continue;
    // Keep the sparse outer particles on stable paths as the ribbon flows.
    for (let j = 1; j <= 3; j++) {
      const phase = i * 73.37 + j * 19.91;
      const spread = Math.sin(phase) * (width + 20 * Math.cos(phase * .13));
      ctx.fillStyle = `hsl(${Math.round(hue)} 57% 53% / .32)`;
      ctx.beginPath();
      ctx.arc(x - dy / length * spread + 4 * Math.sin(drift + phase),
        y + dx / length * spread + 4 * Math.cos(drift + phase), .6 + .42 * Math.sin(phase * 2), 0, tau);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return reduced;
}

export function InfinityRibbon({ paused, thinking = false }: { paused: boolean; thinking?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const elapsed = useRef(0);
  useLayoutEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!node || !ctx) return;
    let frame = 0;
    let last = 0;
    let visible = false;
    let compact = false;
    const tick = (now: number) => {
      if (now - last >= 32) {
        if (last) elapsed.current += Math.min(now - last, 100) / 1000;
        last = now;
        drawRibbon(ctx, elapsed.current, compact, thinking);
      }
      frame = requestAnimationFrame(tick);
    };
    function sync() {
      cancelAnimationFrame(frame);
      last = 0;
      if (!paused && visible && !document.hidden) frame = requestAnimationFrame(tick);
    }
    // Paint before the first visible frame, including when reduced motion
    // disables animation. ResizeObserver delivers its first callback later.
    let paintedWidth = 0;
    const paint = () => {
      const width = node.clientWidth;
      if (!width) return;
      const pixels = Math.round(width * (thinking ? 3 : Math.min(devicePixelRatio, 2)));
      if (pixels === paintedWidth) return;
      paintedWidth = pixels;
      compact = width < 420;
      node.width = pixels;
      node.height = Math.round(node.width * 420 / 640);
      ctx.setTransform(node.width / 640, 0, 0, node.height / 420, 0, 0);
      drawRibbon(ctx, elapsed.current, compact, thinking);
    };
    paint();
    const size = new ResizeObserver(paint);
    const view = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    size.observe(node);
    view.observe(node);
    document.addEventListener("visibilitychange", sync);
    return () => {
      size.disconnect();
      view.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [paused, thinking]);
  return <canvas ref={canvas} width="640" height="420" aria-hidden="true" />;
}
