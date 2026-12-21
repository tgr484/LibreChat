import { useMemo } from 'react';
import { Button } from '@librechat/client';
import { useAtomValue, useSetAtom } from 'jotai';
import { getFestiveSnowfallAtom } from '~/store/festiveSnowfall';
import { isFestiveSeason } from '~/utils/seasonalCelebration';
import { useAuthContext, useLocalize } from '~/hooks';

const FLAKE_GLYPHS = ['❄', '❅', '❆'];
const FLAKE_COUNT = 28;

/** Deterministic PRNG so the layout is stable across re-renders and builds. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Flake {
  id: number;
  glyph: string;
  left: string;
  fontSize: string;
  opacity: number;
  animationDuration: string;
  animationDelay: string;
  '--snow-drift': string;
}

function buildFlakes(): Flake[] {
  const random = mulberry32(20260101);
  return Array.from({ length: FLAKE_COUNT }, (_, id) => {
    const span = 12 + random() * 12;
    return {
      id,
      glyph: FLAKE_GLYPHS[Math.floor(random() * FLAKE_GLYPHS.length)],
      left: `${(random() * 100).toFixed(2)}%`,
      fontSize: `${(8 + random() * 14).toFixed(1)}px`,
      opacity: +(0.3 + random() * 0.5).toFixed(2),
      animationDuration: `${span.toFixed(2)}s`,
      /* Negative delays spread the flakes across the viewport on first paint
         instead of dropping them all in at once. */
      animationDelay: `${(-random() * span).toFixed(2)}s`,
      '--snow-drift': `${((random() - 0.5) * 120).toFixed(0)}px`,
    };
  });
}

/**
 * Decorative New Year snowfall rendered app-wide while the festive season is
 * active (December 15 – January 15). Purely visual: the flake layer never
 * intercepts pointer events and is hidden from assistive technology. Each
 * user can turn it off from the corner button or in Settings → General →
 * Appearance; the choice is stored per account.
 */
const FestiveSnowfall = () => {
  const { user } = useAuthContext();
  const snowfallAtom = getFestiveSnowfallAtom(user?.id);
  const enabled = useAtomValue(snowfallAtom);
  const setEnabled = useSetAtom(snowfallAtom);
  const localize = useLocalize();
  const active = isFestiveSeason();
  const flakes = useMemo(buildFlakes, []);

  if (!active || !enabled) {
    return null;
  }

  const disableLabel = localize('com_nav_festive_snowfall_disable');

  return (
    <>
      <div
        aria-hidden="true"
        className="festive-snowfall pointer-events-none fixed inset-0 z-[100] select-none overflow-hidden text-token-text-secondary"
      >
        {flakes.map(({ id, glyph, ...styleProps }) => (
          <span key={id} className="festive-snowflake" style={styleProps}>
            {glyph}
          </span>
        ))}
      </div>
      {/* Outside the aria-hidden flake layer: a focusable control inside an
          aria-hidden subtree is invisible to screen readers yet still in the
          tab order. */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setEnabled(false)}
        aria-label={disableLabel}
        title={disableLabel}
        className="fixed bottom-4 right-4 z-[100] rounded-full text-token-text-secondary hover:text-token-text-primary"
      >
        ❄
      </Button>
    </>
  );
};

export default FestiveSnowfall;
