import { useEffect, useState } from 'react';

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

interface ScriptImageProps {
  src?: string;
  name: string;
  /** 服务端已按白名单清洗；这里是第二道闸，防止旧数据/手改数据绕过。 */
  hosts?: string[];
  size?: 'sm' | 'md';
  /** 加载失败回调：剧本页据此展示"N 张图标不可用"。 */
  onBroken?: () => void;
}

/** 外链图标（§2.9.1/E10）：白名单 + no-referrer + 加载失败降级占位。 */
export function ScriptImage({ src, name, hosts, size = 'md', onBroken }: ScriptImageProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  const host = src ? hostOf(src) : null;
  const allowed = Boolean(src && host && (!hosts || hosts.includes(host)));
  if (!allowed || failed) {
    return (
      <span
        className={`script-image script-image-fallback script-image-${size}`}
        data-testid="script-image-fallback"
        title={name}
      >
        {name.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      className={`script-image script-image-${size}`}
      data-testid="script-image"
      src={src}
      alt={name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        setFailed(true);
        onBroken?.();
      }}
    />
  );
}
