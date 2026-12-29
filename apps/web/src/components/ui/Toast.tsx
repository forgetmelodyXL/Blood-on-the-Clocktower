import { Badge, type BadgeTone } from './Badge';

interface Props {
  message: string;
  tone?: BadgeTone;
  onClose: () => void;
}

/** 操作级错误/提示：6s 自动消失由挂载处负责，这里只管样式与可访问性。 */
export function Toast({ message, tone = 'danger', onClose }: Props) {
  return (
    <div className="toast" role="status" data-testid="toast">
      <Badge tone={tone}>{tone === 'danger' ? '操作失败' : '提示'}</Badge>
      <span className="toast-text">{message}</span>
      <button className="btn btn-ghost btn-sm" onClick={onClose}>
        知道了
      </button>
    </div>
  );
}
