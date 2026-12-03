/**
 * [INPUT]: 读取 Markdown 正文和图片加载选项。
 * [OUTPUT]: 展示可横向滚动的表格、段落和链接。
 * [POS]: 案例正文与 Skill 运行结果共用展示规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { markdownToHtmlFragment } from '@/domain/markdownRender';

export function CaseMarkdown({ markdown, loadRemoteImages = true }: {
  markdown: string;
  loadRemoteImages?: boolean;
}) {
  return (
    <div
      className="case-insight-prose"
      dangerouslySetInnerHTML={{ __html: markdownToHtmlFragment(markdown, { loadRemoteImages }) }}
    />
  );
}
