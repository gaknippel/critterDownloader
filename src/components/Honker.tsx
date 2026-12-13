import { useRef, useState } from 'react';
import { getMasterVolume } from '@/lib/volume';
import { gsap } from 'gsap';
import { cn } from '@/lib/utils';

const HONKS = Object.values(
  import.meta.glob('../assets/honks/*.mp3', { eager: true, query: '?url', import: 'default' })
) as string[];
const HONK_COLORS = ['text-amber-500', 'text-pink-500', 'text-sky-500', 'text-emerald-500', 'text-violet-500'];

type Honk = { id: number; x: number; r: number; color: string };

// Click target that plays a random honk, squash-bounces, and pops a floating "HONK!".
// Also draggable: it lifts and tilts with your swing, then springs back home when let go.
export default function Honker({ children, className }: { children: React.ReactNode; className?: string }) {
  const [honks, setHonks] = useState<Honk[]>([]);
  const [dragging, setDragging] = useState(false);
  const lastHonk = useRef(-1);
  const drag = useRef({ active: false, moved: false, x0: 0, y0: 0, lastX: 0, lastT: 0 });

  const honk = (el: HTMLElement) => {
    let i = Math.floor(Math.random() * HONKS.length);
    if (HONKS.length > 1 && i === lastHonk.current) i = (i + 1) % HONKS.length;
    lastHonk.current = i;
    const audio = new Audio(HONKS[i]);
    audio.volume = 0.25 * getMasterVolume();
    audio.play().catch(() => {});

    const dir = Math.random() < 0.5 ? -1 : 1;
    gsap.killTweensOf(el);
    gsap.timeline()
      .to(el, { scaleX: 1.35, scaleY: 0.65, rotate: 18 * dir, duration: 0.08, ease: 'power2.out' })
      .to(el, { scaleX: 1, scaleY: 1, rotate: 0, duration: 0.9, ease: 'elastic.out(1.2, 0.3)' });

    const id = Date.now() + Math.random();
    setHonks(h => [...h, {
      id,
      x: dir * (20 + Math.random() * 30),
      r: dir * (8 + Math.random() * 14),
      color: HONK_COLORS[Math.floor(Math.random() * HONK_COLORS.length)],
    }]);
    setTimeout(() => setHonks(h => h.filter(x => x.id !== id)), 900);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { active: true, moved: false, x0: e.clientX, y0: e.clientY, lastX: e.clientX, lastT: performance.now() };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d.active) return;
    const el = e.currentTarget;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 5) return; // small wobbles still count as a click
      d.moved = true;
      gsap.killTweensOf(el);
      setDragging(true);
    }
    // tilt toward the swing, like being carried by the scruff
    const now = performance.now();
    const vx = (e.clientX - d.lastX) / Math.max(1, now - d.lastT);
    d.lastX = e.clientX;
    d.lastT = now;
    gsap.to(el, {
      x: dx,
      y: dy,
      rotate: Math.max(-25, Math.min(25, vx * 25)),
      scale: 1.12,
      duration: 0.15,
      ease: 'power2.out',
      overwrite: 'auto',
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d.active) return;
    d.active = false;
    if (!d.moved) return;
    setDragging(false);
    const el = e.currentTarget;
    gsap.killTweensOf(el);
    // little squish, then boing back home
    gsap.timeline()
      .to(el, { scaleX: 1.18, scaleY: 0.85, duration: 0.08, ease: 'power2.out' })
      .to(el, { x: 0, y: 0, rotate: 0, scaleX: 1, scaleY: 1, duration: 1, ease: 'elastic.out(1, 0.35)' });
  };

  // happy wiggle on hover (unless it's busy honking or being carried)
  const onPointerEnter = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    if (drag.current.active || gsap.isTweening(el)) return;
    gsap.fromTo(el, { rotate: 0 }, { rotate: 6, duration: 0.09, yoyo: true, repeat: 3, ease: 'sine.inOut' });
  };

  return (
    <div className={cn('relative shrink-0', dragging && 'z-50', className)}>
      <button
        type="button"
        aria-label="honk"
        onClick={(e) => {
          if (drag.current.moved) {
            drag.current.moved = false; // that was a drag, not a click
            return;
          }
          honk(e.currentTarget);
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerEnter={onPointerEnter}
        onDragStart={(e) => e.preventDefault()}
        className={cn('block touch-none select-none', dragging ? 'cursor-grabbing' : 'cursor-grab')}
      >
        {children}
      </button>
      {honks.map((h) => (
        <span
          key={h.id}
          aria-hidden
          style={{ '--x': `${h.x}px`, '--r': `${h.r}deg` } as React.CSSProperties}
          className={cn('honk-pop pointer-events-none whitespace-nowrap font-display text-lg font-extrabold', h.color)}
        >
          HONK!
        </span>
      ))}
    </div>
  );
}
