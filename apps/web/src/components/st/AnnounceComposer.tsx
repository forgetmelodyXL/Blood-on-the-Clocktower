import { useState } from 'react';

interface Props {
  busy: boolean;
  offline: boolean;
  onSend: (channel: string, text: string) => void;
}

/** 说书人公告（st-announce，全员可读）；私聊走通讯 tab 的下发频道。 */
export function AnnounceComposer({ busy, offline, onSend }: Props) {
  const [text, setText] = useState('');

  const send = () => {
    const value = text.trim();
    if (!value) return;
    onSend('st-announce', value);
    setText('');
  };

  return (
    <section className="panel st-card">
      <header className="panel-head">
        <h3>发布公告</h3>
        <span className="panel-meta">发到「说书人公告」，全员可见</span>
      </header>
      <textarea
        data-testid="announce-input"
        rows={2}
        maxLength={500}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="发布公告…"
      />
      <button
        type="button"
        className="btn btn-primary btn-sm"
        data-testid="announce-send"
        disabled={busy || offline || !text.trim()}
        onClick={send}
      >
        发送
      </button>
      <p className="panel-hint">单播私聊：切到「通讯」tab，选择「与 N 号私聊」频道。</p>
    </section>
  );
}
