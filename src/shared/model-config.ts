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
// 厂商字段不再由 UI 存储；仅保留类型供地址推断使用。模型行为完全由 baseUrl / model 自动推断。
export type WorkspaceModel = ModelConfig & { legacyFamily?: string };
export type ModelKind = 'text' | 'vision';
export const modelKindLabels = { text: '文本模型', vision: '多模态模型' } as const;
export const emptyTextModel: WorkspaceModel = { baseUrl: modelProviders.local.baseUrl, model: '', apiKey: '' };

export interface LmStudioDeployResult {
  baseUrl: string;
  model: string;
  apiKey: string;
  port: number;
}

export interface LmStudioDeployProgress {
  kind: ModelKind;
  message: string;
  state: 'running' | 'done' | 'error';
}

export interface LmStudioStopResult {
  model: string;
  stopped: boolean;
  message: string;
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

// 判断模型服务地址是否指向本地/内网部署（LM Studio、Ollama、vLLM 或局域网机器）。
// 仅用于决定"是否先尝试 LM Studio 专用列表接口"；无论如何最终都会回退到通用 /models。
export function isLocalModelUrl(baseUrl: string): boolean {
  if (!URL.canParse(baseUrl)) return false;
  const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (['localhost', '0.0.0.0', '::1', 'host.docker.internal'].includes(host)) return true;
  if (/^127\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const private172 = host.match(/^172\.(\d+)\./);
  if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return true;
  return false;
}

export function usesMiniCpmAdapter({ model, legacyFamily }: WorkspaceModel) {
  return legacyFamily === 'minicpm-v' || /mini[-_]?cpm/i.test(model);
}

// Midscene has no dedicated gemma adapter but requires a non-empty family on Android.
// Borrow glm-v (bbox xy normalized by 1000), then drop GLM-only request params in worker.
export function usesGemmaVisionAdapter({ model }: WorkspaceModel) {
  return /gemma/i.test(model);
}

// A missing family selects Midscene's generic vision adapter.
export function midsceneModelFamily(config: WorkspaceModel) {
  if (usesMiniCpmAdapter(config)) return 'qwen3-vl'; // The MiniCPM adapter emits this format for Midscene.
  if (usesGemmaVisionAdapter(config)) return 'glm-v'; // Borrow glm-v so locate works; GLM-only params are disabled in worker.
  const { legacyFamily } = config;
  const id = config.model.toLowerCase().replace(/_/g, '-');
  const host = URL.canParse(config.baseUrl) ? new URL(config.baseUrl).hostname.toLowerCase() : '';
  // 豆包的推理接入点 ID 以 ep- 开头，无法只靠地址判断；模型名命中 doubao/ep- 时也能正确推断。
  const provider: ModelProvider = /^(ep-|doubao)|doubao/i.test(id) ? 'doubao' : inferModelProvider(config.baseUrl);
  if (legacyFamily) return legacyFamily;
  if (/qwen[-.]?2[.-]5[-.]?vl/.test(id)) return 'qwen2.5-vl';
  if (/qwen[-.]?3[.-]5/.test(id)) return 'qwen3.5';
  if (/qwen[-.]?3[.-]6/.test(id)) return 'qwen3.6';
  if (/qwen[-.]?3[-.]?vl/.test(id)) return 'qwen3-vl';
  if (/qwen[-.]?3(?:[-.]|$)/.test(id)) return 'qwen3';
  if (/qwen[-.]?4/.test(id)) return 'qwen4';
  if (/doubao[-.]vision/.test(id)) return 'doubao-vision';
  // 豆包 UI-Tars：带 1.5 的走专用族，其余（含仅写 doubao-ui-tars 的）走基础豆包族。
  if (/doubao/.test(id) && /ui[-.]?tars/.test(id)) return /1[-.]?5/.test(id) ? 'vlm-ui-tars-doubao-1.5' : 'vlm-ui-tars-doubao';
  if (/ui[-.]?tars/.test(id)) return 'vlm-ui-tars';
  if (/doubao[-.]seed/.test(id) || (provider === 'doubao' && id.startsWith('ep-'))) return 'doubao-seed';
  if (/auto[-.]?glm[-.]?multilingual/.test(id)) return 'auto-glm-multilingual';
  if (/auto[-.]?glm/.test(id)) return 'auto-glm';
  if (/glm[-.]?v|glm[-.]?\d+(?:\.\d+)?v(?:[-.]|$)/.test(id)) return 'glm-v';
  // Kimi（月之暗面）：k3 系列单独走 kimi3，其余 kimi / moonshot 走 kimi。
  if (/kimi3|kimi[-.]?k3|(?:^|[-.])k3(?:[-.]|$)/.test(id)) return 'kimi3';
  if (/kimi|moonshot/.test(id) || host.includes('moonshot')) return 'kimi';
  // 腾讯混元
  if (/hunyuan|(?:^|[-.])hy[-.]?(?:vision|turbo|t1|large|standard)/.test(id) || host.includes('hunyuan')) return 'tencent-hy';
  // 蚂蚁百灵
  if (/ant[-.]?ling|(?:^|[-.])ling[-.]?(?:vl|lite|plus|flash|pro|turbo)/.test(id) || host.includes('ant-ling')) return 'ant-ling';
  // 小米 MiMo
  if (/xiaomi|mimo/.test(id) || host.includes('xiaomi')) return 'xiaomi-mimo';
  // 阶跃星辰 Step
  if (/(?:^|[-.])step[-.]?(?:1v|\d)|stepfun/.test(id) || host.includes('stepfun')) return 'step';
  // jev
  if (/(?:^|[-.])jev(?:[-.]|$)/.test(id)) return 'jev';
  if (/deepseek/.test(id)) return 'deepseek';
  if (/gemini/.test(id)) return 'gemini';
  if (/gpt[-.]?6/.test(id)) return 'gpt-6';
  if (/gpt[-.]?5/.test(id)) return 'gpt-5';
  return undefined;
}
