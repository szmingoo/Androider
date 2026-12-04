export interface MinioConfig {
  endpoint: string;
  bucket: string;
  prefix: string;
  accessKey: string;
  secretKey: string;
}

export interface MinioState {
  config: MinioConfig;
  hasSecret: boolean;
  warning?: string;
}

export interface RegressionRun {
  id: string;
  deviceId: string;
  packageName?: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'passed' | 'failed' | 'cancelled';
  message: string;
  revision: string;
  steps: RegressionStep[];
  report?: boolean;
}

export interface RegressionStep {
  task: string;
  name: string;
  index: number;
  status: 'passed' | 'failed' | 'skipped';
  durationMs?: number;
  startedAt?: string;
  endedAt?: string;
}

export interface RegressionRecording {
  id: string;
  createdAt: string;
  recordingDevice: string;
  recordingPackage: string;
}

export interface RegressionRow {
  id: string;
  name: string;
  createdAt: string;
  recordingDevice: string;
  recordingPackage?: string;
  status: 'uploading' | 'ready' | 'failed';
  error?: string;
  revision?: string;
  runs: RegressionRun[];
}

export interface RegressionState {
  activeRecording?: RegressionRecording;
  rows: RegressionRow[];
}

export interface RegressionImage {
  image: string;
  width: number;
  height: number;
}

export interface RegressionFrame extends RegressionImage {
  actions: number;
}

export type RegressionInput =
  | { type: 'gesture'; start: [number, number]; end: [number, number]; duration: number }
  | { type: 'text'; value: string }
  | { type: 'key'; key: 'back' | 'home' | 'recent' | 'enter' | 'delete' };

export interface RegressionApi {
  minioState(includeSecret?: boolean): Promise<MinioState>;
  minioSave(config: MinioConfig): Promise<MinioState>;
  minioTest(config: MinioConfig): Promise<void>;
  minioDeploy(): Promise<MinioState>;
  regressionState(): Promise<RegressionState>;
  regressionRecord(deviceId: string, packageName: string): Promise<RegressionRecording>;
  regressionFrame(id: string): Promise<RegressionFrame>;
  regressionInput(id: string, input: RegressionInput): Promise<void>;
  regressionFinishRecording(id: string, name: string): Promise<void>;
  regressionCancelRecording(id: string): Promise<void>;
  regressionRetryUpload(id: string): Promise<void>;
  regressionDelete(id: string): Promise<void>;
  regressionRename(id: string, name: string): Promise<RegressionRow>;
  regressionYaml(id: string): Promise<{ yaml: string; revision: string }>;
  regressionSave(id: string, yaml: string, revision: string): Promise<RegressionRow>;
  regressionRun(id: string, deviceId: string, packageName: string): Promise<string>;
  regressionReplayFrame(id: string, runId: string): Promise<RegressionImage>;
  regressionStop(runId: string): Promise<void>;
  regressionReport(id: string, runId: string): Promise<void>;
  onRegression(callback: (state: RegressionState) => void): () => void;
}
