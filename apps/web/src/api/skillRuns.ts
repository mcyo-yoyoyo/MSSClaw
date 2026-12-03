/**
 * [INPUT]: 读取成员会话、输入文件和 Skill 运行接口。
 * [OUTPUT]: 上传输入，创建、读取、取消运行，下载成员的产物。
 * [POS]: 页面通过此客户端将成员身份绑定到整个上传与提交过程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { apiUrl, apiAuthHeaders, fetchWithTimeout } from '@/api/client';
import { captureWorkspaceUploadContext } from '@/api/blobApi';
import { SkillRunSchema, SkillRunEventSchema } from '@/domain/skillRun';

const errors: Record<string, string> = {
  agent_execution_disabled: '服务端尚未启用 Agent 执行。',
  skill_version_not_published: '该版本已停用，请刷新页面重新选择。',
  agent_package_required: '此版本缺少 Agent 执行包。',
  invalid_agent_package: 'Agent 执行包无效，请检查包内的 SKILL.md。',
  invalid_script_package: '脚本执行包无效，请检查 skill.json 和脚本入口。',
  skill_run_per_user_limit: '你已有排队或执行中的任务，请在任务结束后重试。',
  input_extension_not_allowed: '输入文件的格式不符合此 Skill 的要求。',
  invalid_input_count: '输入文件数量不符合此 Skill 的要求。',
  platform_docs_login_required: '登录已过期，请重新登录后重试。',
};

export class RunRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(errors[message] ?? message);
  }
}

function endpoint(path: string) {
  return apiUrl(`/api/v1/skill-runs${path}`);
}

async function request(path: string, body?: unknown, headers = apiAuthHeaders()) {
  const response = await fetchWithTimeout(endpoint(path), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, body === undefined ? 15000 : 120000);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new RunRequestError(response.status, String(error.message || `请求失败（HTTP ${response.status}）`));
  }
  return response.json();
}

export async function createSkillRun(skillId: string, version: string, files: File[], task?: string) {
  // 文件读取期间用户可能切换账号。同次运行始终使用提交时的身份。
  const contextCurrent = captureWorkspaceUploadContext();
  function checkContext() {
    if (!contextCurrent()) throw new Error('运行期间工作区或登录状态已变更，请重新提交。');
  }
  const headers = apiAuthHeaders();
  const inputBlobIds: string[] = [];
  for (const file of files) {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
      reader.onload = () => resolve(String(reader.result).split(',')[1]!);
      reader.readAsDataURL(file);
    });
    checkContext();
    const input = await request('/inputs', { name: file.name, mimeType: file.type, dataBase64 }, headers);
    inputBlobIds.push(input.id);
  }
  checkContext();
  const result = await request('', { skillId, version, inputBlobIds, task }, headers);
  if (result.mode === 'prompt') return { fallback: true as const, message: String(result.message) };
  return { fallback: false as const, run: SkillRunSchema.parse(result) };
}

export async function getSkillRun(id: string) {
  return SkillRunSchema.parse(await request(`/${encodeURIComponent(id)}`));
}
export async function getSkillRunEvents(id: string, after: number) {
  return SkillRunEventSchema.array().parse(await request(`/${encodeURIComponent(id)}/events?afterSeq=${after}`));
}
export async function cancelSkillRun(id: string) {
  return SkillRunSchema.parse(await request(`/${encodeURIComponent(id)}/cancel`, {}));
}
export async function downloadSkillArtifact(id: string, blobId: string, name: string) {
  const path = `/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(blobId)}`;
  const response = await fetchWithTimeout(endpoint(path), { headers: apiAuthHeaders() }, 120000);
  if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）`);
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
