import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionBar } from '../room/ActionBar';
import { SeatStrip, type SeatChip } from '../room/SeatStrip';

/** 容器档位：只作为观测量写进 data-tier（§8.3 注），样式仍由容器查询决定。 */
type Tier = 'T3' | 'T2' | 'T1' | 'T0';

interface Props {
  mode: 'lobby' | 'st' | 'player' | 'spectator';
  topbar: ReactNode;
  phasebar?: ReactNode;
  banner?: ReactNode;
  left?: ReactNode;
  center: ReactNode;
  right?: ReactNode;
  /** 房间视图的座位条数据（T2 起可见）。 */
  seats?: readonly SeatChip[];
  /** 底部操作条的主操作；拿 openActions 可把"需要选目标"的操作转进抽屉。 */
  actions?: ReactNode | ((controls: { openActions: () => void }) => ReactNode);
}

function tierOf(width: number): Tier {
  if (width >= 1000) return 'T3';
  if (width >= 680) return 'T2';
  if (width >= 460) return 'T1';
  return 'T0';
}

/**
 * 四种 shell 共用一套骨架：顶栏 / 阶段条 / 断线横幅 / 三栏。
 *
 * 三栏只由容器查询降级（§2.4）：左栏先塌成座位条 + 魔典抽屉，
 * 右栏后塌成底部操作条 + 抽屉，中栏永不塌。座位条与操作条必须是
 * `.arena` 的直接子项，网格行才生效。
 */
export function AppShell({
  mode,
  topbar,
  phasebar,
  banner,
  left,
  center,
  right,
  seats,
  actions,
}: Props) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<null | 'left' | 'right'>(null);
  const [tier, setTier] = useState<Tier>('T3');
  const isRoom = mode !== 'lobby';

  useEffect(() => {
    const element = shellRef.current;
    if (!element) return;
    const update = () => {
      const style = getComputedStyle(element);
      const width =
        element.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      setTier(tierOf(width));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const openActions = () => setPanel('right');
  const actionsNode = typeof actions === 'function' ? actions({ openActions }) : actions;

  return (
    <div ref={shellRef} className={`shell shell-${mode}`} data-mode={mode} data-tier={tier}>
      {topbar}
      {phasebar}
      {banner}
      <div className="arena" data-room={isRoom} data-tier={tier} data-testid="arena">
        {left ? (
          <aside
            className={`rail rail-left ${panel === 'left' ? 'is-open' : ''}`}
            data-testid="rail-left"
          >
            <div className="panel-drawer-head">
              <span>魔典</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPanel(null)}>
                收起
              </button>
            </div>
            {left}
          </aside>
        ) : null}
        <main className="center" data-testid="center">
          {center}
        </main>
        {right ? (
          <aside
            className={`rail rail-right ${panel === 'right' ? 'is-open' : ''}`}
            data-testid="rail-right"
          >
            <div className="panel-drawer-head">
              <span>当前阶段操作</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPanel(null)}>
                收起
              </button>
            </div>
            {right}
          </aside>
        ) : null}
        {isRoom && seats && seats.length > 0 ? (
          <SeatStrip seats={seats} onOpen={() => setPanel('left')} />
        ) : null}
        {isRoom ? <ActionBar onMore={() => openActions()}>{actionsNode}</ActionBar> : null}
        {panel ? (
          <button
            type="button"
            className="panel-scrim"
            data-testid="panel-scrim"
            aria-label="关闭抽屉"
            onClick={() => setPanel(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
