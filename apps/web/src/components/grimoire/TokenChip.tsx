import type { Token } from '@botc/contracts';
import { TOKEN_LABEL } from '../../lib/copy';

interface Props {
  token: Token;
}

/** 标记只出现在说书人魔典（I3），玩家视图不渲染。 */
export function TokenChip({ token }: Props) {
  const label = token.label ?? TOKEN_LABEL[token.kind] ?? token.kind;
  return (
    <span className={`token-chip token-${token.kind}`} title={`${label} · ${token.expiresAt}`}>
      {label}
    </span>
  );
}
