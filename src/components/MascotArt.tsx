export type MascotVariant = 'mascot' | 'empty-state' | 'success' | 'error';

export interface MascotArtProps {
  variant: MascotVariant;
  /** Default (~160px) or compact inline (~88px) for cards/result rows. */
  size?: 'md' | 'sm';
  /** Use lazy loading for art that typically appears below the fold. */
  lazy?: boolean;
  className?: string;
}

export function MascotArt({
  variant,
  size = 'md',
  lazy = false,
  className,
}: MascotArtProps) {
  const px = size === 'sm' ? 88 : 160;
  const wrapClass = [
    'mascot-art-wrap',
    size === 'sm' ? 'mascot-art-wrap--sm' : 'mascot-art-wrap--md',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={wrapClass} aria-hidden="true">
      <img
        className="mascot-art"
        src={`/brand/${variant}.webp`}
        alt=""
        width={px}
        height={px}
        decoding="async"
        loading={lazy ? 'lazy' : 'eager'}
      />
    </span>
  );
}
