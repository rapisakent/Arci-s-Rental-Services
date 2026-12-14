interface BrandMarkProps {
  variant?: 'horizontal' | 'compact';
  lightText?: boolean;
  className?: string;
}

export function BrandMark({ variant = 'horizontal', className = '' }: BrandMarkProps) {
  const heightClass = variant === 'compact' ? 'h-10 sm:h-11' : 'h-12 sm:h-14';
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap ${className}`}>
      <img
        src="/assets/aistudio/Arcis_logo_1b09ab23.png"
        alt="Arci's Rental Services"
        referrerPolicy="no-referrer"
        className={`${heightClass} w-auto shrink-0 object-contain`}
      />
    </span>
  );
}
