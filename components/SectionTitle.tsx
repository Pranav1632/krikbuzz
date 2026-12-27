import type { ReactNode } from 'react';

interface SectionTitleProps {
  title: string;
  action?: ReactNode;
  as?: 'h2' | 'h3';
}

/** Editorial section rule: short red bar, bold title, strong bottom rule. */
export function SectionTitle({ title, action, as: Tag = 'h2' }: SectionTitleProps) {
  return (
    <div className="flex items-center justify-between gap-3 border-b-2 border-ink pb-2.5">
      <Tag className="flex items-center gap-2.5 font-display text-[22px] font-bold tracking-tight text-ink">
        <span className="h-5 w-1.5 rounded-sm bg-brand" aria-hidden />
        {title}
      </Tag>
      {action}
    </div>
  );
}
