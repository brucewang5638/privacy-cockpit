import { useEffect, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CodexSessionTransferOperation, CodexSessionTransferProgress } from '../../types/codex';

type SessionTransferStatus = 'running' | 'success' | 'error';

export type SessionTransferTask = {
  id: string;
  operation: CodexSessionTransferOperation;
  status: SessionTransferStatus;
  progress: CodexSessionTransferProgress;
  message?: string;
  error?: string;
};

function createSessionTransferId(): string {
  return `session-transfer-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export function useSessionTransfer() {
  const [task, setTask] = useState<SessionTransferTask | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<CodexSessionTransferProgress>('codex:session-transfer-progress', ({ payload }) => {
      if (disposed || !payload) return;
      setTask(current => {
        // IPC 的最终结果可能先于最后一条进度到达，已结束的任务不能再变为运行中。
        if (current?.status !== 'running' || current.id !== payload.transferId ||
            current.operation !== payload.operation) return current;
        return { ...current, progress: payload };
      });
    }).then(release => {
      // 注册也是异步操作，卸载后才返回的监听器需要立即释放。
      if (disposed) release();
      else unlisten = release;
    }).catch(() => {
      // 浏览器预览没有桌面事件通道，桌面注册失败时不记录可能含路径的原始异常。
      if (!disposed && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        console.warn('无法监听会话传输进度，将等待导入或导出命令返回。');
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function start(operation: CodexSessionTransferOperation, total: number) {
    const id = createSessionTransferId();
    setTask({
      id, operation, status: 'running',
      progress: {
        transferId: id, operation, phase: 'prepare', current: 0, total,
        percent: 0, currentLabel: null, running: true,
      },
    });
    setOpen(true);
    return id;
  }

  function succeed(id: string, message: string) {
    setTask(current => {
      if (current?.id !== id || current.status !== 'running') return current;
      const { progress } = current;
      return {
        ...current, status: 'success', message,
        progress: { ...progress, phase: 'done', current: progress.total, percent: 100, running: false },
      };
    });
  }

  function fail(id: string, error: string) {
    setTask(current => {
      if (current?.id !== id || current.status !== 'running') return current;
      return { ...current, status: 'error', error, progress: { ...current.progress, running: false } };
    });
  }

  function close() {
    setOpen(false);
    setTask(current => current?.status === 'running' ? current : null);
  }

  return { task, open, start, succeed, fail, close, reopen: () => setOpen(true) };
}
