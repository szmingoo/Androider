import type { ModelConfig } from './types';

export const modelProviders = {
  local: { name: '本地部署（LM Studio / Ollama / vLLM）', baseUrl: 'http://localhost:1234/v1', model: 'minicpm-v-4.6' },
  openai: { name: 'OpenAI / GPT', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  qwen: { name: 'Qwen / 通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-plus' },
  glm: { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v-flash' },
  bailian: { name: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-plus' },
  doubao: { name: '火山引擎 / 豆包', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-2-1-pro-260915' },
  custom: { name: '其他 OpenAI 兼容服务', baseUrl: '', model: '' }
} as const;

export type ModelProvider = keyof typeof modelProviders;
export type WorkspaceModel = ModelConfig & { provider: ModelProvider; legacyFamily?: string };
export type ModelKind = 'text' | 'vision';
export const modelKindLabels = { text: '文本模型', vision: '多模态模型' } as const;
export const emptyTextModel: WorkspaceModel = { provider: 'local', baseUrl: modelProviders.local.baseUrl, model: '', apiKey: '' };

export interface LmStudioStartResult {
  models: string[];
  instanceId?: string;
}

export function isLocalLmStudioTarget({ provider, baseUrl }: WorkspaceModel) {
  if (provider !== 'local' || !URL.canParse(baseUrl)) return false;
  const url = new URL(baseUrl);
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && /^\/(?:v1(?:\/chat\/completions)?\/?)?$/.test(url.pathname);
}

export function inferModelProvider(baseUrl: string): ModelProvider {
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : '';
  if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return 'local';
  if (host === 'api.openai.com') return 'openai';
  if (host === 'api.deepseek.com') return 'deepseek';
  if (host === 'open.bigmodel.cn' || host === 'api.z.ai') return 'glm';
  if (host.endsWith('.aliyuncs.com') || host.endsWith('.maas.aliyuncs.com')) return 'bailian';
  if (host.endsWith('.volces.com')) return 'doubao';
  return 'custom';
}

export function usesMiniCpmAdapter({ model, legacyFamily }: WorkspaceModel) {
  return legacyFamily === 'minicpm-v' || /mini[-_]?cpm/i.test(model);
}

// A missing family selects Midscene's generic vision adapter.
export function midsceneModelFamily(config: WorkspaceModel) {
  if (usesMiniCpmAdapter(config)) return 'qwen3-vl'; // The MiniCPM adapter emits this format for Midscene.
  const { provider, legacyFamily } = config;
  const id = config.model.toLowerCase().replace(/_/g, '-');
  if (legacyFamily) return legacyFamily;
  if (/qwen[-.]?2[.-]5[-.]?vl/.test(id)) return 'qwen2.5-vl';
  if (/qwen[-.]?3[.-]5/.test(id)) return 'qwen3.5';
  if (/qwen[-.]?3[.-]6/.test(id)) return 'qwen3.6';
  if (/qwen[-.]?3[-.]?vl/.test(id)) return 'qwen3-vl';
  if (/qwen[-.]?4/.test(id)) return 'qwen4';
  if (/doubao[-.]vision/.test(id)) return 'doubao-vision';
  if (/doubao.*ui[-.]?tars/.test(id)) return 'vlm-ui-tars-doubao-1.5';
  if (/ui[-.]?tars/.test(id)) return 'vlm-ui-tars';
  if (/doubao[-.]seed/.test(id) || (provider === 'doubao' && id.startsWith('ep-'))) return 'doubao-seed';
  if (/auto[-.]?glm/.test(id)) return 'auto-glm';
  if (/glm[-.]?v|glm[-.]?\d+(?:\.\d+)?v(?:[-.]|$)/.test(id)) return 'glm-v';
  if (/deepseek/.test(id)) return 'deepseek';
  if (/gemini/.test(id)) return 'gemini';
  if (/gpt[-.]?6/.test(id)) return 'gpt-6';
  if (/gpt[-.]?5/.test(id)) return 'gpt-5';
  return undefined;
}
