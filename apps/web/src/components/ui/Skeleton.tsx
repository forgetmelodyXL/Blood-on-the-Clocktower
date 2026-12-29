interface Props {
  variant: 'seat' | 'message' | 'row';
  count?: number;
}

/** 骨架尺寸与真实内容一致，切换时不跳布局（§7 补充规范）。 */
export function Skeleton({ variant, count = 3 }: Props) {
  if (variant === 'seat') {
    return (
      <div className="skeleton-seat" aria-hidden="true">
        <span className="skeleton skeleton-circle" />
        <span className="skeleton skeleton-line" />
      </div>
    );
  }
  if (variant === 'message') {
    return (
      <div className="skeleton-messages" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <span key={index} className="skeleton skeleton-message" />
        ))}
      </div>
    );
  }
  return (
    <div className="skeleton-rows" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className="skeleton skeleton-row" />
      ))}
    </div>
  );
}
