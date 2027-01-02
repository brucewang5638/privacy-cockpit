import { useRef, useState } from 'react';
import { displayError } from '../../utils/displayError';
import type { CodexSessionExportPreview } from '../../types/codex';

type Preview = {
  loading: boolean;
  preview: CodexSessionExportPreview | null;
  previewError: string | null;
};

export function useSessionExportPreview(load: (ids: string[]) => Promise<CodexSessionExportPreview>) {
  const [dialog, setDialog] = useState<Preview | null>(null);
  const revision = useRef(0);

  const close = () => {
    revision.current++;
    setDialog(null);
  };

  const open = async (ids: string[]) => {
    // 关闭后立刻重开时，旧请求的成功和失败都不能覆盖本轮选择。
    const request = ++revision.current;
    setDialog({ loading: true, preview: null, previewError: null });
    try {
      const preview = await load([...ids]);
      if (request === revision.current) setDialog({ loading: false, preview, previewError: null });
    } catch (error) {
      if (request === revision.current) {
        setDialog({ loading: false, preview: null, previewError: displayError(error) });
      }
    }
  };

  return { dialog, open, close };
}
