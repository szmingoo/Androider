import type { SecurityFinding } from './types';

// MobSF 的原始描述是英文，规则标识（如 app_is_debuggable）对使用者也没有可读性。
// 这里把常见发现项翻译成可直接阅读的中文，证据按类别加说明，规则标识映射为中文解释。
type Translation = {
  pattern: RegExp;
  title: string;
  summary: string;
  original: string;
  evidenceLabel?: string;
};

const translations: Translation[] = [
  {
    pattern: /app\s*is\s*debuggable|debugging was enabled|debug enabled for app|debuggable\s*=\s*true/i,
    title: '应用已开启调试模式',
    summary: '发布包仍开启 android:debuggable=true，会显著降低被调试、被挂钩和提取运行时数据的门槛。请在正式构建中关闭调试，并确认未使用调试证书签名。',
    original: '应用启用了调试功能，逆向人员因此可以更容易地附加调试器，进而导出堆栈跟踪并访问调试辅助类。'
  },
  {
    pattern: /domain config is insecurely configured|permit clear text traffic to these domains/i,
    title: '域名配置允许明文通信',
    summary: '网络安全配置把指定域名列为明文可信范围，这些域名不会被强制升级为 HTTPS。请确认是否仅用于开发调试，并在发布配置中移除或改为 HTTPS。',
    original: '网络安全配置不安全：允许对作用域内的以下域名使用明文 HTTP 通信。',
    evidenceLabel: '允许明文通信的域名'
  },
  {
    pattern: /clear text traffic is enabled|usescleartexttraffic|intends to use cleartext|permit clear text traffic/i,
    title: '检测到明文网络通信配置',
    summary: '应用或网络安全配置允许明文 HTTP/FTP 等通信，传输内容可能被窃听或篡改。请检查所有接口是否强制 HTTPS，并移除不必要的明文域名例外。',
    original: '应用声明允许明文网络流量，例如明文 HTTP、FTP、DownloadManager 和 MediaPlayer。targetApi 为 27 或更低时该值默认为“true”，28 或更高时默认为“false”。明文通信缺乏机密性、真实性和防篡改保护，网络攻击者可以窃听传输数据，并在不被发现的情况下修改数据。',
    evidenceLabel: '允许明文通信的域名'
  },
  {
    pattern: /vulnerable unpatched android version|older version of android|unfixed vulnerabilities|minSdkVersion|targetSdkVersion/i,
    title: 'Android 最低版本存在安全风险',
    summary: '应用允许安装在已停止安全更新的旧 Android 版本上，扩大了已知漏洞的攻击面。请结合用户设备覆盖率，提高最低支持版本。',
    original: '该应用可安装在存在多个未修复漏洞的旧版 Android 上，这些设备无法再获得 Google 的安全更新。建议最低支持 Android 10（API 29）或更高版本，以获得合理的安全更新。'
  },
  {
    pattern: /janus|v1 signature scheme|signature scheme v1|signed with v1/i,
    title: 'APK 仅使用 v1 签名方案',
    summary: '仅使用 v1 签名的应用在特定 Android 版本上可能受到 Janus 签名绕过攻击。请确认正式包同时启用 v2/v3 签名方案。',
    original: '应用仅使用 v1 签名方案时，在 Android 5.0–8.0 上容易受到 Janus 漏洞攻击。'
  },
  {
    pattern: /allowBackup|application data can be backed up|backup enabled/i,
    title: '应用数据允许备份',
    summary: '允许备份可能让敏感数据通过系统备份被导出到外部设备。请核对允许备份的数据范围，必要时关闭或配置排除规则。',
    original: '应用允许 Android 备份其数据，备份内容可能经 adb 或云端被导出。请确认敏感数据未被包含在备份中。'
  },
  {
    pattern: /exported|not protected|shared with other apps/i,
    title: '应用组件可能对其他应用开放',
    summary: '被导出的组件可能被其他应用调用。请核对组件的导出设置、权限保护及是否确有对外调用需求。',
    original: 'MobSF 发现该组件可被其他应用访问。若没有明确的对外调用需求，应将其设为非导出，或增加权限校验。'
  },
  {
    pattern: /network security configuration|networkSecurityConfig/i,
    title: '应用声明了网络安全配置',
    summary: '网络安全配置本身是安全能力，但需检查其中是否为特定域名开放明文通信或放宽证书校验。',
    original: '网络安全配置功能允许应用通过声明式配置文件自定义网络安全设置，无需修改代码。这些设置可针对特定域名或应用进行配置。',
    evidenceLabel: '配置作用域'
  },
  {
    pattern: /base config is configured to disallow clear text|disallow clear text traffic to all domains/i,
    title: '默认禁止明文通信',
    summary: '这是安全配置：基础配置已默认禁止对所有域名使用明文 HTTP。仍需注意是否存在单独的域名例外。',
    original: '基础配置已禁止对所有域名使用明文通信。',
    evidenceLabel: '配置作用域'
  },
  {
    pattern: /signed with a code signing certificate|signed application|certificate found/i,
    title: 'APK 已签名',
    summary: '应用存在代码签名证书。请核对证书归属、有效期和签名方案强度。',
    original: '应用已使用代码签名证书签名。'
  },
  {
    pattern: /certificate pinning|trust manager|trusts all|allows all certificates|ssl|tls|x\.509/i,
    title: '证书或 TLS 配置需要复核',
    summary: '请检查证书验证逻辑、信任范围及 TLS 配置，避免接受任意证书导致中间人攻击。',
    original: 'MobSF 检测到与证书校验或 TLS 相关的配置，可能影响 HTTPS 连接的信任范围。'
  },
  {
    pattern: /world.readable|world.writable|external storage|shared storage/i,
    title: '数据可能存放在共享位置',
    summary: '请核对存储位置和文件访问权限，确认敏感数据不会被其他应用读取。',
    original: '相关文件可能位于共享存储或具有宽松的访问权限，其他应用有机会读取或修改这些数据。'
  },
  {
    pattern: /webview|java.?script interface/i,
    title: '检测到 WebView 安全相关配置',
    summary: '请核对网页来源、脚本权限及原生接口暴露范围，避免不可信网页调用本地能力。',
    original: 'MobSF 检测到 WebView 或 JavaScript 接口相关配置，需结合加载的网页来源确认风险。'
  },
  {
    pattern: /AES|\bDES\b|cryptograph|\bECB\b|\bRSA\b|\bMD5\b|SHA-?1/i,
    title: '检测到加密或哈希用法',
    summary: '请核对算法、模式、密钥管理及具体用途，确认没有使用已不安全的算法或固定密钥。',
    original: 'MobSF 在代码中匹配到加密、哈希或密码学相关用法，需结合实现判断是否安全。'
  },
  {
    pattern: /random number|insecure random/i,
    title: '检测到随机数生成相关用法',
    summary: '用于安全场景的随机值应由安全随机数生成器提供，避免使用可预测的随机源。',
    original: 'MobSF 检测到随机数生成相关代码，需确认其是否用于安全敏感场景。'
  },
  {
    pattern: /log(?:ging|ged|s?)\b/i,
    title: '检测到日志输出相关代码',
    summary: '请检查发布包的日志是否可能输出账号、令牌或其他敏感信息。',
    original: 'MobSF 在代码中匹配到日志输出相关用法。'
  },
  {
    pattern: /sql injection|raw sql|rawquery/i,
    title: '检测到 SQL 查询相关风险',
    summary: '请检查 SQL 查询是否使用参数绑定，避免拼接不可信输入。',
    original: 'MobSF 检测到直接执行 SQL 查询的代码，需确认查询参数来源与拼接方式。'
  },
  {
    pattern: /root detection|rooted device|root check/i,
    title: '检测到设备 Root 检查',
    summary: '请核对相关检查是否符合应用的设备策略，以及被绕过后的处理逻辑。',
    original: 'MobSF 检测到用于识别设备是否已 Root 的代码。'
  },
  {
    pattern: /stack canary|fortify|relro|rpath|position.independent|nx bit|stack protection/i,
    title: '原生库编译保护需要复核',
    summary: '请结合原生库名称与编译配置，核对栈保护、RELRO、NX 等加固选项。',
    original: 'MobSF 检查了原生库的编译保护选项，发现可能存在缺失或配置不当。'
  }
];

