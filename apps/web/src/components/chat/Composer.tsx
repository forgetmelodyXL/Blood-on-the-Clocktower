interface Props {
  value: string;
  disabledReason: string | null;
  offline: boolean;
  rateLimited: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
}

const MAX_LENGTH = 500;

/** 输入区：Enter 发送 / Shift+Enter 换行；禁用必须带原因，不置灰死亡玩家。 */
export function Composer({ value, disabledReason, offline, rateLimited, onChange, onSend }: Props) {
  const disabled = disabledReason !== null || offline;
  return (
    <div className={`composer ${offline ? 'is-offline' : ''}`} data-testid="chat-composer">
      <textarea
        data-testid="chat-input"
        rows={2}
        maxLength={MAX_LENGTH}
        value={value}
        disabled={disabled}
        placeholder={
          offline
            ? '连接中断：草稿会保留，恢复后可继续发送'
            : (disabledReason ?? '说点什么（Enter 发送，Shift+Enter 换行）')
        }
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            onSend();
          }
        }}
      />
      <div className="composer-bar">
        <span className="composer-count">
          {value.length}/{MAX_LENGTH}
        </span>
        {disabledReason ? (
          <span className="composer-hint" data-testid="composer-disabled-reason">
            {disabledReason}
          </span>
        ) : null}
        {rateLimited ? (
          <span className="composer-hint is-warning">发送太快：5 条 / 5 秒</span>
        ) : (
          <span className="composer-hint">限频 5 条 / 5 秒</span>
        )}
        {offline ? <span className="composer-hint is-danger">未送达：等待连接恢复</span> : null}
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="chat-send"
          disabled={disabled || value.trim().length === 0}
          onClick={onSend}
        >
          发送
        </button>
      </div>
    </div>
  );
}
