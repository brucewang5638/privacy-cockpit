import { useRef, useState } from 'react';
import {
  scanAcpCache, scanOrphanInstances, deleteOrphanInstances, clearAcpCache, formatBytes,
  type OrphanDirPreview, type AcpStoragePreview,
} from '../../services/dataManagerService';

type Review = 'dirs' | 'acp';
type Report = { summary: string; details?: string[]; error?: boolean };

function skipped(clients: string[]) {
  return clients.length ? '未能检查 ' + clients.join('、') + '。' : '';
}

export function SpecialStorageCleanup({ enabled, onClean }: { enabled: boolean; onClean: () => void }) {
  const [dirs, setDirs] = useState<OrphanDirPreview | null>(null);
  const [acp, setAcp] = useState<AcpStoragePreview | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const disabled = busy || !enabled;

  // 预览只授权本次选定的范围。执行后即使失败也要重新扫描，不能复用旧路径或一次性 ID。
  async function run(kind: Review, clean = false) {
    if (!enabled || locked.current || (clean && review !== kind)) return;
    locked.current = true;
    setBusy(true);
    setReview(null);
    setReport(null);
    if (kind === 'dirs') setDirs(null);
    else setAcp(null);
    try {
      if (!clean) {
        if (kind === 'dirs') setDirs(await scanOrphanInstances());
        else setAcp(await scanAcpCache());
        return;
      }
      if (kind === 'dirs' && dirs?.directories.length) {
        const paths = dirs.directories.map(item => item.path);
        const result = await deleteOrphanInstances(paths);
        const missing = paths.filter(path => !result.deleted.includes(path) && !result.failed.some(item => item.path === path));
        setReport({
          summary: '已删除 ' + result.deleted.length + ' 项，失败 ' + result.failed.length + ' 项。' +
            (missing.length ? '另有 ' + missing.length + ' 项结果未确认。' : '') + skipped(result.skippedClients),
          error: !!(result.failed.length || missing.length || result.skippedClients.length),
          details: [...result.deleted.map(path => '已删除 ' + path),
            ...result.failed.map(item => '失败 ' + item.path + ' · ' + item.error),
            ...missing.map(path => '未确认 ' + path)],
        });
      } else if (kind === 'acp' && acp?.id && acp.runtimeBytes > 0) {
        const result = await clearAcpCache(acp.id, false);
        setReport({ summary: '已清理 ' + formatBytes(result.bytes) + '。' +
          (result.skipped ? '部分文件已跳过。' : '') + (acp.more ? '仍有未扫描内容，请重新扫描。' : ''), error: result.skipped });
      }
      onClean();
    } catch (err) {
      setReport({ error: true, summary: clean
        ? '清理未能确认完成，部分文件可能已处理，请重新扫描。' + String(err)
        : '扫描失败，请重新扫描。' + String(err) });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return <>
    <div className="dt-row">
      <div className="dt-row-info">
        <span className="dt-row-label">闲置的客户端目录</span>
        <span className="dt-row-desc">{dirs
          ? '发现 ' + dirs.directories.length + ' 个未被引用的目录。' + skipped(dirs.skippedClients)
          : '仅扫描工作台管理的目录。目录内可能仍有会话、附件或登录资料。'}</span>
      </div>
      <div className="dt-row-control">
        <button type="button" className="dt-btn" disabled={disabled} onClick={() => void run('dirs')}>扫描目录</button>
        {!!dirs?.directories.length && <button type="button" className="dt-btn" disabled={disabled} onClick={() => setReview('dirs')}>核对目录</button>}
      </div>
    </div>
    {review === 'dirs' && dirs && <div className="ss-set-review" role="alert">
      <strong>永久删除以下目录及其中所有文件？</strong>
      <p>不会移除账号库记录或清理其他目录。不会移入回收站，只能从已有备份恢复。请先核对并备份需要保留的文件。</p>
      <ul>{dirs.directories.map(item => <li key={item.path}>{item.platform} · {item.path} · {item.bytes == null ? '大小未知' : formatBytes(item.bytes)}</li>)}</ul>
      <div className="dt-row-control">
        <button className="dt-btn" type="button" onClick={() => setReview(null)}>取消</button>
        <button className="dt-btn dt-danger" type="button" disabled={disabled} onClick={() => void run('dirs', true)}>确认永久删除</button>
      </div>
    </div>}
    <div className="dt-row">
      <div className="dt-row-info">
        <span className="dt-row-label">ACP 代理缓存</span>
        <span className="dt-row-desc">{acp
          ? '可清理运行缓存 ' + formatBytes(acp.runtimeBytes) + '。保留使用中 ' + formatBytes(acp.activeBytes) +
            ' 和恢复资料 ' + formatBytes(acp.recoveryBytes) + '。' + (acp.more ? '本次只扫描了部分文件。' : '')
          : '检查当前会话未使用的运行缓存。'}</span>
      </div>
      <div className="dt-row-control">
        <button type="button" className="dt-btn" disabled={disabled} onClick={() => void run('acp')}>扫描缓存</button>
        {acp?.id && acp.runtimeBytes > 0 && <button type="button" className="dt-btn" disabled={disabled} onClick={() => setReview('acp')}>核对缓存</button>}
      </div>
    </div>
    {review === 'acp' && acp && <div className="ss-set-review" role="alert">
      <p>清理这次扫描的 {formatBytes(acp.runtimeBytes)} 运行缓存？保留正在使用的文件和恢复资料。删除后不能撤销，运行时按需重建。</p>
      <div className="dt-row-control">
        <button type="button" className="dt-btn" onClick={() => setReview(null)}>取消</button>
        <button type="button" className="dt-btn dt-danger" disabled={disabled} onClick={() => void run('acp', true)}>确认清理缓存</button>
      </div>
    </div>}
    {busy && <div className="ss-set-review" role="status">正在处理，请稍候…</div>}
    {report && <div className="ss-set-review" role={report.error ? 'alert' : 'status'}>
      {report.summary}
      {!!report.details?.length && <ul>{report.details.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </div>}
  </>;
}
