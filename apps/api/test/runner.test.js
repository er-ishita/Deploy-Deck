const { readEntry } = require('../dist/runner');

test.each([[false, 'index.html'], [true, 'server.js']])('reports missing root files for node=%s', async (node, entry) => {
  const git = jest.fn().mockResolvedValue({ stdout: '' });
  await expect(readEntry(git, node)).rejects.toThrow(`Missing ${entry} at the repository root`);
  expect(git).toHaveBeenCalledTimes(1);
});

test('rejects a directory or symlink instead of packaging it as HTML', async () => {
  for (const mode of ['040000 tree', '120000 blob']) {
    await expect(readEntry(async () => ({ stdout: `${mode} hash\tindex.html` }), false)).rejects.toThrow('regular file');
  }
});

test('distinguishes oversized files from Git failures and returns readable content', async () => {
  const git = jest.fn().mockResolvedValueOnce({ stdout: '100644 blob hash\tindex.html' });
  const large = Object.assign(new Error(), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  await expect(readEntry(git.mockRejectedValueOnce(large), false)).rejects.toThrow('exceeds the 2 MiB limit');
  git.mockResolvedValueOnce({ stdout: '100644 blob hash\tindex.html' }).mockRejectedValueOnce(new Error());
  await expect(readEntry(git, false)).rejects.toThrow('Git could not read');
  git.mockResolvedValueOnce({ stdout: '100755 blob hash\tserver.js' }).mockResolvedValueOnce({ stdout: 'ok' });
  await expect(readEntry(git, true)).resolves.toEqual({ entry: 'server.js', content: 'ok' });
});
