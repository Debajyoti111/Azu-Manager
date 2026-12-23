import type { OutsidePort } from '@azu/app-shell';

/** Links open in a new tab that cannot reach back into this one; files are downloads. */
export const webOutside: OutsidePort = {
  openLink(url) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return Promise.resolve();
  },
  async saveFile(file, parts) {
    const blob = new Blob(
      (await parts()).map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0))),
      // Never the file's own type: a stored page must not open in this site's origin.
      { type: 'application/octet-stream' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 30_000);
    return true;
  },
};
