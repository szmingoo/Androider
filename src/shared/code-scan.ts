export const codeScanLabels = { review: '代码审查', security: '安全检查', performance: '性能检查' } as const;
export type CodeScanKind = keyof typeof codeScanLabels;
export const codeScanStatuses = {
  draft: '待开始', pulling: '拉取代码', scanning: '检查中', stopping: '正在停止', cleaning: '清理工作区',
  completed: '已完成', partial: '部分完成', skipped: '无适用变更', failed: '失败', stopped: '已停止'
} as const;
export type CodeScanStatus = keyof typeof codeScanStatuses;
export const activeCodeScan = (status: CodeScanStatus) => ['pulling', 'scanning', 'stopping', 'cleaning'].includes(status);
export type GitLabSettings = { baseUrl: string; projects: string[]; allowTokenProjects: boolean };
export type GitLabInput = GitLabSettings & { token?: string };
export type GitLabState = GitLabSettings & { hasToken: boolean; warning?: string };
export interface OcrSettings {
  location: 'local' | 'remote' | 'service';
  context: string;
  sshHost: string;
  image: string;
  sshKeyPath: string;
  serviceUrl: string;
  serviceToken: string;
}
export type CodeScanInput =
  | { kind: 'review'; mode: 'mr'; url: string }
  | { kind: 'review'; mode: 'commit'; url: string; branch: string; sha: string }
  | { kind: 'security' | 'performance'; url: string; branch: string };

export interface CodeScanRow {
  id: string;
  input: CodeScanInput;
  status: CodeScanStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  targetUrl?: string;
  title?: string;
  model?: string;
  baseSha?: string;
  headSha?: string;
  error?: string;
  cleanupError?: string;
  hasReport: boolean;
}

export interface CodeScanFinding {
  path: string;
  line: number | null;
  endLine?: number | null;
  severity: string;
  category: string;
  message: string;
  suggestion?: string;
}

export interface CodeScanReport {
  status: 'completed' | 'partial' | 'skipped' | 'failed';
  summary: string;
  findings: CodeScanFinding[];
  files?: number;
  total: number;
  tools: string;
  notes: string[];
  checks: { name: string; files: number; hits: number; complete: boolean }[];
  explanations: { rule: string; title: string; impact: string; suggestion: string; verification: string }[];
}

export function codeScanSourceUrl(row: CodeScanRow, finding: CodeScanFinding) {
  if (!row.targetUrl || !row.headSha || !/^[a-f\d]{40}$/.test(row.headSha)) return undefined;
  const parts = finding.path.replace(/^\.\//, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) return undefined;
  const target = URL.canParse(row.targetUrl) ? new URL(row.targetUrl) : undefined;
  if (!target || target.protocol !== 'https:' || target.username || target.password) return undefined;
  const repository = target.origin + target.pathname.split('/-/')[0];
  let file: string;
  try { file = parts.map(encodeURIComponent).join('/'); }
  catch { return undefined; }
  const end = finding.line && finding.endLine && finding.endLine > finding.line ? `-${finding.endLine}` : '';
  const anchor = finding.line ? `#L${finding.line}${end}` : '';
  return `${repository}/-/blob/${row.headSha}/${file}${anchor}`;
}

export interface CodeScanEnvironment {
  docker: boolean;
  ocr: boolean;
  staticScanner: boolean;
  model: string;
  deploying: boolean;
  gitlab: boolean;
  service: boolean;
  ocrImage?: string;
  ocrError?: string;
  ocrModelUrl?: string;
}

export interface CodeScanApi {
  gitlabState(): Promise<GitLabState>;
  gitlabSave(config: GitLabInput): Promise<GitLabState>;
  gitlabTest(config: GitLabInput): Promise<string>;
  gitlabToken(): Promise<string>;
  gitlabClearToken(): Promise<GitLabState>;
  ocrState(): Promise<OcrSettings>;
  ocrSave(config: OcrSettings): Promise<OcrSettings>;
  ocrTest(config: OcrSettings): Promise<string>;
  ocrContexts(): Promise<string[]>;
  ocrPickSshKey(): Promise<string | null>;
  codeScanEnvironment(): Promise<CodeScanEnvironment>;
  codeScanDeploy(config: OcrSettings): Promise<OcrSettings>;
  codeScanDeployService(): Promise<OcrSettings>;
  codeScanList(kind: CodeScanKind): Promise<CodeScanRow[]>;
  codeScanCreate(input: CodeScanInput): Promise<CodeScanRow>;
  codeScanStart(id: string): Promise<CodeScanRow>;
  codeScanStop(id: string): Promise<void>;
  codeScanCleanup(id: string): Promise<void>;
  codeScanDelete(id: string): Promise<void>;
  codeScanReport(id: string): Promise<CodeScanReport>;
  codeScanExport(id: string): Promise<string | null>;
  codeScanOpenTarget(id: string): Promise<void>;
  codeScanOpenFinding(id: string, index: number): Promise<void>;
}
