import { useState } from 'react';
import type * as api from '../../api';
import { Drawer } from '../ui/Drawer';
import { Badge } from '../ui/Badge';

interface Props {
  open: boolean;
  nickname: string;
  scripts: api.ScriptSummary[];
  selectedId: string;
  allowTest: boolean;
  testRoom: boolean;
  busy: boolean;
  onClose: () => void;
  onSelectScript: (id: string) => void;
  onTestRoom: (value: boolean) => void;
  onCreate: (whisperVisibility: 'public' | 'hidden') => void;
}

const STEPS = ['剧本', '设置', '确认'];

/** 建房向导（3 步）：可回退；入口页仍保留一键建房的主路径。 */
export function CreateWizard({
  open,
  nickname,
  scripts,
  selectedId,
  allowTest,
  testRoom,
  busy,
  onClose,
  onSelectScript,
  onTestRoom,
  onCreate,
}: Props) {
  const [step, setStep] = useState(0);
  const [visibility, setVisibility] = useState<'public' | 'hidden'>('public');
  const script = scripts.find((item) => item.id === selectedId) ?? null;
  const canNext = step === 0 ? Boolean(script) : step === 1 ? nickname.trim().length > 0 : true;

  const close = () => {
    setStep(0);
    onClose();
  };

  return (
    <Drawer open={open} title="建房向导" onClose={close}>
      <ol className="wizard-steps">
        {STEPS.map((label, index) => (
          <li key={label} className={index === step ? 'is-current' : index < step ? 'is-done' : ''}>
            {index + 1}. {label}
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <div className="field">
          <span>选择剧本</span>
          <ul className="script-list">
            {scripts.map((item) => (
              <li
                key={item.id}
                className={`script-option ${item.id === selectedId ? 'is-active' : ''}`}
              >
                <label className="script-row">
                  <input
                    type="radio"
                    name="wizard-script"
                    data-testid={`wizard-script-${item.id}`}
                    checked={item.id === selectedId}
                    onChange={() => onSelectScript(item.id)}
                  />
                  <span className="script-name">{item.name}</span>
                  <Badge>{item.source === 'builtin' ? '内置' : '自定义'}</Badge>
                  <span className="script-meta">{item.roleCount} 角色</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {step === 1 ? (
        <>
          <div className="field">
            <span>耳语可见性</span>
            <div className="segmented">
              {(['public', 'hidden'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={visibility === value ? 'is-active' : ''}
                  aria-pressed={visibility === value}
                  onClick={() => setVisibility(value)}
                >
                  {value === 'public' ? '公开' : '隐藏'}
                </button>
              ))}
            </div>
            <p className="panel-hint">
              公开：全员可见耳语关系；隐藏：只有参与者与说书人可见。开局后锁定。
            </p>
          </div>
          <label className="inline">
            <input
              type="checkbox"
              data-testid="wizard-test-room"
              checked={testRoom}
              disabled={!allowTest}
              onChange={(event) => onTestRoom(event.target.checked)}
            />
            测试房间（可补机器人）
          </label>
          {allowTest ? null : (
            <p className="panel-hint" data-testid="wizard-test-room-hint">
              服务端未开启测试机器人（需 ENABLE_TEST_BOTS=true），本次只能创建正式房间。
            </p>
          )}
        </>
      ) : null}

      {step === 2 ? (
        <ul className="settings-summary">
          <li>昵称：{nickname || '（未填写）'}</li>
          <li>剧本：{script?.name ?? '（未选择）'}</li>
          <li>耳语可见性：{visibility === 'public' ? '公开' : '隐藏'}</li>
          <li>房间类型：{testRoom ? '测试房间' : '正式房间'}</li>
        </ul>
      ) : null}

      {!canNext ? <p className="inline-error">请先填写昵称并选择剧本。</p> : null}

      <div className="wizard-actions">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={step === 0}
          onClick={() => setStep((current) => Math.max(0, current - 1))}
        >
          上一步
        </button>
        {step < STEPS.length - 1 ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canNext}
            onClick={() => setStep((current) => current + 1)}
          >
            下一步
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="wizard-create"
            disabled={busy || !canNext}
            onClick={() => {
              onCreate(visibility);
              setStep(0);
            }}
          >
            创建房间
          </button>
        )}
      </div>
    </Drawer>
  );
}
