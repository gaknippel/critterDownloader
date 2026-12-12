import { useRef, useState } from 'react';
import { gsap } from 'gsap';
import { cn } from '@/lib/utils';

const HONKS = Object.values(
  import.meta.glob('../assets/honks/*.mp3', { eager: true, query: '?url', import: 'default' })
) as string[];
const HONK_COLORS = ['text-amber-500', 'text-pink-500', 'text-sky-500', 'text-emerald-500', 'text-violet-500'];

type Honk = { id: number; x: number; r: number; color: string };

// Click target that plays a random honk, squash-bounces, and pops a floating "HONK!"
export default function Honker({ children, className }: { children: React.ReactNode; className?: string }) {
  const [honks, setHonks] = useState<Honk[]>([]);
  const lastHonk = useRef(-1);

  const honk = (el: HTMLElement) => {
    let i = Math.floor(Math.random() * HONKS.length);
    if (HONKS.length > 1 && i === lastHonk.current) i = (i + 1) % HONKS.length;
    lastHonk.current = i;
    const audio = new Audio(HONKS[i]);
    audio.volume = 0.25;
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

  return (
    <div className={cn('relative shrink-0', className)}>
      <button type="button" aria-label="honk" onClick={(e) => honk(e.currentTarget)} className="block cursor-pointer">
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
