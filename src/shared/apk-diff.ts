export type ApkDiffInput = 'baseline' | 'target' | 'baselineMapping' | 'targetMapping';
export type ApkChangeKind = 'added' | 'removed' | 'changed';

export const apkChangeLabel: Record<ApkChangeKind, string> = { added: '新增', removed: '删除', changed: '修改' };

export interface ApkDiffFile { name: string; bytes: number }
export interface ApkMethodSide { raw: string; dex: string }
export interface ApkMethodChange {
  signature: string;
  kind: ApkChangeKind;
  baseline?: ApkMethodSide;
  target?: ApkMethodSide;
  uncertain: boolean;
}
export interface ApkMethodEvidence { baseline?: string; target?: string; truncated: boolean }
export interface ApkFileChange { path: string; kind: ApkChangeKind; baselineBytes?: number; targetBytes?: number }
export interface ApkDiffReport {
  id: string;
  baseline: ApkDiffFile;
  target: ApkDiffFile;
  baselineMethods: number;
  targetMethods: number;
  baselineDex: number;
  targetDex: number;
  unchanged: number;
  mapped: boolean;
  methods: ApkMethodChange[];
  files: ApkFileChange[];
}

export interface ApkDiffApi {
  apkDiffState(): Promise<{ selection: Partial<Record<ApkDiffInput, ApkDiffFile>>; report?: ApkDiffReport }>;
  apkDiffPick(input: ApkDiffInput): Promise<ApkDiffFile | null>;
  apkDiffClear(input: ApkDiffInput): Promise<void>;
  apkDiffCompare(): Promise<ApkDiffReport>;
  apkDiffCancel(): Promise<void>;
  apkDiffMethod(reportId: string, index: number, format: 'smali' | 'java'): Promise<ApkMethodEvidence>;
  apkDiffExport(reportId: string): Promise<boolean>;
}
