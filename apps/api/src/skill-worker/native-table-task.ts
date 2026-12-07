/**
 * [INPUT]: 接收本次任务的表格、预装工具名和取消信号。
 * [OUTPUT]: 返回表格产物与汇总。中断时终止计算线程。
 * [POS]: 表格运算在独立线程运行，领取任务的进程持续续租。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

type ReviewResult = { workbook: Buffer; summary: object[] };
type ExcelResult = { workbook: Buffer; markdown: string };
type TableTool = 'summarize_reviews' | 'excel-summary';

export function runNativeTableTool(tool: 'summarize_reviews', input: Buffer, signal: AbortSignal): Promise<ReviewResult>;
export function runNativeTableTool(tool: 'excel-summary', input: Buffer, signal: AbortSignal): Promise<ExcelResult>;
export async function runNativeTableTool(tool: TableTool, input: Buffer, signal: AbortSignal): Promise<ReviewResult | ExcelResult> {
  signal.throwIfAborted();
  const thread = new Worker(__filename, {
    workerData: { tool, input }, env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  try {
    return await new Promise<ReviewResult | ExcelResult>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      thread.once('exit', () => {
        signal.removeEventListener('abort', abort);
        reject(new Error('表格工具未能生成结果。'));
      });
      thread.once('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error('表格超过原生工具的处理上限。') : error);
      });
      thread.once('message', (result: ReviewResult | ExcelResult) => {
        resolve({ ...result, workbook: Buffer.from(result.workbook) });
      });
    });
  } finally {
    await thread.terminate();
  }
}

if (!isMainThread && require.main === module) {
  const { summarizeReviews, summarizeWorkbook } = require('./native-spreadsheet') as typeof import('./native-spreadsheet');
  const input = Buffer.from(workerData.input);
  if (workerData.tool === 'excel-summary') parentPort!.postMessage(summarizeWorkbook(input));
  else if (workerData.tool === 'summarize_reviews') parentPort!.postMessage(summarizeReviews(input));
  else throw new Error('不支持的表格工具。');
}
