import { beforeEach, describe, expect, it, vi } from 'vitest';

const unregister = vi.fn(() => Promise.resolve());
const onBackButtonPress = vi.fn<(heard: () => void) => Promise<{ unregister: typeof unregister }>>(
  () => Promise.resolve({ unregister }),
);
vi.mock('@tauri-apps/api/app', () => ({
  onBackButtonPress: (heard: () => void) => onBackButtonPress(heard),
}));

const { releaseBack, takeBack } = await import('../src/adapters/android-back.js');

describe('Back on Android', () => {
  beforeEach(async () => {
    await releaseBack();
    vi.clearAllMocks();
  });

  it('is the app’s only while something is open', async () => {
    takeBack(true);
    takeBack(true);
    await vi.waitFor(() => {
      expect(onBackButtonPress).toHaveBeenCalledTimes(1);
    });
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    onBackButtonPress.mock.calls[0]?.[0]();
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
    expect(unregister).not.toHaveBeenCalled();
    takeBack(false);
    await vi.waitFor(() => {
      expect(unregister).toHaveBeenCalledTimes(1);
    });
  });

  it('is given back before a restart', async () => {
    takeBack(true);
    await releaseBack();
    expect(unregister).toHaveBeenCalledTimes(onBackButtonPress.mock.calls.length);
  });
});
