import type * as api from '../../api';

interface Props {
  issues: api.ScriptIssue[];
}

/** E1–E10 一次返回全部问题，行内可定位到字段路径。 */
export function IssueList({ issues }: Props) {
  if (issues.length === 0) return null;
  return (
    <ul className="issues" data-testid="import-issues">
      {issues.map((issue, index) => (
        <li key={`${issue.path}-${index}`} className={`issue issue-${issue.level}`}>
          <code>{issue.path || '(root)'}</code>
          <span>{issue.message}</span>
        </li>
      ))}
    </ul>
  );
}
