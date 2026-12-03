import fs from 'node:fs';
import { safeStorage } from 'electron';

/** Keep the original encrypted file recoverable without logging any secrets. */
export function decryptCredential(value: unknown, file: string, label: string): { value: string; warning?: string } {
  if (!value) return { value: '' };
  try {
    if (typeof value !== 'string') throw new Error('Invalid encrypted value');
    return { value: safeStorage.decryptString(Buffer.from(value, 'base64')) };
  } catch {
    let backedUp = false;
    try { fs.copyFileSync(file, file + '.encrypted-backup', fs.constants.COPYFILE_EXCL); backedUp = true; }
    catch { backedUp = fs.existsSync(file + '.encrypted-backup'); }
    return { value: '', warning: `${label}无法在当前 Windows 环境解密，请在配置页面重新填写并保存。${backedUp ? '原加密配置已备份，' : ''}测试用例和报告已保留。` };
  }
}
