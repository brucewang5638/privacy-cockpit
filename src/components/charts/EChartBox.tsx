import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import {
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
} from 'echarts/charts';
import {
  CalendarComponent,
  GridComponent,
  LegendComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';

echarts.use([
  RadarChart,
  PieChart,
  LineChart,
  BarChart,
  HeatmapChart,
  ScatterChart,
  RadarComponent,
  CalendarComponent,
  VisualMapComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export interface ChartPalette {
  fg: string;
  fg2: string;
  fg3: string;
  surface: string;
  border: string;
  accent: string;
  ok: string;
  warn: string;
  err: string;
  purple: string;
  cyan: string;
  isDark: boolean;
}

export function readChartPalette(): ChartPalette {
  if (typeof window === 'undefined') {
    return {
      fg: '#edf2f7',
      fg2: '#a5b6c9',
      fg3: '#7c90a6',
      surface: '#1b2838',
      border: 'rgba(182,212,244,0.14)',
      accent: '#60a5fa',
      ok: '#5cd688',
      warn: '#f4be55',
      err: '#f37d7d',
      purple: '#a78bfa',
      cyan: '#38bdf8',
      isDark: true,
    };
  }
  const styles = window.getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.dataset.theme !== 'light';
  return {
    fg: pick('--dt-fg', isDark ? '#edf2f7' : '#182026'),
    fg2: pick('--dt-fg-2', isDark ? '#a5b6c9' : '#485665'),
    fg3: pick('--dt-fg-3', isDark ? '#7c90a6' : '#6c7a89'),
    surface: pick('--dt-surface', isDark ? '#1b2838' : '#ffffff'),
    border: pick('--dt-border-strong', isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)'),
    accent: pick('--dt-accent', isDark ? '#60a5fa' : '#1d6fa5'),
    ok: pick('--dt-ok', isDark ? '#5cd688' : '#1b7f3e'),
    warn: pick('--dt-warn', isDark ? '#f4be55' : '#a75c08'),
    err: pick('--dt-err', isDark ? '#f37d7d' : '#b82c2c'),
    purple: isDark ? '#a78bfa' : '#7c3aed',
    cyan: isDark ? '#38bdf8' : '#0284c7',
    isDark,
  };
}

interface EChartBoxProps {
  option: EChartsCoreOption;
  height?: number;
  ariaLabel?: string;
  onChartClick?: (params: { dataIndex?: number; name?: string; seriesName?: string }) => void;
}

export function EChartBox({ option, height = 228, ariaLabel, onChartClick }: EChartBoxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onChartClick);
  clickHandlerRef.current = onChartClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('click', (params: { dataIndex?: number; name?: string; seriesName?: string }) => {
      clickHandlerRef.current?.(params);
    });

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      style={{ width: '100%', height: `${height}px`, minWidth: 0 }}
    />
  );
}
