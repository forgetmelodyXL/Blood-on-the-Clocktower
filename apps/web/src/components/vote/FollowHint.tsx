import type { VoteKind } from '@botc/contracts';

interface Props {
  myVote: VoteKind | null;
  forCount: number;
  againstCount: number;
}

const VOTE_LABEL: Record<VoteKind, string> = {
  for: '赞成',
  against: '反对',
  ghost: '亡灵票',
};

/**
 * 跟票提示三要素：即时公开 + 不可撤回 + 当前多数。
 * 不做"跟随多数"按钮；已投后仍保留三要素，只是改为陈述我的票。
 */
export function FollowHint({ myVote, forCount, againstCount }: Props) {
  const majority =
    forCount === againstCount
      ? '当前赞成与反对持平'
      : forCount > againstCount
        ? `当前多数为「赞成 ${forCount} 票」`
        : `当前多数为「反对 ${againstCount} 票」`;

  return (
    <p className="follow-hint" data-testid="follow-hint">
      投票即时公开：票型实时累计；本票不可撤回。
      {myVote ? `你已投「${VOTE_LABEL[myVote]}」。` : ''}
      {majority}。
    </p>
  );
}
