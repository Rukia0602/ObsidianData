import React, { createRef } from 'react';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartSeriesPayload } from '@/lib/api';
import type { ChartConfig } from '@/store/useAppStore';
import EChartRenderer, { type EChartRendererHandle } from './EChartRenderer';

type ChartEvents = Record<string, (params: unknown) => void>;

const chartMock = vi.hoisted(() => ({
  events: undefined as ChartEvents | undefined,
  getDataURL: vi.fn(() => 'data:image/png;base64,chart'),
  resize: vi.fn(),
}));

vi.mock('@/lib/echartsCore', () => ({ default: {} }));

vi.mock('echarts-for-react', async () => {
  const ReactModule = await import('react');
  return {
    default: ReactModule.forwardRef(function ReactEChartsMock(
      { onEvents }: { onEvents?: ChartEvents },
      ref: React.ForwardedRef<{ getEchartsInstance: () => unknown }>,
    ) {
      chartMock.events = onEvents;
      ReactModule.useImperativeHandle(ref, () => ({
        getEchartsInstance: () => ({
          getDataURL: chartMock.getDataURL,
          resize: chartMock.resize,
        }),
      }));
      return <div data-testid="echarts" />;
    }),
  };
});

const config: ChartConfig = {
  type: 'bar',
  x_col: 'region',
  y_cols: ['revenue'],
  aggfunc: 'sum',
  title: 'Revenue',
  palette: [],
  show_legend: true,
  show_tooltip: true,
  stacked: false,
  smooth: false,
  show_x_labels: true,
  sort_by: 'none',
};

const firstSeries: ChartSeriesPayload = {
  ready: true,
  x: ['East'],
  series: [{ name: 'revenue', data: [42] }],
};

describe('EChartRenderer print readiness', () => {
  beforeEach(() => {
    chartMock.events = undefined;
    chartMock.getDataURL.mockClear();
    chartMock.resize.mockClear();
    vi.stubGlobal('ResizeObserver', class ResizeObserverMock {
      observe() {}
      disconnect() {}
    });
  });

  it('only captures after finished and resets when config or server series changes', () => {
    const ref = createRef<EChartRendererHandle>();
    const onFinished = vi.fn();
    const { rerender } = render(
      <EChartRenderer
        ref={ref}
        data={[]}
        config={config}
        serverSeries={firstSeries}
        serverManaged
        onEvents={{ finished: onFinished }}
      />,
    );

    expect(ref.current?.getDataUrl()).toBeNull();
    expect(ref.current?.exportImage()).toBe(false);
    expect(chartMock.getDataURL).not.toHaveBeenCalled();

    act(() => chartMock.events?.finished(undefined));

    expect(onFinished).toHaveBeenCalledOnce();
    expect(ref.current?.getDataUrl()).toBe('data:image/png;base64,chart');
    expect(chartMock.getDataURL).toHaveBeenCalledOnce();

    rerender(
      <EChartRenderer
        ref={ref}
        data={[]}
        config={{ ...config, title: 'Updated revenue' }}
        serverSeries={firstSeries}
        serverManaged
        onEvents={{ finished: onFinished }}
      />,
    );

    expect(ref.current?.getDataUrl()).toBeNull();
    expect(chartMock.getDataURL).toHaveBeenCalledOnce();

    act(() => chartMock.events?.finished(undefined));
    expect(ref.current?.getDataUrl()).toBe('data:image/png;base64,chart');

    const nextSeries: ChartSeriesPayload = {
      ...firstSeries,
      x: ['West'],
      series: [{ name: 'revenue', data: [84] }],
    };
    rerender(
      <EChartRenderer
        ref={ref}
        data={[]}
        config={{ ...config, title: 'Updated revenue' }}
        serverSeries={nextSeries}
        serverManaged
        onEvents={{ finished: onFinished }}
      />,
    );

    expect(ref.current?.getDataUrl()).toBeNull();
    expect(chartMock.getDataURL).toHaveBeenCalledTimes(2);

    act(() => chartMock.events?.finished(undefined));
    expect(ref.current?.getDataUrl()).toBe('data:image/png;base64,chart');
    expect(chartMock.getDataURL).toHaveBeenCalledTimes(3);
  });
});
