import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';

type GamePhase = 'idle' | 'playing' | 'hit' | 'over' | 'short';

const INITIAL_BAND_WIDTH = 28;
const MIN_BAND_WIDTH = 10;
const BASE_SPEED_PCT_PER_SEC = 72;
const MAX_SPEED_PCT_PER_SEC = 165;

function pickBandStart(width: number): number {
  const minStart = 10;
  const maxStart = Math.max(minStart, 90 - width);
  return minStart + Math.random() * (maxStart - minStart);
}

export function LimitGame() {
  const { dict, formatTemplate } = useI18n();
  const g = dict.imageRoute.game;

  const [phase, setPhase] = useState<GamePhase>('idle');
  const [bandStart, setBandStart] = useState(36);
  const [bandWidth, setBandWidth] = useState(INITIAL_BAND_WIDTH);
  const [streak, setStreak] = useState(0);
  const [best, setBest] = useState(0);

  const trackRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const posRef = useRef(50);
  const dirRef = useRef<1 | -1>(1);
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTimeRef.current = null;
  }, []);

  // Apply dynamic band & marker coordinates via CSSOM custom properties (strict CSP-safe).
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (track) {
      track.style.setProperty('--game-band-start', `${bandStart.toFixed(2)}%`);
      track.style.setProperty('--game-band-width', `${bandWidth.toFixed(2)}%`);
    }
  }, [bandStart, bandWidth]);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    if (phase === 'idle') {
      marker.style.removeProperty('--game-marker-pos');
    } else {
      marker.style.setProperty('--game-marker-pos', `${posRef.current.toFixed(2)}%`);
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'playing') {
      stopLoop();
      return;
    }

    const speed = Math.min(
      MAX_SPEED_PCT_PER_SEC,
      BASE_SPEED_PCT_PER_SEC + streak * 11,
    );

    const tick = (now: number) => {
      const prev = lastTimeRef.current ?? now;
      lastTimeRef.current = now;
      const dt = Math.min(0.05, Math.max(0, (now - prev) / 1000));

      let next = posRef.current + dirRef.current * speed * dt;
      if (next >= 100) {
        next = 100 - (next - 100);
        dirRef.current = -1;
      } else if (next <= 0) {
        next = -next;
        dirRef.current = 1;
      }
      posRef.current = Math.max(0, Math.min(100, next));
      markerRef.current?.style.setProperty('--game-marker-pos', `${posRef.current.toFixed(2)}%`);
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return stopLoop;
  }, [phase, streak, stopLoop]);

  const startRound = (keepStreak: boolean) => {
    const nextStreak = keepStreak ? streak : 0;
    const nextWidth = Math.max(MIN_BAND_WIDTH, INITIAL_BAND_WIDTH - nextStreak * 2.5);
    const nextStart = pickBandStart(nextWidth);
    const startPos = 4;
    posRef.current = startPos;
    dirRef.current = 1;
    setBandWidth(nextWidth);
    setBandStart(nextStart);
    markerRef.current?.style.setProperty('--game-marker-pos', `${startPos}%`);
    if (!keepStreak) {
      setStreak(0);
    }
    setPhase('playing');
  };

  const handleAction = () => {
    if (phase === 'playing') {
      stopLoop();
      const stopped = posRef.current;
      const bandEnd = bandStart + bandWidth;
      if (stopped >= bandStart && stopped <= bandEnd) {
        const nextStreak = streak + 1;
        setStreak(nextStreak);
        setBest((prev) => Math.max(prev, nextStreak));
        setPhase('hit');
      } else if (stopped > bandEnd) {
        setPhase('over');
      } else {
        setPhase('short');
      }
      return;
    }

    startRound(phase === 'hit');
  };

  const statusText =
    phase === 'hit'
      ? g.hit
      : phase === 'over'
        ? g.over
        : phase === 'short'
          ? g.short
          : phase === 'playing'
            ? g.playingHint
            : g.idleHint;

  const buttonLabel =
    phase === 'playing'
      ? g.stopButton
      : phase === 'hit'
        ? g.nextButton
        : phase === 'over' || phase === 'short'
          ? g.retryButton
          : g.playButton;

  return (
    <div className="limit-game" role="region" aria-label={g.title}>
      <div className="limit-game-meta">
        <span
          className={`limit-game-status${phase === 'hit' ? ' limit-game-status--hit' : ''}${phase === 'over' || phase === 'short' ? ' limit-game-status--miss' : ''}`}
          role="status"
          aria-live="polite"
        >
          {statusText}
        </span>
        {(streak > 0 || best > 0) && (
          <span className="limit-game-score tabular-nums">
            {formatTemplate(g.score, { streak, best })}
          </span>
        )}
      </div>

      <div className="limit-game-row">
        <div
          ref={trackRef}
          className={`limit-game-track${phase === 'playing' ? ' limit-game-track--active' : ''}`}
          aria-hidden="true"
        >
          <div className="limit-game-band" />
          <div
            ref={markerRef}
            className={`limit-game-marker${phase === 'idle' ? ' limit-game-marker--idle' : ''}${phase === 'hit' ? ' limit-game-marker--hit' : ''}${phase === 'over' || phase === 'short' ? ' limit-game-marker--miss' : ''}`}
          />
        </div>
        <button
          type="button"
          className={`limit-game-btn${phase === 'playing' ? ' limit-game-btn--active' : ''}`}
          onClick={handleAction}
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  );
}
