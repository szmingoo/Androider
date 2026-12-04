import type { Project, Settings, TestCase } from '../shared/types';
import { inferModelProvider, modelProviders, type WorkspaceModel } from '../shared/model-config';
import { MODEL_FAMILY_VALUES } from '@midscene/shared/env';

export const defaultSettings: Settings = {
  model: { provider: 'local', baseUrl: modelProviders.local.baseUrl, model: modelProviders.local.model, apiKey: '' },
  caseTimeout: 300, continueOnFailure: true, packageName: '', maxConcurrency: 4
};
export const emptyProject: Project = { name: '我的测试项目', requirementName: '', requirement: '', cases: [], nextCaseId: 1 };

export function validateCases(input: unknown, requireIds = true): TestCase[] {
  if (!Array.isArray(input) || input.length > 2000) throw new Error('用例必须是数组，且不能超过 2000 条。');
  const ids = new Set<number>();
  return input.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 条用例格式错误。`);
    const id = requireIds ? item.id : index + 1;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) throw new Error('用例编号必须是从 1 开始的正整数，且不能重复。');
    ids.add(id);
    const name = item.name === undefined ? `用例 ${id}` : typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 100) throw new Error(`用例 ${id} 的名称须为 1–100 个字符。`);
    if (typeof item.steps !== 'string' || typeof item.expected !== 'string') throw new Error(`用例 ${id} 必须包含操作步骤和预期结果。`);
    if (item.steps.length > 50000 || item.expected.length > 50000) throw new Error(`用例 ${id} 内容过长。`);
    return { id, name, steps: item.steps, expected: item.expected };
  });
}
export function validateProject(input: Project): Project {
  if (!input || typeof input.requirement !== 'string' || input.requirement.length > 500000) throw new Error('需求文档内容过长或格式不正确（最多 50 万字符）。');
  const cases = validateCases(input.cases);
  return { name: String(input.name || '我的测试项目').slice(0, 200), requirementName: String(input.requirementName || '').slice(0, 500), requirement: input.requirement, cases, nextCaseId: Math.max(Number.isSafeInteger(input.nextCaseId) ? input.nextCaseId : 1, ...cases.map(c => c.id + 1), 1), ...(input.revision !== undefined ? { revision: input.revision } : {}) };
}
export function endpoint(base: string, path: string) {
  if (typeof base !== 'string' || !URL.canParse(base.trim())) throw new Error('请输入有效的模型服务地址。');
  const url = new URL(base.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('模型地址须为 HTTP/HTTPS 地址，不能包含密码、查询参数或片段。');
  return url.toString().replace(/\/$/, '').replace(/\/chat\/completions$/, '') + path;
}
export function validateModelConfig(value: WorkspaceModel): WorkspaceModel {
  if (!value || typeof value !== 'object' || typeof value.baseUrl !== 'string') throw new Error('模型配置无效。');
  endpoint(value.baseUrl, '/models');
  const baseUrl = value.baseUrl.trim().replace(/\/$/, '').replace(/\/chat\/completions$/, '');
  const provider = Object.hasOwn(modelProviders, value.provider) ? value.provider : inferModelProvider(baseUrl);
  const acceptedFamilies = new Set<string>(['minicpm-v', ...MODEL_FAMILY_VALUES]);
  const legacyFamily = value.legacyFamily && acceptedFamilies.has(value.legacyFamily) ? value.legacyFamily : undefined;
  return { provider, baseUrl, model: String(value.model || '').trim(), apiKey: String(value.apiKey || '').trim(), ...(legacyFamily ? { legacyFamily } : {}) };
}
export function validateSettings(input: Settings): Settings {
  if (!Number.isFinite(input.caseTimeout) || input.caseTimeout < 30 || input.caseTimeout > 3600) throw new Error('单条用例超时须为 30–3600 秒。');
  if (input.packageName && !/^[a-zA-Z][\w]*(\.[\w]+)+$/.test(input.packageName)) throw new Error('应用包名格式不正确，例如 com.example.app；也可以留空。');
  if (!Number.isInteger(input.maxConcurrency) || input.maxConcurrency < 1 || input.maxConcurrency > 16) throw new Error('最大并发实例数须为 1–16。');
  const textModel = input.textModel === undefined ? undefined : validateModelConfig(input.textModel);
  return { model: validateModelConfig(input.model), ...(textModel?.model ? { textModel } : {}),
    caseTimeout: input.caseTimeout, continueOnFailure: Boolean(input.continueOnFailure), packageName: input.packageName.trim(), maxConcurrency: input.maxConcurrency };
}
export function parseGeneratedCases(content: string): TestCase[] {
  const clean = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try { parsed = JSON.parse(clean); } catch { throw new Error('模型没有返回合法 JSON，请调整提示词或更换模型后重试。原有用例已保留。'); }
  const cases = validateCases(Array.isArray(parsed) ? parsed : parsed.cases, false);
  if (!cases.length || cases.some(c => !c.steps.trim() || !c.expected.trim())) throw new Error('模型返回了空用例或缺少内容，请重试。');
  return cases;
}
export function redact(message: string, secrets: string[]) {
  let result = message;
  for (const secret of secrets) if (secret) result = result.split(secret).join('[已隐藏]');
  return result.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]');
}
