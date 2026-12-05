import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { atomicWrite } from './atomic-write';
import { decryptCredential } from './credentials';
import type { CodeScanInput, GitLabInput, GitLabSettings, GitLabState } from '../shared/code-scan';

const empty: GitLabSettings = { baseUrl: '', projects: [], allowTokenProjects: false };
const namespacePart = /^[a-z\d_][a-z\d_.-]*$/i;
const shaPattern = /^[a-f\d]{40}$/i;
const mrPath = /^(.+)\/-\/merge_requests\/([1-9]\d{0,9})(?:\/(?:diffs|commits|pipelines|changes))?$/;
const invalidBranch = /[\x00-\x20\x7f~^:?*\[\\]/;

export function gitLabUrl(value: string) {
  if (typeof value !== 'string' || value.length > 1024 || /[\\\x00-\x1f]/.test(value)) throw new Error('请输入有效的 HTTPS GitLab 地址。');
  const url = URL.canParse(value.trim()) ? new URL(value.trim()) : undefined;
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw new Error('请输入有效的 HTTPS GitLab 地址。');
  return url;
}

function validNamespace(value: string, repository = true) {
  const parts = value.split('/');
  return value.length <= 255 && (!repository || parts.length > 1) && parts.every(part => namespacePart.test(part));
}

function configFields(value: GitLabSettings): GitLabSettings {
  const url = gitLabUrl(value?.baseUrl);
  const prefix = url.pathname.replace(/^\/|\/$/g, '');
  if (url.search || url.hash || (prefix && !validNamespace(prefix, false))) throw new Error('请填写 GitLab 实例地址，例如 https://gitlab.example.com。');
  if (!Array.isArray(value.projects) || value.projects.length > 200 || typeof value.allowTokenProjects !== 'boolean') throw new Error('GitLab 项目范围无效。');
  const projects = [...new Set(value.projects.map(rule => {
    if (typeof rule !== 'string') throw new Error('GitLab 项目范围无效。');
    const project = rule.trim().toLowerCase();
    const valid = project.endsWith('/*') ? validNamespace(project.slice(0, -2), false) : validNamespace(project);
    if (!valid) throw new Error('请用 group/project 或 group/* 指定可扫描的项目。');
    return project;
  }))];
  if (!value.allowTokenProjects && !projects.length) throw new Error('请填写项目范围，或开启「允许令牌可访问的项目」。');
  return { baseUrl: url.origin + (prefix ? `/${prefix}` : ''), projects, allowTokenProjects: value.allowTokenProjects };
}

type Credentials = GitLabSettings & { token: string };

export class GitLabConfiguration {
  private file: string;
  private settings: GitLabSettings = empty;
  private token = '';
  private warning?: string;

  constructor(directory: string) {
    this.file = path.join(directory, 'gitlab.json');
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.settings = configFields(data);
      const credential = decryptCredential(data.encryptedToken, this.file, 'GitLab 访问令牌');
      this.token = credential.value;
      this.warning = credential.warning;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warning = '无法读取 GitLab 配置，请重新填写。';
    }
  }

  state(): GitLabState { return { ...this.settings, hasToken: Boolean(this.token), warning: this.warning }; }
  reveal() { return this.token; }

  private resolve(input: GitLabInput) {
    const fields = configFields(input);
    if (input.token !== undefined && typeof input.token !== 'string') throw new Error('GitLab 访问令牌无效。');
    const token = input.token?.trim() || (fields.baseUrl === this.settings.baseUrl ? this.token : '');
    if (!token || token.length > 1024 || /[^\x21-\x7e]/.test(token)) throw new Error('请重新填写有效的 GitLab 访问令牌。');
    return { ...fields, token };
  }

  current(): Credentials { return this.resolve(this.settings); }

  save(input: GitLabInput) {
    const { token, ...fields } = this.resolve(input);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存 GitLab 访问令牌。');
    const encryptedToken = safeStorage.encryptString(token).toString('base64');
    atomicWrite(this.file, JSON.stringify({ ...fields, encryptedToken }, null, 2));
    this.settings = fields;
    this.token = token;
    this.warning = undefined;
    return this.state();
  }

  clearToken() {
    if (this.settings.baseUrl) atomicWrite(this.file, JSON.stringify(this.settings, null, 2));
    this.token = '';
    this.warning = undefined;
    return this.state();
  }

  async test(input: GitLabInput) {
    const credentials = this.resolve(input);
    const result = await gitLabGet(credentials, 'user');
    return typeof result.username === 'string' ? `GitLab 连接成功（${result.username.slice(0, 120)}）。` : 'GitLab 连接成功。';
  }
}

function normalizeBranch(value: string) {
  const branch = typeof value === 'string' ? value.trim() : '';
  if (!branch || branch.length > 255 || branch === 'HEAD' || branch === '@' || branch.startsWith('-') || branch.endsWith('.') ||
      branch.includes('..') || branch.includes('@{') || invalidBranch.test(branch) ||
      branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('请输入有效的分支名称，例如 main 或 feature/login。');
  }
  return branch;
}

function decodePath(value: string) {
  try { return decodeURIComponent(value).replace(/\/+$/, ''); }
  catch { throw new Error('GitLab 链接路径无效。'); }
}

