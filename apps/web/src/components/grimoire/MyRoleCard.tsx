import { useState } from 'react';
import type { MeView } from '@botc/contracts';
import { TEAM_LABEL } from '../../lib/copy';
import { Badge } from '../ui/Badge';

interface Props {
  me: MeView;
}

/** 玩家角色卡：只读 `shownRole`；窄屏折叠成 40px 角色条，可展开。 */
export function MyRoleCard({ me }: Props) {
  const role = me.shownRole;
  const [open, setOpen] = useState(false);
  return (
    <section
      className={`panel my-role ${me.alive ? '' : 'is-dead'} ${open ? 'is-open' : ''}`}
      data-testid="role-card"
    >
      <header className="panel-head">
        <h3 className="role-name">
          {role ? role.nameZh : me.seat === null ? '尚未就座' : '尚未发牌'}
        </h3>
        {role ? <Badge tone="neutral">{TEAM_LABEL[role.team] ?? role.team}</Badge> : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm role-toggle"
          data-testid="role-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? '收起' : '详情'}
        </button>
      </header>
      {role ? <p className="role-ability">{role.abilityText}</p> : null}
      <div className="role-flags">
        <Badge tone={me.alive ? 'success' : 'dead'}>{me.alive ? '存活' : '已死亡'}</Badge>
        {me.ghostVoteUsed ? <Badge tone="neutral">亡灵票已用</Badge> : null}
      </div>
      {!me.alive ? <p className="panel-hint">已死亡 · 仍可发言与耳语，并保留一次亡灵票。</p> : null}
    </section>
  );
}
