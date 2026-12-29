import type { GameView } from '@botc/contracts';
import { Badge } from '../ui/Badge';

interface Props {
  view: GameView;
  busy: boolean;
  offline: boolean;
  onNominate: (seat: number) => void;
}

const RESULT_TEXT: Record<string, { text: string; tone: 'success' | 'warning' | 'neutral' }> = {
  passed: { text: '通过', tone: 'success' },
  failed: { text: '未通过', tone: 'warning' },
  tied: { text: '平票', tone: 'warning' },
  pending: { text: '投票中', tone: 'neutral' },
};

/** 玩家提名卡：每个座位一行按钮，禁用项带规则原因（死亡/今日已提名）。 */
export function NominationCard({ view, busy, offline, onNominate }: Props) {
  const open = view.phase === 'day' || view.phase === 'nomination';
  const today = view.nominations.filter((item) => item.day === view.day);
  const alreadyNominated = view.seats.find(
    (seat) => seat.index === view.me.seat,
  )?.hasNominatedToday;
  const blocked = !open || !view.me.canAct.nominate || Boolean(alreadyNominated);

  return (
    <section className="panel nomination-card" data-testid="nomination-card">
      <header className="panel-head">
        <h3>提名</h3>
        <Badge tone={open ? 'accent' : 'neutral'}>{open ? '开放中' : '未开放'}</Badge>
      </header>
      <p className="panel-hint">
        每人每天一次，不能提自己；死亡玩家不能被提名。提名后立即进入投票。
      </p>

      {today.length === 0 ? (
        <p className="panel-hint" data-testid="nomination-empty">
          今天还没有提名。
        </p>
      ) : (
        <ul className="nomination-history">
          {today.map((item) => {
            const result = RESULT_TEXT[item.result] ?? RESULT_TEXT.pending!;
            return (
              <li key={item.id}>
                <span>
                  {item.nominatorSeat} 号 → {item.nomineeSeat} 号
                </span>
                <Badge tone={result.tone}>{result.text}</Badge>
              </li>
            );
          })}
        </ul>
      )}

      <ul className="nomination-list">
        {view.seats
          .filter((seat) => seat.nickname !== null && seat.index !== view.me.seat)
          .map((seat) => {
            const reason = !seat.alive
              ? '已死亡，不能被提名'
              : seat.nominatedToday
                ? '今天已经被提名过'
                : alreadyNominated
                  ? '你今天已经提名过'
                  : blocked
                    ? '当前不能提名'
                    : null;
            return (
              <li key={seat.index}>
                <span className="nomination-name">
                  {seat.index} 号 {seat.nickname}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid={`nominate-${seat.index}`}
                  disabled={busy || offline || reason !== null}
                  title={reason ?? undefined}
                  onClick={() => onNominate(seat.index)}
                >
                  {reason ? '不可提名' : '提名'}
                </button>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