// MobSF 的 rule 字段是内部标识，直接展示没有意义。
const ruleNames: Record<string, string> = {
  app_is_debuggable: '应用启用了调试模式（android:debuggable=true）',
  clear_text_traffic: '应用允许明文网络通信（android:usesCleartextTraffic=true）',
  vulnerable_os_version: '最低支持版本指向存在已知漏洞的旧 Android 系统',
  has_network_security: '应用声明了网络安全配置文件，需查看其中的域名与明文例外',
  allow_backup: '应用数据允许系统备份',
  exported_component: '组件导出给其他应用',
  debug_certificate: '使用调试证书签名'
};

const categorySummaries: Record<string, string> = {
  'Manifest 配置': 'MobSF 在 AndroidManifest 中发现需要复核的配置。请结合下方说明和原始报告确认。',
  '网络安全配置': 'MobSF 检查了应用的网络安全配置。请重点查看允许的域名与明文通信范围。',
  '签名与证书': 'MobSF 检查了 APK 的签名方案与证书信息。',
  '代码安全': 'MobSF 在代码中匹配到相关特征，请结合文件位置和业务用途确认。',
  '敏感权限': '应用申请了此 Android 权限。请结合业务核对其用途。'
};

const unique = (lines: string[]) => [...new Set(lines.map(line => line.trim()).filter(Boolean))];

