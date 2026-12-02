/**
 * [INPUT]: 读取 Agent 草稿、工作区上传会话和材料标签提炼结果。
 * [OUTPUT]: 提供 useAgentEditorMaterials 供提报表单上传、移除和保存文件。
 * [POS]: 案例附件与执行包各自归档。标签随原件一起替换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { PrototypeAgentSeed } from '@/domain/prototype/types';
import { packageUploadSizeError } from '@/domain/packageUpload';
import {
  captureWorkspaceUploadContext,
  deleteUploadedWorkspaceBlob,
  isWorkspaceBlobUploadContextCurrent,
  type UploadedWorkspaceBlob,
  uploadWorkspaceBlob,
  uploadWorkspacePackage,
} from '@/api/blobApi';
import { tagAgentMaterial } from '@/domain/agentMaterialTags';
import { useTemporaryWorkspaceBlobs } from '@/hooks/useTemporaryWorkspaceBlobs';

const CASE_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;
const PDF_MIME_TYPE = 'application/pdf';
const PPTX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export function useAgentEditorMaterials(
  target: string | null,
  form: PrototypeAgentSeed,
  setForm: Dispatch<SetStateAction<PrototypeAgentSeed>>,
  showToast: (message: string) => void,
) {
  const [uploadingPackage, setUploadingPackage] = useState(false);
  const [uploadingCaseAttachment, setUploadingCaseAttachment] = useState(false);
  const caseUploadGenerationRef = useRef(0);
  const caseAttachmentUploadsRef = useRef(new Map<string, UploadedWorkspaceBlob>());
  const temporaryPackageBlobs = useTemporaryWorkspaceBlobs(target);

  const uploadPackage = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      showToast('请上传 .zip 格式的执行包');
      return;
    }
    const sizeError = packageUploadSizeError(file);
    if (sizeError) {
      showToast(sizeError);
      return;
    }
    const replacedPackageBlob = form.packageBlob;
    setUploadingPackage(true);
    const uploadGeneration = temporaryPackageBlobs.currentGeneration();
    try {
      const tagsPromise = tagAgentMaterial(file);
      const uploaded = await uploadWorkspacePackage(file);
      if (!temporaryPackageBlobs.trackUploaded(uploaded, uploadGeneration)) {
        return;
      }
      const tags = await tagsPromise;
      if (!temporaryPackageBlobs.isCurrent(uploadGeneration)) return;
      if (!temporaryPackageBlobs.canCommit(uploaded)) {
        showToast('工作区或登录状态已变更，请重新上传执行包');
        return;
      }
      temporaryPackageBlobs.discard(replacedPackageBlob);
      setForm((f) => ({
        ...f,
        packageBlob: {
          ...tags,
          id: uploaded.id,
          url: uploaded.url,
          name: uploaded.name,
          size: uploaded.size,
          uploadedAt: new Date().toISOString(),
        },
      }));
      showToast(`已上传执行包：${uploaded.name}`);
    } catch {
      if (temporaryPackageBlobs.isCurrent(uploadGeneration)) {
        showToast('执行包上传失败，请检查后端连接后重试');
      }
    } finally {
      if (temporaryPackageBlobs.isCurrent(uploadGeneration)) {
        setUploadingPackage(false);
      }
    }
  };

  const uploadCaseAttachment = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    const kind = lowerName.endsWith('.pdf')
      ? 'pdf'
      : lowerName.endsWith('.pptx')
        ? 'pptx'
        : null;
    if (!kind) {
      showToast('仅支持 PDF / PPTX 附件');
      return;
    }
    if (file.size > CASE_ATTACHMENT_MAX_BYTES) {
      showToast('样例附件请控制在 100MB 以内');
      return;
    }

    const generation = caseUploadGenerationRef.current;
    const isSameWorkspace = captureWorkspaceUploadContext();
    const mimeType = kind === 'pdf' ? PDF_MIME_TYPE : PPTX_MIME_TYPE;
    setUploadingCaseAttachment(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('file_read_failed'));
        reader.readAsDataURL(file);
      });
      if (generation !== caseUploadGenerationRef.current) return;
      if (!isSameWorkspace()) {
        showToast('工作区或登录状态已变更，请重新上传材料');
        return;
      }
      const tagsPromise = tagAgentMaterial(file);
      const uploaded = await uploadWorkspaceBlob({
        name: file.name,
        mimeType,
        dataUrl,
      });
      if (
        generation !== caseUploadGenerationRef.current ||
        !isWorkspaceBlobUploadContextCurrent(uploaded)
      ) {
        void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
        return;
      }
      caseAttachmentUploadsRef.current.set(uploaded.id, uploaded);
      const tags = await tagsPromise;
      if (generation !== caseUploadGenerationRef.current) return;
      if (!isWorkspaceBlobUploadContextCurrent(uploaded)) {
        caseAttachmentUploadsRef.current.delete(uploaded.id);
        void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
        showToast('工作区或登录状态已变更，请重新上传材料');
        return;
      }
      setForm((current) => ({
        ...current,
        caseAttachments: [
          ...(current.caseAttachments ?? []),
          {
            ...tags,
            name: uploaded.name,
            mimeType,
            size: uploaded.size,
            url: uploaded.url,
            blobId: uploaded.id,
            kind,
          },
        ],
      }));
      showToast(`已上传样例附件：${uploaded.name}`);
    } catch {
      if (generation === caseUploadGenerationRef.current) {
        showToast('附件上传失败，请检查后端连接后重试');
      }
    } finally {
      if (generation === caseUploadGenerationRef.current) {
        setUploadingCaseAttachment(false);
      }
    }
  };

  useEffect(() => {
    caseUploadGenerationRef.current += 1;
    for (const uploaded of caseAttachmentUploadsRef.current.values()) {
      void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
    }
    caseAttachmentUploadsRef.current.clear();
    setUploadingPackage(false);
    setUploadingCaseAttachment(false);
    return () => {
      caseUploadGenerationRef.current += 1;
      for (const uploaded of caseAttachmentUploadsRef.current.values()) {
        void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
      }
      caseAttachmentUploadsRef.current.clear();
    };
  }, [target]);

  const removePackageBlob = () => {
    temporaryPackageBlobs.discard(form.packageBlob);
    setForm((current) => ({ ...current, packageBlob: undefined }));
  };

  const removeAttachment = (index: number) => {
    const blobId = form.caseAttachments?.[index]?.blobId;
    if (blobId) {
      const uploaded = caseAttachmentUploadsRef.current.get(blobId);
      caseAttachmentUploadsRef.current.delete(blobId);
      if (uploaded) void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
    }
    setForm((current) => ({
      ...current,
      caseAttachments: current.caseAttachments?.filter((_, i) => i !== index),
    }));
  };

  const canSave = () => {
    if (uploadingPackage || uploadingCaseAttachment) {
      showToast('正在上传并解析材料，请稍候');
      return false;
    }
    const attachedBlobIds = new Set(
      (form.caseAttachments ?? []).map((attachment) => attachment.blobId).filter(Boolean),
    );
    const staleAttachmentIds = [...caseAttachmentUploadsRef.current]
      .filter(
        ([blobId, uploaded]) =>
          attachedBlobIds.has(blobId) &&
          !isWorkspaceBlobUploadContextCurrent(uploaded),
      )
      .map(([blobId]) => blobId);
    if (staleAttachmentIds.length) {
      const staleIds = new Set(staleAttachmentIds);
      staleAttachmentIds.forEach((blobId) => {
        const uploaded = caseAttachmentUploadsRef.current.get(blobId);
        caseAttachmentUploadsRef.current.delete(blobId);
        if (uploaded) void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
      });
      setForm((current) => ({
        ...current,
        caseAttachments: (current.caseAttachments ?? []).filter(
          (attachment) => !attachment.blobId || !staleIds.has(attachment.blobId),
        ),
      }));
      showToast('工作区、API 或登录状态已变更，请重新上传样例附件');
      return false;
    }
    if (!temporaryPackageBlobs.canCommit(form.packageBlob)) {
      setForm((current) => ({ ...current, packageBlob: undefined }));
      showToast('API 配置已变更，请重新上传执行包');
      return false;
    }
    return true;
  };

  const cancel = () => {
    caseUploadGenerationRef.current += 1;
    for (const uploaded of caseAttachmentUploadsRef.current.values()) {
      void deleteUploadedWorkspaceBlob(uploaded).catch(() => undefined);
    }
    caseAttachmentUploadsRef.current.clear();
    setUploadingCaseAttachment(false);
    temporaryPackageBlobs.finish();
  };

  const commit = () => {
    temporaryPackageBlobs.finish(form.packageBlob);
    caseAttachmentUploadsRef.current.clear();
  };

  return {
    uploadingPackage, uploadingCaseAttachment, uploadPackage, uploadCaseAttachment,
    removePackageBlob, removeAttachment, canSave, cancel, commit,
  };
}
