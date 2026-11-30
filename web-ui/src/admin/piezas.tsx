import React from 'react';

/** A label / value row, as used across the developer panel's cards. */
export function Dato({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{etiqueta}</span>
      <span className="text-end">{children}</span>
    </div>
  );
}
