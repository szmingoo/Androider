import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import { Client } from 'minio';
import { atomicWrite } from './atomic-write';
import { decryptCredential } from './credentials';
import type { MinioConfig, MinioState } from '../shared/regression';

const empty: MinioConfig = { endpoint: '', bucket: 'androider', prefix: 'regression', accessKey: '', secretKey: '' };
export const maxRegressionYamlBytes = 1024 * 1024;

export function validateMinioConfig(value: MinioConfig) {
  if (!value || Object.keys(empty).some(key => typeof value[key as keyof MinioConfig] !== 'string')) throw new Error('MinIO 连接配置格式无效。');
  let url: URL;
  try { url = new URL(value.endpoint.trim()); }
  catch { throw new Error('请填写完整的 MinIO S3 服务地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('MinIO 地址应为 HTTP(S) S3 服务地址，例如 https://minio.example.com:9000。');
  }
  const bucket = value.bucket.trim();
  const prefix = value.prefix.trim().replace(/^\/+|\/+$/g, '');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')) throw new Error('存储桶名称无效。');
  if (prefix.length > 256 || prefix.split('/').some(part => part === '.' || part === '..' || /[\x00-\x1f\\]/.test(part))) throw new Error('对象前缀无效。');
  const accessKey = value.accessKey.trim();
  const secretKey = value.secretKey.trim();
  if (!accessKey || !secretKey || accessKey.length > 256 || secretKey.length > 1024 || /[\r\n]/.test(accessKey + secretKey)) throw new Error('请填写有效的 Access Key 和 Secret Key。');
  return { endpoint: url.origin, bucket, prefix, accessKey, secretKey };
}

export class MinioConfiguration {
  private file: string;
  private config = { ...empty };
  private warning?: string;

  constructor(directory: string) {
    this.file = path.join(directory, 'minio.json');
    try {
      const { encryptedSecret, ...config } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const credential = decryptCredential(encryptedSecret, this.file, 'MinIO Secret Key');
      this.config = credential.value ? validateMinioConfig({ ...config, secretKey: credential.value }) : { ...empty, ...config, secretKey: '' };
      this.warning = credential.warning;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warning = '无法读取 MinIO 连接配置，请重新填写。';
    }
  }

  state(includeSecret = false): MinioState {
    return { config: { ...this.config, secretKey: includeSecret ? this.config.secretKey : '' }, hasSecret: !!this.config.secretKey, warning: this.warning };
  }

  current() { return { ...this.config }; }

  resolve(input: MinioConfig) {
    let sameTarget = false;
    try { sameTarget = new URL(input.endpoint).origin === this.config.endpoint && input.accessKey.trim() === this.config.accessKey; } catch { /* Validation below reports the invalid address. */ }
    return validateMinioConfig({ ...input, secretKey: input?.secretKey || (sameTarget ? this.config.secretKey : '') });
  }

  save(input: MinioConfig, includeSecret = false) {
    const config = this.resolve(input);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存 MinIO 密钥。');
    const { secretKey, ...visible } = config;
    const encryptedSecret = safeStorage.encryptString(secretKey).toString('base64');
    atomicWrite(this.file, JSON.stringify({ ...visible, encryptedSecret }));
    this.config = config;
    this.warning = undefined;
    return this.state(includeSecret);
  }
}

export function minioStorage(input: MinioConfig) {
  const config = validateMinioConfig(input);
  const url = new URL(config.endpoint);
  const protocol = url.protocol === 'https:' ? https : http;
  const client = new Client({
    endPoint: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : undefined,
    useSSL: url.protocol === 'https:',
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    pathStyle: true,
    transport: {
      request: ((options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
        const request = protocol.request(options, callback);
        request.setTimeout(12000, () => request.destroy(new Error('MinIO 请求超时。')));
        return request;
      }) as typeof http.request
    },
    retryOptions: { maximumDelayMs: 1500 }
  });
  return {
    config,
    async ensureBucket() {
      if (await client.bucketExists(config.bucket)) return;
      try { await client.makeBucket(config.bucket, 'us-east-1'); }
      catch (error) {
        if ((error as { code?: string }).code !== 'BucketAlreadyOwnedByYou') throw error;
      }
    },
    async upload(key: string, yaml: string) {
      const data = Buffer.from(yaml);
      await client.putObject(config.bucket, key, data, data.length, { 'Content-Type': 'application/yaml; charset=utf-8' });
    },
    async download(key: string) {
      const stream = await client.getObject(config.bucket, key);
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > maxRegressionYamlBytes) throw new Error('MinIO 中的 YAML 文件超过 1 MB。');
        chunks.push(data);
      }
      return Buffer.concat(chunks).toString('utf8');
    },
    async probe() {
      const key = [config.prefix, '.connection-test', randomUUID()].filter(Boolean).join('/');
      const sample = Buffer.from('androider');
      await client.putObject(config.bucket, key, sample);
      try {
        const data = await client.getObject(config.bucket, key);
        const chunks: Buffer[] = [];
        for await (const chunk of data) chunks.push(Buffer.from(chunk));
        if (!Buffer.concat(chunks).equals(sample)) throw new Error('MinIO 读写验证返回了意外内容。');
      } finally {
        await client.removeObject(config.bucket, key).catch(() => undefined);
      }
    }
  };
}
