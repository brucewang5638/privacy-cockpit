import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CodexSessionExportPreview, CodexSessionExportPreviewItem } from '../../types/codex';
import type { SingleSelectOption } from '../SingleSelectDropdown';

export type ExportSelectionFilter = 'all' | 'selected' | 'unselected';

// 移出预览和取消选中含义不同，只有仍在预览内且选中的会话可以导出。
export function useSessionExportSelection(exportPreview: CodexSessionExportPreview | null) {
  const { t } = useTranslation();
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);
  const [removedExportIds, setRemovedExportIds] = useState<string[]>([]);
  const [exportSourceFilter, setExportSourceFilter] = useState('all');
  const [exportSelectionFilter, setExportSelectionFilter] = useState<ExportSelectionFilter>('all');
  const selectedExportIdSet = useMemo(() => new Set(selectedExportIds), [selectedExportIds]);
  const removedExportIdSet = useMemo(() => new Set(removedExportIds), [removedExportIds]);
  const exportPreviewItems = useMemo(
    () => exportPreview?.items ?? [],
    [exportPreview],
  );
  const exportAvailableItems = useMemo(
    () => exportPreviewItems.filter((item) => !removedExportIdSet.has(item.sessionId)),
    [exportPreviewItems, removedExportIdSet],
  );
  const exportSelectedItems = useMemo(
    () => exportAvailableItems.filter((item) => selectedExportIdSet.has(item.sessionId)),
    [exportAvailableItems, selectedExportIdSet],
  );
  const exportableSessionIds = useMemo(
    () => exportSelectedItems.map((item) => item.sessionId),
    [exportSelectedItems],
  );
  const exportSelectedSizeBytes = useMemo(
    () => exportSelectedItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [exportSelectedItems],
  );
  const exportAvailableSizeBytes = useMemo(
    () => exportAvailableItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [exportAvailableItems],
  );
  const exportSourceOptions = useMemo<SingleSelectOption[]>(() => {
    const sourceMap = new Map<string, { label: string; count: number }>();
    exportAvailableItems.forEach((item) => {
      const current = sourceMap.get(item.sourceInstanceId);
      sourceMap.set(item.sourceInstanceId, {
        label: item.sourceInstanceName,
        count: (current?.count ?? 0) + 1,
      });
    });
    return [
      {
        value: 'all',
        label: t('codex.sessionManager.exportModal.allSources', '全部来源'),
      },
      ...Array.from(sourceMap.entries()).map(([value, option]) => ({
        value,
        label: `${option.label} (${option.count})`,
      })),
    ];
  }, [exportAvailableItems, t]);
  const exportSelectionFilterOptions = useMemo<SingleSelectOption[]>(
    () => [
      { value: 'all', label: t('codex.sessionManager.exportModal.filterAll', '全部') },
      { value: 'selected', label: t('codex.sessionManager.exportModal.filterSelected', '已选') },
      { value: 'unselected', label: t('codex.sessionManager.exportModal.filterUnselected', '未选') },
    ],
    [t],
  );
  const exportFilteredItems = useMemo(() => {
    return exportAvailableItems.filter((item) => {
      if (exportSourceFilter !== 'all' && item.sourceInstanceId !== exportSourceFilter) {
        return false;
      }
      const selected = selectedExportIdSet.has(item.sessionId);
      if (exportSelectionFilter === 'selected' && !selected) return false;
      if (exportSelectionFilter === 'unselected' && selected) return false;
      return true;
    });
  }, [
    exportAvailableItems,
    exportSelectionFilter,
    exportSourceFilter,
    selectedExportIdSet,
  ]);
  useEffect(() => {
    if (exportSourceFilter === 'all') return;
    if (exportSourceOptions.some((option) => option.value === exportSourceFilter)) return;
    setExportSourceFilter('all');
  }, [exportSourceFilter, exportSourceOptions]);
  const resetExportModalSelection = useCallback(() => {
    setSelectedExportIds([]);
    setRemovedExportIds([]);
    setExportSourceFilter('all');
    setExportSelectionFilter('all');
  }, []);

  const addExportSelection = useCallback((items: CodexSessionExportPreviewItem[]) => {
    const ids = items.map((item) => item.sessionId);
    if (ids.length === 0) return;
    setSelectedExportIds((prev) => Array.from(new Set([...prev, ...ids])));
  }, []);

  const removeExportSelection = useCallback((items: CodexSessionExportPreviewItem[]) => {
    const ids = new Set(items.map((item) => item.sessionId));
    if (ids.size === 0) return;
    setSelectedExportIds((prev) => prev.filter((id) => !ids.has(id)));
  }, []);

  const removeExportItems = useCallback((items: CodexSessionExportPreviewItem[]) => {
    const ids = items.map((item) => item.sessionId);
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setRemovedExportIds((prev) => Array.from(new Set([...prev, ...ids])));
    setSelectedExportIds((prev) => prev.filter((id) => !idSet.has(id)));
  }, []);

  const toggleExportSession = useCallback((sessionId: string) => {
    setSelectedExportIds((prev) =>
      prev.includes(sessionId)
        ? prev.filter((id) => id !== sessionId)
        : [...prev, sessionId],
    );
  }, []);

  const keepFilteredExportItems = useCallback(() => {
    const visibleIds = new Set(exportFilteredItems.map((item) => item.sessionId));
    setRemovedExportIds((prev) =>
      Array.from(new Set([
        ...prev,
        ...exportAvailableItems
          .filter((item) => !visibleIds.has(item.sessionId))
          .map((item) => item.sessionId),
      ])),
    );
    setSelectedExportIds(exportFilteredItems.map((item) => item.sessionId));
  }, [exportAvailableItems, exportFilteredItems]);

  const removeUncheckedExportItems = useCallback(() => {
    removeExportItems(exportAvailableItems.filter((item) => !selectedExportIdSet.has(item.sessionId)));
  }, [exportAvailableItems, removeExportItems, selectedExportIdSet]);

  const restoreRemovedExportItems = useCallback(() => {
    setRemovedExportIds([]);
  }, []);

  const selectPreview = useCallback((preview: CodexSessionExportPreview) => {
    setSelectedExportIds(preview.items.map(item => item.sessionId));
  }, []);

  return {
    removedExportIds, selectedExportIdSet, exportableSessionIds,
    exportSourceOptions, exportSelectionFilterOptions, exportAvailableItems, exportFilteredItems,
    exportAvailableSizeBytes, exportSelectedSizeBytes, exportSourceFilter, exportSelectionFilter,
    setExportSourceFilter, setExportSelectionFilter, resetExportModalSelection, selectPreview,
    addExportSelection, removeExportSelection, removeExportItems, toggleExportSession,
    keepFilteredExportItems, removeUncheckedExportItems, restoreRemovedExportItems,
  };
}
