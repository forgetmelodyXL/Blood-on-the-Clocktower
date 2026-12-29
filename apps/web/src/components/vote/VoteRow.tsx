import type { GameView, VoteKind } from '@botc/contracts';
import { Badge } from '../ui/Badge';

type Seat = GameView['seats'][number];
export type VoteCell = VoteKind | 'none' | 'ineligible';

interface Props {
  seat: Seat;
  cell: VoteCell;
  isSelf: boolean;
  compact: boolean;
}

const CELL_LABEL: Record<VoteCell, string> = {
  for: '赞成',
  against: '反对',
  ghost: '亡灵票',
  none: '未投',
  ineligible: '不可投',
};

const CELL_TONE: Record<VoteCell, 'success' | 'danger' | 'info' | 'neutral' | 'dead'> = {
  for: 'success',
  against: 'danger',
  ghost: 'info',
  none: 'neutral',
  ineligible: 'dead',
};

export function VoteRow({ seat, cell, isSelf, compact }: Props) {
  return (
    <li
      className={`vote-row ${compact ? 'is-compact' : ''} ${isSelf ? 'is-self' : ''} ${
        seat.alive ? '' : 'is-dead'
      }`}
      data-testid={`vote-row-${seat.index}`}
    >
      <span className="vote-seat">{seat.index}</span>
      <span className="vote-name">
        {seat.nickname ?? '空座'}
        {isSelf ? ' · 我' : ''}
        {seat.alive ? '' : ' · 已死亡'}
      </span>
      <Badge tone={CELL_TONE[cell]}>{CELL_LABEL[cell]}</Badge>
    </li>
  );
}
