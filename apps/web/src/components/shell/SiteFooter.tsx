import { useEffect, useState } from 'react';
import * as api from '../../api';

/**
 * 境内站点备案页脚：编号完全由服务端 `/api/config` 下发。
 * 未配置 ICP_NUMBER 时不渲染，开发环境不会出现占位。
 */
export function SiteFooter() {
  const [config, setConfig] = useState<api.AppConfig | null>(null);

  useEffect(() => {
    void api.getConfig().then((result) => {
      if (result.ok) setConfig(result.config);
    });
  }, []);

  if (!config?.icpNumber) return null;
  return (
    <footer className="site-footer" data-testid="site-footer">
      <a href="https://beian.miit.gov.cn/" target="_blank" rel="noreferrer noopener">
        {config.icpNumber}
      </a>
      {config.icpPoliceNumber ? (
        <span className="site-footer-police">{config.icpPoliceNumber}</span>
      ) : null}
    </footer>
  );
}
