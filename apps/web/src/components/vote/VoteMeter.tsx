interface Props {
  forCount: number;
  ghost: number;
  against: number;
  pending: number;
  ineligible: number;
  threshold: number;
  eligible: number;
}

/**
 * 四段进度条 + 通过线刻度。
 * 分母统一用"本票可投人数"（eligible），不可投者不占段宽；
 * 刻度位置 = 服务端 threshold / eligible，前端只做几何换算。
 */
export function VoteMeter({
  forCount,
  ghost,
  against,
  pending,
  ineligible,
  threshold,
  eligible,
}: Props) {
  const total = Math.max(1, eligible);
  const percent = (value: number) => `${Math.min(100, (value / total) * 100)}%`;
  const marker = eligible > 0 ? Math.min(100, (threshold / eligible) * 100) : 0;

  return (
    <div
      className="vote-meter"
      role="img"
      aria-label={`赞成 ${forCount}，反对 ${against}，不可投 ${ineligible}，通过线 ${threshold} 票`}
    >
      <span className="meter-seg meter-for" style={{ width: percent(forCount) }} />
      <span className="meter-seg meter-ghost" style={{ width: percent(ghost) }} />
      <span className="meter-seg meter-against" style={{ width: percent(against) }} />
      <span className="meter-seg meter-pending" style={{ width: percent(pending) }} />
      <span className="meter-marker" style={{ left: `${marker}%` }} aria-hidden="true" />
    </div>
  );
}
