import type { ChannelView } from '@botc/contracts';
import { channelToneOf } from '../../lib/copy';

interface Props {
  channels: ChannelView[];
  activeId: string;
  unread: Record<string, number>;
  onSelect: (id: string) => void;
}

/** tab 顺序 = 服务端 `channels[]` 顺序；不渲染未下发频道（§5.3）。 */
export function ChannelTabs({ channels, activeId, unread, onSelect }: Props) {
  return (
    <div className="channel-tabs" role="tablist" aria-label="频道">
      {channels.map((channel) => (
        <button
          key={channel.id}
          type="button"
          role="tab"
          aria-selected={channel.id === activeId}
          className={`channel-tab tone-${channelToneOf(channel.id)} ${
            channel.id === activeId ? 'is-active' : ''
          }`}
          data-testid={`channel-${channel.id}`}
          onClick={() => onSelect(channel.id)}
        >
          <span className="channel-dot" aria-hidden="true" />
          {channel.label}
          {unread[channel.id] ? (
            <span className="channel-unread" aria-label={`${unread[channel.id]} 条未读`}>
              {unread[channel.id]}
            </span>
          ) : null}
          {!channel.canWrite ? <span className="channel-readonly">只读</span> : null}
        </button>
      ))}
    </div>
  );
}
