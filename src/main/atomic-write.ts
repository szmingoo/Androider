import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const retryDelays = [15, 30, 60, 120, 240];
const pause = new Int32Array(new SharedArrayBuffer(4));

export function atomicWrite(file: string, content: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(temporary, file);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt === retryDelays.length || !['EPERM', 'EACCES', 'EBUSY'].includes(code || '')) throw error;
        // Windows can briefly deny replacement while another process holds the
        // file open. Keep the previous snapshot intact throughout the retry.
        Atomics.wait(pause, 0, 0, retryDelays[attempt]);
      }
    }
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Do not mask the original write error. */ }
    throw error;
  }
}
