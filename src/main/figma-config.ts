import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { decryptCredential } from './credentials';
import { atomicWrite } from './atomic-write';
import type { FigmaConnection } from '../shared/types';
import { figmaFrame, validateFigmaToken } from './figma';

function normalizeVerificationLink(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return figmaFrame(value).link;
}

export class FigmaConfiguration {
  private file: string;
  private encryptedToken = '';
  token = '';
  verificationLink = '';
  private warning?: string;
  constructor(directory: string) {
    this.file = path.join(directory, 'figma.json');
    if (!fs.existsSync(this.file)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const result = decryptCredential(saved.encryptedToken, this.file, 'Figma 访问令牌');
      this.token = result.value;
      this.encryptedToken = typeof saved.encryptedToken === 'string' ? saved.encryptedToken : '';
      try { this.verificationLink = normalizeVerificationLink(saved.verificationLink); } catch { /* Ignore a stale link, keep the saved token. */ }
      this.warning = result.warning;
    } catch { this.warning = 'Figma 配置文件读取失败，请重新填写令牌。'; }
  }
  state(includeToken = false): FigmaConnection {
    return { configured: Boolean(this.token), warning: this.warning, verificationLink: this.verificationLink, ...(includeToken ? { token: this.token } : {}) };
  }
  save(value: string, verificationLink?: string) {
    const token = validateFigmaToken(value);
    const link = verificationLink === undefined ? this.verificationLink : normalizeVerificationLink(verificationLink);
    if (token && !safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存令牌。');
    const encryptedToken = token ? safeStorage.encryptString(token).toString('base64') : '';
    atomicWrite(this.file, JSON.stringify({ encryptedToken, verificationLink: link }));
    this.encryptedToken = encryptedToken;
    this.token = token;
    this.verificationLink = link;
    this.warning = undefined;
    return this.state(true);
  }
  /** Keep the verification frame link after a successful test, even when the token is not saved yet. */
  saveVerificationLink(value: string) {
    const link = normalizeVerificationLink(value);
    atomicWrite(this.file, JSON.stringify({ encryptedToken: this.encryptedToken, verificationLink: link }));
    this.verificationLink = link;
    return this.state(true);
  }
}
