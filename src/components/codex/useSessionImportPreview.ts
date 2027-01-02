import { useRef, useState } from 'react';
import type { CodexSessionImportPreview } from '../../types/codex';
import { displayError } from '../../utils/displayError';

type PreviewState = {
  filePath: string;
  target: string;
  loading: boolean;
  preview: CodexSessionImportPreview | null;
  error: string | null;
};

export function useSessionImportPreview(
  load: (file: string, target: string) => Promise<CodexSessionImportPreview>,
) {
  const [dialog, setDialog] = useState<PreviewState | null>(null);
  const revision = useRef(0);
  const lastTarget = useRef('');

  function close() {
    ++revision.current;
    setDialog(null);
  }

  async function open(filePath: string, resolveTarget: (last: string) => Promise<string>) {
    // 选择另一个实例时立即清空旧预览，防止预览失败后把旧勾选提交到新实例。
    const request = ++revision.current;
    setDialog({ filePath, target: lastTarget.current, loading: true, preview: null, error: null });
    let target = lastTarget.current;
    try {
      target = await resolveTarget(target);
      if (request !== revision.current) return;
      setDialog({ filePath, target, loading: true, preview: null, error: null });
      const preview = await load(filePath, target);
      if (request !== revision.current) return;
      lastTarget.current = preview.targetInstanceId;
      setDialog({ filePath, target: preview.targetInstanceId, loading: false, preview, error: null });
    } catch (error) {
      if (request !== revision.current) return;
      setDialog({ filePath, target, loading: false, preview: null, error: displayError(error) });
    }
  }

  function changeTarget(target: string) {
    if (dialog) void open(dialog.filePath, async () => target);
  }

  return { dialog, open, close, changeTarget };
}
