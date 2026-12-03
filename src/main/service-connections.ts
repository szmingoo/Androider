import type { SecurityConfiguration } from './security-config';
import type { FigmaConfiguration } from './figma-config';
import type { SecurityScanner } from './security';
import type { ServiceConnectionsStatus, ServiceConnectionStatus } from '../shared/types';
import { figmaFrame, figmaPng } from './figma';

type Dependencies = {
  security: SecurityConfiguration;
  figma: FigmaConfiguration;
  scanner: SecurityScanner;
  verify?: { mobsf(config: { baseUrl: string; apiKey: string }): Promise<void>; figma(token: string, link: string): Promise<void> };
};

/**
 * Verify the connection settings that are already loaded from Androider-data.
 * No connection secret is copied into PostgreSQL: moving or updating the
 * portable app only requires keeping its Androider-data folder.
 */
export class ServiceConnections {
  status: ServiceConnectionsStatus = {};
  constructor(private deps: Dependencies) {}

  private message(error: unknown, secret: string) {
    return String((error as Error)?.message || error).split(secret).join('***').slice(0, 300);
  }

  async sync(): Promise<ServiceConnectionsStatus> {
    const [mobsf, figma] = await Promise.all([this.verifyMobsf(), this.verifyFigma()]);
    this.status = { mobsf, figma };
    return this.status;
  }

  /** Best-effort status refresh after a local setting is saved. */
  async refreshQuietly() {
    try { await this.sync(); } catch { /* The saved local configuration remains usable. */ }
  }

  private async verifyMobsf(): Promise<ServiceConnectionStatus> {
    const config = this.deps.security.value;
    if (!config.apiKey) return { configured: false, connected: false };
    try {
      if (this.deps.verify) await this.deps.verify.mobsf(config); else await this.deps.scanner.test(config);
      return { configured: true, connected: true, message: 'MobSF 已自动连接' };
    } catch (error) { return { configured: true, connected: false, message: `MobSF 暂未连接：${this.message(error, config.apiKey)}` }; }
  }

  private async verifyFigma(): Promise<ServiceConnectionStatus> {
    const { token, verificationLink } = this.deps.figma;
    if (!token) return { configured: false, connected: false };
    if (!verificationLink) return { configured: true, connected: false, message: 'Figma 令牌已配置，但缺少验证画板链接，请补充后测试连接。' };
    try {
      if (this.deps.verify) await this.deps.verify.figma(token, verificationLink);
      else await figmaPng(figmaFrame(verificationLink), token, AbortSignal.timeout(12000));
      return { configured: true, connected: true, message: 'Figma 已自动连接' };
    } catch (error) { return { configured: true, connected: false, message: `Figma 暂未连接：${this.message(error, token)}` }; }
  }
}