function chineseEvidence(item: SecurityFinding, rule?: Translation) {
  if (!item.evidence.length) return [];
  const label = rule?.evidenceLabel || (item.category === '网络安全配置' ? '配置作用域'
    : item.category === '代码安全' ? '相关文件与行号' : '位置与证据');
  return [`${label}：`, ...unique(item.evidence).map(line => `  · ${line}`)];
}

function chineseReferences(item: SecurityFinding) {
  return unique(item.references).map(ref => {
    if (ruleNames[ref]) return `MobSF 规则：${ruleNames[ref]}`;
    if (/^CWE-/i.test(ref)) return `CWE 参考：${ref}`;
    if (/OWASP/i.test(ref)) return `OWASP 参考：${ref}`;
    if (/MASVS/i.test(ref)) return `MASVS 参考：${ref}`;
    return `MobSF 标识：${ref}（可在原始报告中查阅）`;
  });
}

export function chineseMobSF(item: SecurityFinding) {
  const englishTitle = !/\p{Script=Han}/u.test(item.title) && /[a-z]/i.test(item.title);
  const englishDetail = /[a-z]{3,}\s+[a-z]{2,}/i.test(item.description);
  const rule = translations.find(({ pattern }) => pattern.test(`${item.title}\n${item.description}`));
  const evidence = chineseEvidence(item, rule);
  const references = chineseReferences(item);
  if (!englishTitle && !englishDetail && !rule && !references.length) return undefined;
  const summary = rule?.summary || categorySummaries[item.category] || `MobSF 在「${item.category}」类别中记录了此项。请结合下方说明确认。`;
  const rawOriginal = unique([item.title, item.description]).join('\n\n');
  return {
    title: englishTitle && rule ? rule.title : item.title,
    summary,
    // MobSF 原文以中文表达；无法匹配到已知模板时，用同一条中文概述代替。
    original: rule?.original || (englishDetail ? summary : item.description || summary),
    rawOriginal: englishTitle || englishDetail ? rawOriginal : '',
    evidence,
    references
  };
}
