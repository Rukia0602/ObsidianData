import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@/lib/apiClient';
import { loadActiveDatasetId, saveActiveDatasetId } from '@/lib/sessionStorage';
import { useAppStore, type FileInfo } from '@/store/useAppStore';
import FileDrop from './FileDrop';

const mocks = vi.hoisted(() => ({
  parse: vi.fn(),
  uploadFile: vi.fn(),
}));

vi.mock('papaparse', () => ({ default: { parse: mocks.parse } }));
vi.mock('@/lib/api', () => ({
  MAX_UPLOAD_SIZE_BYTES: 10 * 1024 * 1024,
  uploadFile: mocks.uploadFile,
}));

const client = {} as ApiClient;
vi.mock('@/auth/apiContext', () => ({ useApiClient: () => client }));

const previousFileInfo: FileInfo = {
  file_id: 'previous-dataset',
  file_name: 'previous.csv',
  row_count: 1,
  col_count: 1,
  file_size: 8,
  columns: ['value'],
};

function selectFile(container: HTMLElement, file: File) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('文件输入框不存在');
  fireEvent.change(input, { target: { files: [file] } });
}

describe('FileDrop session boundaries', () => {
  beforeEach(() => {
    mocks.parse.mockReset();
    mocks.uploadFile.mockReset();
    sessionStorage.clear();
    useAppStore.getState().reset();
    useAppStore.setState({
      file: new File(['value\n1'], previousFileInfo.file_name, { type: 'text/csv' }),
      fileInfo: previousFileInfo,
      insights: { value: 1 },
    });
    saveActiveDatasetId(previousFileInfo.file_id);
  });

  it('clears the previous dataset and active session before the new upload settles', async () => {
    let resolveUpload!: (value: FileInfo & { success: boolean }) => void;
    mocks.uploadFile.mockReturnValue(new Promise(resolve => { resolveUpload = resolve; }));
    const { container } = render(<FileDrop />);

    selectFile(container, new File(['value\n2'], 'next.csv', { type: 'text/csv' }));

    expect(useAppStore.getState().fileInfo).toBeNull();
    expect(useAppStore.getState().insights).toBeNull();
    expect(loadActiveDatasetId()).toBeNull();
    expect(screen.queryByText('已就绪')).toBeNull();

    await act(async () => {
      resolveUpload({
        success: true,
        file_id: 'next-dataset',
        file_name: 'next.csv',
        row_count: 1,
        col_count: 1,
        file_size: 8,
        columns: ['value'],
      });
    });
  });

  it('does not parse or show a CSV preview when server finalization fails', async () => {
    mocks.uploadFile.mockRejectedValue(new Error('服务端解析失败'));
    const { container } = render(<FileDrop />);

    selectFile(container, new File(['value\nbad'], 'broken.csv', { type: 'text/csv' }));

    expect(await screen.findByText('服务端解析失败')).toBeTruthy();
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledOnce());
    expect(mocks.parse).not.toHaveBeenCalled();
    expect(screen.queryByText('数据预览')).toBeNull();
    expect(useAppStore.getState().fileInfo).toBeNull();
    expect(loadActiveDatasetId()).toBeNull();
  });
});
