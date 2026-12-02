/**
 * [INPUT]: 读取 Agent 上传材料、独立提报的关联案例及每份材料的标签。
 * [OUTPUT]: 导出 CatalogAgentMaterials，展示材料标签、原件预览与下载入口。
 * [POS]: Agent Hub 详情的案例与方案包栏目，复用 Skill 标签与附件预览。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { PrototypeAgentSeed } from '@/domain/prototype/types';
import type { PortalContentItem } from '@/domain/prototype/portalContent';
import type { AgentMaterialTags } from '@/domain/agentMaterialTags';
import { skillHubSearchTerms } from '@/domain/skillHubTags';
import { formatBytes } from '@/domain/packageFileTree';
import {
  CaseDocumentPreview,
  CaseDocumentPreviewList,
} from '@/components/content/CaseDocumentPreview';
import {
  resolveDownloadOriginalFile,
  resolveOnlinePreviewFile,
} from '@/domain/casePreview';

function MaterialTags({ material }: { material: AgentMaterialTags }) {
  if (!material.hubTags && !material.tagNote) return null;
  const terms = skillHubSearchTerms(material.hubTags);
  return (
    <div className="mt-2 space-y-1.5">
      {terms.length > 0 ? (
        <div aria-label="材料标签" className="flex flex-wrap gap-1.5">
          {terms.map((term) => (
            <span key={term} className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] text-sky-800">
              {term}
            </span>
          ))}
        </div>
      ) : null}
      {material.tagNote || !terms.length ? (
        <p className="text-[11px] text-zinc-500">{material.tagNote || '未从这份材料中识别到标签'}</p>
      ) : null}
    </div>
  );
}

function ExampleBlock({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">{label}</p>
      <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-zinc-700">
        {value || '暂未配置示例'}
      </pre>
    </div>
  );
}

export function CatalogAgentMaterials({
  agent,
  submittedCases,
  onDownloadPackage,
}: {
  agent: PrototypeAgentSeed;
  submittedCases: PortalContentItem[];
  onDownloadPackage: () => void;
}) {
  const { packageBlob, solutionDocUrl, demoUrl, environment } = agent;
  const cases = agent.cases ?? [];
  const caseAttachments = agent.caseAttachments ?? [];
  const hasSolution = Boolean(solutionDocUrl || demoUrl || packageBlob || environment?.packageGuide);

  if (!cases.length && !caseAttachments.length && !submittedCases.length && !hasSolution) {
    return <p className="rounded-2xl border border-dashed border-zinc-200 bg-white px-4 py-8 text-center text-[12px] text-zinc-400">暂无案例与方案包</p>;
  }
  return (
    <div className="space-y-4">
      {caseAttachments.length > 0 ? (
        <section className="space-y-3 rounded-2xl border border-zinc-200/80 bg-white p-4">
          <h4 className="text-[13px] font-semibold text-zinc-900">案例与方案材料</h4>
          <CaseDocumentPreviewList
            files={caseAttachments}
            policy="restricted"
            renderFileDetails={(file) => <MaterialTags material={file} />}
          />
        </section>
      ) : null}

      {cases.map((item, index) => (
        <section key={`${item.title}-${index}`} className="rounded-2xl border border-zinc-200/80 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-sky-700">案例 {String(index + 1).padStart(2, '0')}</p>
              <h4 className="mt-1 text-[14px] font-semibold tracking-tight text-zinc-900">{item.title}</h4>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {item.scenario ? <span className="rounded-md bg-amber-50 px-2 py-1 text-[10px] font-medium text-amber-800">{item.scenario}</span> : null}
              {item.audience ? <span className="rounded-md bg-violet-50 px-2 py-1 text-[10px] font-medium text-violet-800">{item.audience}</span> : null}
            </div>
          </div>
          {item.problem ? (
            <div className="mt-3 rounded-xl bg-zinc-50 px-3 py-2.5 text-[12px] leading-relaxed text-zinc-600">
              <span className="font-semibold text-zinc-800">使用前问题：</span>{item.problem}
            </div>
          ) : null}
          {item.input || item.output ? (
            <div className="mt-3 grid gap-3 xl:grid-cols-2">
              {item.input ? <ExampleBlock label="样例输入" value={item.input} /> : null}
              {item.output ? <ExampleBlock label="样例输出" value={item.output} /> : null}
            </div>
          ) : null}
          {item.outcome ? (
            <p className="mt-3 border-l-2 border-sky-400 pl-3 text-[12px] leading-relaxed text-sky-900">
              <span className="font-semibold">效果说明：</span>{item.outcome}
            </p>
          ) : null}
          {item.resourceUrl ? (
            <a href={item.resourceUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-900">
              查看关联资源 <i className="fa-solid fa-arrow-up-right-from-square text-[9px]" />
            </a>
          ) : null}
        </section>
      ))}

      {submittedCases.map((item, index) => {
        const previewFile = resolveOnlinePreviewFile(item);
        const originalFile = resolveDownloadOriginalFile(item);
        return (
          <section
            key={item.id}
            className="rounded-2xl border border-sky-200/80 bg-sky-50/30 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-sky-700">
                  提报案例 {String(index + 1).padStart(2, '0')}
                </p>
                <h4 className="mt-1 text-[14px] font-semibold tracking-tight text-zinc-900">
                  {item.title}
                </h4>
                {item.desc ? (
                  <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                    {item.desc}
                  </p>
                ) : null}
              </div>
              {item.isGold ? (
                <span className="rounded-md bg-amber-100 px-2 py-1 text-[10px] font-semibold text-amber-800">
                  金案例
                </span>
              ) : null}
            </div>

            {item.painPoint ? (
              <div className="mt-3 rounded-xl bg-white/80 px-3 py-2.5 text-[12px] leading-relaxed text-zinc-600">
                <span className="font-semibold text-zinc-800">业务痛点：</span>
                {item.painPoint}
              </div>
            ) : null}
            {item.impactMetric ? (
              <p className="mt-3 border-l-2 border-emerald-400 pl-3 text-[12px] leading-relaxed text-emerald-900">
                <span className="font-semibold">成效：</span>
                {item.impactMetric}
              </p>
            ) : null}

            {item.previewFile ? <MaterialTags material={item.previewFile} /> : null}

            {previewFile ? (
              <div className="mt-4 rounded-xl border border-zinc-200/80 bg-white p-3">
                <CaseDocumentPreview
                  file={previewFile}
                  downloadFile={originalFile}
                  policy="restricted"
                />
              </div>
            ) : item.homepageUrl ? (
              <a
                href={item.homepageUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-900"
              >
                查看案例材料
                <i className="fa-solid fa-arrow-up-right-from-square text-[9px]" />
              </a>
            ) : null}
          </section>
        );
      })}

      {hasSolution ? (
        <section className="space-y-3 rounded-2xl border border-zinc-200/80 bg-white p-4">
          <h4 className="text-[13px] font-semibold text-zinc-900">方案与执行材料</h4>
          {solutionDocUrl ? (
            <a className="block text-[12px] font-medium text-sky-700 hover:underline" href={solutionDocUrl} target="_blank" rel="noreferrer">
              查看解决方案文档
            </a>
          ) : null}
          {demoUrl ? (
            <a className="block text-[12px] font-medium text-sky-700 hover:underline" href={demoUrl} target="_blank" rel="noreferrer">
              查看 Demo
            </a>
          ) : null}
          {packageBlob ? (
            <div>
              <button type="button" onClick={onDownloadPackage} className="text-left text-[12px] font-medium text-sky-700 hover:underline">
                <i className="fa-solid fa-download mr-1.5" />
                {packageBlob.name} · {formatBytes(packageBlob.size)}
              </button>
              <MaterialTags material={packageBlob} />
            </div>
          ) : null}
          {environment?.packageGuide ? (
            <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-zinc-600">{environment.packageGuide}</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
