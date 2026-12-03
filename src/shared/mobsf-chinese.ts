import type { SecurityFinding } from './types';

const translations: [RegExp, string, string][] = [
  [/debuggable|debug certificate|debug signed|signed with.{0,20}debug/i, '检测到调试配置或调试签名', '检查发布包是否仍开启调试或使用调试证书签名。'],
  [/janus|v1 signature|signature scheme v1/i, '检测到 APK v1 签名相关风险', '检查签名方案及 Android 版本适用范围。'],
  [/exported|not protected|shared with other apps/i, '应用组件可能对其他应用开放', '核对组件的导出设置、权限及是否确有对外调用需求。'],
  [/allowBackup|application data can be backed up|backup enabled/i, '应用数据允许备份', '核对允许备份的数据范围和 Android 备份规则。'],
  [/cleartext|clear.text|unencrypted http|insecure http/i, '检测到明文网络通信配置', '检查网络安全配置和相关接口是否要求 HTTPS。'],
  [/certificate pinning|trust manager|trusts all|allows all certificates|ssl|tls|x\.509/i, '检测到证书或 TLS 配置问题', '检查证书验证、信任范围及 TLS 配置。'],
  [/obsolete|vulnerable android version|minSdkVersion|targetSdkVersion|old android|older android/i, 'Android SDK 版本配置需要复核', '核对最低或目标 Android 版本及相关安全行为。'],
  [/world.readable|world.writable|external storage|shared storage/i, '数据可能存放在共享位置', '核对存储位置和文件访问权限，确认敏感数据的保护范围。'],
  [/webview|java.?script interface/i, '检测到 WebView 安全相关配置', '核对网页来源、脚本权限及原生接口暴露范围。'],
  [/AES|\bDES\b|cryptograph|\bECB\b|\bRSA\b|\bMD5\b|SHA-?1/i, '检测到加密、哈希或密码学相关用法', '核对算法、模式、密钥管理及具体用途。'],
  [/random number|insecure random/i, '检测到随机数生成相关用法', '确认用于安全场景的随机值是否由合适的生成器提供。'],
  [/log(?:ging|ged|s?)\b/i, '检测到日志输出相关代码', '检查发布包的日志是否会记录敏感信息。'],
  [/sql injection|raw sql|rawquery/i, '检测到 SQL 查询相关风险', '检查 SQL 查询参数及数据来源。'],
  [/root detection|rooted device|root check/i, '检测到设备 Root 检查', '核对相关检查是否符合应用的设备策略。'],
  [/stack canary|fortify|relro|rpath|position.independent|nx bit|stack protection/i, '检测到原生库编译保护相关配置', '结合原生库名称和扫描证据核对编译保护选项。'],
  [/signature|certificate|signed apk/i, 'APK 签名和证书检查', '核对 APK 使用的签名方案和证书信息。']
];

export function chineseMobSF(item: SecurityFinding) {
  const englishTitle = !/\p{Script=Han}/u.test(item.title) && /[a-z]/i.test(item.title);
  const englishDetail = /[a-z]{3,}\s+[a-z]{2,}/i.test(item.description);
  if (!englishTitle && !englishDetail) return;
  const translation = translations.find(([pattern]) => pattern.test(item.title + '\n' + item.description));
  const summary = translation?.[2] || {
    '敏感权限': '应用申请了此 Android 权限。请结合业务和原始扫描说明核对其用途。',
    'Firebase 配置': 'MobSF 对相关 Firebase 配置进行了检查。请结合下方位置与原文确认。'
  }[item.category] || `MobSF 在「${item.category}」类别中记录了此项。请结合位置、证据和下方原文确认具体含义。`;
  return { title: englishTitle ? translation?.[1] || item.category + '检查项' : item.title, summary };
}