export function normalizeCodeScanInput(input: CodeScanInput): CodeScanInput {
  if (!input || !['review', 'security', 'performance'].includes(input.kind)) throw new Error('代码扫描类型无效。');
  const url = gitLabUrl(input.url);
  const pathname = decodePath(url.pathname).slice(1);
  if (input.kind === 'review' && input.mode === 'mr') {
    const mr = mrPath.exec(pathname);
    if (!mr || !validNamespace(mr[1]) || Number(mr[2]) > 2147483647) throw new Error('请输入 GitLab Merge Request 链接。');
    return { kind: 'review', mode: 'mr', url: `${url.origin}/${mr[1]}/-/merge_requests/${mr[2]}` };
  }
  if (url.search || url.hash || !validNamespace(pathname.replace(/\.git$/, ''))) throw new Error('请输入 GitLab 仓库首页或 HTTPS 克隆地址。');
  const repository = `${url.origin}/${pathname.replace(/\.git$/, '')}`;
  if (input.kind === 'review') {
    if (input.mode !== 'commit') throw new Error('代码审查目标无效。');
    const sha = typeof input.sha === 'string' ? input.sha.trim().toLowerCase() : '';
    if (!/^[a-f\d]{7,40}$/.test(sha)) throw new Error('请输入 7 至 40 位十六进制提交 SHA。');
    return { kind: 'review', mode: 'commit', url: repository, branch: normalizeBranch(input.branch), sha };
  }
  return { kind: input.kind, url: repository, branch: normalizeBranch(input.branch) };
}

async function gitLabGet(config: Credentials, endpoint: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(15000);
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/v4/${endpoint}`, {
      headers: { 'PRIVATE-TOKEN': config.token }, redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout
    });
  } catch { throw new Error('无法连接 GitLab API，请核对实例地址和网络。'); }
  if ([401, 403].includes(response.status)) throw new Error('GitLab 拒绝访问，请检查令牌的权限和有效期。');
  if (response.status === 404) throw new Error('GitLab 未找到目标，请检查仓库、MR 或分支及读取权限。');
  if (!response.ok) throw new Error(`GitLab 请求失败（HTTP ${response.status}）。`);
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('GitLab 返回的数据格式无效。');
  return data;
}

export interface PinnedGitLabTarget { url: string; cloneUrl: string; title: string; baseSha: string; headSha: string; iid?: string }

export async function resolveGitLabTarget(input: CodeScanInput, config: Credentials, signal?: AbortSignal): Promise<PinnedGitLabTarget> {
  const base = new URL(config.baseUrl);
  const url = new URL(input.url);
  const prefix = base.pathname.replace(/\/$/, '') + '/';
  if (url.origin !== base.origin || !url.pathname.startsWith(prefix)) throw new Error('目标必须属于已配置的 GitLab 实例。');
  const targetPath = url.pathname.slice(prefix.length);
  const mr = input.kind === 'review' && input.mode === 'mr' ? mrPath.exec(targetPath) : null;
  const project = mr?.[1] || targetPath;
  const lower = project.toLowerCase();
  if (!config.allowTokenProjects && !config.projects.some(rule => rule.endsWith('/*') ? lower.startsWith(rule.slice(0, -1)) : lower === rule)) {
    throw new Error('目标仓库不在 GitLab 设置的项目范围内。');
  }
  const endpoint = `projects/${encodeURIComponent(project)}`;
  const repository = `${config.baseUrl}/${project}`;
  const cloneUrl = `${repository}.git`;
  const read = (route: string) => gitLabGet(config, route, signal);
  if (input.kind === 'review' && input.mode === 'mr') {
    const iid = mr![2];
    const data = await read(`${endpoint}/merge_requests/${iid}`);
    const refs = data.diff_refs as { base_sha?: string; head_sha?: string } | undefined;
    const baseSha = refs?.base_sha;
    const headSha = refs?.head_sha;
    if (typeof baseSha !== 'string' || typeof headSha !== 'string' || !shaPattern.test(baseSha) || !shaPattern.test(headSha)) {
      throw new Error('GitLab 尚未准备好该 MR 的差异，请稍后重试。');
    }
    return { url: input.url, cloneUrl, title: title(data.title, `MR !${iid}`), baseSha: baseSha.toLowerCase(), headSha: headSha.toLowerCase(), iid };
  }
  const branch = await read(`${endpoint}/repository/branches/${encodeURIComponent(input.branch)}`);
  const tip = (branch.commit as { id?: string } | undefined)?.id;
  if (branch.name !== input.branch || typeof tip !== 'string' || !shaPattern.test(tip)) throw new Error('GitLab 返回的分支提交信息不完整。');
  const tipSha = tip.toLowerCase();
  if (input.kind !== 'review') return { url: repository, cloneUrl, title: input.branch, baseSha: '', headSha: tipSha };
  const data = await read(`${endpoint}/repository/commits/${input.sha}?stats=false`);
  if (typeof data.id !== 'string' || !shaPattern.test(data.id) || !data.id.toLowerCase().startsWith(input.sha) ||
      !Array.isArray(data.parent_ids) || data.parent_ids.some(parent => typeof parent !== 'string' || !shaPattern.test(parent))) {
    throw new Error('GitLab 返回的提交信息不完整。');
  }
  const headSha = data.id.toLowerCase();
  if (headSha !== tipSha) {
    const common = await read(`${endpoint}/repository/merge_base?refs%5B%5D=${headSha}&refs%5B%5D=${tipSha}`);
    if (common.id !== headSha) throw new Error(`提交 ${input.sha} 不在分支 ${input.branch} 的历史中。`);
  }
  return { url: `${repository}/-/commit/${headSha}`, cloneUrl, title: title(data.title, headSha.slice(0, 8)),
    baseSha: data.parent_ids[0]?.toLowerCase() || '', headSha };
}

function title(value: unknown, fallback: string) { return (typeof value === 'string' ? value : fallback).slice(0, 255); }
